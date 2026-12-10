import { useState } from 'react';
import { CopyCommandButton } from './CopyCommandButton';

const AGENTS = [
  { id: 'claude', name: 'Claude Code', transport: '.mcp.json + SessionStart / PreCompact hooks' },
  { id: 'cursor', name: 'Cursor', transport: '.cursor/mcp.json · 7 MCP tools' },
  { id: 'windsurf', name: 'Windsurf', transport: 'mcp_config.json · stdio proxy' },
  { id: 'codex', name: 'Codex CLI', transport: '~/.codex/config.toml · stdio proxy' },
  { id: 'droid', name: 'Droid', transport: '~/.factory/mcp.json · 7 MCP tools' },
] as const;

const SAFETY_ITEMS = [
  {
    id: 'slots',
    index: '01',
    title: 'Entity-scoped slots',
    desc: 'Facts supersede only within (Entity, slot). ServiceA/auth_mode and ServiceB/auth_mode never collide.',
    header: 'SCOPED SLOT RESOLUTION',
    ascii: `  (ServiceA) ◀─ABOUT─ (Fact auth_mode: "OAuth2")    [ACTIVE]
  (ServiceB) ◀─ABOUT─ (Fact auth_mode: "mTLS")      [ACTIVE]

  remember(entity="ServiceB", slot="auth_mode", text="JWT")
  ├── ServiceB::auth_mode  ──SUPERSEDES──▶ "mTLS"   [REPLACED]
  └── ServiceA::auth_mode  (untouched)              [ACTIVE]`,
    footer: 'Verified by unit test · zero cross-entity overwrite',
  },
  {
    id: 'trace',
    index: '02',
    title: 'Forward blast-radius trace',
    desc: 'Walk backward from a broken decision to its root Episode, then fan forward to every decision it touched.',
    header: 'PROVENANCE & BLAST RADIUS',
    ascii: `  trace("dec_payment_middleware")
   │
   ├──◀ BASED_ON ── (Fact: X-API-Key)
   ├──◀ FROM     ── [Episode: FetchUrl oldblog.dev]
   └──▶ AFFECTS  ──┬─ [Decision: Payment middleware]
                   └─ [Decision: Strip OAuth2 tests]`,
    footer: 'Parameterized Relate Cypher · multi-hop traversal',
  },
  {
    id: 'quarantine',
    index: '03',
    title: 'Idempotent quarantine & restore',
    desc: 'Block a bad source once. Downstream decisions flip to Needs review and prior valid facts return automatically.',
    header: 'ATOMIC ROLLBACK',
    ascii: `  quarantine("ep_02", reason="Outdated blog")
   ├── blocked facts   : 2   [status = 'quarantined']
   ├── flagged decisions: 2   [status = 'poisoned']
   ├── restored facts  : 1   [OAuth2 -> 'active']
   └── audit node      : 1   (:Review {by: 'human'})

  Re-running quarantine("ep_02") -> 0 duplicates created`,
    footer: 'Single Relate transaction · audit trail preserved',
  },
  {
    id: 'recall',
    index: '04',
    title: 'Exact-first ranked recall',
    desc: 'Multi-token queries push filtering into Cypher and rank exact matches above 4-character prefix stems.',
    header: 'QUERY RANKING',
    ascii: `  recall("payment authentication", limit=5)

  #1  [4.0] PaymentService / authentication   "OAuth2 tokens"
  #2  [2.5] PaymentService / auth_mode        "OAuth2 client"
  #3  [0.5] Docs / bio                        "Author bio..."`,
    footer: 'Zero external embeddings · zero cloud API latency',
  },
] as const;

const CYPHER_QUERIES = [
  {
    id: 'graph',
    name: 'graph_as_of',
    ms: 3.2,
    width: 34,
    cypher: `// Load bitemporal snapshot from local ./strata.rl
MATCH (f:Fact)
WHERE f.recordedAt <= datetime($at)
OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)
OPTIONAL MATCH (f)-[:FROM]->(ep:Episode)
RETURN f.id, f.slot, f.status, f.validFrom, f.recordedAt, e.name, ep.tool;`,
  },
  {
    id: 'trace',
    name: 'trace',
    ms: 2.1,
    width: 24,
    cypher: `// 1. Resolve Fact provenance to root Episode
MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode)
RETURN ep.id, ep.session, ep.kind, ep.tool, ep.source, ep.at;

// 2. Supersedes version chain (newest -> oldest)
MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES*0..10]->(old:Fact)
RETURN old.id, old.slot, old.status, length(p) AS hops
ORDER BY hops ASC;`,
  },
  {
    id: 'quarantine',
    name: 'quarantine',
    ms: 4.8,
    width: 48,
    cypher: `// Block bad Episode facts, flag decisions, restore prior active slot
MATCH (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})
WHERE f.status <> 'quarantined'
SET f.status = 'quarantined', f.closedAt = datetime($at)
WITH f
OPTIONAL MATCH (d:Decision)-[:BASED_ON]->(f)
SET d.status = 'poisoned';`,
  },
  {
    id: 'recall',
    name: 'recall',
    ms: 1.7,
    width: 19,
    cypher: `// Multi-token Cypher filter before exact-first ranking
MATCH (f:Fact)-[:ABOUT]->(e:Entity)
WHERE f.closedAt IS NULL AND f.status = 'active'
  AND any(term IN $terms WHERE toLower(f.text) CONTAINS term)
RETURN f.id, f.slot, f.text, e.name, f.recordedAt
ORDER BY f.recordedAt DESC LIMIT $limit;`,
  },
] as const;

const SCHEMA_NODES = [
  {
    id: 'Entity',
    branch: '├── :Entity',
    tag: 'COMPONENT',
    props: '{ key, name, kind }',
    edges: '◀── ABOUT (Fact)   ◀── MENTIONS (Episode)',
    note: 'A service, module, or file that facts belong to. Scopes fact slots so names never collide.',
  },
  {
    id: 'Episode',
    branch: '├── :Episode',
    tag: 'PROVENANCE',
    props: '{ id, session, kind, tool, source, at, text }',
    edges: '◀── FROM (Fact)   ──▶ MENTIONS (Entity)',
    note: 'Exact tool call, file read, or URL fetch that produced one or more memories.',
  },
  {
    id: 'Fact',
    branch: '├── :Fact',
    tag: 'BITEMPORAL',
    props: '{ id, slot, text, status, validFrom, validTo, recordedAt, closedAt }',
    edges: '──▶ ABOUT   ──▶ FROM   ──▶ SUPERSEDES   ◀── BASED_ON',
    note: 'Versioned project claim carrying both real-world validity and agent-belief timestamps.',
  },
  {
    id: 'Decision',
    branch: '├── :Decision',
    tag: 'AUDIT',
    props: '{ id, summary, at, status }',
    edges: '──▶ BASED_ON (Fact)',
    note: 'A concrete code or architectural decision linked to the facts active when it was made.',
  },
  {
    id: 'Review',
    branch: '└── :Review',
    tag: 'ROLLBACK',
    props: '{ id, by, at, reason }',
    edges: '◀── QUARANTINED_BY (Fact)',
    note: 'Human quarantine record created when blocking a bad source and restoring prior truth.',
  },
] as const;

export function FeatureSections() {
  const [agentId, setAgentId] = useState<(typeof AGENTS)[number]['id']>('claude');
  const [safetyId, setSafetyId] = useState<(typeof SAFETY_ITEMS)[number]['id']>('slots');
  const [queryId, setQueryId] = useState<(typeof CYPHER_QUERIES)[number]['id']>('trace');
  const [schemaId, setSchemaId] = useState<(typeof SCHEMA_NODES)[number]['id']>('Fact');

  const activeAgent = AGENTS.find((a) => a.id === agentId) ?? AGENTS[0];
  const activeSafety = SAFETY_ITEMS.find((s) => s.id === safetyId) ?? SAFETY_ITEMS[0];
  const activeQuery = CYPHER_QUERIES.find((q) => q.id === queryId) ?? CYPHER_QUERIES[0];
  const activeSchema = SCHEMA_NODES.find((n) => n.id === schemaId) ?? SCHEMA_NODES[2];

  return (
    <div className="space-y-24">
      {/* SECTION 2: One memory graph, every agent */}
      <section id="agents" className="scroll-mt-20">
        <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div className="max-w-xl">
            <div className="mb-2 type-micro text-text-3">02 · MULTI-AGENT MCP</div>
            <h2 className="type-title text-text-1">One memory graph, every agent.</h2>
            <p className="mt-2 type-body text-text-2">
              Run <code className="mono">strata install</code> once in your repository. Every detected editor connects to the exact same <code className="mono">./strata.rl</code> over a safe loopback proxy.
            </p>
          </div>
          <span className="type-code-sm text-text-3">7 MCP tools · zero lock conflicts</span>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Interactive ASCII Multi-Agent Hub */}
          <div className="frame flex flex-col lg:col-span-7">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">ACTIVE AGENT ROUTING</span>
              <span className="type-micro text-ok-text">SINGLE-WRITER SAFE</span>
            </div>

            <div className="flex flex-wrap gap-1 border-b border-line bg-panel px-3 py-2">
              {AGENTS.map((agent) => {
                const active = agent.id === agentId;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => setAgentId(agent.id)}
                    className={`tx-press px-2.5 py-1 type-micro ${
                      active ? 'selected border border-accent-edge text-text-1' : 'quiet border border-transparent text-text-3'
                    }`}
                  >
                    {agent.name}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-1 flex-col justify-between p-4">
              <pre key={activeAgent.id} className="tx-text-swap ascii-pre bg-well p-4 text-[12px] text-text-1">
{`  [${activeAgent.name.padEnd(12, ' ')}] ──stdio──▶  strata mcp
                                  │
                                  ├── probe 127.0.0.1:8765/api/health
                                  ├── verify db_path == ./strata.rl
                                  ▼
                         ┌─────────────────┐
                         │  FastAPI Proxy  │  (Host guard: loopback only)
                         └────────┬────────┘
                                  │ single-writer worker
                                  ▼
                         ┌─────────────────┐
                         │  ./strata.rl    │  Relate by Neo4j
                         └─────────────────┘`}
              </pre>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-faint pt-2.5 type-code-sm text-text-3">
                <span key={activeAgent.transport} className="tx-text-swap">
                  {activeAgent.transport}
                </span>
                <span className="type-micro text-text-2">DB-PATH VERIFIED</span>
              </div>
            </div>
          </div>

          {/* Right: Two stacked frames (Hooks + Decision link) */}
          <div className="flex flex-col gap-4 lg:col-span-5">
            <div className="frame flex flex-1 flex-col">
              <div className="panel-head justify-between">
                <span className="type-label-sm text-text-2">CLAUDE CODE AUTO-HOOKS</span>
                <span className="type-micro text-text-3">SESSIONSTART · PRECOMPACT</span>
              </div>
              <div className="p-4">
                <pre className="ascii-pre bg-well p-3.5 text-[11.5px] text-text-2">{`$ strata context --hook
# Strata Project Memory (3 active)
- PaymentService / auth_mode: OAuth2 client credentials
- BillingWorker  / currency : USD only (ISO-4217)
- AuthFlow       / exchange : code -> JWT (RS256)`}</pre>
                <p className="mt-2.5 type-caption text-text-3">
                  Silent in uninitialized folders. UTF-8 safe on Windows pipes.
                </p>
              </div>
            </div>

            <div className="frame flex flex-1 flex-col">
              <div className="panel-head justify-between">
                <span className="type-label-sm text-text-2">DECISION PROVENANCE</span>
                <span className="type-micro text-ok-text">VERIFIED</span>
              </div>
              <div className="p-4">
                <pre className="ascii-pre bg-well p-3.5 text-[11.5px] text-text-2">{`Decision: "Keep OAuth2 token refresh"
  ├── BASED_ON : PaymentService::auth_mode
  ├── SOURCE   : docs/auth.md (Read)
  └── STATUS   : OK · 0 quarantined ancestors`}</pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: Don't let one bad doc poison your repo */}
      <section id="quarantine" className="scroll-mt-20">
        <div className="mb-8 max-w-xl">
          <div className="mb-2 type-micro text-text-3">03 · PROVENANCE &amp; SAFETY</div>
          <h2 className="type-title text-text-1">
            Don&apos;t let one stale doc poison your codebase.
          </h2>
          <p className="mt-2 type-body text-text-2">
            Flat markdown memory files overwrite truth silently. Strata tracks every claim to its source tool call so you can isolate bad context without wiping good history.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Left: 4 clickable rows */}
          <div className="frame divide-y divide-line lg:col-span-5">
            {SAFETY_ITEMS.map((item) => {
              const active = item.id === safetyId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSafetyId(item.id)}
                  className={`tx-press relative flex w-full flex-col gap-1 px-4 py-3.5 text-left ${
                    active ? 'selected' : 'hover:bg-hover'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 bottom-0 left-0 w-0.5 bg-accent-edge"
                    />
                  )}
                  <div className="flex items-center gap-2">
                    <span className={`type-micro ${active ? 'text-accent-text' : 'text-text-3'}`}>
                      {item.index}
                    </span>
                    <span className="type-heading-sm text-text-1">{item.title}</span>
                  </div>
                  <p className="type-caption text-text-2">{item.desc}</p>
                </button>
              );
            })}
          </div>

          {/* Right: Interactive ASCII inspection frame */}
          <div className="frame lg:col-span-7">
            <div className="panel-head justify-between">
              <span key={activeSafety.header} className="tx-text-swap type-label-sm text-text-2">
                {activeSafety.header}
              </span>
              <span className="type-micro text-text-3">RELATE GRAPH</span>
            </div>
            <div className="p-4">
              <pre
                key={activeSafety.id}
                className="tx-text-swap ascii-pre bg-well p-4 text-[12px] text-text-1"
              >
                {activeSafety.ascii}
              </pre>
              <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2.5 type-micro text-text-3">
                <span key={`${activeSafety.id}-footer`} className="tx-text-swap">
                  {activeSafety.footer}
                </span>
                <span className="text-ok-text">32/32 TESTS PASS</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 4: Real graph database. Single local file. */}
      <section id="relate" className="scroll-mt-20">
        <div className="mb-8 max-w-xl">
          <div className="mb-2 type-micro text-text-3">04 · RELATE BY NEO4J</div>
          <h2 className="type-title text-text-1">Real graph database. Single local file.</h2>
          <p className="mt-2 type-body text-text-2">
            Embedded Cypher via <code className="mono">relate-db</code> runs directly inside your project folder. Inspect every executed query in the Live Cypher tab.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Interactive Cypher Waterfall + Live Cypher */}
          <div className="frame flex flex-col lg:col-span-7">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">EXECUTED CYPHER WATERFALL</span>
              <span className="type-micro text-text-3">PARAMETERIZED</span>
            </div>

            <div className="divide-y divide-line-faint border-b border-line p-3">
              {CYPHER_QUERIES.map((q) => {
                const active = q.id === queryId;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setQueryId(q.id)}
                    className={`tx-press grid w-full grid-cols-12 items-center gap-2 px-2 py-2 text-left ${
                      active ? 'selected' : 'hover:bg-hover'
                    }`}
                  >
                    <span className="col-span-4 type-code-sm text-text-1">{q.name}()</span>
                    <div className="col-span-6 h-2 border border-line bg-well">
                      <div
                        className="tx-bar-fill h-full bg-accent-edge"
                        style={{ width: `${q.width}%` }}
                      />
                    </div>
                    <span className="col-span-2 text-right type-code-sm text-text-3">
                      {q.ms.toFixed(1)}ms
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex-1 p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="type-micro text-text-3">
                  {activeQuery.name}.cypher
                </span>
                <span className="type-micro text-ok-text">ACTUAL EXECUTED QUERY</span>
              </div>
              <pre
                key={activeQuery.id}
                className="tx-text-swap ascii-pre bg-well p-3.5 text-[11.5px] text-text-1"
              >
                {activeQuery.cypher}
              </pre>
            </div>
          </div>

          {/* Right: Local file anatomy + 7 MCP tools */}
          <div className="flex flex-col gap-4 lg:col-span-5">
            <div className="frame">
              <div className="panel-head justify-between">
                <span className="type-label-sm text-text-2">LOCAL FOOTPRINT</span>
                <span className="type-micro text-text-3">127.0.0.1 ONLY</span>
              </div>
              <div className="divide-y divide-line-faint px-4 py-1">
                {[
                  ['Storage file', './strata.rl (embedded Relate)'],
                  ['Docker / server', '0 containers required'],
                  ['Cloud keys', 'None · 100% local'],
                  ['Host guard', 'Loopback-only middleware'],
                  ['Proxy safety', 'Matches exact target db_path'],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-4 py-2">
                    <span className="type-caption text-text-3">{k}</span>
                    <span className="type-code-sm text-right text-text-1">{v}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="frame flex-1">
              <div className="panel-head justify-between">
                <span className="type-label-sm text-text-2">7 MCP TOOLS</span>
                <span className="type-micro text-text-3">TYPED SCHEMAS</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 p-3.5 sm:grid-cols-2">
                {[
                  'strata_context',
                  'strata_recall',
                  'strata_remember',
                  'strata_remember_batch',
                  'strata_record_decision',
                  'strata_trace',
                  'strata_quarantine',
                ].map((tool) => (
                  <div
                    key={tool}
                    className="border border-line-faint bg-panel px-2.5 py-1.5 type-code-sm text-text-2"
                  >
                    {tool}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 5: Your project memory, as a graph */}
      <section id="schema" className="scroll-mt-20">
        <div className="mb-8 max-w-xl">
          <div className="mb-2 type-micro text-text-3">05 · GRAPH SCHEMA</div>
          <h2 className="type-title text-text-1">Your project memory, as a graph.</h2>
          <p className="mt-2 type-body text-text-2">
            Five first-class node labels and five typed relationships. Click any node in the schema tree to inspect its properties and edges.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Interactive ASCII Schema Tree */}
          <div className="frame lg:col-span-6">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">./STRATA.RL SCHEMA</span>
              <span className="type-micro text-text-3">5 LABELS · 5 EDGES</span>
            </div>
            <div className="p-3">
              <div className="px-2 py-1 type-code-sm text-text-3">strata.rl/</div>
              <div className="mt-1 space-y-0.5">
                {SCHEMA_NODES.map((node) => {
                  const active = node.id === schemaId;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => setSchemaId(node.id)}
                      className={`tx-press flex w-full items-center justify-between px-2 py-2 text-left ${
                        active ? 'selected' : 'hover:bg-hover'
                      }`}
                    >
                      <span className="type-code text-text-1">{node.branch}</span>
                      <span className={`type-micro ${active ? 'text-accent-text' : 'text-text-3'}`}>
                        {node.tag}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                key={activeSchema.id}
                className="tx-text-swap mt-3 border-t border-line bg-well p-3.5"
              >
                <div className="type-micro text-text-3">PROPERTIES</div>
                <div className="mt-1 type-code-sm text-text-1">{activeSchema.props}</div>
                <div className="mt-2.5 type-micro text-text-3">RELATIONSHIPS</div>
                <div className="mt-1 type-code-sm text-accent-text">{activeSchema.edges}</div>
                <p className="mt-2 type-caption text-text-2">{activeSchema.note}</p>
              </div>
            </div>
          </div>

          {/* Right: CLI Commands */}
          <div className="frame flex flex-col justify-between lg:col-span-6">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">CLI WORKFLOW</span>
              <span className="type-micro text-text-3">PYTHON 3.11+</span>
            </div>

            <div className="divide-y divide-line-faint px-4 py-1">
              {[
                ['strata install', 'Init ./strata.rl, write SKILL.md, configure MCP & hooks'],
                ['strata', 'Launch the local visual time-travel debugger on :8765'],
                ['strata context --hook', 'Emit verified project briefing for Claude Code hooks'],
                ['strata status', 'Inspect active counts without creating stray .rl files'],
                ['strata batch -f in.json', 'Write facts & linked decisions in one atomic transaction'],
                ['strata trace <id>', 'Trace backward to root Episode and forward blast radius'],
                ['strata quarantine <id>', 'Block bad Episode and restore prior active slot'],
              ].map(([cmd, desc]) => (
                <div key={cmd} className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-12 sm:items-center">
                  <code className="mono text-text-1 sm:col-span-5">{cmd}</code>
                  <span className="type-caption text-text-2 sm:col-span-7">{desc}</span>
                </div>
              ))}
            </div>

            <div className="border-t border-line bg-panel px-4 py-2.5 type-micro text-text-3">
              PIP INSTALLABLE · APACHE-2.0 · ZERO EXTERNAL RUNTIME
            </div>
          </div>
        </div>

        {/* Bottom flush install bar (mirrors the "Push and deploy" bar in reference) */}
        <div className="frame mt-4 flex flex-col justify-between gap-4 bg-panel p-4 sm:flex-row sm:items-center sm:px-5">
          <div>
            <div className="type-heading-sm text-text-1">Install and launch in 30 seconds.</div>
            <p className="mt-0.5 type-caption text-text-2">
              Works with any repo. Try the bundled 4-day demo store in one click inside the debugger.
            </p>
          </div>
          <CopyCommandButton
            command="pip install strata-graph && strata"
            variant="slab"
            size="md"
            className="shrink-0"
          />
        </div>
      </section>
    </div>
  );
}
