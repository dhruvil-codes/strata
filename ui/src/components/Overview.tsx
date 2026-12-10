import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Branch,
  Code,
  Flow,
  Icon,
  Lightning,
  ServerDns,
  Terminal,
} from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { CopyButton } from '@/components/sodium/ui/copy-button';
import { SegmentedControl, SegmentedControlItem } from '@/components/sodium/ui/segmented-control';
import { StatusMark } from '@/components/sodium/ui/status';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/sodium/ui/table';
import { Tag } from '@/components/sodium/ui/tag';
import { cn } from '@/lib/sodium/utils';

interface OverviewProps {
  theme: 'dark' | 'light';
  onOpenDebugger: () => void;
  onOpenAgentModal: () => void;
}

type InstallMethod = 'pip' | 'git';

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

const INSTALL_COMMANDS: Record<InstallMethod, string> = {
  pip: 'pip install "git+https://github.com/dhruvil-codes/strata.git" && strata install',
  git: 'git clone https://github.com/dhruvil-codes/strata.git && cd strata && pip install -e . && strata --db ./demo/strata.rl',
};

const INTEGRATIONS: IntegrationTarget[] = [
  { name: 'Claude Code', config: '.mcp.json + CLAUDE.md', icon: Terminal },
  { name: 'Cursor', config: '.cursor/mcp.json', icon: Code },
  { name: 'Windsurf', config: '.windsurfrules', icon: Flow },
  { name: 'Gemini CLI', config: '.gemini/settings.json', icon: Lightning },
  { name: 'Codex', config: 'AGENTS.md + SKILL.md', icon: Branch },
  { name: 'Antigravity', config: 'mcp_config.json', icon: ServerDns },
];

const COMPARISON_ROWS: ComparisonRow[] = [
  {
    system: 'Strata',
    tag: 'Embedded',
    storage: 'Single local .rl file (Relate)',
    extraction: 'Uses your active agent ($0 extra)',
    temporal: 'Rewind view vs truth + 1-click undo',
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
    temporal: 'Cloud lock-in, no local .rl file',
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
        const fade = Math.max(0, Math.min(1, Math.abs(nx - 0.5) * 2.15 - 0.28));
        if (fade <= 0.02) continue;

        ctx.save();
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.55 : 0.42);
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
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.85 : 0.6);
        ctx.fillStyle = line;
        ctx.fillRect(x, band1Top, 1, band1Height);

        const ridgeTop = Math.round((0.36 + waveB) * h);
        const ridgeHeight = Math.max(10, Math.round((0.16 + Math.abs(waveA) * 0.5) * h));
        ctx.globalAlpha = fade * (theme === 'dark' ? 0.3 : 0.2);
        ctx.fillStyle = text3;
        ctx.fillRect(x, ridgeTop, 1, ridgeHeight);

        ctx.restore();
      }

      const accentColumns = [0.1, 0.9];
      accentColumns.forEach((pos) => {
        const cx = Math.floor((pos * w) / spacing) * spacing;
        const cy = Math.round(0.32 * h);
        ctx.save();
        ctx.globalAlpha = theme === 'dark' ? 0.55 : 0.45;
        ctx.fillStyle = accent;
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

export function Overview({ theme, onOpenDebugger, onOpenAgentModal }: OverviewProps) {
  const [installMethod, setInstallMethod] = useState<InstallMethod>('pip');
  const installCommand = INSTALL_COMMANDS[installMethod];

  return (
    <main className="border border-line bg-page">
      {/* Section 1: Centered Hero with install toggle + Open Debugger */}
      <section
        aria-label="Strata overview"
        className="relative overflow-hidden border-b border-line px-6 py-14 sm:px-10 sm:py-20"
      >
        <HeroStrataBackdrop theme={theme} />

        <div className="relative z-10 mx-auto flex max-w-256 flex-col items-center gap-6 text-center">
          <h2 className="type-title text-text-1 md:type-display">
            Local memory for coding agents.
            <br />
            See, rewind, and undo mistakes.
          </h2>

          <p className="max-w-xl type-body text-text-2">
            Store agent facts and tool sources in one local Relate .rl file, then search, rewind,
            or quarantine bad memories in one click.
          </p>

          {/* Central copyable install command box */}
          <div className="w-full max-w-2xl border border-line bg-panel text-start">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
              <SegmentedControl
                size="sm"
                value={installMethod}
                aria-label="Install method"
                onValueChange={(next) => {
                  if (next === 'pip' || next === 'git') {
                    setInstallMethod(next);
                  }
                }}
              >
                <SegmentedControlItem value="pip">pip</SegmentedControlItem>
                <SegmentedControlItem value="git">git clone</SegmentedControlItem>
              </SegmentedControl>

              <CopyButton value={installCommand} label="install command" size="sm" />
            </div>

            <div className="overflow-x-auto bg-code-surface px-4 py-3">
              <pre className="w-max min-w-full type-code text-text-1">
                <span aria-hidden="true" className="text-text-3 select-none">
                  ${' '}
                </span>
                <code>{installCommand}</code>
              </pre>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <Button size="lg" onClick={onOpenDebugger}>
              Open Debugger
              <Icon icon={ArrowRight} size={16} />
            </Button>
          </div>
        </div>
      </section>

      {/* Section 2: 3-step explanation + Integrations strip */}
      <section aria-label="How Strata works">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 py-5 sm:px-10">
          <div className="flex flex-col gap-1">
            <span className="type-micro text-text-3">How it works</span>
            <h3 className="type-heading text-text-1">Up and running in three steps.</h3>
          </div>
          <span className="inline-flex items-center gap-2 type-micro text-text-3">
            <StatusMark status="ok" />
            Stored locally in ./strata.rl
          </span>
        </div>

        <ol className="grid grid-cols-1 border-b border-line lg:grid-cols-3">
          <li className="flex flex-col gap-2 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <span className="type-micro text-text-3">Step 1</span>
            <h4 className="type-heading-sm text-text-1">Install once in your repo</h4>
            <p className="type-body-sm text-text-2">
              Run <code>strata install</code> in any project folder. Strata creates{' '}
              <code>./strata.rl</code>, writes <code>SKILL.md</code>, and registers MCP configs for
              your coding agents automatically.
            </p>
          </li>

          <li className="flex flex-col gap-2 border-b border-line p-6 sm:p-8 lg:border-r lg:border-b-0">
            <span className="type-micro text-text-3">Step 2</span>
            <h4 className="type-heading-sm text-text-1">Work normally with your agent</h4>
            <p className="type-body-sm text-text-2">
              As your agent reads files and makes code decisions, Strata saves grouped memories in
              one local graph file and keeps older versions instead of overwriting history.
            </p>
          </li>

          <li className="flex flex-col gap-2 p-6 sm:p-8">
            <span className="type-micro text-text-3">Step 3</span>
            <h4 className="type-heading-sm text-text-1">Search, rewind, and roll back</h4>
            <p className="type-body-sm text-text-2">
              Run <code>strata</code> to open the debugger. Search learned memories by component,
              scrub across time, or quarantine a bad source in one click.
            </p>
          </li>
        </ol>

        {/* Compact integrations strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-6 py-3 sm:px-10">
          <span className="type-micro text-text-3">Works where you work</span>
          <span className="type-micro text-text-3">One command: strata install</span>
        </div>

        <ul className="grid grid-cols-2 border-b border-line sm:grid-cols-3 lg:grid-cols-6">
          {INTEGRATIONS.map((item, idx) => (
            <li
              key={item.name}
              className={cn(
                'flex flex-col items-center justify-center gap-1.5 border-line px-4 py-5 text-center',
                idx < 4 ? 'border-b' : 'border-b-0',
                idx < 3 ? 'sm:border-b' : 'sm:border-b-0',
                'lg:border-b-0',
                idx % 2 === 0 ? 'border-r' : 'border-r-0',
                idx % 3 !== 2 ? 'sm:border-r' : 'sm:border-r-0',
                idx < 5 ? 'lg:border-r' : 'lg:border-r-0',
              )}
            >
              <Icon icon={item.icon} size={16} className="text-text-2" />
              <span className="type-body-sm text-text-1">{item.name}</span>
              <span className="type-micro text-text-3">{item.config}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Section 3: Why Strata comparison + minimal footer */}
      <section aria-label="Why Strata" className="flex flex-col gap-5 border-b border-line p-6 sm:p-10">
        <div className="flex flex-col gap-1">
          <span className="type-micro text-text-3">Why Strata</span>
          <h3 className="type-heading text-text-1">
            Local graph memory without running a database server.
          </h3>
          <p className="max-w-2xl type-body-sm text-text-2">
            Strata embeds Relate by Neo4j in a single local .rl file. Your active coding agent
            records memories directly during tool use, skipping hosted accounts and extra extraction
            bills.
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
