"""Zero-flag Typer CLI for Strata."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import threading
from typing import Any
import webbrowser

import typer
import uvicorn

from strata.api import create_app
from strata.db_worker import StorageLockedError
from strata.mcp_server import StrataProxyClient, run_mcp_server
from strata.store import StrataStore

app = typer.Typer(
    name="strata",
    help="Local-first bitemporal memory graph and time-travel debugger for coding agents.",
    no_args_is_help=False,
)

SENTINEL_BEGIN = "<!-- strata:begin -->"
SENTINEL_END = "<!-- strata:end -->"

AGENT_DIRECTIVE = f"""{SENTINEL_BEGIN}
## Strata Memory Protocol

This repository uses Strata (`./strata.rl`) for bitemporal project memory.
Read `SKILL.md` for full instructions:
- Call `strata_recall` before changing architecture, configs, auth, or API integrations.
- Call `strata_remember` after confirming conventions, root causes, or architectural facts (include `tool` and `source`).
- Call `strata_record_decision` when making concrete code/config changes based on recalled facts.
- Call `strata_trace` and `strata_quarantine` when a remembered fact turns out to be wrong.
{SENTINEL_END}
"""

DEFAULT_SKILL_MD = """---
name: strata-memory
description: Bitemporal memory graph and provenance debugger for coding agents (Claude Code, Cursor, Windsurf, Gemini CLI, Codex, Antigravity).
---

# Strata Memory Protocol

Use Strata to store, recall, trace, and quarantine project facts in the local `./strata.rl` graph.

## When to call each tool

1. **Before changing architecture, configs, auth, or API integrations**, call `strata_recall(query=..., entity=...)` to inspect active facts and their provenance.
2. **After discovering a project convention, fixing a bug, or confirming a system behavior**, call `strata_remember(entity, slot, text, tool, source)` with:
   - `entity`: canonical component/service name (e.g., `"PaymentService"`).
   - `slot`: stable key holding one active fact at a time (e.g., `"paymentservice/auth_mode"`).
   - `text`: clear, self-contained fact statement.
   - `tool`: the tool that produced the evidence (e.g., `"Read"`, `"FetchUrl"`, `"Execute"`).
   - `source`: exact file path, URL, or command that backs the fact (e.g., `"docs/auth.md"`).
3. **When making a concrete code or config change based on recalled facts**, call `strata_record_decision(summary, fact_ids)` with the IDs of the facts you relied on.
4. **When a remembered fact turns out to be stale, wrong, or misleading**, call `strata_trace(node_id)` to see the root `Episode` and every `Decision` affected, then call `strata_quarantine(target_id, reason)` to reject the bad episode, flag poisoned decisions, and restore the prior valid fact.

## CLI equivalents

If MCP tools are unavailable, use the JSON CLI directly:

- `strata recall --entity PaymentService`
- `strata remember --entity PaymentService --slot paymentservice/auth_mode --text "..." --tool Read --source docs/auth.md`
- `strata trace <fact_or_decision_id>`
- `strata quarantine <fact_or_episode_id> --reason "..."`
"""

MCP_SERVER_ENTRY = {"command": "strata", "args": ["mcp"]}


def _emit(payload: Any, as_json: bool = True) -> None:
    if as_json:
        typer.echo(json.dumps(payload, indent=2))
    else:
        typer.echo(str(payload))


def _resolve_db(db: str | None) -> Path:
    raw = db if db is not None else os.environ.get("STRATA_DB", "./strata.rl")
    return Path(raw).expanduser().resolve()


def _merge_mcp_json(path: Path) -> str:
    """Safely merge the `strata` MCP server entry into a JSON config file."""
    existed = path.exists()
    data: dict[str, Any] = {}
    if existed:
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except json.JSONDecodeError:
            # Preserve corrupt/non-JSON file rather than overwriting it blindly.
            return "skipped (invalid JSON)"

    servers = data.get("mcpServers")
    if not isinstance(servers, dict):
        servers = {}
        data["mcpServers"] = servers

    if servers.get("strata") == MCP_SERVER_ENTRY:
        return "unchanged"

    servers["strata"] = dict(MCP_SERVER_ENTRY)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return "updated" if existed else "created"


def _upsert_sentinel_block(path: Path, header: str = "") -> str:
    """Idempotently append or replace the Strata sentinel block in a markdown/rules file."""
    existed = path.exists()
    if existed:
        content = path.read_text(encoding="utf-8")
        if SENTINEL_BEGIN in content and SENTINEL_END in content:
            start = content.index(SENTINEL_BEGIN)
            end = content.index(SENTINEL_END) + len(SENTINEL_END)
            updated = content[:start] + AGENT_DIRECTIVE.rstrip("\n") + content[end:]
            if updated == content:
                return "unchanged"
            path.write_text(updated, encoding="utf-8")
            return "updated"
        sep = "\n\n" if content and not content.endswith("\n\n") else ""
        if content and not content.endswith("\n"):
            sep = "\n\n"
        elif content.endswith("\n") and not content.endswith("\n\n"):
            sep = "\n"
        path.write_text(content + sep + AGENT_DIRECTIVE, encoding="utf-8")
        return "updated"

    path.parent.mkdir(parents=True, exist_ok=True)
    prefix = f"{header}\n\n" if header else ""
    path.write_text(prefix + AGENT_DIRECTIVE, encoding="utf-8")
    return "created"


def _has_non_strata_mcp_servers(path: Path) -> bool:
    """Return True if an MCP JSON config exists and defines any server other than `strata`."""
    if not path.is_file():
        return False
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    if not isinstance(loaded, dict):
        return False
    servers = loaded.get("mcpServers")
    if not isinstance(servers, dict):
        return False
    return any(name != "strata" for name in servers)


def _detect_agents(project_dir: Path, home_dir: Path | None = None) -> list[str]:
    """Auto-detect coding agents via project files, home markers, and PATH binaries."""
    home = home_dir if home_dir is not None else Path.home()
    detected: list[str] = []

    checks = [
        (
            "Claude Code",
            [
                project_dir / "CLAUDE.md",
                project_dir / ".claude",
                home / ".claude",
            ],
            "claude",
            _has_non_strata_mcp_servers(project_dir / ".mcp.json"),
        ),
        (
            "Cursor",
            [
                project_dir / ".cursorrules",
                project_dir / ".cursor" / "rules",
                home / ".cursor",
            ],
            "cursor",
            _has_non_strata_mcp_servers(project_dir / ".cursor" / "mcp.json"),
        ),
        (
            "Windsurf",
            [
                project_dir / ".windsurfrules",
                project_dir / ".windsurf",
                home / ".codeium" / "windsurf",
            ],
            "windsurf",
            False,
        ),
        (
            "Gemini CLI",
            [
                project_dir / ".gemini",
                project_dir / "GEMINI.md",
                home / ".gemini",
            ],
            "gemini",
            False,
        ),
        (
            "Codex",
            [
                project_dir / "AGENTS.md",
                project_dir / ".codex",
                home / ".codex",
            ],
            "codex",
            False,
        ),
        (
            "Antigravity",
            [
                project_dir / ".antigravity",
                home / ".antigravity",
            ],
            "antigravity",
            False,
        ),
    ]

    for name, marker_paths, binary, extra_match in checks:
        if extra_match or any(p.exists() for p in marker_paths) or shutil.which(binary) is not None:
            detected.append(name)

    return detected


def _run_server(
    db: str | None,
    host: str,
    port: int,
    open_browser: bool,
) -> None:
    db_path = _resolve_db(db)
    # Probe open/lock early so StorageLockedError exits cleanly with code 5.
    try:
        probe_store = StrataStore(db_path)
        probe_store.close()
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc

    url = f"http://{host}:{port}"
    typer.echo(f"Strata serving {db_path} at {url}")

    should_open = open_browser and not os.environ.get("CI") and not os.environ.get("NO_BROWSER")
    if should_open:
        def _open() -> None:
            try:
                webbrowser.open(url)
            except Exception:
                pass

        timer = threading.Timer(0.8, _open)
        timer.daemon = True
        timer.start()

    fastapi_app = create_app(db_path=db_path)
    uvicorn.run(fastapi_app, host=host, port=port)


@app.callback(invoke_without_command=True)
def main(
    ctx: typer.Context,
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file (default: ./strata.rl)."),
    host: str = typer.Option("127.0.0.1", "--host", help="Host interface to bind."),
    port: int = typer.Option(8765, "--port", help="Port to bind."),
    no_open: bool = typer.Option(False, "--no-open", help="Do not open the browser automatically."),
) -> None:
    """Start the Strata web UI + REST API when invoked without a subcommand."""
    if ctx.invoked_subcommand is None:
        _run_server(db=db, host=host, port=port, open_browser=not no_open)


@app.command("serve")
def serve_cmd(
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file (default: ./strata.rl)."),
    host: str = typer.Option("127.0.0.1", "--host", help="Host interface to bind."),
    port: int = typer.Option(8765, "--port", help="Port to bind."),
    no_open: bool = typer.Option(False, "--no-open", help="Do not open the browser automatically."),
) -> None:
    """Start the Strata FastAPI server and Web UI."""
    _run_server(db=db, host=host, port=port, open_browser=not no_open)


@app.command("install")
def install_cmd(
    project_dir: Path = typer.Option(
        Path("."),
        "--project-dir",
        help="Project directory to initialize (default: current directory).",
    ),
    db: str | None = typer.Option(
        None,
        "--db",
        help="Path to the .rl database file (default: <project-dir>/strata.rl).",
    ),
) -> None:
    """Initialize ./strata.rl, write SKILL.md, and configure detected coding agents."""
    proj = project_dir.expanduser().resolve()
    proj.mkdir(parents=True, exist_ok=True)
    db_path = Path(db).expanduser().resolve() if db is not None else (proj / "strata.rl")

    try:
        with StrataStore(db_path):
            pass
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc

    actions: list[tuple[str, str]] = []

    skill_path = proj / "SKILL.md"
    if not skill_path.exists():
        skill_path.write_text(DEFAULT_SKILL_MD, encoding="utf-8")
        actions.append(("SKILL.md", "created"))
    else:
        actions.append(("SKILL.md", "unchanged"))

    detected = _detect_agents(proj)

    # Always write project-level .mcp.json and .cursor/mcp.json (safe merge).
    actions.append((".mcp.json", _merge_mcp_json(proj / ".mcp.json")))
    actions.append((".cursor/mcp.json", _merge_mcp_json(proj / ".cursor" / "mcp.json")))

    # Claude Code
    claude_md = proj / "CLAUDE.md"
    if claude_md.exists() or "Claude Code" in detected:
        actions.append(("CLAUDE.md", _upsert_sentinel_block(claude_md)))

    # Cursor rules
    cursorrules = proj / ".cursorrules"
    if cursorrules.exists():
        actions.append((".cursorrules", _upsert_sentinel_block(cursorrules)))
    elif "Cursor" in detected:
        cursor_rule_file = proj / ".cursor" / "rules" / "strata.mdc"
        header = "---\ndescription: Strata bitemporal memory protocol\nalwaysApply: true\n---"
        actions.append((".cursor/rules/strata.mdc", _upsert_sentinel_block(cursor_rule_file, header=header)))

    # Windsurf
    windsurfrules = proj / ".windsurfrules"
    if windsurfrules.exists() or "Windsurf" in detected:
        actions.append((".windsurfrules", _upsert_sentinel_block(windsurfrules)))

    # Gemini CLI
    gemini_md = proj / "GEMINI.md"
    gemini_settings = proj / ".gemini" / "settings.json"
    if gemini_settings.exists() or "Gemini CLI" in detected:
        actions.append((".gemini/settings.json", _merge_mcp_json(gemini_settings)))
    if gemini_md.exists() or "Gemini CLI" in detected:
        actions.append(("GEMINI.md", _upsert_sentinel_block(gemini_md)))

    # Codex
    agents_md = proj / "AGENTS.md"
    if agents_md.exists() or "Codex" in detected:
        actions.append(("AGENTS.md", _upsert_sentinel_block(agents_md)))

    typer.echo(f"Initialized Strata database: {db_path}")
    if detected:
        typer.echo(f"Detected coding agents: {', '.join(detected)}")
    else:
        typer.echo("Detected coding agents: none locally (configured project .mcp.json and .cursor/mcp.json)")

    typer.echo("Project files:")
    for rel, status in actions:
        typer.echo(f"  - {rel}: {status}")

    if "Codex" in detected:
        typer.echo("Codex MCP registration: codex mcp add strata -- strata mcp")
    if "Windsurf" in detected:
        typer.echo('Windsurf global MCP entry: {"mcpServers": {"strata": {"command": "strata", "args": ["mcp"]}}}')
    if "Antigravity" in detected:
        typer.echo("Antigravity: uses ./.mcp.json and ./SKILL.md automatically.")

    typer.echo("Next step: run `strata` to launch the Strata web UI and API.")


@app.command("mcp")
def mcp_cmd(
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file (default: ./strata.rl)."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL to proxy to."),
) -> None:
    """Start the Strata MCP server over stdio (proxies to running `strata serve` if available)."""
    run_mcp_server(db_path=db, server_url=url)


def _client(db: str | None, url: str | None) -> StrataProxyClient:
    return StrataProxyClient(db_path=db, server_url=url)


@app.command("remember")
def remember_cmd(
    entity: str = typer.Option(..., "--entity", help="Entity name (e.g. PaymentService)."),
    slot: str = typer.Option(..., "--slot", help="Canonical slot key (e.g. paymentservice/auth_mode)."),
    text: str = typer.Option(..., "--text", help="Fact statement."),
    tool: str = typer.Option("cli", "--tool", help="Tool that produced the evidence."),
    source: str = typer.Option("cli", "--source", help="File path, URL, or source reference."),
    kind: str = typer.Option("tool_call", "--kind", help="Episode kind (tool_call|file_read|web_fetch|message)."),
    session: str = typer.Option("default", "--session", help="Session identifier."),
    valid_from: str | None = typer.Option(None, "--valid-from", help="ISO-8601 UTC valid-from timestamp."),
    recorded_at: str | None = typer.Option(None, "--recorded-at", help="ISO-8601 UTC recorded-at timestamp."),
    entity_kind: str = typer.Option("component", "--entity-kind", help="Entity kind (service|module|component)."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON."),
) -> None:
    """Record a fact with provenance in Strata."""
    try:
        result = _client(db, url).remember(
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
        _emit(result, as_json=as_json)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("recall")
def recall_cmd(
    query: str = typer.Option("", "--query", "-q", help="Substring search query."),
    entity: str | None = typer.Option(None, "--entity", help="Filter by entity key or name."),
    as_of: str | None = typer.Option(None, "--as-of", help="Historical ISO-8601 UTC timestamp."),
    limit: int = typer.Option(20, "--limit", help="Maximum number of facts to return."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON."),
) -> None:
    """Recall active (or historical) facts from Strata."""
    try:
        result = _client(db, url).recall(query=query, entity=entity, as_of=as_of, limit=limit)
        _emit(result, as_json=as_json)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("decision")
def decision_cmd(
    summary: str = typer.Option(..., "--summary", help="Summary of the decision."),
    fact_id: list[str] = typer.Option([], "--fact-id", help="Fact ID this decision is based on (repeatable)."),
    at: str | None = typer.Option(None, "--at", help="ISO-8601 UTC timestamp."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON."),
) -> None:
    """Record a decision linked to one or more remembered facts."""
    try:
        result = _client(db, url).record_decision(summary=summary, fact_ids=list(fact_id), at=at)
        _emit(result, as_json=as_json)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("trace")
def trace_cmd(
    node_id: str = typer.Argument(..., help="Decision, Fact, or Episode ID to trace."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON."),
) -> None:
    """Trace a Decision, Fact, or Episode to its root cause and blast radius."""
    try:
        result = _client(db, url).trace(node_id)
        _emit(result, as_json=as_json)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("quarantine")
def quarantine_cmd(
    target_id: str = typer.Argument(..., help="Episode or Fact ID to quarantine."),
    reason: str = typer.Option(..., "--reason", help="Reason for quarantining this source."),
    by: str = typer.Option("human", "--by", help="Reviewer name."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON."),
) -> None:
    """Quarantine an Episode or Fact, poison dependent Decisions, and restore prior Facts."""
    try:
        result = _client(db, url).quarantine(target_id=target_id, reason=reason, by=by)
        _emit(result, as_json=as_json)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc
