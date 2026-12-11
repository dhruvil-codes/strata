"""Tests for MCP error propagation, empty fact_ids rejection, Cypher stripping, and schema idempotency."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest
import relate
from typer.testing import CliRunner

from strata import __version__
from strata.api import create_app
from strata.cli import app as cli_app
from strata.mcp_server import ToolError, _MCP_IS_V2, create_mcp_server
from strata.schema import ensure_schema
from strata.store import StrataStore


def _parse_mcp_call_result(raw: Any) -> dict[str, Any]:
    """Extract the JSON dict payload from FastMCP (1.x) or MCPServer (2.x) call_tool()."""
    if isinstance(raw, tuple) and len(raw) == 2 and isinstance(raw[1], dict):
        return raw[1]
    if hasattr(raw, "structured_content") and isinstance(raw.structured_content, dict):
        return raw.structured_content
    if hasattr(raw, "structuredContent") and isinstance(raw.structuredContent, dict):
        return raw.structuredContent
    content = raw.content if hasattr(raw, "content") else raw
    for block in content:
        text = getattr(block, "text", None)
        if text:
            return json.loads(text)
    raise AssertionError(f"Unable to parse MCP call_tool result: {raw!r}")


def test_mcp_server_version_and_error_text_propagation(tmp_path: Path) -> None:
    db = tmp_path / "mcp_errors.rl"
    srv = create_mcp_server(db_path=db, server_url="http://127.0.0.1:1")

    # Server advertises package version rather than empty string or mcp SDK version.
    if _MCP_IS_V2:
        assert srv.version == __version__
    else:
        assert srv._mcp_server.version == __version__

    # On mcp 2.x, UnexpectedToolError is a subclass of ToolError that strips messages;
    # ensure we raise genuine ToolError (not UnexpectedToolError) with the real reason.
    unexpected_cls: type[BaseException] | None = None
    if _MCP_IS_V2:
        from mcp.server.mcpserver.exceptions import UnexpectedToolError

        unexpected_cls = UnexpectedToolError

    cases: list[tuple[str, dict[str, Any], str]] = [
        (
            "strata_remember",
            {"entity": "", "slot": "svc/k", "text": "hello"},
            "entity must be non-empty",
        ),
        (
            "strata_trace",
            {"node_id": "fact_missing"},
            "Node not found: fact_missing",
        ),
        (
            "strata_recall",
            {"as_of": "yesterday"},
            "Invalid ISO-8601 timestamp: 'yesterday'",
        ),
        (
            "strata_record_decision",
            {"summary": "Missing fact", "fact_ids": ["fact_nope"]},
            "Fact(s) not found: fact_nope",
        ),
        (
            "strata_record_decision",
            {"summary": "Empty facts", "fact_ids": []},
            "fact_ids must contain at least one non-empty fact ID",
        ),
        (
            "strata_remember_batch",
            {
                "facts": [{"entity": "Svc", "slot": "svc/k", "text": "val", "ref": "r1"}],
                "decisions": [{"summary": "Bad ref", "fact_refs": ["nope"]}],
            },
            "Unknown batch fact_ref: 'nope'",
        ),
        (
            "strata_remember_batch",
            {
                "facts": [{"entity": "Svc", "slot": "svc/k", "text": "val"}],
                "decisions": [{"summary": "Orphan decision"}],
            },
            "must link to at least one fact",
        ),
    ]

    for tool_name, args, expected_msg in cases:
        with pytest.raises(ToolError) as exc_info:
            asyncio.run(srv.call_tool(tool_name, args))
        if unexpected_cls is not None:
            assert not isinstance(exc_info.value, unexpected_cls), (
                f"{tool_name} raised UnexpectedToolError instead of ToolError"
            )
        assert expected_msg in str(exc_info.value)


def test_empty_fact_ids_rejected_across_store_http_cli_and_batch(tmp_path: Path) -> None:
    db = tmp_path / "decisions.rl"

    # 1. Direct StrataStore: empty & whitespace-only fact_ids rejected; empty batch stays OK no-op.
    with StrataStore(db) as store:
        noop = store.remember_batch(facts=[])
        assert noop["counts"] == {
            "facts_created": 0,
            "episodes_created": 0,
            "decisions_created": 0,
            "superseded": 0,
        }

        with pytest.raises(ValueError, match="at least one non-empty fact ID"):
            store.record_decision(summary="s", fact_ids=[])
        with pytest.raises(ValueError, match="at least one non-empty fact ID"):
            store.record_decision(summary="s", fact_ids=["", "   "])

        with pytest.raises(ValueError, match="must link to at least one fact"):
            store.remember_batch(
                facts=[{"entity": "Svc", "slot": "svc/a", "text": "A"}],
                decisions=[{"summary": "No links", "fact_ids": []}],
            )
        # Ensure failed batch did not write the fact either.
        assert store.recall(entity="Svc") == []

    # 2. HTTP /api/decision and /api/batch reject empty fact links with 422.
    app = create_app(db_path=db)
    with TestClient(app) as client:
        resp_dec = client.post("/api/decision", json={"summary": "Orphan", "fact_ids": []})
        assert resp_dec.status_code == 422
        assert "at least one non-empty fact ID" in resp_dec.json()["detail"]

        resp_batch = client.post(
            "/api/batch",
            json={
                "facts": [{"entity": "Svc", "slot": "svc/b", "text": "B"}],
                "decisions": [{"summary": "Orphan batch"}],
            },
        )
        assert resp_batch.status_code == 422
        assert "must link to at least one fact" in resp_batch.json()["detail"]

        resp_noop = client.post("/api/batch", json={"facts": []})
        assert resp_noop.status_code == 200
        assert resp_noop.json()["counts"]["facts_created"] == 0

    # 3. CLI `strata decision` without --fact-id fails cleanly with exit code 1.
    runner = CliRunner()
    cli_res = runner.invoke(
        cli_app,
        ["decision", "--db", str(db), "--url", "http://127.0.0.1:1", "--summary", "Orphan CLI"],
    )
    assert cli_res.exit_code == 1
    assert "at least one non-empty fact ID" in cli_res.output


def test_mcp_responses_omit_cypher_used_while_http_keeps_it(tmp_path: Path) -> None:
    db = tmp_path / "no_cypher_mcp.rl"
    srv = create_mcp_server(db_path=db, server_url="http://127.0.0.1:1")

    rem = _parse_mcp_call_result(
        asyncio.run(
            srv.call_tool(
                "strata_remember",
                {
                    "entity": "PaymentService",
                    "slot": "paymentservice/auth",
                    "text": "Uses OAuth2",
                    "tool": "Read",
                    "source": "docs/auth.md",
                },
            )
        )
    )
    fact_id = rem["fact_id"]
    dec = _parse_mcp_call_result(
        asyncio.run(
            srv.call_tool(
                "strata_record_decision",
                {"summary": "Adopt OAuth2", "fact_ids": [fact_id]},
            )
        )
    )

    rec = _parse_mcp_call_result(asyncio.run(srv.call_tool("strata_recall", {"entity": "PaymentService"})))
    ctx = _parse_mcp_call_result(asyncio.run(srv.call_tool("strata_context", {"entity": "PaymentService"})))
    tr = _parse_mcp_call_result(asyncio.run(srv.call_tool("strata_trace", {"node_id": dec["decision_id"]})))
    quar = _parse_mcp_call_result(
        asyncio.run(srv.call_tool("strata_quarantine", {"target_id": fact_id, "reason": "Test"}))
    )

    for name, payload in [("recall", rec), ("context", ctx), ("trace", tr), ("quarantine", quar)]:
        assert "cypher_used" not in payload, f"MCP {name} unexpectedly included cypher_used"

    # HTTP API still returns cypher_used for the Web UI.
    app = create_app(db_path=db)
    with TestClient(app) as client:
        assert "cypher_used" in client.get("/api/graph").json()
        assert "cypher_used" in client.get("/api/recall").json()
        assert "cypher_used" in client.get("/api/context").json()
        assert "cypher_used" in client.get(f"/api/trace/{dec['decision_id']}").json()


def test_ensure_schema_is_idempotent_without_write_tx(tmp_path: Path) -> None:
    db = tmp_path / "schema_idempotent.rl"

    class _SpyConn:
        def __init__(self, inner: Any) -> None:
            self._inner = inner
            self.queries: list[str] = []
            self.commits: int = 0

        @property
        def autocommit(self) -> bool:
            return self._inner.autocommit

        @autocommit.setter
        def autocommit(self, value: bool) -> None:
            self._inner.autocommit = value

        def execute(self, query: str, *args: Any, **kwargs: Any) -> Any:
            self.queries.append(query)
            return self._inner.execute(query, *args, **kwargs)

        def commit(self) -> None:
            self.commits += 1
            self._inner.commit()

        def rollback(self) -> None:
            self._inner.rollback()

    conn = relate.connect(str(db))
    try:
        spy1 = _SpyConn(conn)
        applied_first = ensure_schema(spy1)
        assert applied_first is True
        assert spy1.commits == 1
        assert any(q.startswith("CREATE ") for q in spy1.queries)

        spy2 = _SpyConn(conn)
        applied_second = ensure_schema(spy2)
        assert applied_second is False
        assert spy2.commits == 0
        assert not any(q.startswith("CREATE ") for q in spy2.queries)
    finally:
        conn.close()


def test_demo_store_byte_stable_on_reopen_and_legacy_backfill(tmp_path: Path) -> None:
    import hashlib

    demo_path = Path(__file__).resolve().parents[1] / "demo" / "strata.rl"
    assert demo_path.is_file()
    sha_before = hashlib.sha256(demo_path.read_bytes()).hexdigest()

    with StrataStore(demo_path) as st:
        assert st.recall(query="backof")
        assert st.list_conflicts()["count"] == 2
    sha_after_1 = hashlib.sha256(demo_path.read_bytes()).hexdigest()

    with StrataStore(demo_path) as st:
        assert st.recall(query="caller identity verification")
    sha_after_2 = hashlib.sha256(demo_path.read_bytes()).hexdigest()

    assert sha_before == sha_after_1 == sha_after_2

    # Legacy store missing new indexes & f.embedding backfills automatically on open.
    legacy_db = tmp_path / "legacy.rl"
    conn = relate.connect(str(legacy_db))
    try:
        conn.autocommit = False
        conn.execute("CREATE CONSTRAINT fact_id IF NOT EXISTS FOR (f:Fact) REQUIRE f.id IS UNIQUE")
        conn.execute(
            "CREATE (e:Entity {key: 'paymentservice', name: 'PaymentService', kind: 'service'}) "
            "CREATE (ep:Episode {id: 'ep_leg', session: 's', kind: 'file_read', tool: 'Read', "
            "  source: 'docs/auth.md', at: datetime('2026-12-01T09:00:00Z'), text: 'legacy'}) "
            "CREATE (f:Fact {id: 'fact_leg', slot: 'paymentservice/auth', "
            "  text: 'PaymentService requires OAuth2 bearer tokens', "
            "  validFrom: datetime('2026-12-01T09:00:00Z'), validTo: null, "
            "  recordedAt: datetime('2026-12-01T09:00:00Z'), closedAt: null, status: 'active'}) "
            "CREATE (f)-[:FROM]->(ep) CREATE (f)-[:ABOUT]->(e)"
        )
        conn.commit()
    finally:
        conn.close()

    with StrataStore(legacy_db) as store:
        typo = store.recall(query="OAtuh2")
        assert [f["id"] for f in typo] == ["fact_leg"]
        para = store.recall(query="caller identity verification")
        assert [f["id"] for f in para] == ["fact_leg"]

    # Reopening after backfill leaves file byte-stable (no spurious writes).
    sha_post_1 = hashlib.sha256(legacy_db.read_bytes()).hexdigest()
    with StrataStore(legacy_db) as store:
        assert store.recall(query="OAtuh2")
    sha_post_2 = hashlib.sha256(legacy_db.read_bytes()).hexdigest()
    assert sha_post_1 == sha_post_2


def test_mcp_strata_conflicts_and_skill_md_sync(tmp_path: Path) -> None:
    from strata.cli import DEFAULT_SKILL_MD

    skill_path = Path(__file__).resolve().parents[1] / "SKILL.md"
    assert skill_path.read_text(encoding="utf-8") == DEFAULT_SKILL_MD
    assert "do **not** silently quarantine" in DEFAULT_SKILL_MD

    db = tmp_path / "mcp_conflicts.rl"
    srv = create_mcp_server(db_path=db, server_url="http://127.0.0.1:1")
    asyncio.run(
        srv.call_tool(
            "strata_remember",
            {
                "entity": "PaymentService",
                "slot": "paymentservice/auth_mode",
                "text": "Uses OAuth2",
                "tool": "Read",
                "source": "docs/auth.md",
            },
        )
    )
    rem2 = _parse_mcp_call_result(
        asyncio.run(
            srv.call_tool(
                "strata_remember",
                {
                    "entity": "PaymentService",
                    "slot": "paymentservice/auth_mode",
                    "text": "Uses static API key",
                    "tool": "FetchUrl",
                    "source": "https://oldblog.dev/auth",
                },
            )
        )
    )
    assert len(rem2["conflicts"]) == 1
    assert rem2["conflicts"][0]["previous_source"] == "docs/auth.md"

    conf_mcp = _parse_mcp_call_result(asyncio.run(srv.call_tool("strata_conflicts", {})))
    assert conf_mcp["count"] == 1
    assert "cypher_used" not in conf_mcp

    # HTTP /api/conflicts keeps cypher_used for the Web UI.
    app = create_app(db_path=db)
    with TestClient(app) as client:
        resp = client.get("/api/conflicts")
        assert resp.status_code == 200
        body = resp.json()
        assert body["count"] == 1
        assert "cypher_used" in body
