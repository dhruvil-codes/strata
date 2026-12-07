import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Branch,
  Checkmark,
  Code,
  Copy,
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
  onOpenDebugger: () => void;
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
    temporal: 'Belief vs Truth + 1-click quarantine',
  },
  {
    system: 'Mem0 OSS',
    storage: 'Vector DB + optional graph DB',
    extraction: 'LLM extract per turn',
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
    extraction: 'LLM entity extraction',
    temporal: 'Temporal edges, no 1-click rollback',
  },
];

const RULER_CELLS = Array.from({ length: 12 }, (_, index) => index);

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

      // Subtle fluted vertical scanlines rising gently from left-center to the right edge
      for (let x = 0; x < w; x += spacing) {
        const nx = x / w;
        const fade = Math.max(0, Math.min(1, (nx - 0.24) / 0.65));
        if (fade <= 0.02) continue;

        // Base full-height hairline groove
        ctx.save();
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.55 : 0.45);
        ctx.fillStyle = lineFaint;
        ctx.fillRect(x, 0, 1, h);

        // Stratified stepped wave silhouette (two geological strata contours)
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

        // Upper ridge highlight on select strata columns
        const ridgeTop = Math.round((0.36 + waveB) * h);
        const ridgeHeight = Math.max(10, Math.round((0.16 + Math.abs(waveA) * 0.5) * h));
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.32 : 0.22);
        ctx.fillStyle = text3;
        ctx.fillRect(x, ridgeTop, 1, ridgeHeight);

        ctx.restore();
      }

      // Sparse pinpoint strata tick marks near the right edge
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

export function Overview({ theme, onOpenDebugger }: OverviewProps) {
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

  return (
    <main className="border border-line bg-page">
      {/* Band 1: Hero */}
      <section className="relative overflow-hidden border-b border-line px-6 py-12 sm:px-10 sm:py-16">
        <HeroStrataBackdrop theme={theme} />

        <div className="relative z-10 flex max-w-2xl flex-col items-start gap-6">
          <h2 className="type-title text-text-1 md:type-display">
            Local, time-traveling memory
            <br />
            built for coding agents.
          </h2>

          <div className="flex flex-col items-start gap-3">
            <Tag variant="neutral" size="default">
              Relate single-file graph
            </Tag>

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

          <p className="max-w-xl type-body text-text-2">
            One local <code>./strata.rl</code> file tracks tool provenance, Belief vs Truth
            time-travel, and one-click quarantine rollback with zero external servers.
          </p>
        </div>
      </section>

      {/* Band 2: Integrates With 3x2 hairline grid */}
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
                'flex flex-col items-center justify-center gap-2 border-line px-6 py-8 text-center',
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

      {/* Band 3: Bitemporal timeline ruler strip */}
      <div
        aria-hidden="true"
        className="grid h-8 grid-cols-12 border-b border-line bg-panel"
      >
        {RULER_CELLS.map((cell) => (
          <div
            key={cell}
            className="relative flex items-center justify-center border-r border-line-faint last:border-r-0"
          >
            {cell === 2 ? <span className="absolute top-0 h-3 w-0.5 bg-ok" /> : null}
            {cell === 6 ? <span className="absolute bottom-0 size-1.5 bg-fail" /> : null}
            {cell === 10 ? <span className="absolute top-0 h-3 w-0.5 bg-accent-fill" /> : null}
          </div>
        ))}
      </div>

      {/* Band 4: Architecture & Why Strata 2-row bento */}
      <section aria-label="Architecture and comparison">
        {/* Row 1: 3 hairline cells */}
        <div className="grid grid-cols-1 border-b border-line lg:grid-cols-3">
          {/* Cell A: How it works */}
          <div className="flex flex-col gap-3 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <span className="type-micro text-text-3">How it works</span>
            <h3 className="type-heading text-text-1">
              Built for provenance from the ground up.
            </h3>
            <p className="type-body-sm text-text-2">
              Every agent memory writes non-destructive <code>SUPERSEDES</code> chains and{' '}
              <code>FROM Episode</code> links inside <code>./strata.rl</code>.
            </p>
          </div>

          {/* Cell B: 1. strata install */}
          <div className="flex flex-col justify-between gap-4 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">1. Zero-flag install</h4>
              <p className="type-body-sm text-text-2">
                Initializes the local store and wires MCP plus agent instructions in one command.
              </p>
            </div>

            <div className="border border-line bg-well">
              <div className="flex items-center justify-between gap-2 border-b border-line-faint px-3 py-2">
                <Status status="ok" size="sm">
                  strata.rl ready
                </Status>
                <span className="type-code-sm text-ok-text">200 OK</span>
              </div>
              <div className="flex flex-col gap-1 px-3 py-2.5 type-code-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-text-3">store</span>
                  <span className="text-text-1">./strata.rl</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-text-3">mcp</span>
                  <span className="text-text-1">.mcp.json</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-text-3">skill</span>
                  <span className="text-text-1">SKILL.md</span>
                </div>
              </div>
            </div>
          </div>

          {/* Cell C: 2. Facts and provenance */}
          <div className="flex flex-col justify-between gap-4 p-6 sm:p-8">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">2. Facts and provenance</h4>
              <p className="type-body-sm text-text-2">
                Separates what the agent believed at the time from what was actually valid.
              </p>
            </div>

            <div className="grid grid-cols-2 border border-line bg-well">
              <div className="flex flex-col gap-1 border-r border-line-faint p-3">
                <span className="type-micro text-ok-text">Truth</span>
                <span className="type-code-sm text-text-1">auth_mode</span>
                <span className="type-code-sm text-text-2">OAuth2 bearer</span>
              </div>
              <div className="flex flex-col gap-1 p-3">
                <span className="type-micro text-fail-text">Superseded</span>
                <span className="type-code-sm text-text-1">oldblog.dev</span>
                <span className="type-code-sm text-text-2">v1 API key</span>
              </div>
            </div>
          </div>
        </div>

        {/* Row 2: 1/3 + 2/3 split */}
        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Cell D: 3. Time-travel and quarantine */}
          <div className="flex flex-col justify-between gap-4 border-b border-line p-6 sm:p-8 lg:col-span-4 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2">
              <h4 className="type-heading-sm text-text-1">3. Time-travel and quarantine</h4>
              <p className="type-body-sm text-text-2">
                Scrub Belief vs Truth, trace any poisoned decision to its source episode, and roll
                back in one click.
              </p>
            </div>

            <div className="border border-line bg-well">
              <div className="rule-row flex items-center justify-between gap-2 px-3 py-2">
                <Status status="fail" size="sm">
                  Quarantined
                </Status>
                <span className="type-code-sm text-text-2">ep_fe3f8a16</span>
              </div>
              <div className="rule-row flex items-center justify-between gap-2 px-3 py-2">
                <Status status="warn" size="sm">
                  Poisoned
                </Status>
                <span className="type-code-sm text-text-2">dec_ab977421</span>
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <Status status="ok" size="sm">
                  Restored
                </Status>
                <span className="type-code-sm text-text-2">fact_ad40f3b5</span>
              </div>
            </div>
          </div>

          {/* Cell E: Why Strata */}
          <div className="flex flex-col gap-4 p-6 sm:p-8 lg:col-span-8">
            <div className="flex flex-col gap-1.5">
              <h4 className="type-heading-sm text-text-1">Why Strata</h4>
              <p className="type-body-sm text-text-2">
                Zero cloud lock-in, zero extra LLM extraction cost, and zero Neo4j server, powered
                by embedded Relate.
              </p>
            </div>

            <Table size="sm" aria-label="Why Strata comparison">
              <TableHeader>
                <TableRow>
                  <TableHead>System</TableHead>
                  <TableHead>Storage and infra</TableHead>
                  <TableHead>LLM extraction</TableHead>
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
          </div>
        </div>
      </section>
    </main>
  );
}
