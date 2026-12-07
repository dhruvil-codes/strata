# Strata

A single-file bitemporal memory graph and time-travel debugger for coding agents, built on Relate by Neo4j.

## Use case

Coding agents forget project facts between sessions or overwrite good ones when they read a stale doc or blog post. When a bad fact enters agent memory, later code changes inherit the mistake with no trail back to the source.

Strata records what an agent learned, when it learned it, which tool call or file produced it, and which code decisions relied on it. Six graph relationships carry that history:

- `(:Episode)-[:MENTIONS]->(:Entity)` links each file read, web fetch, or tool call to the services and components it touched.
- `(:Fact)-[:FROM]->(:Episode)` ties every stored claim to the exact source that introduced it.
- `(:Fact)-[:ABOUT]->(:Entity)` groups claims under a service, module, or component.
- `(:Fact)-[:SUPERSEDES]->(:Fact)` keeps a version chain for each slot instead of overwriting prior facts.
- `(:Decision)-[:BASED_ON]->(:Fact)` connects code and config changes to the facts that backed them, so one bad source shows its full blast radius.
- `(:Review)-[:REJECTS]->(:Fact)` quarantines a bad source, flags dependent decisions as poisoned, and restores the prior valid fact in one transaction.

## How it uses Relate

### Mode: single file

Each repository stores its memory in `./strata.rl`. This repository also commits a reproducible 4-day incident store at `./demo/strata.rl`.

### Why this mode

Coding agents run inside local repositories without a database server. A single `.rl` file gives embedded Cypher queries, ACID transactions, and native `datetime()` filtering with no Docker container or background daemon. Because Relate allows one writer process per `.rl` file, `strata serve` hosts the API and UI in one process while `strata mcp` and CLI commands proxy through it whenever the server is running.

### What the graph models

The graph stores five node labels (`Entity`, `Episode`, `Fact`, `Decision`, `Review`) connected by `MENTIONS`, `FROM`, `ABOUT`, `SUPERSEDES`, `BASED_ON`, and `REJECTS`. Every `Fact` carries two timelines: `validFrom`/`validTo` for when the claim held in the codebase (truth), and `recordedAt`/`closedAt` for when the agent believed it (belief). Time-travel queries compare both views at any timestamp, and quarantine rolls back a bad `Episode` in a single Relate transaction.

## Setup and run

Install Strata, initialize the repository, and start the local server:

```bash
pip install -e .
strata install
strata
```

`strata install` creates `./strata.rl`, writes `SKILL.md`, and registers the `strata mcp` server for detected coding agents (Claude Code, Cursor, Windsurf, Gemini CLI, Codex, and Antigravity).

Inspect the committed 4-day incident graph:

```bash
strata --db ./demo/strata.rl
```

Regenerate `./demo/strata.rl` from scratch:

```bash
python demo/capture_session.py
```

Run the test suite:

```bash
pip install -e ".[dev]"
pytest -v
```

## Where the data lives

- `./demo/strata.rl`: Committed single-file Relate database with a 4-day coding-agent session (Day 1 valid auth docs, Day 2 stale blog override, Day 3 code decisions ready to trace and quarantine).
- `./strata.rl`: Per-project memory graph created by `strata install` and gitignored at the repository root.
