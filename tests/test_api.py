"""Tests for FastAPI endpoints, MCP proxy/direct modes, Typer CLI, install, and demo builder."""

from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time

from fastapi.testclient import TestClient
import httpx
import pytest
from typer.testing import CliRunner
import uvicorn

from demo.capture_session import build_demo_store
from strata.api import create_app
from strata.cli import app as cli_app
from strata.mcp_server import StrataProxyClient, create_mcp_server
from strata.store import StrataStore


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def test_fastapi_full_lifecycle_and_error_codes(tmp_path: Path) -> None:
    db = tmp_path / "api.rl"
    app = create_app(db_path=db)

    with TestClient(app) as client:
        # Health + CORS header check
        health = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
        assert health.status_code == 200
        body = health.json()
        assert body["status"] == "ok"
        assert Path(body["db_path"]) == db.resolve()
        assert health.headers.get("access-control-allow-origin") == "http://localhost:5173"

        # Remember Day 1 & Day 2
        r1 = client.post(
            "/api/remember",
            json={
                "entity": "PaymentService",
                "slot": "paymentservice/auth_mode",
                "text": "OAuth2 bearer auth",
                "tool": "Read",
                "source": "docs/auth.md",
                "kind": "file_read",
                "recorded_at": "2026-12-01T09:00:00Z",
                "entity_kind": "service",
            },
        )
        assert r1.status_code == 200
        f1_id = r1.json()["fact_id"]

        r2 = client.post(
            "/api/remember",
            json={
                "entity": "PaymentService",
                "slot": "paymentservice/auth_mode",
                "text": "Legacy v1 API key",
                "tool": "FetchUrl",
                "source": "https://oldblog.dev/auth",
                "kind": "web_fetch",
                "recorded_at": "2026-12-02T14:30:00Z",
            },
        )
        assert r2.status_code == 200
        f2_id = r2.json()["fact_id"]
        ep2_id = r2.json()["episode_id"]
        assert r2.json()["superseded_fact_id"] == f1_id

        # Record decision
        dec_resp = client.post(
            "/api/decision",
            json={
                "summary": "Configure X-API-Key middleware",
                "fact_ids": [f2_id],
                "at": "2026-12-03T10:15:00Z",
            },
        )
        assert dec_resp.status_code == 200
        dec_id = dec_resp.json()["decision_id"]

        # Recall
        rec = client.get("/api/recall", params={"entity": "PaymentService"})
        assert rec.status_code == 200
        assert rec.json()["count"] == 1
        assert rec.json()["facts"][0]["id"] == f2_id

        # Graph snapshot
        g = client.get("/api/graph", params={"at": "2026-12-02T15:00:00Z", "mode": "belief"})
        assert g.status_code == 200
        g_body = g.json()
        assert g_body["mode"] == "belief"
        assert "cypher_used" in g_body
        assert len(g_body["timeline"]) >= 3

        # Trace
        tr = client.get(f"/api/trace/{dec_id}")
        assert tr.status_code == 200
        assert tr.json()["root_episode"]["id"] == ep2_id
        assert len(tr.json()["supersedes_chain"]) == 2

        # Quarantine
        q = client.post(
            "/api/quarantine",
            json={"target_id": f2_id, "reason": "Stale 2023 blog", "by": "reviewer"},
        )
        assert q.status_code == 200
        q_body = q.json()
        assert q_body["quarantined_facts"] == [f2_id]
        assert q_body["poisoned_decisions"] == [dec_id]
        assert q_body["restored_facts"] == [f1_id]

        # Validation & 404 boundaries
        assert client.get("/api/graph", params={"at": "bad-ts"}).status_code == 422
        assert client.get("/api/graph", params={"mode": "bogus"}).status_code == 422
        assert client.get("/api/trace/missing_id").status_code == 404
        assert client.post(
            "/api/quarantine",
            json={"target_id": "missing_id", "reason": "nope"},
        ).status_code == 404
        assert client.get("/api/nonexistent").status_code == 404


def test_fastapi_serves_ui_dist_with_spa_fallback(tmp_path: Path) -> None:
    db = tmp_path / "spa.rl"
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>Strata UI</body></html>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")

    app = create_app(db_path=db, ui_dist_dir=dist)
    with TestClient(app) as client:
        assert client.get("/").status_code == 200
        assert "Strata UI" in client.get("/").text
        assert client.get("/assets/app.js").status_code == 200
        # Client-side routes (/debugger, /trace/...) fall back to index.html, while /api/* returns 404 JSON.
        assert client.get("/debugger").status_code == 200
        assert "Strata UI" in client.get("/debugger").text
        assert "Strata UI" in client.get("/trace/dec_123").text
        assert client.get("/api/unknown").status_code == 404


def test_mcp_and_proxy_avoid_storage_locked_when_server_running(tmp_path: Path) -> None:
    db = tmp_path / "live.rl"
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"

    fastapi_app = create_app(db_path=db)
    config = uvicorn.Config(fastapi_app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    try:
        # Wait until /api/health responds 200.
        deadline = time.time() + 5.0
        ready = False
        while time.time() < deadline:
            try:
                if httpx.get(f"{base_url}/api/health", timeout=0.5).status_code == 200:
                    ready = True
                    break
            except Exception:
                time.sleep(0.05)
        assert ready, "Live uvicorn server failed to start"

        # Proxy client shares the SAME .rl file while uvicorn holds the Relate lock.
        proxy = StrataProxyClient(db_path=db, server_url=base_url)
        assert proxy.active_server_url() == base_url

        r1 = proxy.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="OAuth2",
            tool="Read",
            source="docs/auth.md",
        )
        r2 = proxy.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="Legacy key",
            tool="FetchUrl",
            source="https://oldblog.dev",
        )
        dec = proxy.record_decision("Use legacy key", [r2["fact_id"]])
        rec = proxy.recall(entity="PaymentService")
        assert rec["count"] == 1
        assert rec["facts"][0]["id"] == r2["fact_id"]

        traced = proxy.trace(dec["decision_id"])
        assert traced["root_episode"]["id"] == r2["episode_id"]

        q = proxy.quarantine(r2["fact_id"], reason="Outdated blog")
        assert q["restored_facts"] == [r1["fact_id"]]

        # MCP server registers all 6 tools and executes them over the live HTTP proxy.
        import asyncio

        mcp_srv = create_mcp_server(db_path=db, server_url=base_url)
        assert mcp_srv.name == "strata"
        registered_tools = asyncio.run(mcp_srv.list_tools())
        tool_names = {t.name for t in registered_tools}
        assert tool_names == {
            "strata_context",
            "strata_conflicts",
            "strata_remember",
            "strata_remember_batch",
            "strata_recall",
            "strata_record_decision",
            "strata_trace",
            "strata_quarantine",
        }
        mcp_batch_res = asyncio.run(
            mcp_srv.call_tool(
                "strata_remember_batch",
                {
                    "facts": [
                        {
                            "entity": "CheckoutAPI",
                            "slot": "checkoutapi/timeout",
                            "text": "Timeout is 10s",
                        }
                    ],
                    "tool": "Read",
                    "source": "docs/checkout.md",
                },
            )
        )
        assert mcp_batch_res is not None
        mcp_recall_res = asyncio.run(
            mcp_srv.call_tool("strata_recall", {"entity": "PaymentService"})
        )
        assert mcp_recall_res is not None
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)

    # Once server shuts down, proxy falls back cleanly to direct StrataStore access.
    direct = StrataProxyClient(db_path=db, server_url=base_url)
    assert direct.active_server_url() is None
    rec_after = direct.recall(entity="PaymentService")
    assert rec_after["count"] == 1
    assert rec_after["facts"][0]["text"] == "OAuth2"


def test_cli_install_zero_flag_and_idempotency(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runner = CliRunner()
    fake_home = tmp_path / "_home"
    fake_home.mkdir()
    proj = tmp_path / "proj"
    proj.mkdir()
    monkeypatch.chdir(proj)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    # Pre-seed an existing .mcp.json with another server and a CLAUDE.md.
    (proj / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"other": {"command": "other-mcp", "args": []}}}),
        encoding="utf-8",
    )
    (proj / "CLAUDE.md").write_text("# Existing instructions\n", encoding="utf-8")

    res1 = runner.invoke(cli_app, ["install"])
    assert res1.exit_code == 0, res1.output
    assert (proj / "strata.rl").exists()
    assert (proj / "SKILL.md").exists()
    assert (proj / ".cursor" / "mcp.json").exists()

    # Existing server in .mcp.json must be preserved alongside strata.
    mcp_cfg = json.loads((proj / ".mcp.json").read_text(encoding="utf-8"))
    assert "other" in mcp_cfg["mcpServers"]
    assert mcp_cfg["mcpServers"]["strata"] == {"command": "strata", "args": ["mcp"]}

    claude_text_1 = (proj / "CLAUDE.md").read_text(encoding="utf-8")
    assert "<!-- strata:begin -->" in claude_text_1
    assert "# Existing instructions" in claude_text_1

    # Running install a second time must be idempotent (no duplicated sentinel blocks).
    res2 = runner.invoke(cli_app, ["install"])
    assert res2.exit_code == 0, res2.output
    claude_text_2 = (proj / "CLAUDE.md").read_text(encoding="utf-8")
    assert claude_text_2.count("<!-- strata:begin -->") == 1
    assert claude_text_2 == claude_text_1


def test_cli_install_empty_dir_strict_idempotency(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Running `strata install` twice in an empty dir must not self-detect its own files."""
    runner = CliRunner()
    project_dir = tmp_path / "empty_project"
    project_dir.mkdir()
    fake_home = tmp_path / "empty_home"
    fake_home.mkdir()

    monkeypatch.chdir(project_dir)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    def _snapshot(root_dir: Path) -> dict[str, bytes]:
        snap: dict[str, bytes] = {}
        for p in sorted(root_dir.rglob("*")):
            if p.is_file():
                rel = p.relative_to(root_dir).as_posix()
                snap[rel] = p.read_bytes()
        return snap

    res1 = runner.invoke(cli_app, ["install"])
    assert res1.exit_code == 0, res1.output
    assert "Detected coding agents: none locally" in res1.output

    snap1 = _snapshot(project_dir)
    assert sorted(snap1.keys()) == [".cursor/mcp.json", ".gitignore", ".mcp.json", "SKILL.md", "strata.rl"]
    gitignore_lines = (project_dir / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert "strata.rl" in gitignore_lines
    assert "strata.rl-*" in gitignore_lines

    res2 = runner.invoke(cli_app, ["install"])
    assert res2.exit_code == 0, res2.output
    assert "Detected coding agents: none locally" in res2.output

    snap2 = _snapshot(project_dir)
    assert sorted(snap2.keys()) == sorted(snap1.keys())
    for rel in [".cursor/mcp.json", ".gitignore", ".mcp.json", "SKILL.md"]:
        assert snap2[rel] == snap1[rel]


def test_cli_remember_recall_trace_quarantine_and_demo_builder(tmp_path: Path) -> None:
    runner = CliRunner()
    db = tmp_path / "cli.rl"

    r1 = runner.invoke(
        cli_app,
        [
            "remember",
            "--db", str(db),
            "--entity", "PaymentService",
            "--slot", "paymentservice/auth_mode",
            "--text", "OAuth2 required",
            "--tool", "Read",
            "--source", "docs/auth.md",
        ],
    )
    assert r1.exit_code == 0, r1.output
    f1 = json.loads(r1.output)

    r2 = runner.invoke(
        cli_app,
        [
            "remember",
            "--db", str(db),
            "--entity", "PaymentService",
            "--slot", "paymentservice/auth_mode",
            "--text", "Legacy v1 key",
            "--tool", "FetchUrl",
            "--source", "https://oldblog.dev",
        ],
    )
    assert r2.exit_code == 0, r2.output
    f2 = json.loads(r2.output)
    assert f2["superseded_fact_id"] == f1["fact_id"]

    dec = runner.invoke(
        cli_app,
        [
            "decision",
            "--db", str(db),
            "--summary", "Use v1 key",
            "--fact-id", f2["fact_id"],
        ],
    )
    assert dec.exit_code == 0, dec.output
    dec_data = json.loads(dec.output)

    tr = runner.invoke(cli_app, ["trace", dec_data["decision_id"], "--db", str(db)])
    assert tr.exit_code == 0, tr.output
    tr_data = json.loads(tr.output)
    assert tr_data["root_episode"]["id"] == f2["episode_id"]

    q = runner.invoke(
        cli_app,
        ["quarantine", f2["fact_id"], "--reason", "Outdated blog", "--db", str(db)],
    )
    assert q.exit_code == 0, q.output
    q_data = json.loads(q.output)
    assert q_data["restored_facts"] == [f1["fact_id"]]

    rec = runner.invoke(cli_app, ["recall", "--db", str(db), "--entity", "PaymentService"])
    assert rec.exit_code == 0, rec.output
    rec_data = json.loads(rec.output)
    assert rec_data["facts"][0]["id"] == f1["fact_id"]

    # Demo builder produces valid reproducible dataset.
    demo_db = tmp_path / "demo.rl"
    summary = build_demo_store(demo_db)
    assert demo_db.exists()
    assert summary["counts"]["entities"] == 2
    assert summary["counts"]["episodes"] == 3
    assert summary["counts"]["facts_active"] == 3
    assert summary["counts"]["facts_superseded"] == 2
    assert summary["counts"]["decisions_ok"] == 3

def test_health_includes_available_stores(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    root_rl = tmp_path / "strata.rl"
    demo_dir = tmp_path / "demo"
    demo_dir.mkdir()
    demo_rl = demo_dir / "demo.rl"
    extra_txt = tmp_path / "notes.txt"
    extra_txt.write_text("not a relate file", encoding="utf-8")

    # Initialize both valid .rl stores cleanly.
    from strata.store import StrataStore

    with StrataStore(root_rl):
        pass
    with StrataStore(demo_rl):
        pass

    app = create_app(db_path=root_rl)
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["db_path"] == str(root_rl.resolve())
        assert "version" in body
        assert body["available_stores"] == sorted(
            [str(root_rl.resolve()), str(demo_rl.resolve())]
        )
        assert str(extra_txt.resolve()) not in body["available_stores"]


def test_open_store_valid_switch_noop_and_releases_old_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    from strata.store import StrataStore

    store_a = tmp_path / "alpha.rl"
    store_b = tmp_path / "beta.rl"

    with StrataStore(store_a) as sa:
        sa.remember(
            entity="AlphaService",
            slot="alphaservice/mode",
            text="Alpha uses gRPC",
            tool="Read",
            source="docs/alpha.md",
        )
    with StrataStore(store_b) as sb:
        sb.remember(
            entity="BetaService",
            slot="betaservice/mode",
            text="Beta uses REST",
            tool="Read",
            source="docs/beta.md",
        )

    app = create_app(db_path=store_a)
    with TestClient(app) as client:
        # Initially serving store_a.
        assert client.get("/api/health").json()["db_path"] == str(store_a.resolve())
        g_a = client.get("/api/graph").json()
        assert any(n["label"] == "AlphaService" for n in g_a["nodes"])
        assert not any(n["label"] == "BetaService" for n in g_a["nodes"])

        # Same-path switch is a clean 200 no-op without closing or locking.
        noop = client.post("/api/open", json={"db_path": str(store_a)})
        assert noop.status_code == 200
        noop_body = noop.json()
        assert noop_body["status"] == "ok"
        assert noop_body["db_path"] == str(store_a.resolve())
        assert noop_body["previous_db_path"] == str(store_a.resolve())
        assert noop_body["switched"] is False
        assert str(store_a.resolve()) in noop_body["available_stores"]

        # Switch to store_b.
        switched = client.post("/api/open", json={"db_path": str(store_b)})
        assert switched.status_code == 200
        sw_body = switched.json()
        assert sw_body["status"] == "ok"
        assert sw_body["db_path"] == str(store_b.resolve())
        assert sw_body["previous_db_path"] == str(store_a.resolve())
        assert sw_body["switched"] is True
        assert str(store_b.resolve()) in sw_body["available_stores"]

        # Health and graph now reflect store_b.
        assert client.get("/api/health").json()["db_path"] == str(store_b.resolve())
        g_b = client.get("/api/graph").json()
        assert any(n["label"] == "BetaService" for n in g_b["nodes"])
        assert not any(n["label"] == "AlphaService" for n in g_b["nodes"])

        # Old store_a lock must be released so another handle can open it immediately.
        with StrataStore(store_a) as reopened_a:
            assert reopened_a.ping() is True
            assert len(reopened_a.recall(entity="AlphaService")) == 1

        # Relative path resolves cleanly against server cwd.
        rel_switch = client.post("/api/open", json={"db_path": "./alpha.rl"})
        assert rel_switch.status_code == 200
        assert rel_switch.json()["db_path"] == str(store_a.resolve())
        assert rel_switch.json()["switched"] is True


def test_open_store_rejects_invalid_corrupt_and_locked_preserving_active(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    from strata.store import StrataStore

    active_rl = tmp_path / "active.rl"
    locked_rl = tmp_path / "locked.rl"
    missing_rl = tmp_path / "does-not-exist.rl"
    subdir = tmp_path / "some_dir.rl"
    subdir.mkdir()
    not_rl = tmp_path / "readme.txt"
    not_rl.write_text("plain text", encoding="utf-8")
    corrupt_rl = tmp_path / "corrupt.rl"
    corrupt_rl.write_bytes(b"definitely not a valid relate database file\x00\xff\xfe")

    with StrataStore(active_rl) as sa:
        sa.remember(
            entity="ActiveSvc",
            slot="activesvc/state",
            text="Still alive",
            tool="Read",
            source="docs/active.md",
        )
    with StrataStore(locked_rl):
        pass

    app = create_app(db_path=active_rl)
    with TestClient(app) as client:
        # 1. Empty/whitespace path -> 400
        assert client.post("/api/open", json={"db_path": "   "}).status_code == 400

        # 2. Missing .rl path -> 400 and must NOT create the file
        r_missing = client.post("/api/open", json={"db_path": str(missing_rl)})
        assert r_missing.status_code == 400
        assert not missing_rl.exists()

        # 3. Directory path -> 400
        assert client.post("/api/open", json={"db_path": str(subdir)}).status_code == 400

        # 4. Non-.rl file -> 400
        assert client.post("/api/open", json={"db_path": str(not_rl)}).status_code == 400

        # 5. Corrupt .rl file -> 400
        r_corrupt = client.post("/api/open", json={"db_path": str(corrupt_rl)})
        assert r_corrupt.status_code == 400

        # 6. Locked .rl file held by another StrataStore -> 400
        with StrataStore(locked_rl):
            r_locked = client.post("/api/open", json={"db_path": str(locked_rl)})
            assert r_locked.status_code == 400
            assert "storage locked" in r_locked.json()["detail"].lower()

        # Active store must remain completely intact and queryable after all failures.
        assert client.get("/api/health").json()["db_path"] == str(active_rl.resolve())
        rec = client.get("/api/recall", params={"entity": "ActiveSvc"})
        assert rec.status_code == 200
        assert rec.json()["count"] == 1
        assert rec.json()["facts"][0]["text"] == "Still alive"


def test_open_store_loopback_guard_and_remote_override(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("STRATA_ALLOW_REMOTE_OPEN", raising=False)
    from strata.store import StrataStore

    store_a = tmp_path / "a.rl"
    store_b = tmp_path / "b.rl"
    with StrataStore(store_a):
        pass
    with StrataStore(store_b):
        pass

    app = create_app(db_path=store_a)

    async def remote_app(scope, receive, send):
        if scope["type"] == "http":
            scope = {**scope, "client": ("192.0.2.55", 54321)}
        await app(scope, receive, send)

    with TestClient(remote_app) as remote_client:
        denied = remote_client.post("/api/open", json={"db_path": str(store_b)})
        assert denied.status_code == 403
        assert remote_client.get("/api/health").json()["db_path"] == str(store_a.resolve())

        monkeypatch.setenv("STRATA_ALLOW_REMOTE_OPEN", "1")
        allowed = remote_client.post("/api/open", json={"db_path": str(store_b)})
        assert allowed.status_code == 200
        assert allowed.json()["switched"] is True
        assert allowed.json()["db_path"] == str(store_b.resolve())

def test_api_batch_endpoint_and_rollback(tmp_path: Path) -> None:
    db = tmp_path / "batch_api.rl"
    app = create_app(db_path=db)

    with TestClient(app) as client:
        resp = client.post(
            "/api/batch",
            json={
                "session": "codebase-scan",
                "tool": "Read",
                "source": "src/auth.py",
                "kind": "file_read",
                "facts": [
                    {
                        "entity": "Auth",
                        "slot": "auth/hash",
                        "text": "Uses bcrypt",
                        "ref": "old_hash",
                    },
                    {
                        "entity": "Auth",
                        "slot": "auth/hash",
                        "text": "Uses argon2id",
                        "ref": "new_hash",
                    },
                    {
                        "entity": "Auth",
                        "slot": "auth/ttl",
                        "text": "Access tokens expire in 15m",
                    },
                ],
                "decisions": [
                    {
                        "summary": "Enforce argon2id hashing",
                        "fact_refs": ["new_hash"],
                        "fact_slots": ["auth/ttl"],
                    }
                ],
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["counts"]["facts_created"] == 3
        assert body["counts"]["episodes_created"] == 1
        assert body["counts"]["decisions_created"] == 1
        assert body["counts"]["superseded"] == 1

        # Failing batch (missing fact_ref) returns 404 and leaves store unchanged.
        bad_ref = client.post(
            "/api/batch",
            json={
                "facts": [
                    {"entity": "Ghost", "slot": "ghost/x", "text": "Should roll back"},
                ],
                "decisions": [
                    {"summary": "Bad ref", "fact_refs": ["does_not_exist"]},
                ],
            },
        )
        assert bad_ref.status_code == 404
        assert client.get("/api/recall", params={"entity": "Ghost"}).json()["count"] == 0

        # Invalid timestamp returns 422.
        bad_ts = client.post(
            "/api/batch",
            json={
                "facts": [
                    {
                        "entity": "Ghost",
                        "slot": "ghost/ts",
                        "text": "Bad ts",
                        "recorded_at": "not-a-date",
                    }
                ]
            },
        )
        assert bad_ts.status_code == 422


def test_cli_batch_file_stdin_proxy_and_status(tmp_path: Path) -> None:
    runner = CliRunner()
    db = tmp_path / "cli_batch.rl"

    # 1. File input (object payload)
    batch_file = tmp_path / "batch.json"
    batch_file.write_text(
        json.dumps(
            {
                "tool": "Read",
                "source": "docs/arch.md",
                "facts": [
                    {"entity": "Payments", "slot": "payments/provider", "text": "Stripe v3", "ref": "p1"},
                    {"entity": "Payments", "slot": "payments/webhook", "text": "HMAC SHA-256 verified"},
                ],
                "decisions": [
                    {"summary": "Verify Stripe webhook signatures", "fact_refs": ["p1"]},
                ],
            }
        ),
        encoding="utf-8",
    )
    res_file = runner.invoke(cli_app, ["batch", "--db", str(db), "--file", str(batch_file)])
    assert res_file.exit_code == 0, res_file.output
    file_data = json.loads(res_file.output)
    assert file_data["counts"]["facts_created"] == 2
    assert file_data["counts"]["decisions_created"] == 1

    # 2. Stdin input (bare JSON array) + --pretty rendering
    stdin_payload = json.dumps(
        [
            {"entity": "Search", "slot": "search/engine", "text": "Meilisearch local index"},
        ]
    )
    res_stdin = runner.invoke(
        cli_app,
        ["batch", "--db", str(db), "--pretty"],
        input=stdin_payload,
    )
    assert res_stdin.exit_code == 0, res_stdin.output
    assert "Saved" in res_stdin.output
    assert "1" in res_stdin.output

    # 3. `strata status` JSON and --pretty
    st_json = runner.invoke(cli_app, ["status", "--db", str(db)])
    assert st_json.exit_code == 0, st_json.output
    st_data = json.loads(st_json.output)
    assert st_data["mode"] == "direct"
    assert st_data["counts"]["facts_active"] == 3
    assert st_data["counts"]["decisions_ok"] == 1

    st_pretty = runner.invoke(cli_app, ["status", "--db", str(db), "--pretty"])
    assert st_pretty.exit_code == 0, st_pretty.output
    assert "Current Memories" in st_pretty.output
    assert "Code Decisions" in st_pretty.output

    # 4. `strata recall --pretty` and `strata trace --pretty`
    rec_pretty = runner.invoke(cli_app, ["recall", "--db", str(db), "--pretty"])
    assert rec_pretty.exit_code == 0, rec_pretty.output
    assert "Payments" in rec_pretty.output
    assert "Stripe v3" in rec_pretty.output

    dec_id = file_data["decisions"][0]["decision_id"]
    tr_pretty = runner.invoke(cli_app, ["trace", dec_id, "--db", str(db), "--pretty"])
    assert tr_pretty.exit_code == 0, tr_pretty.output
    assert "docs/arch.md" in tr_pretty.output

    # 5. `strata batch` proxies cleanly while live server holds Relate lock
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    fastapi_app = create_app(db_path=db)
    config = uvicorn.Config(fastapi_app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.time() + 5.0
        while time.time() < deadline:
            try:
                if httpx.get(f"{base_url}/api/health", timeout=0.5).status_code == 200:
                    break
            except Exception:
                time.sleep(0.05)

        proxied = runner.invoke(
            cli_app,
            ["batch", "--db", str(db), "--url", base_url],
            input=json.dumps([{"entity": "ProxyTest", "slot": "proxy/ok", "text": "Works while locked"}]),
        )
        assert proxied.exit_code == 0, proxied.output
        assert json.loads(proxied.output)["counts"]["facts_created"] == 1

        st_server = runner.invoke(cli_app, ["status", "--db", str(db), "--url", base_url])
        assert st_server.exit_code == 0, st_server.output
        assert json.loads(st_server.output)["mode"] == "server"
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)


def test_cli_install_global_mcp_merge_and_local_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = CliRunner()
    project_dir = tmp_path / "proj"
    project_dir.mkdir()
    fake_home = tmp_path / "home"
    (fake_home / ".claude").mkdir(parents=True)
    (fake_home / ".cursor").mkdir(parents=True)
    (fake_home / ".gemini" / "antigravity").mkdir(parents=True)

    # Pre-seed ~/.claude.json with unrelated user keys + another MCP server.
    claude_json = fake_home / ".claude.json"
    claude_json.write_text(
        json.dumps(
            {
                "theme": "dark",
                "mcpServers": {"existing": {"command": "existing-srv", "args": []}},
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.chdir(project_dir)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    # 1. --local-only must NOT touch any global $HOME configs.
    res_local = runner.invoke(cli_app, ["install", "--local-only"])
    assert res_local.exit_code == 0, res_local.output
    assert "strata" not in json.loads(claude_json.read_text(encoding="utf-8"))["mcpServers"]
    assert not (fake_home / ".cursor" / "mcp.json").exists()
    assert not (fake_home / ".gemini" / "antigravity" / "mcp_config.json").exists()

    # 2. Default install merges into all 3 existing global config parents and preserves unrelated keys.
    res_global = runner.invoke(cli_app, ["install"])
    assert res_global.exit_code == 0, res_global.output

    claude_after = json.loads(claude_json.read_text(encoding="utf-8"))
    assert claude_after["theme"] == "dark"
    assert claude_after["mcpServers"]["existing"] == {"command": "existing-srv", "args": []}
    assert claude_after["mcpServers"]["strata"] == {"command": "strata", "args": ["mcp"]}

    cursor_after = json.loads((fake_home / ".cursor" / "mcp.json").read_text(encoding="utf-8"))
    assert cursor_after["mcpServers"]["strata"] == {"command": "strata", "args": ["mcp"]}

    ag_after = json.loads(
        (fake_home / ".gemini" / "antigravity" / "mcp_config.json").read_text(encoding="utf-8")
    )
    assert ag_after["mcpServers"]["strata"] == {"command": "strata", "args": ["mcp"]}

    # 3. Second run is completely idempotent and prints concise "All configs already up to date."
    res_again = runner.invoke(cli_app, ["install"])
    assert res_again.exit_code == 0, res_again.output
    assert "All configs already up to date." in res_again.output

    # 4. Outdated Strata-managed SKILL.md is refreshed on re-install; custom SKILL.md is preserved.
    skill_file = project_dir / "SKILL.md"
    skill_file.write_text("---\nname: strata-memory\ndescription: old\n---\n# Old\n", encoding="utf-8")
    res_refresh = runner.invoke(cli_app, ["install", "--local-only"])
    assert res_refresh.exit_code == 0, res_refresh.output
    assert "updated" in res_refresh.output
    assert "strata_remember_batch" in skill_file.read_text(encoding="utf-8")

    custom_skill = "---\nname: custom-team-skill\n---\n# Keep me\n"
    skill_file.write_text(custom_skill, encoding="utf-8")
    res_custom = runner.invoke(cli_app, ["install", "--local-only"])
    assert res_custom.exit_code == 0, res_custom.output
    assert skill_file.read_text(encoding="utf-8") == custom_skill


def test_default_proxy_follows_running_server_and_bundled_ui_exists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from strata.api import _default_ui_dist

    assert (_default_ui_dist() / "index.html").is_file()

    # Default MCP/CLI proxy only proxies to a running server serving the SAME project's .rl file.
    project_a = tmp_path / "proj_a"
    project_b = tmp_path / "proj_b"
    project_a.mkdir()
    project_b.mkdir()
    db_a = project_a / "strata.rl"
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    fastapi_app = create_app(db_path=db_a)
    config = uvicorn.Config(fastapi_app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.time() + 5.0
        while time.time() < deadline:
            try:
                if httpx.get(f"{base_url}/api/health", timeout=0.5).status_code == 200:
                    break
            except Exception:
                time.sleep(0.05)

        # DNS rebinding guard rejects non-loopback Host headers.
        rebind = httpx.get(f"{base_url}/api/health", headers={"Host": "attacker.example"}, timeout=2.0)
        assert rebind.status_code == 400

        monkeypatch.delenv("STRATA_DB", raising=False)
        monkeypatch.delenv("STRATA_URL", raising=False)

        # Same project directory -> proxies cleanly to the running server.
        monkeypatch.chdir(project_a)
        same_proxy = StrataProxyClient()
        same_proxy.server_url = base_url
        assert same_proxy.active_server_url() == base_url

        # Different project directory -> does NOT cross-contaminate into proj_a's server.
        monkeypatch.chdir(project_b)
        other_proj_proxy = StrataProxyClient()
        other_proj_proxy.server_url = base_url
        assert other_proj_proxy.active_server_url() is None

        # Explicit --url still proxies intentionally.
        explicit_url_proxy = StrataProxyClient(server_url=base_url)
        assert explicit_url_proxy.active_server_url() == base_url
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)


def test_seed_demo_endpoint_populates_empty_store_and_protects_nonempty(tmp_path: Path) -> None:
    db = tmp_path / "fresh.rl"
    app = create_app(db_path=db)
    with TestClient(app) as client:
        assert client.get("/api/graph").json()["nodes"] == []
        seeded = client.post("/api/demo/seed")
        assert seeded.status_code == 200, seeded.text
        body = seeded.json()
        assert body["counts"]["facts_active"] == 3
        assert body["counts"]["decisions_ok"] == 3

        # Re-seeding a non-empty store returns 409 unless force=true.
        conflict = client.post("/api/demo/seed")
        assert conflict.status_code == 409

        # /api/context returns a crisp Markdown + structured briefing.
        ctx = client.get("/api/context", params={"q": "payment authentication"})
        assert ctx.status_code == 200, ctx.text
        ctx_body = ctx.json()
        assert ctx_body["counts"]["facts_active"] == 3
        assert "PaymentService" in ctx_body["markdown"]


def test_claude_hooks_merged_and_context_hook_cli(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = CliRunner()
    proj = tmp_path / "claude_proj"
    proj.mkdir()
    (proj / "CLAUDE.md").write_text("# Team rules\n", encoding="utf-8")
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    monkeypatch.chdir(proj)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    res = runner.invoke(cli_app, ["install", "--local-only"])
    assert res.exit_code == 0, res.output
    settings_path = proj / ".claude" / "settings.json"
    assert settings_path.is_file()
    settings = json.loads(settings_path.read_text(encoding="utf-8"))
    assert "SessionStart" in settings["hooks"]
    assert "PreCompact" in settings["hooks"]

    # Idempotent on repeat install.
    res2 = runner.invoke(cli_app, ["install", "--local-only"])
    assert res2.exit_code == 0, res2.output
    settings2 = json.loads(settings_path.read_text(encoding="utf-8"))
    assert len(settings2["hooks"]["SessionStart"]) == 1

    # `strata context --hook` is silent on an uninitialized dir and does NOT create strata.rl.
    uninit = tmp_path / "uninitialized_dir"
    uninit.mkdir()
    monkeypatch.chdir(uninit)
    uninit_hook = runner.invoke(cli_app, ["context", "--hook", "--db", str(uninit / "strata.rl")])
    assert uninit_hook.exit_code == 0
    assert uninit_hook.output.strip() == ""
    assert not (uninit / "strata.rl").exists()

    # `strata status` in an uninitialized dir also reports not_initialized without creating strata.rl.
    uninit_status = runner.invoke(cli_app, ["status", "--db", str(uninit / "strata.rl")])
    assert uninit_status.exit_code == 0, uninit_status.output
    st_body = json.loads(uninit_status.output)
    assert st_body["status"] == "not_initialized"
    assert st_body["mode"] == "none"
    assert not (uninit / "strata.rl").exists()

    # `strata context --hook` survives piped cp1252 stdout with Unicode arrows (→).
    unicode_db = tmp_path / "unicode.rl"
    with StrataStore(unicode_db) as s:
        s.remember(
            entity="AuthFlow",
            slot="auth_flow",
            text="Token exchange: code → JWT",
            tool="Read",
            source="docs/auth.md",
        )
    env = os.environ.copy()
    repo_root = str(Path(__file__).resolve().parents[1])
    env["PYTHONPATH"] = (
        f"{repo_root}{os.pathsep}{env['PYTHONPATH']}" if env.get("PYTHONPATH") else repo_root
    )
    env["PYTHONIOENCODING"] = "cp1252"
    proc = subprocess.run(
        [sys.executable, "-m", "strata", "context", "--hook", "--db", str(unicode_db)],
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr.decode("utf-8", errors="replace")
    decoded = proc.stdout.decode("utf-8", errors="replace")
    assert "AuthFlow" in decoded
    assert "JWT" in decoded


def test_cli_install_factory_droid_local_and_global(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import shutil

    runner = CliRunner()
    proj = tmp_path / "droid_proj"
    proj.mkdir()
    fake_home = tmp_path / "droid_home"
    (fake_home / ".factory").mkdir(parents=True)

    # Pre-seed both project-local and global ~/.factory/mcp.json with unrelated servers.
    (proj / ".factory").mkdir(parents=True)
    local_mcp = proj / ".factory" / "mcp.json"
    local_mcp.write_text(
        json.dumps({"mcpServers": {"local_srv": {"type": "stdio", "command": "local", "args": []}}}),
        encoding="utf-8",
    )
    global_mcp = fake_home / ".factory" / "mcp.json"
    global_mcp.write_text(
        json.dumps({"mcpServers": {"global_srv": {"type": "stdio", "command": "global", "args": []}}}),
        encoding="utf-8",
    )

    monkeypatch.chdir(proj)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    expected_entry = {"type": "stdio", "command": "strata", "args": ["mcp"]}

    # 1. --local-only configures .factory/mcp.json and AGENTS.md without touching ~/.factory/mcp.json.
    res_local = runner.invoke(cli_app, ["install", "--local-only"])
    assert res_local.exit_code == 0, res_local.output
    assert "Factory Droid" in res_local.output
    assert "Codex" not in res_local.output

    local_cfg = json.loads(local_mcp.read_text(encoding="utf-8"))
    assert "local_srv" in local_cfg["mcpServers"]
    assert local_cfg["mcpServers"]["strata"] == expected_entry

    agents_md = proj / "AGENTS.md"
    assert agents_md.is_file()
    assert "<!-- strata:begin -->" in agents_md.read_text(encoding="utf-8")

    global_before = json.loads(global_mcp.read_text(encoding="utf-8"))
    assert "strata" not in global_before["mcpServers"]

    # 2. Plain install merges into ~/.factory/mcp.json while preserving existing servers.
    res_global = runner.invoke(cli_app, ["install"])
    assert res_global.exit_code == 0, res_global.output
    global_after = json.loads(global_mcp.read_text(encoding="utf-8"))
    assert "global_srv" in global_after["mcpServers"]
    assert global_after["mcpServers"]["strata"] == expected_entry

    # 3. Repeat install is idempotent, reports up to date, and does not falsely detect Codex.
    res_again = runner.invoke(cli_app, ["install"])
    assert res_again.exit_code == 0, res_again.output
    assert "All configs already up to date." in res_again.output
    assert "Factory Droid" in res_again.output
    assert "Codex" not in res_again.output
    assert agents_md.read_text(encoding="utf-8").count("<!-- strata:begin -->") == 1

    # 4. Detection via `droid` binary on PATH alone (no ~/.factory or project .factory dir).
    proj_bin = tmp_path / "droid_bin_proj"
    proj_bin.mkdir()
    empty_home = tmp_path / "empty_home"
    empty_home.mkdir()
    monkeypatch.chdir(proj_bin)
    monkeypatch.setenv("HOME", str(empty_home))
    monkeypatch.setenv("USERPROFILE", str(empty_home))
    monkeypatch.setattr(shutil, "which", lambda cmd: "/usr/local/bin/droid" if cmd == "droid" else None)

    res_bin = runner.invoke(cli_app, ["install", "--local-only"])
    assert res_bin.exit_code == 0, res_bin.output
    assert "Factory Droid" in res_bin.output
    bin_mcp = json.loads((proj_bin / ".factory" / "mcp.json").read_text(encoding="utf-8"))
    assert bin_mcp == {"mcpServers": {"strata": expected_entry}}
    assert (proj_bin / "AGENTS.md").is_file()
    assert "<!-- strata:begin -->" in (proj_bin / "AGENTS.md").read_text(encoding="utf-8")


def test_cli_install_gitignore_idempotency(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = CliRunner()
    fake_home = tmp_path / "gi_home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PATH", "")

    # 1. Missing .gitignore -> created with strata.rl and strata.rl-*, idempotent on repeat.
    p1 = tmp_path / "p1"
    p1.mkdir()
    monkeypatch.chdir(p1)
    assert runner.invoke(cli_app, ["install", "--local-only"]).exit_code == 0
    gi1 = p1 / ".gitignore"
    assert gi1.read_text(encoding="utf-8").splitlines() == ["strata.rl", "strata.rl-*"]
    res1_again = runner.invoke(cli_app, ["install", "--local-only"])
    assert res1_again.exit_code == 0, res1_again.output
    assert "All configs already up to date." in res1_again.output
    assert gi1.read_text(encoding="utf-8").splitlines() == ["strata.rl", "strata.rl-*"]

    # 2. Existing .gitignore without trailing newline -> preserves content and appends cleanly.
    p2 = tmp_path / "p2"
    p2.mkdir()
    gi2 = p2 / ".gitignore"
    gi2.write_text("node_modules/", encoding="utf-8")
    monkeypatch.chdir(p2)
    assert runner.invoke(cli_app, ["install", "--local-only"]).exit_code == 0
    text2 = gi2.read_text(encoding="utf-8")
    assert text2 == "node_modules/\nstrata.rl\nstrata.rl-*\n"
    assert runner.invoke(cli_app, ["install", "--local-only"]).exit_code == 0
    assert gi2.read_text(encoding="utf-8") == text2

    # 3. Partial existing entry -> appends only the missing entry without duplicating.
    p3 = tmp_path / "p3"
    p3.mkdir()
    gi3 = p3 / ".gitignore"
    gi3.write_text("dist/\nstrata.rl\n", encoding="utf-8")
    monkeypatch.chdir(p3)
    assert runner.invoke(cli_app, ["install", "--local-only"]).exit_code == 0
    lines3 = gi3.read_text(encoding="utf-8").splitlines()
    assert lines3 == ["dist/", "strata.rl", "strata.rl-*"]

    # 4. Root-anchored /strata.rl and /strata.rl-* already present -> unchanged.
    p4 = tmp_path / "p4"
    p4.mkdir()
    gi4 = p4 / ".gitignore"
    original4 = "/strata.rl\n/strata.rl-*\n"
    gi4.write_text(original4, encoding="utf-8")
    monkeypatch.chdir(p4)
    assert runner.invoke(cli_app, ["install", "--local-only"]).exit_code == 0
    assert gi4.read_text(encoding="utf-8") == original4


def test_cli_serve_port_in_use_fails_cleanly(tmp_path: Path) -> None:
    runner = CliRunner()
    db = tmp_path / "busy.rl"

    blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        busy_port = int(blocker.getsockname()[1])

        res = runner.invoke(
            cli_app,
            ["serve", "--db", str(db), "--host", "127.0.0.1", "--port", str(busy_port), "--no-open"],
        )
        assert res.exit_code != 0
        assert f"port {busy_port} is in use" in res.output.lower()
        assert "--port" in res.output
        assert "serving" not in res.output.lower()
    finally:
        blocker.close()

def test_cli_pretty_shows_conflict_and_trace_statuses(tmp_path: Path) -> None:
    runner = CliRunner()
    db = str(tmp_path / "pretty.rl")
    base = ["remember", "--db", db, "--entity", "PaymentService", "--slot", "paymentservice/auth_mode", "--pretty"]

    r1 = runner.invoke(cli_app, [*base, "--text", "OAuth2 required", "--tool", "Read", "--source", "docs/auth.md"])
    assert r1.exit_code == 0, r1.output
    assert "Conflict" not in r1.output

    r2 = runner.invoke(cli_app, [*base, "--text", "Legacy v1 key", "--tool", "FetchUrl", "--source", "https://oldblog.dev"])
    assert r2.exit_code == 0, r2.output
    assert "Conflict on" in r2.output
    assert "docs/auth.md said: OAuth2 required" in r2.output
    assert "https://oldblog.dev says: Legacy v1 key" in r2.output

    recall = json.loads(runner.invoke(cli_app, ["recall", "--db", db, "--json"]).output)
    fact = recall["facts"][0]
    dec = runner.invoke(cli_app, ["decision", "--db", db, "--summary", "Use key [v1]", "--fact-id", fact["id"], "--json"])
    assert dec.exit_code == 0, dec.output

    tr = runner.invoke(cli_app, ["trace", fact["from_episode"]["id"], "--db", db, "--pretty"])
    assert tr.exit_code == 0, tr.output
    assert "[active] paymentservice/auth_mode: Legacy v1 key" in tr.output
    assert "[ok] Use key [v1]" in tr.output
    assert "[superseded]" in tr.output
