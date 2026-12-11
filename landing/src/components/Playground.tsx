import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Play, RotateCcw, Search, ShieldAlert, History, GitBranch, GitCompareArrows, SquareTerminal, ArrowRight } from 'lucide-react';
import {
  CypherError,
  StrataEngine,
  type BootInfo,
  type Conflict,
  type Counts,
  type QuarantineResult,
  type RecallMeta,
  type RecalledFact,
  type RememberArgs,
  type RememberResult,
  type Row,
  type Step,
  type TraceResult,
} from '../playground/engine';
import { CONSOLE_EXAMPLES } from '../playground/examples';

type Tab = 'recall' | 'time' | 'trace' | 'conflict' | 'block' | 'console';
type Phase = 'idle' | 'loading' | 'ready' | 'error';

const TABS: { id: Tab; n: string; label: string; icon: typeof Search }[] = [
  { id: 'recall', n: '1', label: 'Recall', icon: Search },
  { id: 'time', n: '2', label: 'Time travel', icon: History },
  { id: 'trace', n: '3', label: 'Trace', icon: GitBranch },
  { id: 'conflict', n: '4', label: 'Conflict', icon: GitCompareArrows },
  { id: 'block', n: '5', label: 'Block & restore', icon: ShieldAlert },
  { id: 'console', n: '>', label: 'Console', icon: SquareTerminal },
];

const ENTITIES = [
  ['PaymentService', 'PaymentService'],
  ['CheckoutAPI', 'CheckoutAPI'],
  ['', 'Any entity'],
] as const;

const DEFAULT_QUERY = 'how does checkout authenticate?';

const RECALL_SUGGESTIONS = [
  { q: DEFAULT_QUERY, hint: 'question' },
  { q: 'how does chekout auth work', hint: 'typo + paraphrase' },
  { q: 'which endpoint charges cards', hint: 'paraphrase' },
  { q: 'retry policy', hint: 'two words' },
] as const;

/** The conflict replay starts from the end of Day 1, before the agent read the blog. */
const REPLAY_FROM = '2026-12-01T23:59:59Z';

const STALE_WRITE: RememberArgs = {
  entity: 'PaymentService',
  slot: 'paymentservice/auth_mode',
  text: 'PaymentService authenticates via static legacy v1 X-API-Key header.',
  tool: 'FetchUrl',
  source: 'https://oldblog.dev/paymentservice-quickstart-2023',
  kind: 'web_fetch',
  session: 'day2-research',
  recordedAt: '2026-12-02T14:30:00Z',
};

type Scope = 'main' | 'scratch';

interface ConflictState {
  write: RememberResult;
  outcome:
    | null
    | { kind: 'block'; result: QuarantineResult; after: RecalledFact[] }
    | { kind: 'keep'; open: Conflict[]; after: RecalledFact[] };
}

function fmtTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.toLocaleString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' });
  const time = d.toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `${day} · ${time} UTC`;
}

function fmtMs(ms: number) {
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object' && v && 'kind' in v && (v as Row).kind === 'node') {
    const n = v as { labels?: string[]; properties?: Row };
    const p = n.properties ?? {};
    const key = p.id ?? p.key ?? p.name;
    return `(:${(n.labels ?? []).join(':')}${key ? ` {${p.id ? 'id' : p.key ? 'key' : 'name'}: ${JSON.stringify(key)}}` : ''})`;
  }
  return JSON.stringify(v);
}

const host = (src: string) => {
  try {
    const u = new URL(src);
    return u.hostname + u.pathname;
  } catch {
    return src;
  }
};

function StatusTag({ status }: { status: string }) {
  const tone =
    status === 'active' || status === 'ok'
      ? 'bg-ok-tint text-ok-text'
      : status === 'quarantined' || status === 'poisoned'
        ? 'bg-fail-tint text-fail-text'
        : 'bg-well text-text-3';
  const label = status === 'quarantined' ? 'blocked' : status === 'poisoned' ? 'needs review' : status;
  return <span className={`inline-flex shrink-0 items-center px-1.5 py-0.5 type-micro ${tone}`}>{label}</span>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="type-body-sm text-text-2">{children}</p>;
}

function matchedBy(f: RecalledFact) {
  const text = (f.ftScore ?? 0) > 0;
  const vec = (f.vecScore ?? 0) > 0;
  return text && vec ? 'text + vector' : text ? 'text' : vec ? 'vector' : '';
}

function FactRow({ f, scores = false }: { f: RecalledFact; scores?: boolean }) {
  return (
    <li className="rule-row py-3">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 type-code-sm break-all text-text-3">{f.slot}</span>
        <StatusTag status={f.status} />
      </div>
      <p className="mt-1 type-body-sm text-text-1">{f.text}</p>
      <p className="mt-1 type-code-sm text-text-3">
        {f.episode ? (
          <>
            {f.episode.tool} <span className="text-text-2">{host(f.episode.source)}</span> · {fmtTime(f.episode.at)}
          </>
        ) : (
          'no source'
        )}
      </p>
      {f.supersedes && (
        <p className="mt-1 type-code-sm text-text-3">
          replaced: <span className="text-text-2">{f.supersedes.text}</span>
        </p>
      )}
      {scores && f.score !== null && (
        <p className="mt-1 type-code-sm text-text-3" data-testid="fact-score">
          rrf <span className="text-text-2">{f.score.toFixed(4)}</span> · text {(f.ftScore ?? 0).toFixed(2)} · vector{' '}
          {(f.vecScore ?? 0).toFixed(2)} · matched by <span className="text-text-2">{matchedBy(f)}</span>
        </p>
      )}
    </li>
  );
}

function RowsTable({ step }: { step: Step }) {
  if (step.error) return <pre className="ascii-pre bg-fail-tint p-3 text-[12px] whitespace-pre-wrap text-fail-text">{step.error}</pre>;
  if (!step.columns.length) {
    return <p className="px-3 py-2 type-code-sm text-text-3">No rows. {step.writes ? `${step.writes} writes.` : ''}</p>;
  }
  return (
    <div className="max-h-64 overflow-auto">
      <table className="w-full border-collapse text-left">
        <thead className="sticky top-0 bg-panel">
          <tr>
            {step.columns.map((c) => (
              <th key={c} scope="col" className="border-b border-line px-3 py-1.5 type-micro whitespace-nowrap text-text-3">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {step.rows.length === 0 && (
            <tr>
              <td colSpan={step.columns.length} className="px-3 py-2 type-code-sm text-text-3">
                0 rows
              </td>
            </tr>
          )}
          {step.rows.map((r, i) => (
            <tr key={i} className="border-b border-line-faint last:border-b-0 align-top">
              {step.columns.map((c) => {
                const v = fmtCell(r[c]);
                return (
                  <td
                    key={c}
                    className={`px-3 py-1.5 type-code-sm ${v.length > 32 ? 'min-w-[16rem] max-w-[22rem] break-words' : 'whitespace-nowrap'} ${r[c] === null ? 'text-text-3' : 'text-text-1'}`}
                  >
                    {v.length > 160 ? `${v.slice(0, 160)}…` : v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StepLog({ steps, focus }: { steps: Step[]; focus: number }) {
  if (!steps.length) {
    return <p className="p-4 type-body-sm text-text-3">Run an action. Every statement Relate executes shows up here, with its rows.</p>;
  }
  const total = steps.reduce((a, s) => a + s.ms, 0);
  return (
    <div>
      <div className="flex items-center justify-between gap-3 border-b border-line px-3 py-2">
        <span className="type-micro text-text-3">
          {steps.length} {steps.length === 1 ? 'STATEMENT' : 'STATEMENTS'}
        </span>
        <span className="type-micro text-text-3">{fmtMs(total)} IN RELATE</span>
      </div>
      <ol>
        {steps.map((s, i) => (
          <li key={`${i}-${s.label}`} className="border-b border-line-faint last:border-b-0">
            <details open={i === focus} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-hover [&::-webkit-details-marker]:hidden">
                <span aria-hidden="true" className="w-3 type-code-sm text-text-3 group-open:rotate-90 transition-transform">
                  ›
                </span>
                <span className="min-w-0 flex-1 truncate type-code-sm text-text-1">{s.label}</span>
                <span className={`shrink-0 type-micro ${s.error ? 'text-fail-text' : 'text-text-3'}`}>
                  {s.error ? 'ERROR' : `${s.rows.length} ${s.rows.length === 1 ? 'ROW' : 'ROWS'}`}
                </span>
                <span className="w-14 shrink-0 text-right type-micro text-text-3">{fmtMs(s.ms)}</span>
              </summary>
              <pre className="ascii-pre mx-3 mb-2 bg-well p-3 text-[11px] whitespace-pre-wrap text-text-1 sm:text-[12px]">{s.cypher}</pre>
              {Object.keys(s.params).length > 0 && (
                <pre className="ascii-pre mx-3 mb-2 p-0 text-[11px] whitespace-pre-wrap text-text-3">
                  {'params ' + JSON.stringify(s.params, (_k, v) => (Array.isArray(v) && v.length > 6 ? `[${v.length} items]` : v))}
                </pre>
              )}
              <div className="mx-3 mb-3 border border-line">
                <RowsTable step={s} />
              </div>
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Playground() {
  const rootRef = useRef<HTMLElement>(null);
  const engineRef = useRef<StrataEngine | null>(null);
  const bootRef = useRef<Promise<StrataEngine | null> | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [info, setInfo] = useState<BootInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('recall');
  const [steps, setSteps] = useState<Step[]>([]);
  const [focus, setFocus] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);

  const [query, setQuery] = useState(DEFAULT_QUERY);
  const [entity, setEntity] = useState<string>('PaymentService');
  const [recalled, setRecalled] = useState<RecalledFact[] | null>(null);
  const [recallMeta, setRecallMeta] = useState<RecallMeta | null>(null);

  const [timeline, setTimeline] = useState<string[]>([]);
  const [tIdx, setTIdx] = useState(3);
  const [timeFacts, setTimeFacts] = useState<RecalledFact[]>([]);
  const [timeDecisions, setTimeDecisions] = useState<Row[]>([]);

  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [block, setBlock] = useState<QuarantineResult | null>(null);
  const sandboxRef = useRef<StrataEngine | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [scope, setScope] = useState<Scope>('main');
  const [script, setScript] = useState<string>(CONSOLE_EXAMPLES[0].cypher);

  const boot = useCallback(() => {
    bootRef.current ??= (async () => {
      setPhase('loading');
      setBootError(null);
      try {
        const { engine, info: bi } = await StrataEngine.boot();
        engineRef.current = engine;
        setInfo(bi);
        setPhase('ready');
        return engine;
      } catch (err) {
        bootRef.current = null;
        setBootError(err instanceof Error ? err.message : String(err));
        setPhase('error');
        return null;
      }
    })();
    return bootRef.current;
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void boot();
          io.disconnect();
        }
      },
      { rootMargin: '300px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [boot]);

  const run = useCallback(<T,>(fn: (e: StrataEngine) => T, pickFocus?: (s: Step[]) => number, target: Scope = 'main'): T | undefined => {
    const engine = target === 'scratch' ? sandboxRef.current : engineRef.current;
    if (!engine) return undefined;
    setActionError(null);
    setScope(target);
    try {
      const out = fn(engine);
      const log = [...engine.log];
      setSteps(log);
      setFocus(pickFocus ? pickFocus(log) : Math.max(0, log.length - 1));
      setCounts(engine.counts());
      return out;
    } catch (err) {
      const log = [...engine.log];
      setSteps(log);
      setFocus(log.length - 1);
      setActionError(err instanceof CypherError ? `Relate: ${err.message}` : err instanceof Error ? err.message : String(err));
      try {
        setCounts(engine.counts());
      } catch {
        /* counts are best effort after a failed statement */
      }
      return undefined;
    }
  }, []);

  const doRecall = useCallback(
    (q = query, ent = entity) => {
      const out = run((e) => e.recall(q, ent || null, null));
      if (out) {
        setRecalled(out.facts);
        setRecallMeta(out.meta);
      }
    },
    [run, query, entity],
  );

  const doTime = useCallback(
    (idx: number, tl = timeline) => {
      const at = tl[idx];
      if (!at) return;
      const out = run((e) => {
        const f = e.recall('', null, at).facts;
        const d = e.decisionsAsOf(at);
        return { f, d };
      }, () => 0);
      if (out) {
        setTimeFacts(out.f);
        setTimeDecisions(out.d);
      }
    },
    [run, timeline],
  );

  const doTrace = useCallback(() => {
    const t = run((e) => e.traceBadFact(), (s) => Math.max(0, s.findIndex((x) => x.label.startsWith('2e.'))));
    if (t) setTrace(t);
  }, [run]);

  const doBlock = useCallback(() => {
    const r = run((e) => e.blockBadSource(), (s) => Math.max(0, s.findIndex((x) => x.label.startsWith('Flag'))));
    if (r) setBlock(r);
  }, [run]);

  const doWriteStale = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      sandboxRef.current = engine.sandbox();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      return;
    }
    const write = run(
      (sb) => {
        sb.rewindTo(REPLAY_FROM);
        return sb.remember(STALE_WRITE);
      },
      (s) => Math.max(0, s.findIndex((x) => x.label.startsWith('Supersede'))),
      'scratch',
    );
    if (write) setConflict({ write, outcome: null });
  }, [run]);

  const doResolve = useCallback(
    (kind: 'block' | 'keep') => {
      if (!conflict) return;
      const outcome = run(
        (sb): ConflictState['outcome'] => {
          sb.log = [];
          if (kind === 'block') {
            const result = sb.quarantine(conflict.write.episodeId, 'User: docs/auth.md is authoritative; oldblog.dev (2023) is stale', 'user');
            const before = sb.log;
            const after = sb.recall(DEFAULT_QUERY, 'PaymentService', null).facts;
            sb.log = [...before, ...sb.log];
            return { kind, result, after };
          }
          const open = sb.listConflicts();
          const before = sb.log;
          const after = sb.recall(DEFAULT_QUERY, 'PaymentService', null).facts;
          sb.log = [...before, ...sb.log];
          return { kind, open, after };
        },
        (s) => Math.max(0, s.findIndex((x) => x.label.startsWith(kind === 'block' ? 'Quarantine' : 'List open'))),
        'scratch',
      );
      if (outcome) setConflict({ ...conflict, outcome });
    },
    [run, conflict],
  );

  const doConsole = useCallback(
    (src = script) => {
      run((e) => e.console(src));
    },
    [run, script],
  );

  const openTab = useCallback(
    async (next: Tab) => {
      setTab(next);
      const engine = engineRef.current ?? (await boot());
      if (!engine) return;
      if (next === 'conflict') {
        const sb = sandboxRef.current;
        if (conflict && sb) {
          setScope('scratch');
          setSteps([...sb.log]);
          setCounts(sb.counts());
        } else {
          setSteps([]);
        }
        return;
      }
      if (scope === 'scratch') {
        setScope('main');
        setCounts(engine.counts());
      }
      if (next === 'recall') doRecall();
      if (next === 'time') {
        let tl = timeline;
        if (!tl.length) {
          tl = engine.timeline();
          setTimeline(tl);
        }
        doTime(Math.min(tIdx, tl.length - 1), tl);
      }
      if (next === 'trace') doTrace();
      if (next === 'block' && !block) {
        setSteps([]);
      }
      if (next === 'console') {
        setSteps(info?.importSteps ?? []);
        setFocus(-1);
      }
    },
    [boot, doRecall, doTime, doTrace, timeline, tIdx, block, info, conflict, scope],
  );

  // First real result as soon as the engine is up.
  useEffect(() => {
    if (phase === 'ready' && engineRef.current && recalled === null) {
      setCounts(engineRef.current.counts());
      doRecall();
    }
  }, [phase, recalled, doRecall]);

  const doReset = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.reset();
    setBlock(null);
    setTrace(null);
    setConflict(null);
    sandboxRef.current = null;
    setScope('main');
    setRecallMeta(null);
    setTimeline([]);
    setRecalled(null);
    setTab('recall');
    setActionError(null);
    setSteps([...engine.log]);
    setFocus(0);
    setCounts(engine.counts());
  }, []);

  const blocked = block !== null || (scope === 'main' && (counts?.reviews ?? 0) > 0);
  const ready = phase === 'ready';

  return (
    <section id="playground" ref={rootRef} className="scroll-mt-20" aria-labelledby="playground-title">
      <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div className="max-w-xl">
          <div className="mb-2 type-micro text-text-3">TRY IT LIVE · NOTHING TO INSTALL</div>
          <h2 id="playground-title" className="type-title text-balance text-text-1">
            Run Strata on Relate, in this tab.
          </h2>
          <p className="mt-2 type-body text-text-2">
            The demo memory file is rebuilt in Relate&apos;s WebAssembly engine. Every button runs the same Cypher the Python package runs.
          </p>
        </div>
        <EngineBadge phase={phase} info={info} onStart={() => void boot()} />
      </div>

      <div className="frame">
        <div className="flex items-center gap-1 overflow-x-auto border-b border-line bg-panel px-1.5 py-1.5" role="toolbar" aria-label="Playground actions">
          {TABS.map((t) => {
            const on = tab === t.id;
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => void openTab(t.id)}
                className={`tx-press inline-flex h-8 shrink-0 items-center gap-2 px-2.5 type-code-sm ${on ? 'selected border border-accent-edge' : 'border border-transparent text-text-2 hover:bg-hover hover:text-text-1'}`}
              >
                <Icon size={13} strokeWidth={1.7} aria-hidden="true" className={on ? 'text-accent-text' : 'text-text-3'} />
                {t.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={doReset}
            disabled={!ready}
            className="quiet tx-press ms-auto inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 type-micro"
          >
            <RotateCcw size={12} strokeWidth={1.7} aria-hidden="true" />
            RESET
          </button>
        </div>

        {phase !== 'ready' ? (
          <BootPanel phase={phase} error={bootError} onStart={() => void boot()} />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12">
            <div className="min-w-0 border-b border-line p-4 sm:p-5 lg:col-span-7 lg:border-r lg:border-b-0">
              {actionError && (
                <p role="alert" className="mb-4 bg-fail-tint px-3 py-2 type-code-sm text-fail-text">
                  {actionError}
                </p>
              )}
              {tab === 'recall' && (
                <RecallPanel
                  query={query}
                  setQuery={setQuery}
                  entity={entity}
                  setEntity={setEntity}
                  facts={recalled}
                  meta={recallMeta}
                  indexes={info?.indexes ?? []}
                  blocked={blocked}
                  onRun={() => doRecall()}
                  onPick={(q) => {
                    setQuery(q);
                    doRecall(q, entity);
                  }}
                />
              )}
              {tab === 'time' && (
                <TimePanel
                  timeline={timeline}
                  idx={Math.min(tIdx, Math.max(0, timeline.length - 1))}
                  onIdx={(i) => {
                    setTIdx(i);
                    doTime(i);
                  }}
                  facts={timeFacts}
                  decisions={timeDecisions}
                  blocked={blocked}
                />
              )}
              {tab === 'trace' && <TracePanel trace={trace} onRun={doTrace} />}
              {tab === 'conflict' && (
                <ConflictPanel state={conflict} onWrite={doWriteStale} onResolve={doResolve} />
              )}
              {tab === 'block' && (
                <BlockPanel
                  result={block}
                  blocked={blocked}
                  onBlock={doBlock}
                  onAsk={() => {
                    setQuery(DEFAULT_QUERY);
                    setEntity('PaymentService');
                    setTab('recall');
                    doRecall(DEFAULT_QUERY, 'PaymentService');
                  }}
                />
              )}
              {tab === 'console' && (
                <ConsolePanel
                  script={script}
                  setScript={setScript}
                  onRun={(s) => doConsole(s)}
                />
              )}
            </div>
            <div className="min-w-0 lg:col-span-5">
              <div className="panel-head justify-between">
                <span className="type-label-sm text-text-2">CYPHER RELATE RAN</span>
              </div>
              <StepLog key={steps.map((s) => s.label).join('|') + steps.length} steps={steps} focus={focus} />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line bg-panel px-3 py-2 type-micro text-text-3" aria-live="polite">
          {counts ? (
            <>
              <span>
                FACTS <span className="text-ok-text">{counts.facts.active ?? 0} ACTIVE</span> · {counts.facts.superseded ?? 0} REPLACED ·{' '}
                <span className={counts.facts.quarantined ? 'text-fail-text' : ''}>{counts.facts.quarantined ?? 0} BLOCKED</span>
              </span>
              <span>
                DECISIONS {counts.decisions.ok ?? 0} OK ·{' '}
                <span className={counts.decisions.poisoned ? 'text-fail-text' : ''}>{counts.decisions.poisoned ?? 0} FLAGGED</span>
              </span>
              {scope === 'scratch' && <span className="text-accent-text">SCRATCH COPY · DAY 2 REPLAY</span>}
              <span className="ms-auto">
                {counts.nodes} NODES · {counts.rels} RELS
              </span>
            </>
          ) : (
            <span>demo/strata.rl · 13 nodes · 19 relationships · loads when you get here</span>
          )}
        </div>
      </div>
    </section>
  );
}

function EngineBadge({ phase, info, onStart }: { phase: Phase; info: BootInfo | null; onStart: () => void }) {
  if (phase === 'ready' && info) {
    return (
      <div
        className="inline-flex shrink-0 items-center gap-2 border border-line bg-panel px-3 py-1.5 type-code-sm text-text-2"
        title={`Engine ${fmtMs(info.wasmMs)} · import ${fmtMs(info.importMs)} (${info.nodes} nodes, ${info.rels} relationships) · indexes: ${info.indexes.join(', ')}`}
        data-testid="relate-badge"
      >
        <span aria-hidden="true" className="text-ok-text">●</span>
        <span>
          Running Relate {info.version} in your browser (WASM) · {fmtMs(info.totalMs)}
        </span>
      </div>
    );
  }
  if (phase === 'loading') {
    return (
      <div className="inline-flex shrink-0 items-center gap-2 border border-line bg-panel px-3 py-1.5 type-code-sm text-text-2">
        <span className="pending text-accent-text" aria-hidden="true" />
        Starting Relate (WASM)…
      </div>
    );
  }
  return (
    <button type="button" onClick={onStart} className="slab tx-press inline-flex h-9 shrink-0 items-center gap-2 px-3.5 type-code-sm">
      <Play size={13} strokeWidth={1.8} aria-hidden="true" />
      Start Relate in this tab
    </button>
  );
}

function BootPanel({ phase, error, onStart }: { phase: Phase; error: string | null; onStart: () => void }) {
  return (
    <div className="flex min-h-72 flex-col items-center justify-center gap-4 px-6 py-14 text-center">
      {phase === 'error' ? (
        <>
          <p role="alert" className="max-w-md type-body-sm text-fail-text">
            Relate could not start: {error}
          </p>
          <button type="button" onClick={onStart} className="edged tx-press inline-flex h-9 items-center gap-2 px-3.5 type-code-sm">
            <RotateCcw size={13} strokeWidth={1.7} aria-hidden="true" />
            Try again
          </button>
        </>
      ) : phase === 'loading' ? (
        <>
          <span className="pending text-accent-text" aria-hidden="true" />
          <p className="type-body-sm text-text-2" aria-live="polite">
            Downloading the Relate engine (9.5 MB, once) and rebuilding demo/strata.rl in memory…
          </p>
        </>
      ) : (
        <>
          <p className="max-w-md type-body-sm text-text-2">
            Loads Relate&apos;s WebAssembly engine (9.5 MB, once) and rebuilds the demo memory file in memory. Nothing leaves your browser.
          </p>
          <button type="button" onClick={onStart} className="slab tx-press inline-flex h-9 items-center gap-2 px-3.5 type-code-sm">
            <Play size={13} strokeWidth={1.8} aria-hidden="true" />
            Start Relate
          </button>
        </>
      )}
    </div>
  );
}

function PanelHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-4">
      <h3 className="type-heading-sm text-text-1">{title}</h3>
      {children && <div className="mt-1">{children}</div>}
    </div>
  );
}

function RecallPanel(props: {
  query: string;
  setQuery: (q: string) => void;
  entity: string;
  setEntity: (e: string) => void;
  facts: RecalledFact[] | null;
  meta: RecallMeta | null;
  indexes: string[];
  blocked: boolean;
  onRun: () => void;
  onPick: (q: string) => void;
}) {
  const { query, setQuery, entity, setEntity, facts, meta, indexes, blocked, onRun, onPick } = props;
  return (
    <div>
      <PanelHead title="Ask what the agent remembers">
        <Note>
          {blocked
            ? 'The blog is blocked. Ask again: Strata answers with the OAuth2 fact from docs/auth.md.'
            : 'Day 3. A stale 2023 blog has replaced the docs. Watch which answer comes back.'}
        </Note>
      </PanelHead>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          onRun();
        }}
      >
        <label className="field min-w-0 flex-1">
          <span className="sr-only">Question</span>
          <Search size={14} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-text-3" />
          <input
            data-control
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent outline-none"
            name="query"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="field sm:w-44">
          <span className="sr-only">Entity</span>
          <select
            data-control
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
            className="min-w-0 flex-1 bg-transparent outline-none"
            name="entity"
          >
            {ENTITIES.map(([v, l]) => (
              <option key={l} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="slab tx-press inline-flex h-8 shrink-0 items-center justify-center gap-1.5 px-3 type-micro">
          RECALL
        </button>
      </form>
      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Example questions">
        <span className="me-1 type-micro text-text-3">TRY</span>
        {RECALL_SUGGESTIONS.map((s) => (
          <button
            key={s.q}
            type="button"
            onClick={() => onPick(s.q)}
            className={`tx-press border px-2 py-1 type-code-sm ${query === s.q ? 'selected border-accent-edge' : 'border-line text-text-2 hover:bg-hover hover:text-text-1'}`}
          >
            {s.q} <span className="text-text-3">· {s.hint}</span>
          </button>
        ))}
      </div>
      {meta?.mode === 'hybrid' && (
        <div className="mt-4 border border-line bg-well px-3 py-2" data-testid="recall-meta">
          <div className="type-micro text-text-3">
            HYBRID RECALL · FULLTEXT + VECTOR SEARCH, FUSED WITH RRF{indexes.length ? ` · ${indexes.length} INDEXES` : ''}
          </div>
          <p className="mt-1 type-code-sm break-words text-text-2">
            <span className="text-text-3">fulltext </span>
            {meta.fulltextQuery}
          </p>
          <p className="mt-0.5 type-code-sm text-text-3">
            vector <span className="text-text-2">embed_text(question)</span> · 256 dims · cosine ≥ 0.35
          </p>
        </div>
      )}
      <div className="mt-2" data-testid="recall-results">
        {facts === null ? null : facts.length === 0 ? (
          <p className="py-3 type-body-sm text-text-3">Nothing active matches.</p>
        ) : (
          <ol>
            {facts.map((f) => (
              <FactRow key={f.id} f={f} scores />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function TimePanel(props: {
  timeline: string[];
  idx: number;
  onIdx: (i: number) => void;
  facts: RecalledFact[];
  decisions: Row[];
  blocked: boolean;
}) {
  const { timeline, idx, onIdx, facts, decisions, blocked } = props;
  const at = timeline[idx];
  return (
    <div>
      <PanelHead title="Rewind to any moment">
        <Note>
          {blocked
            ? 'Blocked facts drop out of every point in time, and the restored OAuth2 fact fills the gap.'
            : 'Drag through the four days. Each stop runs recall with an as_of time.'}
        </Note>
      </PanelHead>
      {timeline.length > 0 && (
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="pg-asof" className="type-micro text-text-3">
              AS OF
            </label>
            <output htmlFor="pg-asof" className="type-code-sm text-text-1" data-testid="asof">
              {at ? fmtTime(at) : ''}
            </output>
          </div>
          <input
            id="pg-asof"
            type="range"
            min={0}
            max={timeline.length - 1}
            step={1}
            value={idx}
            onChange={(e) => onIdx(Number(e.target.value))}
            aria-valuetext={at ? fmtTime(at) : undefined}
            className="mt-2 w-full accent-[var(--accent-edge)]"
          />
          <div className="mt-1 flex justify-between type-micro text-text-3" aria-hidden="true">
            <span>DEC 01</span>
            <span>DEC 02</span>
            <span>DEC 03</span>
          </div>
        </div>
      )}
      <div className="mt-5 grid grid-cols-1 gap-5">
        <div>
          <div className="mb-1 type-micro text-text-3">BELIEVED ({facts.length})</div>
          {facts.length === 0 ? (
            <p className="py-2 type-body-sm text-text-3">Nothing recorded yet.</p>
          ) : (
            <ol data-testid="time-facts">
              {facts.map((f) => (
                <FactRow key={f.id} f={f} />
              ))}
            </ol>
          )}
        </div>
        <div>
          <div className="mb-1 type-micro text-text-3">DECISIONS MADE ({decisions.length})</div>
          {decisions.length === 0 ? (
            <p className="py-2 type-body-sm text-text-3">No decisions yet.</p>
          ) : (
            <ol>
              {decisions.map((d) => (
                <li key={String(d.id)} className="rule-row flex items-start justify-between gap-3 py-2">
                  <span className="type-body-sm text-text-1">{String(d.summary)}</span>
                  <StatusTag status={String(d.status)} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}

function TracePanel({ trace, onRun }: { trace: TraceResult | null; onRun: () => void }) {
  return (
    <div>
      <PanelHead title="Trace the X-API-Key fact">
        <Note>Back to the source it came from, forward to every fact and decision that rests on that source.</Note>
      </PanelHead>
      {!trace ? (
        <button type="button" onClick={onRun} className="edged tx-press inline-flex h-8 items-center gap-1.5 px-3 type-micro">
          RUN TRACE
        </button>
      ) : (
        <div className="space-y-4" data-testid="trace-view">
          {trace.episode && (
            <TraceNode kind="SOURCE" tone="src">
              <div className="type-code-sm break-all text-text-1">{trace.episode.source}</div>
              <div className="mt-0.5 type-code-sm text-text-3">
                {trace.episode.tool} · {fmtTime(trace.episode.at)}
              </div>
            </TraceNode>
          )}
          {trace.radius && (
            <TraceNode kind={`BLAST RADIUS · ${trace.radius.total_affected_nodes} NODES`}>
              <dl className="grid grid-cols-2 border border-line sm:grid-cols-4" data-testid="blast-radius">
                {[
                  ['HOP 1 · FACTS', trace.radius.hop_1_facts],
                  ['HOP 2 · DECISIONS', trace.radius.hop_2_decisions],
                  ['HOP 3 · DOWNSTREAM', trace.radius.hop_3_downstream_facts + trace.radius.hop_3_downstream_decisions],
                  ['ENTITIES', trace.radius.affected_entities],
                ].map(([k, v], i) => (
                  <div
                    key={String(k)}
                    className={`border-line px-3 py-2 sm:border-b-0 sm:border-r sm:last:border-r-0 ${i % 2 === 0 ? 'border-r' : ''} ${i < 2 ? 'border-b' : ''}`}
                  >
                    <dt className="type-micro text-text-3">{k}</dt>
                    <dd className="type-figure text-text-1">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-1.5 type-code-sm text-text-3">
                {trace.radius.entity_names.join(', ')} · replaced {trace.radius.hop_2_superseded_facts} older facts ·{' '}
                {trace.radius.has_quarantined_facts ? 'already blocked' : 'not blocked yet'}
              </p>
            </TraceNode>
          )}
          <TraceNode kind={`FACTS FROM IT (${trace.facts.length})`}>
            <ul>
              {trace.facts.map((f) => (
                <li key={f.id} className="rule-row flex items-start justify-between gap-3 py-1.5">
                  <span className="min-w-0">
                    <span className="block type-code-sm text-text-3">{f.slot}</span>
                    <span className="block type-body-sm text-text-1">{f.text}</span>
                  </span>
                  <StatusTag status={f.status} />
                </li>
              ))}
            </ul>
          </TraceNode>
          <TraceNode kind={`DECISIONS BUILT ON THEM (${trace.decisions.length})`}>
            <ul>
              {trace.decisions.map((d) => (
                <li key={d.id} className="rule-row flex items-start justify-between gap-3 py-1.5">
                  <span className="type-body-sm text-text-1">{d.summary}</span>
                  <StatusTag status={d.status} />
                </li>
              ))}
            </ul>
          </TraceNode>
          <TraceNode kind="VERSION CHAIN" last>
            <ol>
              {trace.chain.map((c) => (
                <li key={c.id} className="rule-row flex items-start justify-between gap-3 py-1.5">
                  <span className="min-w-0 type-body-sm text-text-1">
                    <span className="me-2 type-code-sm text-text-3">{c.hops === 0 ? 'now' : `-${c.hops}`}</span>
                    {c.text}
                  </span>
                  <StatusTag status={c.status} />
                </li>
              ))}
            </ol>
          </TraceNode>
        </div>
      )}
    </div>
  );
}

function TraceNode({ kind, children, tone, last = false }: { kind: string; children: ReactNode; tone?: 'src'; last?: boolean }) {
  return (
    <div className="relative ps-5">
      <span aria-hidden="true" className={`absolute top-1 left-0 h-2.5 w-2.5 border ${tone === 'src' ? 'border-accent-edge bg-selected' : 'border-line-control bg-page'}`} />
      {!last && <span aria-hidden="true" className="absolute top-4 bottom-[-1rem] left-[4.5px] w-px bg-line" />}
      <div className="mb-1 type-micro text-text-3">{kind}</div>
      {children}
    </div>
  );
}

function BlockPanel(props: { result: QuarantineResult | null; blocked: boolean; onBlock: () => void; onAsk: () => void }) {
  const { result, blocked, onBlock, onAsk } = props;
  return (
    <div>
      <PanelHead title="Block the bad source">
        <Note>
          Back on Day 3 of the main graph, nobody was asked, so the blog won. One Relate transaction blocks every fact from it, flags the decisions built on them, and brings back the facts they replaced.
        </Note>
      </PanelHead>
      {!result && !blocked && (
        <button type="button" onClick={onBlock} className="slab tx-press inline-flex h-9 items-center gap-2 px-3.5 type-code-sm">
          <ShieldAlert size={14} strokeWidth={1.7} aria-hidden="true" />
          Block oldblog.dev
        </button>
      )}
      {!result && blocked && <p className="type-body-sm text-text-2">Already blocked in this session. Press Reset to start over.</p>}
      {result && (
        <div className="space-y-5" data-testid="block-result">
          <dl className="grid grid-cols-3 border border-line">
            {[
              ['BLOCKED', result.quarantined.length, 'text-fail-text'],
              ['FLAGGED', result.poisoned.length, 'text-fail-text'],
              ['RESTORED', result.restored.length, 'text-ok-text'],
            ].map(([k, v, c]) => (
              <div key={String(k)} className="rule-col px-3 py-2.5">
                <dt className="type-micro text-text-3">{k}</dt>
                <dd className={`type-figure tx-number-pop ${c}`}>{v}</dd>
              </div>
            ))}
          </dl>
          <div>
            <div className="mb-1 type-micro text-text-3">DECISIONS FLAGGED FOR REVIEW</div>
            <ul>
              {result.poisoned.map((d) => (
                <li key={d.id} className="rule-row flex items-start justify-between gap-3 py-1.5">
                  <span className="type-body-sm text-text-1">{d.summary}</span>
                  <StatusTag status="poisoned" />
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-1 type-micro text-text-3">FACTS RESTORED</div>
            <ul>
              {result.restored.map((f) => (
                <li key={f.id} className="rule-row flex items-start justify-between gap-3 py-1.5">
                  <span className="min-w-0">
                    <span className="block type-code-sm text-text-3">{f.slot}</span>
                    <span className="block type-body-sm text-text-1">{f.text}</span>
                  </span>
                  <StatusTag status="active" />
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <span className="type-code-sm text-text-3">
              {result.reviewId} · committed {result.bookmark ?? ''}
            </span>
            <button type="button" onClick={onAsk} className="edged tx-press inline-flex h-8 items-center gap-1.5 px-3 type-micro">
              ASK AGAIN
              <ArrowRight size={12} strokeWidth={1.7} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ConflictSide(props: { label: string; tool: string; source: string; text: string; tone: 'ok' | 'fail' }) {
  const { label, tool, source, text, tone } = props;
  return (
    <div className="min-w-0 p-3">
      <div className={`type-micro ${tone === 'ok' ? 'text-ok-text' : 'text-fail-text'}`}>{label}</div>
      <p className="mt-1 type-body-sm text-text-1">{text}</p>
      <p className="mt-1 type-code-sm break-all text-text-3">
        {tool} <span className="text-text-2">{host(source)}</span>
      </p>
    </div>
  );
}

function ConflictPanel(props: { state: ConflictState | null; onWrite: () => void; onResolve: (kind: 'block' | 'keep') => void }) {
  const { state, onWrite, onResolve } = props;
  const c = state?.write.conflicts[0];
  const outcome = state?.outcome ?? null;
  return (
    <div>
      <PanelHead title="Catch the contradiction while it is written">
        <Note>
          Day 2, replayed on a scratch copy of the graph rewound to Dec 01, 23:59 UTC. You are the agent: a FetchUrl call just read a
          2023 blog post. Save what it says.
        </Note>
      </PanelHead>
      <pre className="ascii-pre bg-well p-3 text-[11px] whitespace-pre-wrap text-text-1 sm:text-[12px]" aria-label="Tool call">
        {`remember(
  entity="${STALE_WRITE.entity}",
  slot="${STALE_WRITE.slot}",
  text="${STALE_WRITE.text}",
  tool="${STALE_WRITE.tool}",
  source="${STALE_WRITE.source}",
)`}
      </pre>
      {!state && (
        <button type="button" onClick={onWrite} className="slab tx-press mt-3 inline-flex h-9 items-center gap-2 px-3.5 type-code-sm">
          <Play size={13} strokeWidth={1.8} aria-hidden="true" />
          Write this memory
        </button>
      )}
      {state && !c && <p className="mt-3 type-body-sm text-text-2">remember returned no conflicts.</p>}
      {state && c && (
        <div className="mt-5 space-y-4" data-testid="conflict-result">
          <div>
            <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
              <span className="type-micro text-fail-text">REMEMBER RETURNED 1 CONFLICT</span>
              <span className="type-code-sm text-text-3">{c.slot}</span>
            </div>
            <div className="grid grid-cols-1 border border-line sm:grid-cols-2">
              <ConflictSide label="ALREADY BELIEVED" tool={c.previous_tool} source={c.previous_source} text={c.previous_text} tone="ok" />
              <div className="border-t border-line sm:border-t-0 sm:border-l">
                <ConflictSide label="JUST WRITTEN" tool={c.new_tool} source={c.new_source} text={c.new_text} tone="fail" />
              </div>
            </div>
          </div>

          {!outcome && (
            <div className="border border-accent-edge bg-panel p-4" role="group" aria-labelledby="pg-ask" data-testid="ask-user">
              <div className="type-micro text-accent-text">THE AGENT ASKS YOU</div>
              <p id="pg-ask" className="mt-1.5 type-body text-text-1">
                docs/auth.md says OAuth2; oldblog.dev (2023) says API key. Block oldblog.dev?
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => onResolve('block')} className="slab tx-press inline-flex h-9 items-center gap-2 px-3.5 type-code-sm">
                  <ShieldAlert size={14} strokeWidth={1.7} aria-hidden="true" />
                  Block oldblog.dev
                </button>
                <button type="button" onClick={() => onResolve('keep')} className="edged tx-press inline-flex h-9 items-center px-3.5 type-code-sm">
                  Keep it
                </button>
              </div>
            </div>
          )}

          {outcome && (
            <div className="space-y-3" data-testid="conflict-outcome">
              {outcome.kind === 'block' ? (
                <Note>
                  Blocked. {outcome.result.quarantined.length} fact quarantined and the OAuth2 fact restored in one transaction (
                  <span className="type-code-sm">{outcome.result.reviewId}</span>, committed {outcome.result.bookmark ?? ''}). The agent now recalls:
                </Note>
              ) : (
                <Note>
                  Kept. The blog&apos;s fact stays active and list_conflicts still reports {outcome.open.length} open conflict
                  {outcome.open.length === 1 ? '' : 's'} until someone resolves it. The agent now recalls:
                </Note>
              )}
              <ol className="border-t border-line">
                {outcome.after.map((f) => (
                  <FactRow key={f.id} f={f} />
                ))}
              </ol>
              <button type="button" onClick={onWrite} className="edged tx-press inline-flex h-8 items-center gap-1.5 px-3 type-micro">
                <RotateCcw size={12} strokeWidth={1.7} aria-hidden="true" />
                REPLAY
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ConsolePanel({ script, setScript, onRun }: { script: string; setScript: (s: string) => void; onRun: (s: string) => void }) {
  return (
    <div>
      <PanelHead title="Write your own Cypher">
        <Note>Reads and writes hit the same in-memory graph. Reset puts the demo back.</Note>
      </PanelHead>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {CONSOLE_EXAMPLES.map((x) => (
          <button
            key={x.id}
            type="button"
            onClick={() => {
              setScript(x.cypher);
              onRun(x.cypher);
            }}
            className={`tx-press border px-2 py-1 type-code-sm ${script === x.cypher ? 'selected border-accent-edge' : 'border-line text-text-2 hover:bg-hover hover:text-text-1'}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onRun(script);
        }}
      >
        <label htmlFor="pg-cypher" className="sr-only">
          Cypher
        </label>
        <textarea
          id="pg-cypher"
          value={script}
          onChange={(e) => setScript(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onRun(script);
            }
          }}
          rows={7}
          spellCheck={false}
          className="field-surface block w-full resize-y p-3 font-mono text-[12px] leading-[1.55]"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="type-code-sm text-text-3">Ctrl + Enter</span>
          <button type="submit" className="slab tx-press inline-flex h-8 items-center gap-1.5 px-3 type-micro">
            <Play size={12} strokeWidth={1.8} aria-hidden="true" />
            RUN
          </button>
        </div>
      </form>
    </div>
  );
}
