import { useEffect, useRef, useState } from 'react';
import { formatStoreLabel, type GraphResponse, type HealthResponse } from '@/api';
import {
  ArrowRight,
  ArrowUpRight,
  Branch,
  Checkmark,
  Code,
  Copy,
  DataBase,
  Flow,
  Icon,
  Lightning,
  ServerDns,
  Terminal,
} from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { CodeBlock } from '@/components/sodium/ui/code-block';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleGroup,
  CollapsibleTrigger,
} from '@/components/sodium/ui/collapsible';
import { Status, StatusMark } from '@/components/sodium/ui/status';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/sodium/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/sodium/ui/tabs';
import { Tag } from '@/components/sodium/ui/tag';
import { cn } from '@/lib/sodium/utils';

interface OverviewProps {
  theme: 'dark' | 'light';
  health: HealthResponse | null;
  graph: GraphResponse | null;
  loading: boolean;
  error: string | null;
  onOpenDebugger: () => void;
  onOpenSwitcher: () => void;
  onOpenAgentModal: () => void;
}

interface IntegrationTarget {
  name: string;
  config: string;
  icon: typeof ServerDns;
}

interface ArtifactRow {
  role: string;
  path: string;
}

interface SchemaRow {
  edge: string;
  pattern: string;
  meaning: string;
}

interface UsageMode {
  title: string;
  command: string;
  body: string;
  flow: [string, string, string];
  icon: typeof ServerDns;
}

interface QuickStartTab {
  value: string;
  label: string;
  variant?: 'block' | 'command';
  language?: 'json' | 'bash' | 'python';
  filename?: string;
  copyLabel: string;
  code: string;
}

interface ComparisonRow {
  system: string;
  tag?: string;
  storage: string;
  extraction: string;
  temporal: string;
}

interface FaqItem {
  value: string;
  trigger: string;
  summary: string;
  answer: string;
}

const INTEGRATIONS: IntegrationTarget[] = [
  { name: 'MCP server', config: 'stdio + HTTP proxy', icon: ServerDns },
  { name: 'Claude Code', config: '.mcp.json + CLAUDE.md', icon: Terminal },
  { name: 'Cursor', config: '.cursor/mcp.json', icon: Code },
  { name: 'Windsurf', config: '.windsurfrules', icon: Flow },
  { name: 'Gemini CLI', config: '.gemini/settings.json', icon: Lightning },
  { name: 'Codex / Antigravity', config: 'AGENTS.md + SKILL.md', icon: Branch },
];

const PROJECT_ARTIFACTS: ArtifactRow[] = [
  { role: 'store', path: './strata.rl' },
  { role: 'mcp', path: '.mcp.json' },
  { role: 'cursor', path: '.cursor/mcp.json' },
  { role: 'guide', path: 'SKILL.md' },
];

const GRAPH_SCHEMA_ROWS: SchemaRow[] = [
  {
    edge: 'ABOUT',
    pattern: 'Fact -> Entity',
    meaning: 'Binds each fact to a canonical service or module',
  },
  {
    edge: 'FROM',
    pattern: 'Fact -> Episode',
    meaning: 'Records the tool call, file path, or URL behind the fact',
  },
  {
    edge: 'SUPERSEDES',
    pattern: 'Fact -> Fact',
    meaning: 'Chains newer versions to older ones without deleting history',
  },
  {
    edge: 'BASED_ON / REJECTS',
    pattern: 'Decision / Review -> Fact',
    meaning: 'Tracks decision blast radius and human quarantine rollbacks',
  },
];

const USAGE_MODES: UsageMode[] = [
  {
    title: 'MCP server',
    command: 'strata mcp',
    body: 'Exposes five stdio tools: strata_remember, strata_recall, strata_record_decision, strata_trace, and strata_quarantine. Proxies over HTTP when strata serve is running so writers never collide.',
    flow: ['Agent', 'strata mcp', 'strata.rl'],
    icon: ServerDns,
  },
  {
    title: 'Shell CLI',
    command: 'strata recall',
    body: 'JSON commands for terminal workflows, git hooks, and scripts. Record facts, query historical state with --as-of, trace lineage, or quarantine an episode in one command.',
    flow: ['Shell', 'strata CLI', 'JSON'],
    icon: Terminal,
  },
  {
    title: 'Live debugger',
    command: 'strata',
    body: 'Opens this web UI on your active .rl store. Scrub Belief vs Truth across time, compare superseding diffs, inspect decision blast radius, and switch local .rl files live.',
    flow: ['Browser', 'strata serve', '.rl store'],
    icon: DataBase,
  },
];

const MCP_SNIPPET = `{
  "mcpServers": {
    "strata": {
      "command": "strata",
      "args": ["mcp"]
    }
  }
}`;

const QUICK_START_TABS: QuickStartTab[] = [
  {
    value: 'install',
    label: 'Quick install',
    variant: 'command',
    copyLabel: 'install commands',
    code: ['pip install strata-db', 'strata install', 'strata'].join('\n'),
  },
  {
    value: 'claude',
    label: 'Claude Code',
    language: 'json',
    filename: '.mcp.json',
    copyLabel: 'Claude Code config',
    code: MCP_SNIPPET,
  },
  {
    value: 'cursor',
    label: 'Cursor',
    language: 'json',
    filename: '.cursor/mcp.json',
    copyLabel: 'Cursor config',
    code: MCP_SNIPPET,
  },
  {
    value: 'windsurf',
    label: 'Windsurf',
    language: 'json',
    filename: 'mcp_config.json',
    copyLabel: 'Windsurf config',
    code: MCP_SNIPPET,
  },
  {
    value: 'gemini',
    label: 'Gemini CLI',
    language: 'json',
    filename: '.gemini/settings.json',
    copyLabel: 'Gemini CLI config',
    code: MCP_SNIPPET,
  },
  {
    value: 'cli',
    label: 'CLI',
    language: 'bash',
    filename: 'strata-cli.sh',
    copyLabel: 'CLI commands',
    code: [
      'strata remember \\',
      '  --entity BillingAPI \\',
      '  --slot billing/timeout \\',
      '  --text "Use 15s request timeout" \\',
      '  --tool Read \\',
      '  --source docs/billing.md',
      '',
      'strata recall --entity BillingAPI',
      'strata trace <decision_or_fact_id>',
      'strata quarantine <episode_or_fact_id> --reason "Stale doc revision"',
    ].join('\n'),
  },
  {
    value: 'python',
    label: 'Python API',
    language: 'python',
    filename: 'example.py',
    copyLabel: 'Python example',
    code: [
      'from strata import StrataStore',
      '',
      'with StrataStore("./strata.rl") as store:',
      '    saved = store.remember(',
      '        entity="BillingAPI",',
      '        slot="billing/timeout",',
      '        text="Use 15s request timeout",',
      '        tool="Read",',
      '        source="docs/billing.md",',
      '    )',
      '    dec = store.record_decision(',
      '        summary="Set billing client timeout to 15s",',
      '        fact_ids=[saved["fact_id"]],',
      '    )',
      '    facts = store.recall(entity="BillingAPI")',
      '    lineage = store.trace(dec["decision_id"])',
    ].join('\n'),
  },
];

const COMPARISON_ROWS: ComparisonRow[] = [
  {
    system: 'Strata',
    tag: 'Embedded',
    storage: 'Single local .rl file (Relate)',
    extraction: 'Uses your active agent ($0 extra)',
    temporal: 'Belief vs Truth + 1-click quarantine',
  },
  {
    system: 'Mem0 OSS',
    storage: 'Vector DB plus optional graph DB',
    extraction: 'Extra LLM call per turn',
    temporal: 'No bitemporal quarantine',
  },
  {
    system: 'Supermemory',
    storage: 'Hosted cloud service',
    extraction: 'Cloud-managed pipeline',
    temporal: 'Cloud-only, no local .rl file',
  },
  {
    system: 'Graphiti',
    storage: 'External Neo4j or FalkorDB server',
    extraction: 'Extra LLM entity extraction',
    temporal: 'Temporal edges, no 1-click rollback',
  },
];

const FAQ_ITEMS: FaqItem[] = [
  {
    value: 'single-file',
    trigger: 'Single-file Relate store',
    summary: 'Why one .rl file instead of a server or cloud API?',
    answer:
      'Strata runs on embedded Relate by Neo4j, so your entire memory graph lives in ./strata.rl inside your repo. You can inspect it offline, back it up like any file, or keep separate stores per project without managing Docker containers or API keys.',
  },
  {
    value: 'single-writer',
    trigger: 'Single-writer lock and proxy',
    summary: 'How do strata serve and strata mcp share ./strata.rl?',
    answer:
      'Relate allows one active writer per .rl file. When strata serve is already running, strata mcp and CLI commands detect the local server and proxy reads and writes over HTTP automatically, avoiding storage-locked errors.',
  },
  {
    value: 'belief-vs-truth',
    trigger: 'Belief vs Truth timeline',
    summary: 'What is the difference between Belief and Truth mode?',
    answer:
      'Belief mode shows what the agent thought was true at a past timestamp, before later corrections or quarantines arrived. Truth mode shows what was actually valid at that timestamp after applying later reviews, so you can pinpoint when context drifted.',
  },
  {
    value: 'quarantine-rollback',
    trigger: 'One-click quarantine rollback',
    summary: 'What happens when you quarantine a bad episode or fact?',
    answer:
      'Strata records a Review node with REJECTS edges to every fact from the bad source episode, marks dependent decisions as poisoned, and restores the prior superseded fact to active. History stays intact in the graph for auditing.',
  },
  {
    value: 'zero-extra-llm',
    trigger: 'Zero extra LLM calls',
    summary: 'Does Strata run background LLM extraction on every turn?',
    answer:
      'No. Your coding agent already understands the code it reads, so it calls strata_remember directly through MCP or the CLI with structured entity, slot, tool, and source fields. That keeps memory writes fast, deterministic, and free of extra token charges.',
  },
  {
    value: 'switch-stores',
    trigger: 'Switching local .rl files',
    summary: 'How do I inspect another repository\u2019s ./strata.rl store?',
    answer:
      'Click the active store chip in the header or Switch .rl on this page to open any existing .rl file on your machine via POST /api/open. Strata validates and probes the target file before closing the previous store, keeping your current store intact if the target is missing or locked.',
  },
];

const RULER_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

const RULER_MARKERS: Record<0 | 1 | 2 | 3, { slot: number; status: 'ok' | 'fail' | 'warn' }> = {
  0: { slot: 2, status: 'ok' },
  1: { slot: 9, status: 'fail' },
  2: { slot: 4, status: 'warn' },
  3: { slot: 8, status: 'ok' },
};

function RulerDivider({ variant }: { variant: 0 | 1 | 2 | 3 }) {
  const marker = RULER_MARKERS[variant];
  return (
    <div
      aria-hidden="true"
      className="grid h-8 grid-cols-12 border-b border-line bg-panel"
    >
      {RULER_SLOTS.map((slot) => (
        <div
          key={slot}
          className={cn(
            'flex items-center justify-center border-line-faint',
            slot < 11 ? 'border-r' : 'border-r-0',
          )}
        >
          {slot === marker.slot ? <StatusMark status={marker.status} /> : null}
        </div>
      ))}
    </div>
  );
}

function HeroStrataBackdrop({
  theme,
  variant = 'hero',
}: {
  theme: 'dark' | 'light';
  variant?: 'hero' | 'closing';
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const scope = canvas.closest<HTMLElement>('.sodium') ?? document.documentElement;
      const styles = getComputedStyle(scope);
      const lineFaint = styles.getPropertyValue('--line-faint').trim() || 'currentColor';
      const line = styles.getPropertyValue('--line').trim() || 'currentColor';
      const text3 = styles.getPropertyValue('--text-3').trim() || 'currentColor';
      const accent = styles.getPropertyValue('--accent').trim() || 'currentColor';

      const w = rect.width;
      const h = rect.height;
      const spacing = 7;

      for (let x = 0; x < w; x += spacing) {
        const nx = x / w;
        const fade =
          variant === 'hero'
            ? Math.max(0, Math.min(1, (nx - 0.24) / 0.65))
            : Math.max(0, Math.min(1, Math.abs(nx - 0.5) * 2.1 - 0.22));
        if (fade <= 0.02) continue;

        ctx.save();
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.55 : 0.45);
        ctx.fillStyle = lineFaint;
        ctx.fillRect(x, 0, 1, h);

        const waveA =
          Math.sin(nx * 7.4 + 0.6) * 0.14 +
          Math.cos(nx * 16.2 - 0.9) * 0.07 +
          Math.sin(nx * 31.0) * 0.025;
        const waveB =
          Math.cos(nx * 5.8 + 1.9) * 0.12 +
          Math.sin(nx * 13.5 + 0.4) * 0.06;

        const band1Top = Math.round((0.18 + waveA) * h);
        const band1Height = Math.max(18, Math.round((0.42 + waveB * 0.6) * h));
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.85 : 0.65);
        ctx.fillStyle = line;
        ctx.fillRect(x, band1Top, 1, band1Height);

        const ridgeTop = Math.round((0.36 + waveB) * h);
        const ridgeHeight = Math.max(10, Math.round((0.16 + Math.abs(waveA) * 0.5) * h));
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.32 : 0.22);
        ctx.fillStyle = text3;
        ctx.fillRect(x, ridgeTop, 1, ridgeHeight);

        ctx.restore();
      }

      const accentColumns = variant === 'hero' ? [0.64, 0.78, 0.91] : [0.14, 0.86];
      accentColumns.forEach((pos, idx) => {
        const cx = Math.floor((pos * w) / spacing) * spacing;
        const cy = Math.round((0.26 + idx * 0.22) * h);
        ctx.save();
        ctx.globalAlpha = theme === 'dark' ? 0.55 : 0.45;
        ctx.fillStyle = idx === 1 || variant === 'closing' ? accent : text3;
        ctx.fillRect(cx, cy, 1, 14);
        ctx.restore();
      });
    };

    const rafId = requestAnimationFrame(draw);
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [theme, variant]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

export function Overview({
  theme,
  health,
  graph,
  loading,
  error,
  onOpenDebugger,
  onOpenSwitcher,
  onOpenAgentModal,
}: OverviewProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopyInstall = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText('strata install').catch(() => {
        // ignore clipboard permission rejections in headless previews
      });
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1600);
  };

  const counts = graph?.counts;
  const totalDecisions = counts ? counts.decisions_ok + counts.decisions_poisoned : 0;
  const isConnected = Boolean(health?.db_path && !error);
  const isEmptyStore = Boolean(isConnected && graph && graph.nodes.length === 0);

  return (
    <main className="border border-line bg-page">
      {/* Band 1: Hero */}
      <section aria-label="Strata overview">
        <div className="relative overflow-hidden border-b border-line px-6 py-12 sm:px-10 sm:py-16">
          <HeroStrataBackdrop theme={theme} variant="hero" />

          <div className="relative z-10 flex max-w-256 flex-col items-start gap-5">
            <h2 className="type-title text-text-1 md:type-display">
              Local memory for coding agents.
              <br />
              See, rewind, and undo mistakes.
            </h2>

            <p className="max-w-2xl type-body text-text-2">
              Store agent facts and tool sources in one local Relate .rl file, then rewind or
              quarantine mistakes.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Button size="lg" onClick={onOpenDebugger}>
                Open live debugger
                <Icon icon={ArrowRight} size={16} />
              </Button>

              <Button variant="secondary" size="lg" onClick={handleCopyInstall}>
                <Icon icon={copied ? Checkmark : Copy} size={16} />
                {copied ? 'Copied: strata install' : 'Copy: strata install'}
              </Button>
            </div>
            <span role="status" className="sr-only">
              {copied ? 'Copied strata install to clipboard' : ''}
            </span>
          </div>
        </div>

        {/* Band 2a: Live Store Telemetry Strip */}
        <div className="flex flex-col gap-3 border-b border-line bg-panel px-6 py-4 sm:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Status
                size="sm"
                status={error ? 'fail' : isConnected ? 'ok' : loading ? 'running' : 'idle'}
              >
                {error ? 'Offline' : isConnected ? 'Live store' : loading ? 'Connecting' : 'Idle'}
              </Status>
              <span
                className="truncate type-code-sm text-text-1"
                title={health?.db_path ?? undefined}
              >
                {health?.db_path ?? 'No local .rl store connected'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-baseline gap-1.5">
                  <span className="type-micro text-text-3">Active facts</span>
                  <span className="type-code-sm text-ok-text">
                    {counts ? counts.facts_active : 0}
                  </span>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="type-micro text-text-3">Episodes</span>
                  <span className="type-code-sm text-text-1">{counts ? counts.episodes : 0}</span>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="type-micro text-text-3">Decisions</span>
                  <span className="type-code-sm text-text-1">{totalDecisions}</span>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className="type-micro text-text-3">Quarantined</span>
                  <span
                    className={
                      counts && counts.facts_quarantined > 0
                        ? 'type-code-sm text-fail-text'
                        : 'type-code-sm text-text-2'
                    }
                  >
                    {counts ? counts.facts_quarantined : 0}
                  </span>
                </div>
              </div>

              <Button variant="secondary" size="sm" onClick={onOpenSwitcher}>
                <Icon icon={DataBase} size={14} />
                Switch .rl
              </Button>
            </div>
          </div>

          {isEmptyStore ? (
            <p className="type-caption text-text-2">
              {formatStoreLabel(health?.db_path)} has no recorded memories yet. Run{' '}
              <code>strata install</code> in a project and work with your coding agent, or switch
              to another <code>.rl</code> file.
            </p>
          ) : error && !graph ? (
            <p className="type-caption text-text-2">
              Run <code>strata</code> in your project directory to connect your local{' '}
              <code>.rl</code> store and see live stats.
            </p>
          ) : null}
        </div>
      </section>

      {/* Band 2b: Integrates With 3x2 Hairline Grid */}
      <section aria-label="Agent integrations">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 py-5 sm:px-10">
          <div className="flex flex-col gap-1">
            <span className="type-micro text-text-3">Integrates with</span>
            <h3 className="type-heading text-text-1">Works where you work.</h3>
          </div>
          <span className="inline-flex items-center gap-2 type-micro text-text-3">
            <StatusMark status="ok" />
            One command: strata install
          </span>
        </div>

        <ul className="grid grid-cols-2 border-b border-line sm:grid-cols-3">
          {INTEGRATIONS.map((item, idx) => (
            <li
              key={item.name}
              className={cn(
                'flex flex-col items-center justify-center gap-2 border-line px-6 py-7 text-center',
                idx < 4 ? 'border-b' : 'border-b-0',
                idx < 3 ? 'sm:border-b' : 'sm:border-b-0',
                idx % 2 === 0 ? 'border-r' : 'border-r-0',
                idx % 3 !== 2 ? 'sm:border-r' : 'sm:border-r-0',
              )}
            >
              <Icon icon={item.icon} size={20} className="text-text-2" />
              <span className="type-heading-sm text-text-1">{item.name}</span>
              <span className="type-micro text-text-3">{item.config}</span>
            </li>
          ))}
        </ul>
      </section>

      <RulerDivider variant={0} />

      {/* Band 3: Architecture and How Strata Works (2-Row Hairlined Bento) */}
      <section aria-label="How Strata works">
        {/* Row 1: 3 Hairline Cells */}
        <div className="grid grid-cols-1 border-b border-line lg:grid-cols-3">
          <div className="flex flex-col justify-between gap-4 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2">
              <span className="type-micro text-text-3">How it works</span>
              <h3 className="type-heading text-text-1">
                Graph memory with full tool provenance.
              </h3>
              <p className="type-body-sm text-text-2">
                Strata stores every fact, source episode, and code decision in{' '}
                <code>./strata.rl</code>, an embedded Relate graph file on your machine.
              </p>
            </div>
            <div className="flex items-center gap-2 pt-2">
              <StatusMark status="ok" />
              <span className="type-micro text-text-3">Embedded Relate graph engine</span>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">1. Install once in your repo</h4>
              <p className="type-body-sm text-text-2">
                Run <code>pip install strata-db &amp;&amp; strata install</code> in your project
                folder. Strata creates <code>./strata.rl</code>, writes <code>SKILL.md</code>, and
                merges MCP configs for detected agents.
              </p>
            </div>

            <div className="border border-line bg-well">
              <div className="flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
                <span className="type-micro text-text-3">Project artifacts</span>
                <span className="type-code-sm text-text-2">strata install</span>
              </div>
              <ul>
                {PROJECT_ARTIFACTS.map((row) => (
                  <li
                    key={row.role}
                    className="rule-row flex items-center justify-between gap-3 px-3 py-1.5"
                  >
                    <span className="type-micro text-text-3">{row.role}</span>
                    <span className="type-code-sm text-text-1">{row.path}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 p-6 sm:p-8">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">2. Keep provenance as you code</h4>
              <p className="type-body-sm text-text-2">
                As your agent reads files or fetches docs, Strata links each Fact to its source
                Episode via <code>FROM</code> and appends <code>SUPERSEDES</code> edges instead of
                overwriting history.
              </p>
            </div>

            <div className="grid grid-cols-2 border border-line bg-well">
              <div className="flex flex-col gap-1 border-r border-line p-3">
                <span className="type-micro text-text-3">Source link</span>
                <span className="type-code-sm text-text-1">Fact -&gt; Episode</span>
                <span className="type-caption text-text-2">FROM (tool, source, time)</span>
              </div>
              <div className="flex flex-col gap-1 p-3">
                <span className="type-micro text-text-3">Version chain</span>
                <span className="type-code-sm text-text-1">Fact -&gt; Fact</span>
                <span className="type-caption text-text-2">SUPERSEDES (history kept)</span>
              </div>
            </div>
          </div>
        </div>

        {/* Row 2: 1/3 + 2/3 Hairlined Bento */}
        <div className="grid grid-cols-1 border-b border-line lg:grid-cols-12">
          <div className="flex flex-col justify-between gap-4 border-b border-line p-6 sm:p-8 lg:col-span-4 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">3. Rewind and quarantine mistakes</h4>
              <p className="type-body-sm text-text-2">
                Scrub the timeline between Belief and Truth to inspect what the agent saw, trace
                affected decisions, and restore the prior valid fact in one click.
              </p>
            </div>

            <div className="border border-line bg-well">
              <div className="rule-row flex items-center justify-between gap-2 px-3 py-2">
                <Status size="sm" status="ok">
                  Active
                </Status>
                <span className="type-caption text-text-2">Current valid fact</span>
              </div>
              <div className="rule-row flex items-center justify-between gap-2 px-3 py-2">
                <Status size="sm" status="idle">
                  Superseded
                </Status>
                <span className="type-caption text-text-2">Replaced, kept in history</span>
              </div>
              <div className="rule-row flex items-center justify-between gap-2 px-3 py-2">
                <Status size="sm" status="fail">
                  Quarantined
                </Status>
                <span className="type-caption text-text-2">Rejected source, rolled back</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 p-6 sm:p-8 lg:col-span-8">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">Bitemporal graph model</h4>
              <p className="type-body-sm text-text-2">
                Five node types and four provenance edges keep agent state inspectable with plain
                Cypher.
              </p>
            </div>

            <div className="border border-line bg-well">
              <ul>
                {GRAPH_SCHEMA_ROWS.map((row) => (
                  <li
                    key={row.edge}
                    className="rule-row grid grid-cols-1 gap-1 px-3 py-2.5 sm:grid-cols-12 sm:items-center sm:gap-3"
                  >
                    <span className="type-micro text-text-1 sm:col-span-3">{row.edge}</span>
                    <span className="type-code-sm text-text-2 sm:col-span-4">{row.pattern}</span>
                    <span className="type-caption text-text-2 sm:col-span-5">{row.meaning}</span>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-panel px-3 py-2">
                <span className="type-micro text-text-3">Active store counts</span>
                <div className="flex flex-wrap items-center gap-4">
                  <span className="flex items-baseline gap-1.5">
                    <span className="type-micro text-text-3">Entities</span>
                    <span className="type-code-sm text-text-1">{counts ? counts.entities : 0}</span>
                  </span>
                  <span className="flex items-baseline gap-1.5">
                    <span className="type-micro text-text-3">Episodes</span>
                    <span className="type-code-sm text-text-1">{counts ? counts.episodes : 0}</span>
                  </span>
                  <span className="flex items-baseline gap-1.5">
                    <span className="type-micro text-text-3">Active facts</span>
                    <span className="type-code-sm text-ok-text">
                      {counts ? counts.facts_active : 0}
                    </span>
                  </span>
                  <span className="flex items-baseline gap-1.5">
                    <span className="type-micro text-text-3">Decisions</span>
                    <span className="type-code-sm text-text-1">{totalDecisions}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Best way to use it strip */}
        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-6 py-3.5 sm:px-10">
          <Tag variant="neutral" size="sm">
            Best way to use it
          </Tag>
          <p className="type-body-sm text-text-2">
            Run <code>strata install</code> once per repository so each project keeps its own{' '}
            <code>./strata.rl</code> file. Open <code>strata</code> whenever you want to inspect
            what your agent learned or roll back a wrong assumption.
          </p>
        </div>
      </section>

      <RulerDivider variant={1} />

      {/* Band 4: Usage Modes (3-Column Hairline Grid) */}
      <section aria-label="Usage modes">
        <div className="flex flex-col gap-1 border-b border-line px-6 py-6 sm:px-10">
          <span className="type-micro text-text-3">Usage modes</span>
          <h3 className="type-heading text-text-1">Pick how your agent uses Strata.</h3>
          <p className="type-body-sm text-text-2">
            Every interface reads and writes the same local <code>./strata.rl</code> graph file.
          </p>
        </div>

        <div className="grid grid-cols-1 border-b border-line lg:grid-cols-3">
          {USAGE_MODES.map((mode, idx) => (
            <div
              key={mode.title}
              className={cn(
                'flex flex-col justify-between gap-5 border-line p-6 sm:p-8',
                idx < 2 ? 'border-b lg:border-r lg:border-b-0' : '',
              )}
            >
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-text-1">
                    <Icon icon={mode.icon} size={16} className="text-text-3" />
                    <h4 className="type-heading-sm text-text-1">{mode.title}</h4>
                  </span>
                  <span className="type-code-sm text-text-3">{mode.command}</span>
                </div>
                <p className="type-body-sm text-text-2">{mode.body}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 border border-line bg-well px-3 py-2.5">
                <span className="type-code-sm text-text-2">{mode.flow[0]}</span>
                <Icon icon={ArrowRight} size={14} className="text-text-3" />
                <span className="type-code-sm text-text-1">{mode.flow[1]}</span>
                <Icon icon={ArrowRight} size={14} className="text-text-3" />
                <span className="type-code-sm text-text-2">{mode.flow[2]}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <RulerDivider variant={2} />

      {/* Band 5: Quick Start (7 Tabs + Sodium CodeBlock) */}
      <section aria-label="Quick start" className="flex flex-col gap-5 border-b border-line p-6 sm:p-10">
        <div className="flex flex-col gap-1">
          <span className="type-micro text-text-3">Quick start</span>
          <h3 className="type-heading text-text-1">Works with the agents you already use.</h3>
          <p className="max-w-2xl type-body-sm text-text-2">
            Run <code>strata install</code> for automatic project setup, or add the config directly
            to your editor, shell, or Python code.
          </p>
        </div>

        <Tabs defaultValue="install">
          <TabsList>
            {QUICK_START_TABS.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>

          {QUICK_START_TABS.map((tab) => (
            <TabsContent key={tab.value} value={tab.value}>
              <CodeBlock
                variant={tab.variant ?? 'block'}
                language={tab.language}
                filename={tab.filename}
                copyLabel={tab.copyLabel}
                code={tab.code}
              />
            </TabsContent>
          ))}
        </Tabs>
      </section>

      <RulerDivider variant={3} />

      {/* Band 6: Why Strata (4-Row Comparison Table) */}
      <section aria-label="Why Strata" className="flex flex-col gap-5 border-b border-line p-6 sm:p-10">
        <div className="flex flex-col gap-1">
          <span className="type-micro text-text-3">Why Strata</span>
          <h3 className="type-heading text-text-1">
            Local graph memory without running a database server.
          </h3>
          <p className="max-w-2xl type-body-sm text-text-2">
            Strata embeds Relate by Neo4j in a single local <code>.rl</code> file. Your coding
            agent records facts during normal tool use, so you skip hosted accounts and extra LLM
            extraction bills.
          </p>
        </div>

        <Table size="sm" aria-label="Why Strata comparison">
          <TableHeader>
            <TableRow>
              <TableHead>System</TableHead>
              <TableHead>Storage and setup</TableHead>
              <TableHead>Extraction cost</TableHead>
              <TableHead>Time-travel and rollback</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {COMPARISON_ROWS.map((row) => (
              <TableRow key={row.system}>
                <TableCell>
                  <span className="inline-flex items-center gap-2">
                    <span>{row.system}</span>
                    {row.tag ? (
                      <Tag variant="ok" size="sm">
                        {row.tag}
                      </Tag>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell>{row.storage}</TableCell>
                <TableCell>{row.extraction}</TableCell>
                <TableCell>{row.temporal}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {/* Band 7: Frequently Asked Questions (6 Sodium Collapsible items) */}
      <section
        aria-label="Frequently asked questions"
        className="flex flex-col gap-5 border-b border-line p-6 sm:p-10"
      >
        <div className="flex flex-col gap-1">
          <span className="type-micro text-text-3">FAQ</span>
          <h3 className="type-heading text-text-1">Frequently asked questions.</h3>
        </div>

        <CollapsibleGroup variant="plain" multiple>
          {FAQ_ITEMS.map((item) => (
            <Collapsible key={item.value} value={item.value}>
              <CollapsibleTrigger summary={item.summary}>{item.trigger}</CollapsibleTrigger>
              <CollapsibleContent>
                <p>{item.answer}</p>
              </CollapsibleContent>
            </Collapsible>
          ))}
        </CollapsibleGroup>
      </section>

      {/* Band 8: Closing CTA + Minimal Footer */}
      <section
        aria-label="Get started"
        className="relative overflow-hidden border-b border-line px-6 py-14 text-center sm:px-10 sm:py-16"
      >
        <HeroStrataBackdrop theme={theme} variant="closing" />

        <div className="relative z-10 mx-auto flex max-w-2xl flex-col items-center gap-4">
          <h3 className="type-heading text-text-1 md:type-title">
            Inspect your agent&apos;s memory graph right now.
          </h3>
          <p className="max-w-xl type-body text-text-2">
            Open the live debugger on your active store, or switch to any local <code>.rl</code>{' '}
            file on your machine.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <Button size="lg" onClick={onOpenDebugger}>
              Open live debugger
              <Icon icon={ArrowRight} size={16} />
            </Button>
            <Button variant="secondary" size="lg" onClick={onOpenSwitcher}>
              <Icon icon={DataBase} size={16} />
              Switch .rl store
            </Button>
          </div>
        </div>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-4 bg-panel px-6 py-5 sm:px-10">
        <div className="flex flex-wrap items-center gap-3">
          <span className="type-code text-text-1">Strata</span>
          <Tag variant="neutral" size="sm">
            Apache-2.0
          </Tag>
          <span className="type-caption text-text-2">
            Built for the Relate by Neo4j Hackathon
          </span>
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onOpenDebugger}>
            Debugger
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenAgentModal}>
            Connect agent
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenSwitcher}>
            Switch .rl
          </Button>
          <Button
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={
              <a
                href="https://github.com/dhruvil-codes/strata"
                target="_blank"
                rel="noreferrer"
              />
            }
          >
            GitHub
            <Icon icon={ArrowUpRight} size={14} />
          </Button>
        </nav>
      </footer>
    </main>
  );
}
