"""MCP server and proxy-first client for Strata."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable

try:
    from typing_extensions import TypedDict
except ImportError:
    from typing import TypedDict
from urllib.parse import quote

import httpx

try:
    # mcp >= 2.0
    from mcp.server.mcpserver import MCPServer as FastMCP
    from mcp.server.mcpserver.exceptions import ToolError

    _MCP_IS_V2 = True
except ImportError:
    # mcp 1.x
    from mcp.server.fastmcp import FastMCP
    from mcp.server.fastmcp.exceptions import ToolError

    _MCP_IS_V2 = False

from strata import __version__
from strata.db_worker import StorageLockedError
from strata.store import StrataStore

DEFAULT_SERVER_URL = "http://127.0.0.1:8765"


class StrataProxyClient:
    """Proxy operations to a running `strata serve` instance, else open StrataStore directly.

    Relate enforces a single-writer OS process lock per `.rl` file. Probing the local
    HTTP server first avoids `storage locked` errors when the Web UI and a coding agent
    share the same `./strata.rl` database.
    """

    def __init__(
        self,
        db_path: str | Path | None = None,
        server_url: str | None = None,
        probe_timeout: float = 0.5,
        request_timeout: float = 15.0,
    ) -> None:
        env_db = os.environ.get("STRATA_DB")
        self.db_explicit = db_path is not None or bool(env_db)
        raw_db = db_path if db_path is not None else (env_db or "./strata.rl")
        self.db_path = Path(raw_db).expanduser().resolve()
        env_url = os.environ.get("STRATA_URL")
        self.url_explicit = bool(server_url or env_url)
        self.server_url = (server_url or env_url or DEFAULT_SERVER_URL).rstrip("/")
        self.probe_timeout = probe_timeout
        self.request_timeout = request_timeout

    def active_server_url(self) -> str | None:
        """Return server_url if a compatible `strata serve` process serves this same .rl store."""
        try:
            with httpx.Client(timeout=self.probe_timeout) as client:
                resp = client.get(f"{self.server_url}/api/health")
                if resp.status_code != 200:
                    return None
                data = resp.json()
                if self.url_explicit:
                    return self.server_url
                remote_db = data.get("db_path")
                if not remote_db:
                    return None
                remote_norm = os.path.normcase(str(Path(remote_db).expanduser().resolve()))
                local_norm = os.path.normcase(str(self.db_path))
                if remote_norm == local_norm:
                    return self.server_url
                return None
        except Exception:
            return None

    @staticmethod
    def _raise_for_api_error(resp: httpx.Response) -> None:
        if resp.status_code < 400:
            return
        detail = resp.text
        try:
            body = resp.json()
            if isinstance(body, dict) and "detail" in body:
                detail = str(body["detail"])
        except Exception:
            pass
        if resp.status_code == 404:
            raise LookupError(detail)
        if resp.status_code == 422:
            raise ValueError(detail)
        raise RuntimeError(f"Strata API error ({resp.status_code}): {detail}")

    def remember(
        self,
        entity: str,
        slot: str,
        text: str,
        tool: str = "agent",
        source: str = "session",
        kind: str = "tool_call",
        session: str = "default",
        valid_from: str | None = None,
        recorded_at: str | None = None,
        entity_kind: str = "component",
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            payload = {
                "entity": entity,
                "slot": slot,
                "text": text,
                "tool": tool,
                "source": source,
                "kind": kind,
                "session": session,
                "valid_from": valid_from,
                "recorded_at": recorded_at,
                "entity_kind": entity_kind,
            }
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.post(f"{url}/api/remember", json=payload)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.remember(
                entity=entity,
                slot=slot,
                text=text,
                tool=tool,
                source=source,
                kind=kind,
                session=session,
                valid_from=valid_from,
                recorded_at=recorded_at,
                entity_kind=entity_kind,
            )

    def remember_batch(
        self,
        facts: list[dict[str, Any]],
        decisions: list[dict[str, Any]] | None = None,
        *,
        session: str = "default",
        tool: str = "agent",
        source: str = "session",
        kind: str = "tool_call",
        recorded_at: str | None = None,
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            payload = {
                "facts": facts,
                "decisions": decisions or [],
                "session": session,
                "tool": tool,
                "source": source,
                "kind": kind,
                "recorded_at": recorded_at,
            }
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.post(f"{url}/api/batch", json=payload)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.remember_batch(
                facts=facts,
                decisions=decisions,
                session=session,
                tool=tool,
                source=source,
                kind=kind,
                recorded_at=recorded_at,
            )

    def recall(
        self,
        query: str = "",
        entity: str | None = None,
        as_of: str | None = None,
        limit: int = 20,
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            params: dict[str, Any] = {"q": query, "limit": limit}
            if entity is not None:
                params["entity"] = entity
            if as_of is not None:
                params["as_of"] = as_of
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.get(f"{url}/api/recall", params=params)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            facts, cypher_used, norm_as_of = store.recall_with_meta(
                query=query,
                entity=entity,
                as_of=as_of,
                limit=limit,
            )
            return {
                "facts": facts,
                "as_of": norm_as_of,
                "count": len(facts),
                "cypher_used": cypher_used,
            }

    def context(
        self,
        query: str = "",
        entity: str | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            params: dict[str, Any] = {"q": query, "limit": limit}
            if entity is not None:
                params["entity"] = entity
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.get(f"{url}/api/context", params=params)
                if resp.status_code == 404:
                    # Graceful fallback when proxying to an older Strata server without /api/context.
                    recall_resp = client.get(f"{url}/api/recall", params=params)
                    self._raise_for_api_error(recall_resp)
                    facts = recall_resp.json().get("facts", [])
                    lines = ["# Strata Project Memory", ""] if facts else []
                    for f in facts:
                        src = (f.get("from_episode") or {}).get("source")
                        suffix = f" ({src})" if src else ""
                        lines.append(f"- `{f.get('slot', '')}`: {f.get('text', '')}{suffix}")
                    return {
                        "query": query,
                        "entity": entity,
                        "counts": {"facts_active": len(facts), "facts_quarantined": 0, "decisions_ok": 0, "decisions_poisoned": 0},
                        "facts": facts,
                        "related_facts": [],
                        "decisions": [],
                        "needs_review": [],
                        "markdown": "\n".join(lines).strip(),
                        "cypher_used": recall_resp.json().get("cypher_used", ""),
                    }
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.context_briefing(query=query, entity=entity, limit=limit)

    def record_decision(
        self,
        summary: str,
        fact_ids: list[str],
        at: str | None = None,
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            payload = {"summary": summary, "fact_ids": fact_ids, "at": at}
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.post(f"{url}/api/decision", json=payload)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.record_decision(summary=summary, fact_ids=fact_ids, at=at)

    def conflicts(
        self,
        entity: str | None = None,
        limit: int = 20,
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            params: dict[str, Any] = {"limit": limit}
            if entity is not None:
                params["entity"] = entity
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.get(f"{url}/api/conflicts", params=params)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.list_conflicts(entity=entity, limit=limit)

    def trace(self, node_id: str) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.get(f"{url}/api/trace/{quote(node_id, safe='')}")
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.trace(node_id)

    def quarantine(
        self,
        target_id: str,
        reason: str,
        by: str = "human",
    ) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            payload = {"target_id": target_id, "reason": reason, "by": by}
            with httpx.Client(timeout=self.request_timeout) as client:
                resp = client.post(f"{url}/api/quarantine", json=payload)
                self._raise_for_api_error(resp)
                return resp.json()

        with StrataStore(self.db_path) as store:
            return store.quarantine(target_id=target_id, reason=reason, by=by)

    def status(self) -> dict[str, Any]:
        url = self.active_server_url()
        if url is not None:
            with httpx.Client(timeout=self.request_timeout) as client:
                health_resp = client.get(f"{url}/api/health")
                self._raise_for_api_error(health_resp)
                health = health_resp.json()
                graph_resp = client.get(f"{url}/api/graph")
                self._raise_for_api_error(graph_resp)
                graph = graph_resp.json()
            return {
                "status": "ok",
                "db_path": health["db_path"],
                "mode": "server",
                "server_url": url,
                "version": health.get("version", __version__),
                "counts": graph["counts"],
                "last_recorded_at": graph.get("max_at"),
                "available_stores": health.get("available_stores", []),
            }

        if not self.db_path.exists():
            return {
                "status": "not_initialized",
                "db_path": str(self.db_path),
                "mode": "none",
                "server_url": None,
                "version": __version__,
                "counts": {
                    "entities": 0,
                    "episodes": 0,
                    "facts_active": 0,
                    "facts_superseded": 0,
                    "facts_quarantined": 0,
                    "decisions_ok": 0,
                    "decisions_poisoned": 0,
                    "reviews": 0,
                },
                "last_recorded_at": None,
                "available_stores": [],
            }

        with StrataStore(self.db_path) as store:
            graph = store.graph_as_of()
        return {
            "status": "ok",
            "db_path": str(self.db_path),
            "mode": "direct",
            "server_url": None,
            "version": __version__,
            "counts": graph["counts"],
            "last_recorded_at": graph.get("max_at"),
            "available_stores": [str(self.db_path)],
        }


class BatchFactItem(TypedDict, total=False):
    entity: str
    slot: str
    text: str
    ref: str
    tool: str
    source: str
    kind: str
    valid_from: str
    recorded_at: str
    entity_kind: str


class BatchDecisionItem(TypedDict, total=False):
    summary: str
    entity: str
    fact_ids: list[str]
    fact_refs: list[str]
    fact_slots: list[str]
    at: str


def _execute_mcp_tool(fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    """Run a Strata tool action, surfacing expected errors as ToolError and stripping Cypher bloat."""
    try:
        result = fn()
    except (ValueError, LookupError, StorageLockedError, RuntimeError, httpx.HTTPError) as exc:
        raise ToolError(str(exc)) from exc
    if isinstance(result, dict) and "cypher_used" in result:
        return {k: v for k, v in result.items() if k != "cypher_used"}
    return result


def create_mcp_server(
    db_path: str | Path | None = None,
    server_url: str | None = None,
) -> FastMCP:
    """Create and configure the Strata FastMCP/MCPServer with all 8 memory tools."""
    if _MCP_IS_V2:
        mcp_server = FastMCP("strata", version=__version__)
    else:
        mcp_server = FastMCP("strata")
        mcp_server._mcp_server.version = __version__
    client = StrataProxyClient(db_path=db_path, server_url=server_url)

    @mcp_server.tool()
    def strata_remember(
        entity: str,
        slot: str,
        text: str,
        tool: str = "agent",
        source: str = "session",
        valid_from: str | None = None,
    ) -> dict[str, Any]:
        """Record a project fact with provenance and supersede any prior active fact for the same entity and slot."""
        return _execute_mcp_tool(
            lambda: client.remember(
                entity=entity,
                slot=slot,
                text=text,
                tool=tool,
                source=source,
                valid_from=valid_from,
            )
        )

    @mcp_server.tool()
    def strata_remember_batch(
        facts: list[BatchFactItem],
        decisions: list[BatchDecisionItem] | None = None,
        session: str = "default",
        tool: str = "agent",
        source: str = "session",
        kind: str = "tool_call",
    ) -> dict[str, Any]:
        """Record multiple project facts ({entity, slot, text, ref?}) and linked decisions ({summary, fact_ids?/fact_refs?/fact_slots?}) in one atomic transaction."""
        return _execute_mcp_tool(
            lambda: client.remember_batch(
                facts=[dict(item) for item in facts],
                decisions=[dict(item) for item in decisions] if decisions is not None else None,
                session=session,
                tool=tool,
                source=source,
                kind=kind,
            )
        )

    @mcp_server.tool()
    def strata_context(
        query: str = "",
        entity: str | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        """Load a concise project memory briefing (active facts, decisions, and any warnings) before starting work."""
        return _execute_mcp_tool(lambda: client.context(query=query, entity=entity, limit=limit))

    @mcp_server.tool()
    def strata_recall(
        query: str = "",
        entity: str | None = None,
        as_of: str | None = None,
    ) -> dict[str, Any]:
        """Recall active (or historical as_of) facts with source provenance and version history."""
        return _execute_mcp_tool(lambda: client.recall(query=query, entity=entity, as_of=as_of))

    @mcp_server.tool()
    def strata_record_decision(
        summary: str,
        fact_ids: list[str],
    ) -> dict[str, Any]:
        """Record a concrete code or architecture decision linked to the facts it relied on."""
        return _execute_mcp_tool(
            lambda: client.record_decision(summary=summary, fact_ids=fact_ids)
        )

    @mcp_server.tool()
    def strata_conflicts(
        entity: str | None = None,
        limit: int = 20,
    ) -> dict[str, Any]:
        """List open conflicts where an active memory replaced a fact from a different source, showing both sources so you can ask the user which to trust."""
        return _execute_mcp_tool(lambda: client.conflicts(entity=entity, limit=limit))

    @mcp_server.tool()
    def strata_trace(node_id: str) -> dict[str, Any]:
        """Trace a Decision, Fact, or Episode to its root Episode, supersedes chain, and hop-by-hop blast radius."""
        return _execute_mcp_tool(lambda: client.trace(node_id))

    @mcp_server.tool()
    def strata_quarantine(target_id: str, reason: str) -> dict[str, Any]:
        """Quarantine a bad Episode (or a Fact's entire source Episode), flag dependent Decisions for review, and restore prior valid Facts. Only call after user confirmation on source conflicts unless the user opted into auto-blocking."""
        return _execute_mcp_tool(
            lambda: client.quarantine(target_id=target_id, reason=reason, by="agent")
        )

    return mcp_server


def run_mcp_server(
    db_path: str | Path | None = None,
    server_url: str | None = None,
) -> None:
    """Run the Strata MCP server over stdio."""
    server = create_mcp_server(db_path=db_path, server_url=server_url)
    server.run(transport="stdio")


if __name__ == "__main__":
    run_mcp_server()
