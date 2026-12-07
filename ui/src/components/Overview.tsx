import { useEffect, useRef, useState } from 'react';
import { formatStoreLabel, type GraphResponse, type HealthResponse } from '@/api';
import {
  ArrowRight,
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
import { Status, StatusMark } from '@/components/sodium/ui/status';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/sodium/ui/table';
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
}

interface IntegrationTarget {
  name: string;
  config: string;
  icon: typeof ServerDns;
}

interface ComparisonRow {
  system: string;
  tag?: string;
  storage: string;
  extraction: string;
  temporal: string;
}

const INTEGRATIONS: IntegrationTarget[] = [
  { name: 'MCP server', config: 'stdio + HTTP proxy', icon: ServerDns },
  { name: 'Claude Code', config: '.mcp.json + CLAUDE.md', icon: Terminal },
  { name: 'Cursor', config: '.cursor/mcp.json', icon: Code },
  { name: 'Windsurf', config: '.windsurfrules', icon: Flow },
  { name: 'Gemini CLI', config: '.gemini/settings.json', icon: Lightning },
  { name: 'Codex / Antigravity', config: 'AGENTS.md + SKILL.md', icon: Branch },
];

const COMPARISON_ROWS: ComparisonRow[] = [
  {
    system: 'Strata',
    tag: 'Embedded',
    storage: 'Single local .rl file (Relate)',
    extraction: 'Zero extra LLM cost',
    temporal: 'Rewind Belief vs Truth + 1-click undo',
  },
  {
    system: 'Mem0 OSS',
    storage: 'Vector DB + optional graph DB',
    extraction: 'Extra LLM extraction per turn',
    temporal: 'No bitemporal quarantine',
  },
  {
    system: 'Supermemory',
    storage: 'Hosted cloud service',
    extraction: 'Cloud-managed pipeline',
    temporal: 'Cloud lock-in, no local file',
  },
  {
    system: 'Graphiti',
    storage: 'External Neo4j or FalkorDB server',
    extraction: 'Extra LLM entity extraction',
    temporal: 'Temporal edges, no 1-click rollback',
  },
];

function HeroStrataBackdrop({ theme }: { theme: 'dark' | 'light' }) {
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
        const fade = Math.max(0, Math.min(1, (nx - 0.24) / 0.65));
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

      const accentColumns = [0.64, 0.78, 0.91];
      accentColumns.forEach((pos, idx) => {
        const cx = Math.floor((pos * w) / spacing) * spacing;
        const cy = Math.round((0.26 + idx * 0.22) * h);
        ctx.save();
        ctx.globalAlpha = theme === 'dark' ? 0.55 : 0.45;
        ctx.fillStyle = idx === 1 ? accent : text3;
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
  }, [theme]);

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
      {/* Band 1: Hero + Live Store Strip */}
      <section aria-label="Strata overview">
        <div className="relative overflow-hidden border-b border-line px-6 py-10 sm:px-10 sm:py-14">
          <HeroStrataBackdrop theme={theme} />

          <div className="relative z-10 flex max-w-2xl flex-col items-start gap-5">
            <h2 className="type-title text-text-1 md:type-display">
              Local memory for coding agents.
              <br />
              See, rewind, and undo mistakes.
            </h2>

            <p className="max-w-xl type-body text-text-2">
              One local memory file for your AI coding agents: see what they learned, when they
              learned it, and undo bad memories in one click.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Button size="lg" onClick={onOpenDebugger}>
                Open Live Debugger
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

        {/* Live store telemetry strip */}
        <div className="flex flex-col gap-3 border-b border-line bg-panel px-6 py-4 sm:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Status size="sm" status={error ? 'fail' : isConnected ? 'ok' : loading ? 'running' : 'idle'}>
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
              Start the local server with <code>strata</code> to view live stats from your{' '}
              <code>.rl</code> store.
            </p>
          ) : null}
        </div>
      </section>

      {/* Band 2: How to use it in 3 steps + Best way to use it */}
      <section aria-label="How to use Strata">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 py-5 sm:px-10">
          <div className="flex flex-col gap-1">
            <span className="type-micro text-text-3">How to use it</span>
            <h3 className="type-heading text-text-1">Up and running in 3 steps.</h3>
          </div>
          <span className="type-micro text-text-3">100% local in ./strata.rl</span>
        </div>

        <ol className="grid grid-cols-1 border-b border-line lg:grid-cols-3">
          <li className="flex flex-col gap-2 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <span className="type-micro text-text-3">Step 1</span>
            <h4 className="type-heading-sm text-text-1">Install in your project folder</h4>
            <p className="type-body-sm text-text-2">
              Run <code>pip install strata-db &amp;&amp; strata install</code> in your repo. Strata
              creates <code>./strata.rl</code> and wires Claude Code, Cursor, Windsurf, Gemini CLI,
              Codex, and Antigravity automatically.
            </p>
          </li>

          <li className="flex flex-col gap-2 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <span className="type-micro text-text-3">Step 2</span>
            <h4 className="type-heading-sm text-text-1">Work normally with your coding agent</h4>
            <p className="type-body-sm text-text-2">
              Every real fact, source file or URL, and code decision your agent makes is saved into{' '}
              <code>./strata.rl</code> with full version history instead of overwriting old context.
            </p>
          </li>

          <li className="flex flex-col gap-2 p-6 sm:p-8">
            <span className="type-micro text-text-3">Step 3</span>
            <h4 className="type-heading-sm text-text-1">Inspect, rewind, and undo mistakes</h4>
            <p className="type-body-sm text-text-2">
              Run <code>strata</code> to open this web app on your <code>./strata.rl</code>, or
              switch to any <code>.rl</code> file in the header to scrub through time and quarantine
              wrong memories in one click.
            </p>
          </li>
        </ol>

        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-6 py-3.5 sm:px-10">
          <Tag variant="neutral" size="sm">
            Best way to use it
          </Tag>
          <p className="type-body-sm text-text-2">
            Run <code>strata install</code> once per repository so each project keeps its own local{' '}
            <code>./strata.rl</code> memory file, and open <code>strata</code> whenever you want to
            audit what your agent learned or undo a bad assumption.
          </p>
        </div>
      </section>

      {/* Band 3: Integrations 3x2 hairline grid */}
      <section aria-label="Agent integrations">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 py-5 sm:px-10">
          <div className="flex flex-col gap-1">
            <span className="type-micro text-text-3">Integrates with</span>
            <h3 className="type-heading text-text-1">Works where you work.</h3>
          </div>
          <span className="inline-flex items-center gap-2 type-micro text-text-3">
            <StatusMark status="ok" />
            Zero flags: strata install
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

      {/* Band 4: Why Strata is better */}
      <section aria-label="Why Strata is better" className="flex flex-col gap-4 p-6 sm:p-10">
        <div className="flex flex-col gap-1">
          <span className="type-micro text-text-3">Why Strata</span>
          <h3 className="type-heading text-text-1">Local graph memory with zero extra servers.</h3>
          <p className="type-body-sm text-text-2">
            Zero cloud lock-in, zero extra LLM extraction cost, and zero Neo4j server, powered by
            embedded Relate.
          </p>
        </div>

        <Table size="sm" aria-label="Why Strata comparison">
          <TableHeader>
            <TableRow>
              <TableHead>System</TableHead>
              <TableHead>Storage and setup</TableHead>
              <TableHead>Extra LLM cost</TableHead>
              <TableHead>Time rewind and undo</TableHead>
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
    </main>
  );
}
