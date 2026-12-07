# Strata

Local-first bitemporal memory graph and time-travel debugger for coding agents, powered by Relate by Neo4j.

## Use case

Coding agents overwrite or forget project knowledge across sessions, and a single stale doc or web fetch can silently poison downstream code changes. Strata tracks what an agent learned, when it learned it, what source produced it, and which decisions depended on it.

Key graph relationships:

- `(:Fact)-[:FROM]->(:Episode)` links every remembered claim to the exact tool call, file read, or URL that introduced it.
- `(:Fact)-[:ABOUT]->(:Entity)` groups claims by service, module, or component.
- `(:Fact)-[:SUPERSEDES]->(:Fact)` preserves non-destructive version chains for each canonical slot.
- `(:Decision)-[:BASED_ON]->(:Fact)` maps code changes to the facts that justified them so bad sources expose their full blast radius.
- `(:Review)-[:REJECTS]->(:Fact)` records human or agent quarantines and restores the prior valid fact in the same transaction.

## How it uses Relate

- **Mode:** Single file (`./strata.rl` per project, `./demo/strata.rl` committed in this repo).
- **Why this mode:** Coding agents work inside local repositories with zero server setup. A single `.rl` file gives embedded Cypher queries, ACID transactions, and native temporal filtering without Docker or an external database daemon, while staying inspectable and versionable.
- **What the graph models:** Five node labels (`Entity`, `Episode`, `Fact`, `Decision`, `Review`) with bitemporal timestamps (`validFrom`/`validTo` for world truth and `recordedAt`/`closedAt` for agent belief), connected by `MENTIONS`, `FROM`, `ABOUT`, `SUPERSEDES`, `BASED_ON`, and `REJECTS`.

## Setup and run

```bash
pip install -e .
strata install
strata
```

To inspect the committed 4-day incident dataset directly:

```bash
strata --db ./demo/strata.rl
```

To regenerate the demo store from scratch or run tests:

```bash
python demo/capture_session.py
pip install -e ".[dev]"
pytest -v
```

## Where the data lives

- `./demo/strata.rl`: Committed single-file Relate graph containing the reproducible 4-day incident session.
- `./strata.rl`: Local project memory graph created by `strata install` (gitignored at the repository root).
