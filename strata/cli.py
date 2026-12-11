"""Zero-flag Typer CLI for Strata with minimal Rich terminal output."""

from __future__ import annotations

import errno
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import threading
from typing import Any
import webbrowser

from rich import box
from rich.console import Console
from rich.markup import escape
from rich.table import Table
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
## Strata Project Memory

This repository uses Strata (`./strata.rl`) for persistent local project memory.
Read `SKILL.md` for full instructions:
- At the start of a task (or before changing architecture, configs, auth, or APIs), call `strata_context` or `strata_recall` to check what is already known.
- Prefer `strata_remember_batch` (or `strata batch`) to save multiple facts and linked decisions in one fast transaction; use `strata_remember` for single facts (always include `tool` and `source`).
- Call `strata_record_decision` after concrete code or config changes based on saved facts.
- If a saved fact turns out to be stale or wrong, call `strata_trace` and `strata_quarantine` to block the bad source and restore the previous valid memory.
- Summarize saved or recalled memories in plain English grouped by area (do not dump raw IDs unless asked).
{SENTINEL_END}
"""

DEFAULT_SKILL_MD = """---
name: strata-memory
description: Bitemporal memory graph and provenance debugger for coding agents (Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, Antigravity).
---

# Strata Memory Protocol

Store, recall, trace, and quarantine project facts in `./strata.rl` for Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, and Antigravity.

## Workflow

1. **Load context before editing.** At the start of a task or before changing architecture, configs, auth, or APIs, call `strata_context(query=..., entity=...)` (for a compact project briefing) or `strata_recall(query=..., entity=...)` (optional `as_of` ISO-8601 UTC timestamp) to check active memories and where they came from.
2. **Batch multiple memories in one call.** When recording two or more facts or facts with linked decisions, prefer `strata_remember_batch(facts, decisions=...)` (or `strata batch`). It writes everything in a single fast transaction, deduplicates shared sources, and lets decisions link via `fact_refs` or `fact_slots`.
3. **Remember single facts with provenance.** For one-off facts, call `strata_remember(entity, slot, text, tool, source)` (optional `valid_from`):
   - `entity`: component or service name (for example, `"PaymentService"`).
   - `slot`: stable key holding one current memory at a time (for example, `"paymentservice/auth_mode"`). Writing to an existing slot supersedes the prior version without deleting it.
   - `text`: concrete, self-contained statement of the fact.
   - `tool`: tool that produced the evidence (for example, `"Read"`, `"FetchUrl"`, `"Execute"`).
   - `source`: exact file path, URL, or command backing the claim (for example, `"docs/auth.md"`).
4. **Link code decisions to memories.** When making a code or config change based on recalled memories, call `strata_record_decision(summary, fact_ids)` (or pass `decisions` inside `strata_remember_batch`).
5. **Surface source conflicts and ask the user.** Whenever `strata_remember`, `strata_remember_batch`, or `strata_conflicts()` returns a conflict (a slot superseded by a different source or tool), do **not** silently quarantine either source. Show the user both sources and claims in plain English and ask which one to trust (for example: `"docs/auth.md says OAuth2; oldblog.dev (2023) says API key. Block oldblog.dev?"`). Only call `strata_quarantine(target_id, reason)` after the user confirms (or if the user has already instructed you to auto-block bad sources).
6. **Trace and quarantine bad memories.** When a stored fact is confirmed stale or wrong, call `strata_trace(node_id)` to inspect its root source, version chain, and hop-by-hop blast radius, then call `strata_quarantine(target_id, reason)` to reject that source, flag affected decisions, and restore the prior valid version.
7. **Report back in plain English.** When summarizing saved or recalled memories for the user, group points by component in plain English. Do not dump raw internal IDs (`fact_xxxx`, `ep_xxxx`, `dec_xxxx`) unless the user specifically asks for them.

## CLI fallback

When MCP tools are not wired up, run the CLI directly (auto-outputs JSON when piped, or pass `--json` / `--pretty`):

```bash
strata status
strata context
strata recall --entity PaymentService
strata conflicts
strata batch --file memories.json
strata remember --entity PaymentService --slot paymentservice/auth_mode --text "..." --tool Read --source docs/auth.md
strata decision --summary "..." --fact-id <fact_id>
strata trace <fact_or_decision_id>
strata quarantine <fact_or_episode_id> --reason "..."
```
"""

MCP_SERVER_ENTRY = {"command": "strata", "args": ["mcp"]}
DROID_MCP_SERVER_ENTRY = {"type": "stdio", "command": "strata", "args": ["mcp"]}
GITIGNORE_ENTRIES = ("strata.rl", "strata.rl-*")


def _console() -> Console:
    return Console(highlight=False)


def _should_render_pretty(as_json: bool | None, pretty: bool) -> bool:
    if pretty:
        return True
    if as_json is True:
        return False
    if as_json is False:
        return True
    return bool(sys.stdout.isatty())


def _emit_json(payload: Any) -> None:
    typer.echo(json.dumps(payload, indent=2))


def _resolve_db(db: str | None) -> Path:
    raw = db if db is not None else os.environ.get("STRATA_DB", "./strata.rl")
    return Path(raw).expanduser().resolve()


def _merge_mcp_json(path: Path, entry: dict[str, Any] | None = None) -> str:
    """Safely merge the `strata` MCP server entry into a JSON config file."""
    target_entry = entry if entry is not None else MCP_SERVER_ENTRY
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

    if servers.get("strata") == target_entry:
        return "unchanged"

    copied = dict(target_entry)
    if isinstance(copied.get("args"), list):
        copied["args"] = list(copied["args"])
    servers["strata"] = copied
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return "updated" if existed else "created"


def _ensure_gitignore(path: Path) -> str:
    """Idempotently ensure strata.rl and strata.rl-* are listed in .gitignore."""
    existed = path.exists()
    if existed:
        content = path.read_text(encoding="utf-8")
        existing_lines = {line.strip() for line in content.splitlines()}
        missing = [
            entry
            for entry in GITIGNORE_ENTRIES
            if entry not in existing_lines and f"/{entry}" not in existing_lines
        ]
        if not missing:
            return "unchanged"
        sep = "" if (not content or content.endswith("\n")) else "\n"
        path.write_text(content + sep + "\n".join(missing) + "\n", encoding="utf-8")
        return "updated"

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(GITIGNORE_ENTRIES) + "\n", encoding="utf-8")
    return "created"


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


def _has_non_strata_content(path: Path) -> bool:
    """Return True if a markdown/rules file exists with content outside the Strata sentinel block."""
    if not path.is_file():
        return False
    try:
        content = path.read_text(encoding="utf-8")
    except OSError:
        return False
    if SENTINEL_BEGIN in content and SENTINEL_END in content:
        start = content.index(SENTINEL_BEGIN)
        end = content.index(SENTINEL_END) + len(SENTINEL_END)
        return bool((content[:start] + content[end:]).strip())
    return True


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
            "Codex",
            [
                project_dir / ".codex",
                home / ".codex",
            ],
            "codex",
            _has_non_strata_content(project_dir / "AGENTS.md"),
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
            "Factory Droid",
            [
                project_dir / ".factory",
                home / ".factory",
            ],
            "droid",
            _has_non_strata_mcp_servers(project_dir / ".factory" / "mcp.json"),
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
            "Antigravity",
            [
                project_dir / ".antigravity",
                home / ".antigravity",
                home / ".gemini" / "antigravity",
            ],
            "antigravity",
            False,
        ),
    ]

    for name, marker_paths, binary, extra_match in checks:
        if extra_match or any(p.exists() for p in marker_paths) or shutil.which(binary) is not None:
            detected.append(name)

    return detected


def _merge_claude_hooks(path: Path) -> str:
    """Safely merge idempotent SessionStart and PreCompact Strata context hooks into .claude/settings.json."""
    hook_cmd = "strata context --hook"
    existed = path.exists()
    data: dict[str, Any] = {}
    if existed:
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, json.JSONDecodeError):
            data = {}

    hooks = data.get("hooks")
    if not isinstance(hooks, dict):
        hooks = {}

    changed = False
    for event_name in ("SessionStart", "PreCompact"):
        entries = hooks.get(event_name)
        if not isinstance(entries, list):
            entries = []
        already = False
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            inner = entry.get("hooks")
            if isinstance(inner, list) and any(
                isinstance(h, dict) and h.get("command") == hook_cmd for h in inner
            ):
                already = True
                break
        if not already:
            entries.append(
                {
                    "matcher": "",
                    "hooks": [{"type": "command", "command": hook_cmd}],
                }
            )
            hooks[event_name] = entries
            changed = True

    if not changed:
        return "unchanged"

    data["hooks"] = hooks
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return "updated" if existed else "created"


def _merge_global_mcp_configs(home_dir: Path | None = None) -> list[tuple[str, str]]:
    """Merge Strata MCP entry into detected user-global configs only when parent dirs exist."""
    home = home_dir if home_dir is not None else Path.home()
    results: list[tuple[str, str]] = []

    antigravity_dir = home / ".gemini" / "antigravity"
    if antigravity_dir.is_dir():
        target = antigravity_dir / "mcp_config.json"
        results.append(("~/.gemini/antigravity/mcp_config.json", _merge_mcp_json(target)))

    claude_dir = home / ".claude"
    claude_json = home / ".claude.json"
    if claude_dir.is_dir() or claude_json.is_file():
        results.append(("~/.claude.json", _merge_mcp_json(claude_json)))

    cursor_dir = home / ".cursor"
    if cursor_dir.is_dir():
        target = cursor_dir / "mcp.json"
        results.append(("~/.cursor/mcp.json", _merge_mcp_json(target)))

    factory_dir = home / ".factory"
    if factory_dir.is_dir():
        target = factory_dir / "mcp.json"
        results.append(("~/.factory/mcp.json", _merge_mcp_json(target, entry=DROID_MCP_SERVER_ENTRY)))

    return results


def _render_status_pretty(data: dict[str, Any]) -> None:
    console = _console()
    if data.get("status") == "not_initialized" or data.get("mode") == "none":
        console.print(f"[yellow]![/yellow] [bold]Strata Store[/bold]  {data['db_path']} (not initialized)")
        console.print("  Run [bold]strata install[/bold] to create it in this folder.")
        return
    mode_label = (
        f"Running server ({data['server_url']})"
        if data.get("mode") == "server" and data.get("server_url")
        else "Local file"
    )
    console.print(f"[green]✓[/green] [bold]Strata Store[/bold]  {data['db_path']}")
    console.print(f"  [dim]Mode:[/dim] {mode_label}  [dim]Last update:[/dim] {data.get('last_recorded_at') or 'none'}")

    counts = data.get("counts") or {}
    table = Table(box=box.SIMPLE_HEAD, show_header=True, pad_edge=False)
    table.add_column("Metric", style="dim")
    table.add_column("Count", justify="right")

    rows = [
        ("Components", counts.get("entities", 0)),
        ("Sources", counts.get("episodes", 0)),
        ("Current Memories", counts.get("facts_active", 0)),
        ("Old Versions", counts.get("facts_superseded", 0)),
        ("Rejected", counts.get("facts_quarantined", 0)),
        ("Code Decisions", counts.get("decisions_ok", 0)),
        ("Affected Decisions", counts.get("decisions_poisoned", 0)),
        ("Quarantine Reviews", counts.get("reviews", 0)),
    ]
    for label, val in rows:
        table.add_row(label, str(val))
    console.print(table)


def _render_recall_pretty(data: dict[str, Any]) -> None:
    console = _console()
    facts = data.get("facts") or []
    as_of = data.get("as_of")
    header = f"[bold]Memories[/bold] ({len(facts)})"
    if as_of:
        header += f" [dim]as of {as_of}[/dim]"
    console.print(header)

    if not facts:
        console.print("  [dim]No matching memories found.[/dim]")
        return

    table = Table(box=box.SIMPLE_HEAD, show_header=True, pad_edge=False)
    table.add_column("Component", style="bold")
    table.add_column("Slot", style="dim")
    table.add_column("Memory")
    table.add_column("Source", style="dim")

    for f in facts:
        about = f.get("about") or []
        comp = ", ".join(a.get("name") or a.get("key") or "" for a in about) or "General"
        ep = f.get("from_episode") or {}
        src = ep.get("source") or ""
        table.add_row(comp, str(f.get("slot") or ""), str(f.get("text") or ""), str(src))
    console.print(table)


def _render_trace_pretty(data: dict[str, Any]) -> None:
    console = _console()
    kind_map = {"Decision": "Code Decision", "Fact": "Memory", "Episode": "Source"}
    target_label = kind_map.get(str(data.get("target_kind") or ""), str(data.get("target_kind") or ""))
    console.print(f"[bold]Trace[/bold]  {target_label} [dim]{data.get('target_id')}[/dim]")

    root_ep = data.get("root_episode")
    if root_ep:
        console.print(
            f"  [dim]Learned from:[/dim] {root_ep.get('source')} "
            f"[dim]({root_ep.get('tool')}, {root_ep.get('at')})[/dim]"
        )

    facts = data.get("facts") or []
    console.print(f"  [dim]Memories from this source ({len(facts)}):[/dim]")
    for f in facts:
        console.print(escape(f"    - [{f.get('status')}] {f.get('slot')}: {f.get('text')}"))

    decisions = data.get("decisions") or []
    console.print(f"  [dim]Affected code decisions ({len(decisions)}):[/dim]")
    if not decisions:
        console.print("    [dim]none[/dim]")
    for d in decisions:
        console.print(escape(f"    - [{d.get('status')}] {d.get('summary')}"))

    chain = data.get("supersedes_chain") or []
    if len(chain) > 1:
        console.print(f"  [dim]Version history ({len(chain)}):[/dim]")
        for f in chain:
            console.print(escape(f"    - [{f.get('status')}] {f.get('recorded_at')}  {f.get('text')}"))


def _render_conflicts_pretty(conflicts: list[dict[str, Any]]) -> None:
    console = _console()
    for c in conflicts:
        console.print(
            f"[yellow]! Conflict on[/yellow] [bold]{escape(str(c.get('slot')))}[/bold]\n"
            f"    {escape(str(c.get('previous_source')))} said: {escape(str(c.get('previous_text')))}\n"
            f"    {escape(str(c.get('new_source')))} says: {escape(str(c.get('new_text')))}\n"
            "    [dim]Ask the user which source to trust before blocking either one.[/dim]"
        )


def _render_batch_pretty(data: dict[str, Any]) -> None:
    console = _console()
    counts = data.get("counts") or {}
    console.print(
        f"[green]✓[/green] Saved [bold]{counts.get('facts_created', 0)}[/bold] memories, "
        f"[bold]{counts.get('decisions_created', 0)}[/bold] decisions "
        f"[dim]({counts.get('episodes_created', 0)} sources, "
        f"{counts.get('superseded', 0)} superseded, {data.get('elapsed_ms', 0)} ms)[/dim]"
    )
    _render_conflicts_pretty(data.get("conflicts") or [])


def _bind_server_socket(host: str, port: int) -> socket.socket:
    """Bind the listening TCP socket before starting uvicorn so bind errors fail cleanly."""
    try:
        addrinfos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, flags=socket.AI_PASSIVE)
    except OSError as exc:
        raise OSError(exc.errno, f"cannot resolve {host}:{port}: {exc}") from exc

    last_err: OSError | None = None
    for family, socktype, proto, _canonname, sockaddr in addrinfos:
        sock = socket.socket(family, socktype, proto)
        try:
            # On Windows, SO_REUSEADDR allows binding over an active listener;
            # skip it on win32 so port conflicts fail immediately with EADDRINUSE.
            if os.name != "nt":
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(sockaddr)
            return sock
        except OSError as exc:
            sock.close()
            last_err = exc
            if exc.errno == errno.EADDRINUSE:
                raise
    assert last_err is not None
    raise last_err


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

    try:
        sock = _bind_server_socket(host, port)
    except OSError as exc:
        if exc.errno == errno.EADDRINUSE:
            typer.echo(
                f"Error: port {port} is in use; pass --port <port> to choose another.",
                err=True,
            )
        else:
            typer.echo(f"Error: failed to bind {host}:{port}: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    actual_port = int(sock.getsockname()[1])
    display_host = f"[{host}]" if ":" in host and not host.startswith("[") else host
    url = f"http://{display_host}:{actual_port}"
    _console().print(f"[green]✓[/green] [bold]Strata[/bold] serving {db_path} at {url}")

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

    try:
        fastapi_app = create_app(db_path=db_path)
        config = uvicorn.Config(fastapi_app, host=host, port=actual_port)
        server = uvicorn.Server(config)
        server.run(sockets=[sock])
    finally:
        sock.close()


def _ensure_utf8_stdio() -> None:
    """Prevent Windows cp1252 pipe crashes on Unicode glyphs (✓, →) in CLI and hook output."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


@app.callback(invoke_without_command=True)
def main(
    ctx: typer.Context,
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file (default: ./strata.rl)."),
    host: str = typer.Option("127.0.0.1", "--host", help="Host interface to bind."),
    port: int = typer.Option(8765, "--port", help="Port to bind."),
    no_open: bool = typer.Option(False, "--no-open", help="Do not open the browser automatically."),
) -> None:
    """Start the Strata web UI + REST API when invoked without a subcommand."""
    _ensure_utf8_stdio()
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
    local_only: bool = typer.Option(
        False,
        "--local-only",
        help="Only configure project-local files and skip global $HOME agent configs.",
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
        existing_skill = skill_path.read_text(encoding="utf-8")
        if existing_skill == DEFAULT_SKILL_MD:
            actions.append(("SKILL.md", "unchanged"))
        elif existing_skill.startswith("---\nname: strata-memory\n"):
            skill_path.write_text(DEFAULT_SKILL_MD, encoding="utf-8")
            actions.append(("SKILL.md", "updated"))
        else:
            actions.append(("SKILL.md", "unchanged"))

    actions.append((".gitignore", _ensure_gitignore(proj / ".gitignore")))

    detected = _detect_agents(proj)

    # Always write project-level .mcp.json and .cursor/mcp.json (safe merge).
    actions.append((".mcp.json", _merge_mcp_json(proj / ".mcp.json")))
    actions.append((".cursor/mcp.json", _merge_mcp_json(proj / ".cursor" / "mcp.json")))

    # Claude Code (instructions + automatic SessionStart/PreCompact memory hooks)
    claude_md = proj / "CLAUDE.md"
    claude_settings = proj / ".claude" / "settings.json"
    if claude_md.exists() or "Claude Code" in detected:
        actions.append(("CLAUDE.md", _upsert_sentinel_block(claude_md)))
        actions.append((".claude/settings.json", _merge_claude_hooks(claude_settings)))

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

    # Factory Droid
    factory_mcp = proj / ".factory" / "mcp.json"
    if factory_mcp.exists() or "Factory Droid" in detected:
        actions.append(
            (".factory/mcp.json", _merge_mcp_json(factory_mcp, entry=DROID_MCP_SERVER_ENTRY))
        )

    # Codex / Factory Droid
    agents_md = proj / "AGENTS.md"
    if agents_md.exists() or "Codex" in detected or "Factory Droid" in detected:
        actions.append(("AGENTS.md", _upsert_sentinel_block(agents_md)))

    # Global MCP configs (only when parent directories already exist under $HOME).
    global_actions: list[tuple[str, str]] = []
    if not local_only:
        global_actions = _merge_global_mcp_configs()

    console = _console()
    console.print(f"[green]✓[/green] [bold]Store[/bold]   {db_path}")
    if detected:
        console.print(f"[green]✓[/green] Detected coding agents: {', '.join(detected)}")
    else:
        console.print("[green]✓[/green] Detected coding agents: none locally (configured .mcp.json, .cursor/mcp.json)")

    changed = [(p, st) for p, st in [*actions, *global_actions] if st in ("created", "updated")]
    if changed:
        summary = ", ".join(f"{p} ({st})" for p, st in changed)
        console.print(f"[green]✓[/green] [bold]Updated[/bold] {summary}")
    else:
        console.print("  [dim]All configs already up to date.[/dim]")

    if "Codex" in detected:
        console.print("  [dim]Codex MCP:[/dim] codex mcp add strata -- strata mcp")
    if "Windsurf" in detected:
        console.print('  [dim]Windsurf MCP:[/dim] {"mcpServers": {"strata": {"command": "strata", "args": ["mcp"]}}}')

    console.print("[dim]Next:[/dim] run [bold]strata[/bold] to open the memory explorer.")


@app.command("context")
def context_cmd(
    query: str = typer.Option("", "--query", "-q", help="Optional focus keywords for the briefing."),
    entity: str | None = typer.Option(None, "--entity", "-e", help="Filter briefing to one component."),
    limit: int = typer.Option(30, "--limit", "-n", help="Max memories to include."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool = typer.Option(False, "--json", help="Output structured JSON instead of Markdown."),
    hook: bool = typer.Option(
        False,
        "--hook",
        help="Hook mode for Claude Code SessionStart/PreCompact (silent when empty, never fails).",
    ),
) -> None:
    """Print a concise project memory briefing for coding agents and session hooks."""
    _ensure_utf8_stdio()
    try:
        client = _client(db, url)
        # In hook mode, never create an empty ./strata.rl file in an uninitialized directory.
        if hook and client.active_server_url() is None and not client.db_path.is_file():
            return
        result = client.context(query=query, entity=entity, limit=limit)
        if as_json:
            _emit_json(result)
            return
        md = result.get("markdown") or ""
        if md:
            typer.echo(md)
        elif not hook:
            typer.echo("No saved memories yet in this store.")
    except (StorageLockedError, ValueError, LookupError, RuntimeError) as exc:
        if hook:
            return
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("status")
def status_cmd(
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Show active store path, connection mode, and memory counts."""
    try:
        result = _client(db, url).status()
        if _should_render_pretty(as_json, pretty):
            _render_status_pretty(result)
        else:
            _emit_json(result)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("mcp")
def mcp_cmd(
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file (default: ./strata.rl)."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL to proxy to."),
) -> None:
    """Start the Strata MCP server over stdio (proxies to running `strata serve` if available)."""
    run_mcp_server(db_path=db, server_url=url)


def _client(db: str | None, url: str | None) -> StrataProxyClient:
    return StrataProxyClient(db_path=db, server_url=url)


@app.command("batch")
def batch_cmd(
    file: Path | None = typer.Option(
        None,
        "--file",
        "-f",
        help="Path to a JSON batch file (reads stdin when omitted).",
    ),
    session: str = typer.Option("default", "--session", help="Default session identifier."),
    tool: str = typer.Option("cli", "--tool", help="Default tool name."),
    source: str = typer.Option("cli", "--source", help="Default source reference."),
    kind: str = typer.Option("tool_call", "--kind", help="Default episode kind."),
    recorded_at: str | None = typer.Option(None, "--recorded-at", help="Default ISO-8601 UTC timestamp."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Record a batch of facts and optional linked decisions in one transaction."""
    try:
        if file is not None:
            raw_text = file.expanduser().read_text(encoding="utf-8")
        else:
            raw_text = sys.stdin.read()
    except OSError as exc:
        typer.echo(f"Failed to read batch input: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    if not raw_text.strip():
        typer.echo("Batch input is empty. Pass --file <path.json> or pipe JSON to stdin.", err=True)
        raise typer.Exit(code=1)

    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        typer.echo(f"Invalid JSON batch payload: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    if isinstance(parsed, list):
        facts = parsed
        decisions = []
        batch_session = session
        batch_tool = tool
        batch_source = source
        batch_kind = kind
        batch_recorded_at = recorded_at
    elif isinstance(parsed, dict):
        facts = parsed.get("facts", [])
        decisions = parsed.get("decisions", [])
        batch_session = parsed.get("session", session)
        batch_tool = parsed.get("tool", tool)
        batch_source = parsed.get("source", source)
        batch_kind = parsed.get("kind", kind)
        batch_recorded_at = parsed.get("recorded_at", recorded_at)
    else:
        typer.echo("Batch payload must be a JSON object ({facts, decisions}) or a JSON array of facts.", err=True)
        raise typer.Exit(code=1)

    try:
        result = _client(db, url).remember_batch(
            facts=facts,
            decisions=decisions,
            session=batch_session,
            tool=batch_tool,
            source=batch_source,
            kind=batch_kind,
            recorded_at=batch_recorded_at,
        )
        if _should_render_pretty(as_json, pretty):
            _render_batch_pretty(result)
        else:
            _emit_json(result)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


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
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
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
        if _should_render_pretty(as_json, pretty):
            suffix = (
                f" [dim](superseded {result['superseded_fact_id']})[/dim]"
                if result.get("superseded_fact_id")
                else ""
            )
            _console().print(f"[green]✓[/green] Saved [bold]{result['slot']}[/bold]{suffix}")
            _render_conflicts_pretty(result.get("conflicts") or [])
        else:
            _emit_json(result)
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
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Recall active (or historical) facts from Strata."""
    try:
        result = _client(db, url).recall(query=query, entity=entity, as_of=as_of, limit=limit)
        if _should_render_pretty(as_json, pretty):
            _render_recall_pretty(result)
        else:
            _emit_json(result)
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
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Record a decision linked to one or more remembered facts."""
    try:
        result = _client(db, url).record_decision(summary=summary, fact_ids=list(fact_id), at=at)
        if _should_render_pretty(as_json, pretty):
            _console().print(
                f"[green]✓[/green] Recorded decision [dim]{result['decision_id']}[/dim] "
                f"({result['status']}, {len(result['fact_ids'])} linked memories)"
            )
        else:
            _emit_json(result)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc


@app.command("conflicts")
def conflicts_cmd(
    entity: str | None = typer.Option(None, "--entity", help="Filter conflicts by entity name/key."),
    limit: int = typer.Option(20, "--limit", min=1, max=200, help="Maximum conflicts to return."),
    db: str | None = typer.Option(None, "--db", help="Path to the .rl database file."),
    url: str | None = typer.Option(None, "--url", help="Running Strata server URL."),
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """List open cross-source conflicts where an active memory replaced a different source."""
    try:
        result = _client(db, url).conflicts(entity=entity, limit=limit)
        if _should_render_pretty(as_json, pretty):
            items = result.get("conflicts") or []
            if not items:
                _console().print("[green]✓[/green] No open cross-source conflicts.")
            else:
                for item in items:
                    _console().print(
                        f"[yellow]![/yellow] [bold]{item['slot']}[/bold]: "
                        f"{item['previous_source']} vs {item['new_source']}"
                    )
                    _console().print(f"    {item['suggestion']}")
        else:
            _emit_json(result)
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
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Trace a Decision, Fact, or Episode to its root cause and blast radius."""
    try:
        result = _client(db, url).trace(node_id)
        if _should_render_pretty(as_json, pretty):
            _render_trace_pretty(result)
        else:
            _emit_json(result)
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
    as_json: bool | None = typer.Option(None, "--json/--no-json", help="Output raw JSON."),
    pretty: bool = typer.Option(False, "--pretty", help="Render formatted Rich terminal output."),
) -> None:
    """Quarantine an Episode or Fact, poison dependent Decisions, and restore prior Facts."""
    try:
        result = _client(db, url).quarantine(target_id=target_id, reason=reason, by=by)
        if _should_render_pretty(as_json, pretty):
            _console().print(
                f"[green]✓[/green] Quarantined {len(result['quarantined_facts'])} memories, "
                f"flagged {len(result['poisoned_decisions'])} decisions, "
                f"restored {len(result['restored_facts'])} prior memories."
            )
        else:
            _emit_json(result)
    except StorageLockedError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=5) from exc
    except (ValueError, LookupError, RuntimeError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc
