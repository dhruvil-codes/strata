import { ArrowRight, Icon } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { CopyButton } from '@/components/sodium/ui/copy-button';
import { Frame, FrameBody, FrameHeader, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/sodium/ui/table';
import { Tag } from '@/components/sodium/ui/tag';

interface OverviewProps {
  onOpenDebugger: () => void;
}

interface ComparisonRow {
  system: string;
  tag?: string;
  storage: string;
  extraction: string;
  temporal: string;
}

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

export function Overview({ onOpenDebugger }: OverviewProps) {
  return (
    <main className="flex flex-col gap-3">
      {/* Section 1: Hero */}
      <Frame aria-label="Strata overview">
        <FrameHeader>
          <FrameTitle>Overview</FrameTitle>
          <FrameValue meta>Relate single-file .rl</FrameValue>
        </FrameHeader>
        <FrameBody className="flex flex-col gap-3">
          <h2 className="type-heading text-text-1">
            Strata: Local, time-traveling memory for coding agents in one Relate .rl file
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex max-w-full items-center gap-2 border border-line bg-well px-3 py-1">
              <span className="type-code text-text-3" aria-hidden="true">
                $
              </span>
              <span className="type-code text-text-1">strata install</span>
              <CopyButton
                value="strata install"
                label="install command"
                showLabel
                variant="secondary"
                size="sm"
              />
            </div>

            <Button onClick={onOpenDebugger}>
              Open Live Debugger
              <Icon icon={ArrowRight} size={16} />
            </Button>
          </div>
        </FrameBody>
      </Frame>

      {/* Section 2: Overall Flow */}
      <Frame aria-label="Overall flow">
        <FrameHeader>
          <FrameTitle>Overall flow</FrameTitle>
          <FrameValue meta>3 steps</FrameValue>
        </FrameHeader>
        <FrameBody padding="none">
          <ol className="grid grid-cols-1 md:grid-cols-3">
            <li className="flex flex-col gap-1 border-b border-line p-inset md:border-r md:border-b-0">
              <span className="type-label-sm text-text-3">Step 1</span>
              <span className="type-code text-text-1">strata install</span>
              <p className="type-caption text-text-2">
                Auto-configures Claude Code, Cursor, Gemini CLI, Codex, and Antigravity.
              </p>
            </li>
            <li className="flex flex-col gap-1 border-b border-line p-inset md:border-r md:border-b-0">
              <span className="type-label-sm text-text-3">Step 2</span>
              <span className="type-code text-text-1">Agent logs facts and tool provenance</span>
              <p className="type-caption text-text-2">
                Writes <code>SUPERSEDES</code> chains and <code>FROM Episode</code> links into{' '}
                <code>./strata.rl</code>.
              </p>
            </li>
            <li className="flex flex-col gap-1 p-inset">
              <span className="type-label-sm text-text-3">Step 3</span>
              <span className="type-code text-text-1">Time-travel and quarantine</span>
              <p className="type-caption text-text-2">
                Scrub Belief vs Truth, trace bad sources, and roll back in one click.
              </p>
            </li>
          </ol>
        </FrameBody>
      </Frame>

      {/* Section 3: Why Strata */}
      <Table
        size="sm"
        title="Why Strata"
        count="4 systems"
        footer="Zero cloud lock-in, zero extra LLM extraction cost, and zero Neo4j server, powered by embedded Relate."
      >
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
    </main>
  );
}
