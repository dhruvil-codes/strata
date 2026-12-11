<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dhruvil-codes/strata/main/assets/strata-wordmark-dark.svg">
    <img alt="Strata" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/assets/strata-wordmark.svg" width="260">
  </picture>
</p>

<p align="center"><b>Your coding agent's memory, with an undo.</b><br>
A single-file bitemporal memory graph and time-travel debugger for coding agents, built on Relate by Neo4j.</p>

<p align="center">
  <a href="https://github.com/dhruvil-codes/strata/actions/workflows/ci.yml"><img alt="Tests" src="https://github.com/dhruvil-codes/strata/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://pypi.org/project/strata-graph/"><img alt="PyPI" src="https://img.shields.io/pypi/v/strata-graph?label=pypi&color=FFD400&labelColor=111111"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%20%7C%203.12%20%7C%203.13-111111?labelColor=111111&color=3776AB">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-111111?labelColor=111111&color=2EA44F"></a>
  <img alt="Built on Relate" src="https://img.shields.io/badge/built%20on-Relate%201.6-111111?labelColor=111111&color=018BFF">
  <img alt="MCP: 8 tools" src="https://img.shields.io/badge/MCP-8%20tools-111111?labelColor=111111&color=8A63D2">
  <a href="#benchmark"><img alt="Benchmark: 40/40 restored" src="https://img.shields.io/badge/benchmark-40%2F40%20restored-111111?labelColor=111111&color=FFD400"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#how-it-uses-relate">How it uses Relate</a> ·
  <a href="#benchmark">Benchmark</a> ·
  <a href="https://pypi.org/project/strata-graph/">PyPI</a>
</p>

<p align="center">
  <img alt="Strata landing page: the four-step walkthrough built from the real debugger" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/docs/images/hero.webp" width="900">
</p>

## Quick start

```bash
pip install strata-graph
cd your-project
strata install   # creates ./strata.rl, registers the MCP server for your coding agents
strata           # opens the debugger at http://127.0.0.1:8765
```

Or explore the bundled incident without touching a project: `strata --db ./demo/strata.rl` from a clone of this repo.

## What it does

A coding agent reads a stale 2023 blog post, saves "checkout uses a static API key", and writes two code changes on top of it. Strata lets you see that, find where it came from, and undo it.

| | Step | What happens |
|---|---|---|
| 1 | **Remember** | Every fact the agent saves records the tool, the exact file, URL or command it came from, and when it was learned. A newer fact on the same slot replaces the old one without deleting it. |
| 2 | **Recall** | The agent asks in plain words (typos are fine). Strata answers with hybrid full-text + vector search in Relate, as of now or any past date. |
| 3 | **Catch the conflict** | When a new fact contradicts one from a different source, Strata returns both. The agent shows you the two sources and asks which to trust instead of silently overwriting. |
| 4 | **Trace** | One call follows a fact back to its source and forward to every fact and code decision built on it (its blast radius). |
| 5 | **Block & restore** | Block the bad source: its facts are rejected, dependent decisions are flagged for review, and the facts they replaced come back. One Relate transaction. |

<table>
  <tr>
    <td width="50%"><img alt="Conflict: the agent asks which source to trust" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/docs/images/playground-conflict.webp"></td>
    <td width="50%"><img alt="Block and restore: 2 facts blocked, 2 decisions flagged, 2 facts restored" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/docs/images/playground-block.webp"></td>
  </tr>
  <tr>
    <td align="center"><sub>The agent catches a cross-source conflict and asks you</sub></td>
    <td align="center"><sub>Block &amp; restore runs in one Relate transaction</sub></td>
  </tr>
</table>

<p align="center">
  <img alt="The Strata debugger: memory graph, timeline and components" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/docs/images/debugger.webp" width="900"><br>
  <sub>The debugger (<code>strata</code>): scrub the timeline, compare what the agent thought with what was true, and block a source.</sub>
</p>

Agents use Strata through 8 MCP tools (`strata_remember`, `strata_remember_batch`, `strata_recall`, `strata_context`, `strata_conflicts`, `strata_trace`, `strata_quarantine`, `strata_record_decision`), the `strata` CLI, or the HTTP API. `strata install` wires it into Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI and Antigravity.

## Use case

Coding agents forget project facts between sessions or overwrite good ones when they read a stale doc or blog post. When a bad fact enters agent memory, later code changes inherit the mistake with no trail back to the source.

Strata records what an agent learned, when it learned it, which tool call or file produced it, and which code decisions relied on it. Six graph relationships carry that history:

- `(:Episode)-[:MENTIONS]->(:Entity)` links each file read, web fetch, or tool call to the services and components it touched.
- `(:Fact)-[:FROM]->(:Episode)` ties every stored claim to the exact source that introduced it.
- `(:Fact)-[:ABOUT]->(:Entity)` groups claims under a service, module, or component.
- `(:Fact)-[:SUPERSEDES]->(:Fact)` keeps a version chain for each slot instead of overwriting prior facts.
- `(:Decision)-[:BASED_ON]->(:Fact)` connects code and config changes to the facts that backed them, so one bad source shows its full blast radius.
- `(:Review)-[:REJECTS]->(:Fact)` quarantines a bad source, flags dependent decisions as poisoned, and restores the prior valid fact in one transaction.

<p align="center">
  <img alt="Trace: a fact followed back to its source and forward to the decisions built on it" src="https://raw.githubusercontent.com/dhruvil-codes/strata/main/docs/images/playground-trace.webp" width="900"><br>
  <sub>Trace: one fact, its source episode, and its blast radius across later facts and decisions.</sub>
</p>

## How it uses Relate

### Mode: single file

Each repository stores its memory in `./strata.rl` (and `./demo/strata.rl` ships a reproducible 4-day incident store). Coding agents run locally without a database server, so a single `.rl` file gives embedded Cypher, full-text and vector indexes, and ACID transactions with zero external services. Because Relate enforces one writer process per `.rl` file, `strata serve` owns the connection while `strata mcp` and CLI commands proxy through it whenever the server is running.

### Relate features used

- **Single-file `.rl` schema with uniqueness constraints, range, `FULLTEXT`, and `VECTOR` indexes:**
  ```cypher
  CREATE FULLTEXT INDEX fact_text IF NOT EXISTS FOR (f:Fact) ON EACH [f.text, f.slot];
  CREATE FULLTEXT INDEX entity_text IF NOT EXISTS FOR (e:Entity) ON EACH [e.name, e.key];
  CREATE VECTOR INDEX fact_embedding IF NOT EXISTS FOR (f:Fact) ON (f.embedding)
    OPTIONS {indexConfig: {`vector.dimensions`: 256, `vector.similarity_function`: 'cosine'}};
  ```
- **Hybrid `FULLTEXT` + `VECTOR` `SEARCH` with Reciprocal Rank Fusion inside `CALL ()`:** combines Lucene fuzzy/wildcard recall (`~1`, `*`) on `Fact` and `Entity` with cosine similarity over deterministic 256-dim local embeddings (`vector($vec, 256, FLOAT32)`).
  ```cypher
  CALL () {
    MATCH (f:Fact)
    SEARCH f IN (FULLTEXT INDEX fact_text FOR $ft_q LIMIT $k) SCORE AS s
    WITH collect({f: f, s: s}) AS hits UNWIND range(0, size(hits) - 1) AS i
    RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf
    UNION ALL
    MATCH (f:Fact)
    SEARCH f IN (VECTOR INDEX fact_embedding FOR vector($vec, 256, FLOAT32) LIMIT $k) SCORE AS s
    WHERE s >= $vec_min
    WITH collect({f: f, s: s}) AS hits UNWIND range(0, size(hits) - 1) AS i
    RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf
  }
  WITH f, sum(rrf) AS score RETURN f.id, score ORDER BY score DESC LIMIT $limit;
  ```
- **Variable-scoped `CALL (f)` subqueries:** project entity links, provenance `Episode`, and superseded facts per match without Cartesian row blowup.
  ```cypher
  CALL (f) {
    OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)
    RETURN collect(DISTINCT {key: e.key, name: e.name, kind: e.kind}) AS about
  }
  ```
- **Quantified path patterns (`-[:SUPERSEDES]->{1,}`):** traverse full version histories and downstream impact chains of any depth.
  ```cypher
  MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{0,10}(old:Fact)
  RETURN old.id, old.slot, old.status, length(p) AS hops ORDER BY hops ASC;
  ```
- **`COUNT {}`, `EXISTS {}`, and `COLLECT {}` subqueries:** compute hop-by-hop blast radius summaries, entity filters, and open cross-source conflict checks directly in Relate.
  ```cypher
  MATCH (ep:Episode {id: $ep_id})
  RETURN COUNT { (f:Fact)-[:FROM]->(ep) } AS hop_1_facts,
         COUNT { MATCH (d:Decision)-[:BASED_ON]->(f)-[:FROM]->(ep) RETURN DISTINCT d } AS hop_2_decisions,
         EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status = 'quarantined' } AS has_quarantined,
         COLLECT { MATCH (f)-[:FROM]->(ep) MATCH (f)-[:ABOUT]->(e:Entity) RETURN DISTINCT e.name } AS entities;
  ```
- **Native `datetime()` bitemporal filters:** every `Fact` tracks valid time (`validFrom`/`validTo`) and belief time (`recordedAt`/`closedAt`) for `as_of` recall and belief-vs-truth time travel.
  ```cypher
  MATCH (f:Fact)
  WHERE f.recordedAt <= datetime($as_of)
    AND (f.closedAt IS NULL OR f.closedAt > datetime($as_of))
    AND f.status <> 'quarantined'
  RETURN f.id, f.slot, f.text;
  ```
- **Single-transaction ACID quarantine and rollback:** rejects an `Episode`, poisons dependent `Decision` nodes, and restores the nearest non-quarantined predecessor via `-[:SUPERSEDES]->{1,}` and `NOT EXISTS {}` in one atomic commit.
  ```cypher
  MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact)
  WHERE prev.status <> 'quarantined'
    AND NOT EXISTS { (a:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key})
                     WHERE a.status = 'active' AND a.closedAt IS NULL }
  WITH prev, length(p) AS hops ORDER BY hops ASC LIMIT 1
  SET prev.status = 'active', prev.closedAt = null, prev.validTo = null;
  ```

## Setup and run

**One-command install into any project** (Python 3.11+, no Node.js required; the Web UI is pre-bundled inside the package):

```bash
pip install strata-graph && strata install && strata
```

`strata install` creates `./strata.rl`, adds `strata.rl` and `strata.rl-*` to `.gitignore`, writes `SKILL.md`, registers the `strata mcp` server for detected coding agents (Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, and Antigravity), and adds Claude Code `SessionStart` and `PreCompact` hooks so active project memory loads automatically.

Plain `strata install` also merges the `strata` MCP server entry into existing global agent configs in your home folder (`~/.claude.json`, `~/.cursor/mcp.json`, `~/.gemini/antigravity/mcp_config.json`, and `~/.factory/mcp.json`) when those directories already exist. Pass `strata install --local-only` to write only project-local files and leave global home configs untouched.

You can also print a compact memory briefing from the terminal at any time with `strata context` (or `python -m strata context`).

### Using Strata in another project

- Run `strata install` and `strata` from the project root. Strata resolves `./strata.rl` relative to the current working directory and does not walk parent directories looking for a store.
- Use `--db /path/to/strata.rl` or set `STRATA_DB` to target a store outside the current directory.
- One running `strata` server listens on `http://127.0.0.1:8765` and proxies MCP and CLI calls for that project's store. To open a second project at the same time, pass `--port <port>` (or switch stores from the UI).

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

## Benchmark

[`bench/corpus.json`](bench/corpus.json) contains **40 verified real-world breaking changes and deprecations across 20 software ecosystems** (Python stdlib, Pydantic v2, Django 4/5, SQLAlchemy 2.0, React 19, Next.js App Router, Node.js, urllib3 v2, Stripe, GitHub REST API, OpenAI Python SDK, Kubernetes 1.16–1.25, Docker Compose v2, AWS SDK JS v3, Terraform, pandas 2.0, NumPy 1.24, FastAPI, Flask 2.3, Express 5), plus 10 unrelated healthy facts/decisions for collateral-damage measurement. Every current and stale source URL was verified live (HTTP 200).

**Methodology** (`bench/run_bench.py`, deterministic, offline, no LLM or API keys): Day 1 seeds current official docs (`valid_from` set to each release date); Day 2 poisons every scenario slot from a verified stale/older doc URL (38 distinct bad sources, with multi-slot episodes where one stale doc poisons two slots); Day 3 records 80 downstream code decisions on the stale facts and 10 decisions on unrelated healthy facts; remediation then quarantines/deletes the bad sources. Queries for poisoning/remediation use neutral entity+slot topics so neither old nor new API symbols leak into retrieval.

### Poisoning, remediation & time-travel (`40` real scenarios, `80` stale decisions, `10` unrelated healthy facts)

| Metric | Strata (bitemporal graph) | Latest-Write-Wins KV | Append-Only BM25 (no time/provenance) |
| --- | ---: | ---: | ---: |
| Stale-answer rate before remediation (now) | 100.0% (40/40) | 100.0% (40/40) | 57.5% (23/40) |
| Conflicting versions in top-5 before remediation | 0.0% (slot-scoped) | 0.0% (overwritten) | 100.0% (40/40) |
| Time-travel accuracy (`as_of` before poisoning) | 100.0% (40/40) | 0.0% (history lost) | N/A (no timestamps) |
| Remediation effort | 38 `quarantine()` calls (1.0/bad source) | 40 manual deletes + external re-ingest | 40 manual doc deletes |
| Correct-answer restore rate after remediation | 100.0% (40/40) | 0.0% (overwritten) | 100.0% (after manual deletes) |
| Stale-answer rate after remediation | 0.0% | 0.0% (empty slots) | 0.0% (after manual deletes) |
| Poisoned decisions flagged (Precision / Recall) | 100.0% / 100.0% (80/80 TP, 0 FP) | N/A / 0.0% | N/A / 0.0% |
| Collateral damage (unrelated facts / decisions altered) | 0 / 0 | 0 / 0 | 0 / 0 |

### Global recall quality (no `entity` filter, 50 active facts) & scale latency (200 entities, batch size 250)

| Query Type | Strata hit@1 | Strata hit@5 | Append-Only BM25 hit@1 | Append-Only BM25 hit@5 |
| --- | ---: | ---: | ---: | ---: |
| `exact` (40) | 100.0% (40/40) | 100.0% (40/40) | 100.0% (40/40) | 100.0% (40/40) |
| `paraphrase` (40) | 70.0% (28/40) | 97.5% (39/40) | 82.5% (33/40) | 95.0% (38/40) |
| `typo` (40) | 97.5% (39/40) | 100.0% (40/40) | 80.0% (32/40) | 92.5% (37/40) |

| Scale | `.rl` File Size | Ingest Throughput | `remember_batch` p50 / p95 | `recall` (entity) p50 / p95 | `recall` (global) p50 / p95 | `trace` p50 / p95 | `quarantine` p50 / p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 facts | 13.93 MiB | 182.3 facts/s | 1383.1 / 1504.6 ms | 10.6 / 15.1 ms | 26.3 / 53.5 ms | 76.3 / 88.9 ms | 334.2 / 377.3 ms |
| 20,000 facts | 54.00 MiB | 156.3 facts/s | 1524.8 / 2257.0 ms | 21.7 / 35.0 ms | 49.2 / 112.9 ms | 457.0 / 560.2 ms | 337.7 / 684.4 ms |

Reproduce the full benchmark (writes [`bench/results.json`](bench/results.json) and [`bench/RESULTS.md`](bench/RESULTS.md)):

```bash
python bench\run_bench.py
```

### Explore the real-data store (`demo/strata-real.rl`)

[`demo/strata-real.rl`](demo/strata-real.rl) (`460 KiB`, built reproducibly with `python bench\build_real_store.py`) contains all 40 real scenarios across 20 ecosystems (90 facts, 90 decisions, 35 historical reviews) with 3 live un-quarantined stale sources left open to trace and roll back (`ep_stale_stripe_charges`, `ep_stale_openai_v028`, `ep_stale_k8s_ingress_118`):

```bash
strata status --db demo\strata-real.rl
strata recall --db demo\strata-real.rl --entity OpenAISDK --as-of 2026-11-11T12:00:00Z
strata trace ep_stale_openai_v028 --db demo\strata-real.rl
```

## Where the data lives

- `./demo/strata.rl`: Committed single-file Relate database with a 4-day coding-agent session (Day 1 valid auth docs, Day 2 stale blog override, Day 3 code decisions ready to trace and quarantine).
- `./strata.rl`: Per-project memory graph created by `strata install` and gitignored at the repository root.

## AI-assisted development and third-party tools

- **AI use.** Strata was built with significant help from AI coding agents (Factory Droid). Agents wrote and refactored large parts of the Python package, tests, benchmark harness, debugger UI and landing page, and helped verify the benchmark corpus URLs. Dhruvil Mistry directed the design, reviewed the changes, and is responsible for the result.
- **Relate capabilities used.** Embedded Python engine (`relate-db`) with a single-file `.rl` store, uniqueness constraints, range, `FULLTEXT` and `VECTOR` indexes queried with `SEARCH`, quantified path patterns, `CALL` / `COUNT {}` / `EXISTS {}` / `COLLECT {}` subqueries, native `datetime()`, explicit ACID transactions, and the WebAssembly engine (`@relate/relate-wasm`) for the browser playground.
- **Third-party libraries.** FastAPI, Uvicorn, Typer, Pydantic, httpx, Rich and the MCP Python SDK (package); React, Vite, Tailwind CSS and lucide-react (UI and landing page); pytest. No hosted models or API keys are needed at runtime.
- **Prior work.** The repository was started during the contest period; no earlier code was reused.

Relate and Neo4j are trademarks of Neo4j, Inc. Strata is an independent project and is not affiliated with or endorsed by Neo4j.

## License

[Apache-2.0](LICENSE)
