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

**One-command install into any project** (Python 3.11+, no Node.js required; the Web UI is pre-bundled inside the package):

```bash
pip install strata-graph && strata install && strata
```

`strata install` creates `./strata.rl`, writes `SKILL.md`, registers the `strata mcp` server for detected coding agents (Claude Code, Cursor, Windsurf, Gemini CLI, Codex, and Antigravity), and adds Claude Code `SessionStart` and `PreCompact` hooks so active project memory loads automatically.

You can also print a compact memory briefing from the terminal at any time with `strata context` (or `python -m strata context`).

**Try the committed 4-day incident demo from a local clone:**

```bash
git clone https://github.com/dhruvil-codes/strata.git && cd strata
pip install -e .
strata --db ./demo/strata.rl
```

Open `http://127.0.0.1:8765` (it opens directly on the live graph) and walk through the bitemporal timeline:
1. Scrub to **Nov 28** and toggle **What agent thought** vs. **What was actually true** to see CheckoutAPI's backdated retry policy before the agent read `docs/checkout.md` on Day 1.
2. Scrub to **Day 2 / Day 3** to see an outdated 2023 blog post (`FetchUrl`) replace PaymentService's OAuth2 docs and break two downstream decisions.
3. Click the Day 2 `FetchUrl` source and hit **Block & restore** (Strata jumps back to **Latest**, flags both broken decisions for review, and restores Day 1 OAuth2 in one Relate transaction).

Reset or regenerate `./demo/strata.rl` cleanly at any time (`git checkout demo/strata.rl` or rebuild from scratch):

```bash
python -m demo.capture_session
```

Run the test suite:

```bash
pip install -e ".[dev]"
pytest -v
```

Optional frontend development (only needed if editing `ui/`):

```bash
cd ui && npm install && npm run dev
```

## Where the data lives

- `./demo/strata.rl`: Committed single-file Relate database with a 4-day coding-agent session (Day 1 valid auth docs, Day 2 stale blog override, Day 3 code decisions ready to trace and quarantine).
- `./strata.rl`: Per-project memory graph created by `strata install` and gitignored at the repository root.
