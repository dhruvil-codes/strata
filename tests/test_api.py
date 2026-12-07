"""Tests for FastAPI endpoints, MCP proxy/direct modes, Typer CLI, install, and demo builder."""

from __future__ import annotations

import json
from pathlib import Path
import socket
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
        # Client-side route falls back to index.html, while /api/* still returns 404 JSON.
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

        # MCP server registers all 5 tools and executes them over the live HTTP proxy.
        import asyncio

        mcp_srv = create_mcp_server(db_path=db, server_url=base_url)
        assert mcp_srv.name == "strata"
        registered_tools = asyncio.run(mcp_srv.list_tools())
        tool_names = {t.name for t in registered_tools}
        assert tool_names == {
            "strata_remember",
            "strata_recall",
            "strata_record_decision",
            "strata_trace",
            "strata_quarantine",
        }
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
    monkeypatch.chdir(tmp_path)

    # Pre-seed an existing .mcp.json with another server and a CLAUDE.md.
    (tmp_path / ".mcp.json").write_text(
        json.dumps({"mcpServers": {"other": {"command": "other-mcp", "args": []}}}),
        encoding="utf-8",
    )
    (tmp_path / "CLAUDE.md").write_text("# Existing instructions\n", encoding="utf-8")

    res1 = runner.invoke(cli_app, ["install"])
    assert res1.exit_code == 0, res1.output
    assert (tmp_path / "strata.rl").exists()
    assert (tmp_path / "SKILL.md").exists()
    assert (tmp_path / ".cursor" / "mcp.json").exists()

    # Existing server in .mcp.json must be preserved alongside strata.
    mcp_cfg = json.loads((tmp_path / ".mcp.json").read_text(encoding="utf-8"))
    assert "other" in mcp_cfg["mcpServers"]
    assert mcp_cfg["mcpServers"]["strata"] == {"command": "strata", "args": ["mcp"]}

    claude_text_1 = (tmp_path / "CLAUDE.md").read_text(encoding="utf-8")
    assert "<!-- strata:begin -->" in claude_text_1
    assert "# Existing instructions" in claude_text_1

    # Running install a second time must be idempotent (no duplicated sentinel blocks).
    res2 = runner.invoke(cli_app, ["install"])
    assert res2.exit_code == 0, res2.output
    claude_text_2 = (tmp_path / "CLAUDE.md").read_text(encoding="utf-8")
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
    assert sorted(snap1.keys()) == [".cursor/mcp.json", ".mcp.json", "SKILL.md", "strata.rl"]

    res2 = runner.invoke(cli_app, ["install"])
    assert res2.exit_code == 0, res2.output
    assert "Detected coding agents: none locally" in res2.output

    snap2 = _snapshot(project_dir)
    assert sorted(snap2.keys()) == sorted(snap1.keys())
    for rel in [".cursor/mcp.json", ".mcp.json", "SKILL.md"]:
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
