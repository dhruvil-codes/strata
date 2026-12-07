# Strata — Detailed Implementation Plan (for Factory AI)

> **Target Hackathon:** Relate by Neo4j Hackathon (`https://relate.devpost.com/`)
> **Deadline:** Dec 11, 2026 @ 6:00 PM PST
> **Core Stack:** Python 3.11+ (`relate-db >= 1.5.0`, `fastapi`, `uvicorn`, `mcp`, `typer`) + React + Vite + TypeScript (`react-force-graph-2d`, Tailwind CSS)
> **Database Mode:** Single `.rl` file (`./strata.rl` in any project, `./demo/strata.rl` committed in repo)

---

## 1. Critical Relate 1.5.0 Technical Rules (Do Not Violate)

1. **Single-Writer Process Rule:** Relate allows only **one** OS process to open a `.rl` file at a time (a second opener gets `storage locked`, exit code 5). Therefore, `strata serve` runs **one** Python process that hosts **both** the FastAPI Web App + REST API (`http://localhost:8765`) **and** the agent MCP/HTTP endpoint.
2. **Thread-Bound Connection Rule (`relate-db`):** `relate.connect(path)` binds the connection to the OS thread that created it. Calling `conn.execute()` from another thread raises `relate.ProgrammingError` (`WrongThread`).
   - **Solution:** `strata/db_worker.py` must run a **single dedicated worker thread** (`concurrent.futures.ThreadPoolExecutor(max_workers=1)`) that owns the `relate.Connection`, serializes all reads/writes cleanly, and commits transactions explicitly.
3. **Transactions & Parameters:** Use `conn.autocommit = False` with explicit `conn.commit()` / `conn.rollback()` for multi-statement writes. Always bind parameters via `$param` dicts (`conn.execute(cypher, params)`), never string interpolation.
4. **Native Datetimes:** Store timestamps as ISO-8601 UTC strings and convert inside Cypher with `datetime($ts)`.

---

## 2. Exact Graph Schema (`strata/schema.py`)

### Nodes
- **`Entity`**: `{key: str, name: str, kind: str}` (e.g., `key: "paymentservice"`, `name: "PaymentService"`, `kind: "service"`)
- **`Episode`**: `{id: str, session: str, kind: str, tool: str, source: str, at: datetime, text: str}`
  - `kind`: `"tool_call" | "file_read" | "web_fetch" | "message"`
- **`Fact`**: `{id: str, slot: str, text: str, validFrom: datetime, validTo: datetime | null, recordedAt: datetime, closedAt: datetime | null, status: str}`
  - `status`: `"active" | "superseded" | "quarantined"`
  - `slot`: canonical key like `"paymentservice/auth_mode"` — holds at most one active fact at a time.
- **`Decision`**: `{id: str, summary: str, at: datetime, status: str}`
  - `status`: `"ok" | "poisoned" | "quarantined"`
- **`Review`**: `{id: str, by: str, at: datetime, reason: str}`

### Relationships
- `(:Episode)-[:MENTIONS]->(:Entity)`
- `(:Fact)-[:FROM]->(:Episode)` *(provenance)*
- `(:Fact)-[:ABOUT]->(:Entity)`
- `(:Fact)-[:SUPERSEDES]->(:Fact)` *(non-destructive version chain)*
- `(:Decision)-[:BASED_ON]->(:Fact)`
- `(:Review)-[:REJECTS]->(:Fact)`

### Constraints & Indexes (Run on DB init)
```cypher
CREATE CONSTRAINT entity_key IF NOT EXISTS FOR (e:Entity) REQUIRE e.key IS UNIQUE;
CREATE CONSTRAINT episode_id IF NOT EXISTS FOR (ep:Episode) REQUIRE ep.id IS UNIQUE;
CREATE CONSTRAINT fact_id IF NOT EXISTS FOR (f:Fact) REQUIRE f.id IS UNIQUE;
CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE;
CREATE CONSTRAINT review_id IF NOT EXISTS FOR (r:Review) REQUIRE r.id IS UNIQUE;
CREATE INDEX fact_slot IF NOT EXISTS FOR (f:Fact) ON (f.slot);
```

---

## 3. File-by-File Implementation Specs

### Root Files
1. **`pyproject.toml`**
   - Package name: `strata-db`
   - Dependencies: `relate-db>=1.5.0`, `fastapi>=0.115.0`, `uvicorn>=0.32.0`, `mcp>=1.0.0`, `typer>=0.12.0`, `pydantic>=2.0.0`
   - Dev dependencies: `pytest>=8.0.0`, `httpx>=0.27.0`
   - Console script entrypoint: `strata = "strata.cli:app"`
2. **`LICENSE`**: Apache-2.0.
3. **`SKILL.md`**: Concise agent instructions telling any coding agent (Claude Code, Cursor, Gemini CLI, Codex, Antigravity) to:
   - Always call `strata_recall` before modifying architecture, configs, or auth/API integrations.
   - Always call `strata_remember` after discovering project conventions, fixing a bug, or making an architectural decision, including the `tool` and `source` path/URL.
   - Call `strata_record_decision` when making a concrete code change based on recalled facts.
   - Call `strata_trace` + `strata_quarantine` if a remembered fact turns out to be wrong.
4. **`README.md`**: Must follow Relate's required template:
   - `# Strata` + one-line pitch
   - `## Use case` (what problem it solves & which relationships matter)
   - `## How it uses Relate` (`Mode: single file`, `Why this mode`, `What the graph models`)
   - `## Setup and run` (`pip install -e .`, `strata install`, `strata`, and how to inspect `./demo/strata.rl`)
   - `## Where the data lives` (`./demo/strata.rl` and `./strata.rl`)

---

### `strata/` Python Package

5. **`strata/__init__.py`**: Export `StrataStore`.

6. **`strata/schema.py`**:
   - Define `SCHEMA_STATEMENTS: list[str]` with the 6 constraint/index statements above.
   - `ensure_schema(conn)` executes each statement inside a transaction.

7. **`strata/db_worker.py`**:
   - Class `RelateWorker`:
     - Uses `ThreadPoolExecutor(max_workers=1, thread_name_prefix="relate-db")`
     - Lazily opens `relate.connect(self.db_path)` **inside** the worker thread and runs `ensure_schema(conn)`.
     - `run(fn)` submits `fn(conn)` to the single-thread executor and returns the result.
     - `close()` closes `conn` on the worker thread and shuts down the executor.

8. **`strata/store.py`**:
   - Class `StrataStore(db_path: str | Path)`:
     - **`remember(entity, slot, text, tool="agent", source="session", kind="tool_call", session="default", valid_from=None, recorded_at=None, entity_kind="component") -> dict`**
       - Normalizes `entity_key = entity.strip().lower()`.
       - Generates `ep_id` (`ep_<uuid8>`) and `fact_id` (`fact_<uuid8>`).
       - In one transaction:
         1. `MERGE (ent:Entity {key: $entity_key}) ON CREATE SET ent.name = $entity_name, ent.kind = $entity_kind`
         2. `CREATE (ep:Episode {id: $ep_id, session: $session, kind: $kind, tool: $tool, source: $source, at: datetime($recorded_at), text: $ep_text})-[:MENTIONS]->(ent)`
         3. `CREATE (new:Fact {id: $fact_id, slot: $slot, text: $text, validFrom: datetime($valid_from), validTo: null, recordedAt: datetime($recorded_at), closedAt: null, status: 'active'})`
         4. `CREATE (new)-[:FROM]->(ep)` and `CREATE (new)-[:ABOUT]->(ent)`
         5. Find active prior fact in the same slot:
            `MATCH (old:Fact {slot: $slot}) WHERE old.id <> $fact_id AND old.closedAt IS NULL AND old.status = 'active'`
            `SET old.validTo = datetime($valid_from), old.closedAt = datetime($recorded_at), old.status = 'superseded'`
            `CREATE (new)-[:SUPERSEDES]->(old)`
         6. Return `{fact_id, episode_id, entity_key, slot, superseded_fact_id}`.
     - **`record_decision(summary, fact_ids: list[str], at=None) -> dict`**
       - Creates `(d:Decision {id: $dec_id, summary: $summary, at: datetime($at), status: 'ok'})`
       - Links `(d)-[:BASED_ON]->(f)` for each `f.id IN $fact_ids`.
       - If any linked fact has `status = 'quarantined'`, sets `d.status = 'poisoned'`.
     - **`recall(query: str = "", entity: str | None = None, as_of: str | None = None, limit: int = 20) -> list[dict]`**
       - If `as_of` is `None`: matches `Fact` where `f.closedAt IS NULL AND f.status = 'active'`.
       - If `as_of` is provided: matches `Fact` where `f.recordedAt <= datetime($as_of) AND (f.closedAt IS NULL OR f.closedAt > datetime($as_of)) AND f.status <> 'quarantined'`.
       - Filters by `entity` (`toLower($entity)`) and/or case-insensitive substring on `f.text` / `f.slot` / `ent.name` when `query` is non-empty.
       - Returns each fact with `about` entities, `from` episode (`tool`, `source`, `at`), and `supersedes` (prior fact id + text).
     - **`graph_as_of(at: str | None = None, mode: str = "belief") -> dict`**
       - `mode == "belief"`: filters by `recordedAt <= datetime($at)` (shows what the agent knew at `at`, marking facts closed on or before `at` as `superseded`).
       - `mode == "truth"`: filters by `validFrom <= datetime($at) AND (validTo IS NULL OR validTo > datetime($at))` and `status <> 'quarantined'`.
       - If `at` is `None`: returns the full current graph (all `Entity`, `Episode`, `Fact`, `Decision`, `Review` nodes and all edges) so the UI can inspect everything + timeline bounds (`min_at`, `max_at`, `timestamps[]`).
       - Returns `{nodes: [...], edges: [...], timeline: [...], cypher_used: str}`.
     - **`trace(node_id: str) -> dict`**
       - Works for either a `Decision` id or a `Fact` id:
       - Backward lineage: `Decision -[:BASED_ON]-> Fact -[:FROM]-> Episode` + `Fact -[:SUPERSEDES*0..10]-> OldFact`.
       - Forward blast radius from root `Episode`: `Episode <-[:FROM]- Fact <-[:BASED_ON]- Decision` (all other facts & decisions affected by the same `Episode`).
       - Returns `{root_episode, facts, decisions, supersedes_chain, cypher_used}`.
     - **`quarantine(target_id: str, reason: str, by: str = "human") -> dict`**
       - `target_id` can be an `Episode` id or `Fact` id (if `Fact`, resolve its `FROM` `Episode`).
       - In one transaction:
         1. Create `(r:Review {id: $rev_id, by: $by, at: datetime($now), reason: $reason})`.
         2. For every `Fact` from that `Episode`: create `(r)-[:REJECTS]->(f)`, set `f.status = 'quarantined'`, `f.closedAt = coalesce(f.closedAt, datetime($now))`.
         3. For every `Decision` `BASED_ON` those facts: set `d.status = 'poisoned'`.
         4. **Automatic Rollback:** For each quarantined `Fact` that has `(f)-[:SUPERSEDES]->(prev:Fact)` where `prev.status <> 'quarantined'`: restore `prev.status = 'active'`, `prev.closedAt = null`, `prev.validTo = null`.
       - Returns `{review_id, quarantined_facts, poisoned_decisions, restored_facts}`.

9. **`strata/api.py`**:
   - FastAPI app wrapping `StrataStore`:
     - `GET /api/health` -> `{status: "ok", db_path: ...}`
     - `GET /api/graph?at=&mode=` -> `store.graph_as_of(at, mode)`
     - `GET /api/recall?q=&entity=&as_of=` -> `store.recall(q, entity, as_of)`
     - `GET /api/trace/{node_id}` -> `store.trace(node_id)`
     - `POST /api/remember` -> `store.remember(...)`
     - `POST /api/decision` -> `store.record_decision(...)`
     - `POST /api/quarantine` -> `store.quarantine(...)`
   - Serves built `ui/dist` static files at `/` (if `ui/dist` exists).
   - Enable CORS for Vite dev server (`http://localhost:5173`).

10. **`strata/mcp_server.py`**:
    - Uses official `mcp` Python SDK (`FastMCP("strata")`).
    - Supports running directly over `stdio` (for `strata mcp`) OR mounted alongside `api.py` (or calling the local `http://127.0.0.1:8765/api/...` if `strata serve` is already running, falling back to direct `StrataStore` if not — this prevents `storage locked` when both the Web UI and a coding agent are open!).
    - **4 MCP Tools:**
      1. `strata_remember(entity: str, slot: str, text: str, tool: str, source: str, valid_from: str | None = None)`
      2. `strata_recall(query: str = "", entity: str | None = None, as_of: str | None = None)`
      3. `strata_record_decision(summary: str, fact_ids: list[str])`
      4. `strata_trace(node_id: str)`
      5. `strata_quarantine(target_id: str, reason: str)`

11. **`strata/cli.py`**:
    - Typer CLI with **zero-flag defaults** (`db = "./strata.rl"`):
      - **`strata install`**:
        1. Initializes `./strata.rl` via `StrataStore("./strata.rl")`.
        2. Copies/writes `SKILL.md` into project root (if not present) and appends a short Strata memory directive to `CLAUDE.md`, `GEMINI.md`, `.cursorrules` if they exist (or creates `.mcp.json` and `.cursor/mcp.json` pointing to `strata mcp`).
        3. Prints a clean summary of configured agents and next step (`strata`).
      - **`strata`** (default command / `strata serve`): starts FastAPI + UI on `http://127.0.0.1:8765` and opens browser.
      - **`strata mcp`**: starts MCP `stdio` server (proxies to running `localhost:8765` API if active, else opens `./strata.rl` directly).
      - **`strata remember` / `strata recall` / `strata trace` / `strata quarantine`**: 1-line CLI commands outputting JSON (`--json` on by default or flag) for shell-based agents.

---

### `ui/` Frontend Package (React + Vite + TypeScript)

12. **`ui/package.json`**:
    - `react`, `react-dom`, `react-force-graph-2d`, `lucide-react`, `tailwindcss`, `typescript`, `vite`.
13. **`ui/vite.config.ts`**:
    - Proxy `/api` -> `http://127.0.0.1:8765` during `npm run dev`.
14. **`ui/src/api.ts`**:
    - Typed interfaces for `GraphNode`, `GraphEdge`, `GraphResponse`, `TraceResponse`, `QuarantineResponse`, and fetch functions.
15. **`ui/src/components/TimeSlider.tsx`**:
    - Renders sorted timeline ticks from `graph.timeline`.
    - Slider scrubbing updates `at` timestamp; toggle button switches `mode` between `"belief"` (*What the agent thought*) and `"truth"` (*What was actually valid*).
16. **`ui/src/components/GraphView.tsx`**:
    - Wraps `ForceGraph2D` with clear node colors & shapes:
      - `Entity`: blue
      - `Episode`: purple
      - `Fact (active)`: emerald green
      - `Fact (superseded)`: slate gray
      - `Fact (quarantined)` / `Decision (poisoned)`: red
      - `Decision (ok)`: cyan
      - `Review`: amber
    - Highlights traced path nodes/edges when a `TraceResponse` is active.
17. **`ui/src/components/Inspector.tsx`**:
    - Displays selected node properties.
    - For `Fact`: shows `validFrom / validTo` vs. `recordedAt / closedAt`, `SUPERSEDES` diff (old text vs. new text), and source `Episode` (`tool`, `source`).
    - For `Decision`: shows `BASED_ON` facts + root-cause `Episode` + blast radius.
    - **`[Quarantine & Rollback]` button**: prompts for reason (with sensible default) → calls `POST /api/quarantine` → refreshes graph immediately so user sees poisoned nodes turn red and the prior valid fact turn green.
18. **`ui/src/components/AgentModal.tsx`**:
    - Shows 1-click copy for `strata install`, `.mcp.json`, and the live Cypher query (`cypher_used`) currently powering the view.
19. **`ui/src/App.tsx`**:
    - Clean dark-mode developer layout: Top header + `TimeSlider`, center `GraphView` (auto-polls or refreshes on action), right `Inspector`, plus `AgentModal` toggle.

---

### `demo/` and `tests/`

20. **`demo/capture_session.py`**:
    - Uses `StrataStore("./demo/strata.rl")` to record a realistic 4-day coding-agent session (Day 1: reads official `auth.md` -> `PaymentService` uses `OAuth2`; Day 2: `web_fetch` hits outdated blog -> supersedes with `legacy v1 API keys`; Day 3: agent makes 2 `Decision`s writing broken checkout code + `.env` using `v1 API keys`; Day 4: ready for debugging & quarantine in the UI).
    - Running `python demo/capture_session.py` regenerates `./demo/strata.rl` cleanly.
21. **`tests/test_store.py`**:
    - Pytest suite testing:
      - `remember()` creates `Entity`, `Episode`, `Fact` and links `SUPERSEDES` on second write to same `slot`.
      - `recall(as_of=...)` returns Day 1 fact on Day 1 and Day 2 fact on Day 2.
      - `graph_as_of(mode="belief")` vs `graph_as_of(mode="truth")` differ during the window when the agent believed a wrong fact.
      - `trace()` walks backward from `Decision` to root `Episode` and finds all sibling poisoned `Decision`s.
      - `quarantine()` marks poisoned facts/decisions and restores the prior `Fact` to `active`.

---

## 4. Verification & Hackathon Submission Checklist

1. **Backend tests:** `pytest -v` (all tests pass against `relate-db`).
2. **Demo DB generation:** `python demo/capture_session.py` creates `./demo/strata.rl`.
3. **Frontend build:** `cd ui && npm install && npm run build` produces `ui/dist/`.
4. **End-to-end smoke test:** Run `strata` -> open `http://localhost:8765` -> scrub `TimeSlider` -> click broken `Decision` -> verify trace -> click `Quarantine & Rollback` -> verify prior fact restores.
5. **Devpost & GitHub requirements:**
   - Public GitHub repo tagged with topic **`relate`** (and `relate-neo4j-hackathon`).
   - `./demo/strata.rl` committed in repo.
   - `README.md` follows Relate's exact template.
   - Record a **1–2 minute demo video** showing real coding-agent usage + live Web App time-travel & quarantine.
