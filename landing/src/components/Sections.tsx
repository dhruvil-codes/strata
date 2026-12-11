import { useState } from 'react';
import { CopyCommandButton } from './CopyCommandButton';
import { AGENT_NAMES as AGENTS, AgentLogo } from './AgentLogo';
import { Reveal, SectionHead } from './Reveal';

function hub(on: readonly string[]) {
  if (on.length === 0) return `  (no agents on)


             ┌─────────────┐
             │ ./strata.rl │
             └─────────────┘`;
  const rows = on.map((name, i) => {
    const join = i === 0 ? '─┐' : '─┤';
    return `  ${name} ${'─'.repeat(16 - name.length)}${join}`;
  });
  return `${rows.join('\n')}
                    ▼
             ┌─────────────┐
             │ ./strata.rl │
             └─────────────┘`;
}

export function AgentsSection() {
  const [on, setOn] = useState<Record<string, boolean>>({ 'Claude Code': true, Codex: true, 'Factory Droid': true });
  const connected = AGENTS.filter((a) => on[a]);

  return (
    <section id="agents" className="scroll-mt-20">
      <Reveal>
        <SectionHead eyebrow="02 · AGENTS" title="One memory. Every agent." sub="Flip an agent on. They all share one file." />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="frame lg:col-span-5">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">AGENTS</span>
              <span className="type-micro text-text-3">
                <span key={connected.length} className="tx-number-pop text-text-1">{connected.length}</span> / {AGENTS.length} ON
              </span>
            </div>
            <div className="divide-y divide-line-faint">
              {AGENTS.map((a) => (
                <button
                  key={a}
                  type="button"
                  role="switch"
                  aria-checked={!!on[a]}
                  onClick={() => setOn((s) => ({ ...s, [a]: !s[a] }))}
                  className="tx-press flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-hover"
                >
                  <span className={`inline-flex items-center gap-2.5 type-body-sm transition-colors ${on[a] ? 'text-text-1' : 'text-text-3'}`}>
                    <AgentLogo name={a} size={16} color={!!on[a]} />
                    {a}
                  </span>
                  <span aria-hidden="true" className="tx-switch" data-on={!!on[a]} />
                </button>
              ))}
            </div>
          </div>

          <div className="frame flex flex-col lg:col-span-7">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">ROUTING</span>
              <span className="type-micro text-ok-text">LOCAL ONLY</span>
            </div>
            <div className="flex flex-1 items-center p-4">
              <pre key={connected.join()} className="tx-text-swap ascii-pre w-full bg-well p-3 text-[10px] text-text-1 sm:p-4 sm:text-[12px]">
                {hub(connected)}
              </pre>
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

const SAFETY = [
  {
    id: 'trace',
    title: 'Trace the source',
    line: 'Every fact knows where it came from.',
    ascii: `  decision: "drop OAuth2 tests"
   │
   ├──◀ based on  auth_mode = "X-API-Key"
   └──◀ from      oldblog.dev/2023`,
  },
  {
    id: 'block',
    title: 'Block it',
    line: 'One click. Everything built on it is flagged.',
    ascii: `  block("oldblog.dev/2023")
   ├── facts blocked       2
   ├── decisions flagged   2
   └── facts restored      1   OAuth2`,
  },
  {
    id: 'scope',
    title: 'No collisions',
    line: 'Same name, different service, no overwrite.',
    ascii: `  ServiceA / auth_mode = "OAuth2"   active
  ServiceB / auth_mode = "mTLS"     active

  update ServiceB → "JWT"
   └── ServiceA untouched`,
  },
] as const;

export function SafetySection() {
  const [id, setId] = useState<(typeof SAFETY)[number]['id']>('trace');
  const item = SAFETY.find((s) => s.id === id) ?? SAFETY[0];

  return (
    <section id="safety" className="scroll-mt-20">
      <Reveal>
        <SectionHead eyebrow="03 · SAFETY" title="Don't let one stale doc win." />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-stretch">
          <div className="frame divide-y divide-line lg:col-span-5">
            {SAFETY.map((s, i) => {
              const active = s.id === id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setId(s.id)}
                  className={`tx-press relative flex w-full flex-col gap-0.5 px-4 py-3.5 text-left ${active ? 'selected' : 'hover:bg-hover'}`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-0 bottom-0 left-0 w-0.5 bg-accent-edge transition-opacity duration-200 ${active ? 'opacity-100' : 'opacity-0'}`}
                  />
                  <span className="flex items-center gap-2">
                    <span className={`type-micro ${active ? 'text-accent-text' : 'text-text-3'}`}>0{i + 1}</span>
                    <span className="type-heading-sm text-text-1">{s.title}</span>
                  </span>
                  <span className="type-caption text-text-2">{s.line}</span>
                </button>
              );
            })}
          </div>
          <div className="frame flex flex-col lg:col-span-7">
            <div className="panel-head justify-between">
              <span key={item.id} className="tx-text-swap type-label-sm text-text-2">{item.title}</span>
              <span className="type-micro text-text-3">GRAPH</span>
            </div>
            <div className="flex flex-1 items-center p-4">
              <pre key={item.id} className="tx-text-swap ascii-pre w-full bg-well p-3 text-[10px] text-text-1 sm:p-4 sm:text-[12px]">
                {item.ascii}
              </pre>
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

const QUERIES = [
  {
    id: 'as_of',
    cypher: `MATCH (f:Fact)
WHERE f.recordedAt <= datetime($at)
OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)
RETURN f, e`,
  },
  {
    id: 'trace',
    cypher: `MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode)
OPTIONAL MATCH (d:Decision)-[:BASED_ON]->(f)
RETURN f, ep, collect(d)`,
  },
  {
    id: 'block',
    cypher: `MATCH (f:Fact)-[:FROM]->(:Episode {id: $ep})
SET f.status = 'quarantined'
WITH f
MATCH (d:Decision)-[:BASED_ON]->(f)
SET d.status = 'poisoned'`,
  },
  {
    id: 'recall',
    cypher: `MATCH (f:Fact)-[:ABOUT]->(e:Entity)
WHERE f.status = 'active'
  AND toLower(f.text) CONTAINS $term
RETURN f, e LIMIT $limit`,
  },
] as const;

const FOOTPRINT = [
  ['Storage', './strata.rl'],
  ['Server', 'none'],
  ['Cloud keys', 'none'],
  ['Network', '127.0.0.1'],
] as const;

export function GraphSection() {
  const [id, setId] = useState<(typeof QUERIES)[number]['id']>('trace');
  const q = QUERIES.find((x) => x.id === id) ?? QUERIES[0];
  const maxLines = Math.max(...QUERIES.map((x) => x.cypher.split('\n').length));

  return (
    <section id="graph" className="scroll-mt-20">
      <Reveal>
        <SectionHead eyebrow="04 · RELATE BY NEO4J" title="A real graph. One local file." sub="Every query runs on your machine." />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="frame flex flex-col lg:col-span-8">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">CYPHER</span>
              <span className="type-micro text-text-3">LINES</span>
            </div>
            <div className="border-b border-line p-2">
              {QUERIES.map((x) => {
                const lines = x.cypher.split('\n').length;
                const active = x.id === id;
                return (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setId(x.id)}
                    className={`tx-press grid w-full grid-cols-12 items-center gap-3 px-2 py-2 text-left ${active ? 'selected' : 'hover:bg-hover'}`}
                  >
                    <span className="col-span-4 type-code-sm text-text-1 sm:col-span-3">{x.id}()</span>
                    <span className="col-span-7 h-1.5 bg-well sm:col-span-8">
                      <span
                        className={`tx-bar-fill block h-full ${active ? 'bg-accent-edge' : 'bg-line-control'}`}
                        style={{ width: `${(lines / maxLines) * 100}%` }}
                      />
                    </span>
                    <span className="col-span-1 text-right type-code-sm text-text-3">{lines}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex-1 p-4">
              <pre key={q.id} className="tx-text-swap ascii-pre bg-well p-3 text-[10px] text-text-1 sm:p-4 sm:text-[12px]">{q.cypher}</pre>
            </div>
          </div>

          <div className="frame lg:col-span-4">
            <div className="panel-head">
              <span className="type-label-sm text-text-2">FOOTPRINT</span>
            </div>
            <div className="divide-y divide-line-faint px-4">
              {FOOTPRINT.map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 py-3">
                  <span className="type-caption text-text-3">{k}</span>
                  <span className="type-code-sm text-text-1">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

const NODES = [
  { id: 'Entity', props: 'key, name, kind', edges: '◀ ABOUT' },
  { id: 'Episode', props: 'tool, source, at', edges: '◀ FROM' },
  { id: 'Fact', props: 'slot, text, validFrom, recordedAt', edges: 'ABOUT ▶  FROM ▶  SUPERSEDES ▶' },
  { id: 'Decision', props: 'summary, at, status', edges: 'BASED_ON ▶' },
  { id: 'Review', props: 'by, at, reason', edges: '◀ QUARANTINED_BY' },
] as const;

const CLI = [
  ['strata install', 'connect agents'],
  ['strata', 'open debugger'],
  ['strata status', 'quick counts'],
  ['strata trace <id>', 'follow a fact'],
] as const;

export function SchemaSection() {
  const [id, setId] = useState<(typeof NODES)[number]['id']>('Fact');
  const node = NODES.find((n) => n.id === id) ?? NODES[2];

  return (
    <section id="schema" className="scroll-mt-20">
      <Reveal>
        <SectionHead eyebrow="05 · SCHEMA" title="Your memory, as a graph." />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="frame lg:col-span-6">
            <div className="panel-head justify-between">
              <span className="type-label-sm text-text-2">STRATA.RL</span>
              <span className="type-micro text-text-3">5 LABELS</span>
            </div>
            <div className="p-2">
              {NODES.map((n, i) => {
                const active = n.id === id;
                return (
                  <button
                    key={n.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setId(n.id)}
                    className={`tx-press flex w-full items-center px-2 py-1.5 text-left type-code ${active ? 'selected text-text-1' : 'text-text-2 hover:bg-hover'}`}
                  >
                    <span className="text-text-3">{i === NODES.length - 1 ? '└── ' : '├── '}</span>:{n.id}
                  </button>
                );
              })}
            </div>
            <div key={node.id} className="tx-text-swap border-t border-line bg-well px-4 py-3">
              <div className="type-code-sm text-text-1">{`{ ${node.props} }`}</div>
              <div className="mt-1 type-code-sm text-accent-text">{node.edges}</div>
            </div>
          </div>

          <div className="frame flex flex-col lg:col-span-6">
            <div className="panel-head">
              <span className="type-label-sm text-text-2">CLI</span>
            </div>
            <div className="flex-1 divide-y divide-line-faint px-4">
              {CLI.map(([cmd, note]) => (
                <div key={cmd} className="flex items-center justify-between gap-4 py-3">
                  <code className="type-code-sm text-text-1">
                    <span className="text-text-3">$ </span>
                    {cmd}
                  </code>
                  <span className="type-caption text-text-3">{note}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div id="install" className="frame mt-4 flex scroll-mt-24 flex-col justify-between gap-4 bg-panel p-4 sm:flex-row sm:items-center sm:px-5">
          <div className="type-heading-sm text-text-1">Up and running in 30 seconds.</div>
          <CopyCommandButton command="pip install strata-graph" size="md" className="shrink-0" />
        </div>
      </Reveal>
    </section>
  );
}
