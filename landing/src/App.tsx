import { useEffect, useState } from 'react';
import { ArrowUpRight, Moon, Sun } from 'lucide-react';
import { CopyCommandButton } from './components/CopyCommandButton';
import { FeatureSections } from './components/FeatureSections';
import { HeroShowcase } from './components/HeroShowcase';
import { TimeTravelDemo } from './components/TimeTravelDemo';

type Theme = 'light' | 'dark';

const GITHUB_URL = 'https://github.com/dhruvil-codes/strata';
const PYPI_URL = 'https://pypi.org/project/strata-graph/';
const DEVPOST_URL = 'https://relate.devpost.com/';

const AGENT_LOGOS = [
  'CLAUDE CODE',
  'CURSOR',
  'WINDSURF',
  'CODEX CLI',
  'GEMINI CLI',
  'ANTIGRAVITY',
  'DROID',
  'RELATE BY NEO4J',
];

const PROOFS = [
  {
    index: '01',
    title: 'Single-file Relate graph',
    body: 'Everything lives in one portable ./strata.rl database powered by Relate by Neo4j. No Docker containers, no cloud keys, no external daemon.',
    meta: 'RELATE-DB · EMBEDDED CYPHER',
  },
  {
    index: '02',
    title: 'Two time axes on every fact',
    body: 'Every memory stores when it became true (validFrom) and when your agent learned it (recordedAt), so you can compare As-Believed against As-True.',
    meta: 'BITEMPORAL TIME-TRAVEL',
  },
  {
    index: '03',
    title: 'One-click quarantine & restore',
    body: 'Trace a broken decision back to the exact tool read that poisoned it, block that episode, flag affected decisions, and restore prior truth atomically.',
    meta: 'PROVENANCE BLAST RADIUS',
  },
];

const CHANGELOG = [
  {
    version: 'v0.2.2',
    date: 'DEC 10, 2026',
    title: 'Executed trace Cypher & entity-scoped batch slots',
    summary:
      'Live Cypher tab now shows the exact multi-line parameterized queries executed in trace(), batch decisions support Entity::slot scoping, and strata status never creates stray .rl files.',
    href: `${GITHUB_URL}/commit/9099ec2`,
  },
  {
    version: 'v0.2.1',
    date: 'DEC 10, 2026',
    title: 'Cross-project proxy guard & Windows UTF-8 hooks',
    summary:
      'Verified proxy DB-path matching across projects, scoped slots per entity, added loopback Host-header protection, idempotent quarantine, and exact-first stem recall.',
    href: `${GITHUB_URL}/commit/1250984`,
  },
  {
    version: 'v0.2.0',
    date: 'DEC 09, 2026',
    title: 'Context briefings, Claude Code hooks & guided tour',
    summary:
      'Added strata_context MCP tool, automatic SessionStart / PreCompact hooks, viewport-locked desktop debugger, and a plain-English 5-step onboarding walkthrough.',
    href: `${GITHUB_URL}/commit/610c292`,
  },
];

const ASCII_WORDMARK = `┌───┐ ───┬─── ┌──┐  ┌──┐ ───┬─── ┌──┐
└───┐    │    ├──┴┐ ├──┤    │    ├──┤
└───┘    ┴    ┴   ┴ ┴  ┴    ┴    ┴  ┴`;

export default function App() {
  const [theme, setTheme] = useState<Theme>('light');

  useEffect(() => {
    document.body.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="min-h-dvh bg-page text-text-1">
      {/* Sticky minimal top nav */}
      <header className="sticky top-0 z-30 border-b border-line bg-page/95 backdrop-blur-xs">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <a href="#" className="inline-flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-6 w-6 items-center justify-center border border-accent-edge bg-selected type-code-sm text-accent-text"
            >
              S
            </span>
            <span className="type-label text-text-1">STRATA</span>
            <span className="hidden border border-line bg-panel px-1.5 py-0.5 type-micro text-text-3 sm:inline-block">
              v0.2.2
            </span>
          </a>

          <nav aria-label="Primary" className="hidden items-center gap-5 md:flex">
            {[
              ['Debugger', '#debugger'],
              ['Agents', '#agents'],
              ['Safety', '#quarantine'],
              ['Relate', '#relate'],
              ['Schema', '#schema'],
              ['Changelog', '#changelog'],
            ].map(([label, href]) => (
              <a
                key={href}
                href={href}
                className="type-caption text-text-2 hover:text-text-1"
              >
                {label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
              className="edged tx-press inline-flex h-8 w-8 items-center justify-center"
            >
              <span key={theme} className="tx-icon-in">
                {theme === 'light' ? (
                  <Moon size={14} strokeWidth={1.6} />
                ) : (
                  <Sun size={14} strokeWidth={1.6} />
                )}
              </span>
            </button>

            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="edged tx-press hidden h-8 items-center gap-1 px-3 type-micro sm:inline-flex"
            >
              GITHUB
              <ArrowUpRight size={12} strokeWidth={1.6} aria-hidden="true" />
            </a>

            <a
              href={PYPI_URL}
              target="_blank"
              rel="noreferrer"
              className="slab tx-press inline-flex h-8 items-center gap-1 px-3 type-micro"
            >
              PYPI 0.2.2
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 sm:px-6">
        {/* HERO */}
        <section className="pt-16 pb-14 text-center sm:pt-20 sm:pb-16">
          <div className="inline-flex items-center gap-2 border border-line bg-panel px-3 py-1 type-micro text-text-2">
            <span className="text-accent-text">●</span>
            LOCAL-FIRST BITEMPORAL MEMORY · RELATE BY NEO4J
          </div>

          <h1 className="mx-auto mt-6 max-w-3xl text-[42px] leading-[1.02] tracking-[-0.04em] text-text-1 sm:text-[56px]">
            Own your agent&apos;s{' '}
            <span className="selected px-2 text-accent-text">memory.</span>
          </h1>

          <p className="mx-auto mt-5 max-w-xl type-body text-text-2">
            A single-file <code className="mono">./strata.rl</code> knowledge graph and visual time-travel debugger. See what your coding agent believed, trace bad sources, and roll back in one click.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
            <CopyCommandButton command="pip install strata-graph" variant="slab" size="lg" />
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="edged tx-press inline-flex h-10 items-center gap-1.5 px-4 type-code-sm"
            >
              View source on GitHub
              <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
            </a>
          </div>

          <HeroShowcase />
        </section>

        {/* AGENT STRIP */}
        <section aria-label="Supported coding agents" className="border-y border-line py-5">
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            <span className="type-micro text-text-3">BUILT FOR</span>
            {AGENT_LOGOS.map((name) => (
              <span key={name} className="type-label-sm text-text-2">
                {name}
              </span>
            ))}
          </div>
        </section>

        {/* 3-COLUMN PROOF ROW */}
        <section className="py-16 sm:py-20">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="mb-2 type-micro text-text-3">WHY STRATA</div>
              <h2 className="type-title text-text-1">Memory you can actually debug.</h2>
            </div>
            <span className="type-code-sm text-text-3">Apache-2.0 · 32/32 tests passing</span>
          </div>

          <div className="frame grid grid-cols-1 divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
            {PROOFS.map((p) => (
              <article key={p.index} className="flex flex-col justify-between p-5">
                <div>
                  <span className="type-micro text-accent-text">{p.index}</span>
                  <h3 className="mt-2 type-heading-sm text-text-1">{p.title}</h3>
                  <p className="mt-2 type-body-sm text-text-2">{p.body}</p>
                </div>
                <div className="mt-5 border-t border-line-faint pt-2.5 type-micro text-text-3">
                  {p.meta}
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* SECTION 1 CENTERPIECE: Interactive ASCII Time-Travel Debugger */}
        <section id="debugger" className="scroll-mt-20 pb-24">
          <div className="mb-8 max-w-xl">
            <div className="mb-2 type-micro text-text-3">01 · TIME-TRAVEL DEBUGGER</div>
            <h2 className="type-title text-text-1">Every layer, traceable.</h2>
            <p className="mt-2 type-body text-text-2">
              Scrub through the bundled 4-day demo below. Switch between <code className="mono">AS-BELIEVED</code> and <code className="mono">AS-TRUE</code>, or click <code className="mono">BLOCK &amp; RESTORE</code> to watch OAuth2 come back live.
            </p>
          </div>

          <TimeTravelDemo />
        </section>

        {/* SECTIONS 2–5 */}
        <FeatureSections />

        {/* CHANGELOG */}
        <section id="changelog" className="scroll-mt-20 border-t border-line py-20 mt-24">
          <div className="mb-8 flex items-end justify-between gap-4">
            <div>
              <div className="mb-2 type-micro text-text-3">RELEASES</div>
              <h2 className="type-title text-text-1">Changelog</h2>
            </div>
            <a
              href={PYPI_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 type-code-sm text-text-2 hover:text-text-1"
            >
              All releases on PyPI
              <ArrowUpRight size={13} strokeWidth={1.6} aria-hidden="true" />
            </a>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {CHANGELOG.map((entry) => (
              <a
                key={entry.version}
                href={entry.href}
                target="_blank"
                rel="noreferrer"
                className="frame group flex flex-col justify-between p-5 hover:bg-panel"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="selected px-1.5 py-0.5 type-micro text-accent-text">
                      {entry.version}
                    </span>
                    <span className="type-micro text-text-3">{entry.date}</span>
                  </div>
                  <h3 className="mt-3 type-heading-sm text-text-1 group-hover:text-accent-text">
                    {entry.title}
                  </h3>
                  <p className="mt-2 type-body-sm text-text-2">{entry.summary}</p>
                </div>
                <div className="mt-4 inline-flex items-center gap-1 type-micro text-text-3 group-hover:text-text-1">
                  INSPECT COMMIT
                  <ArrowUpRight size={11} strokeWidth={1.6} aria-hidden="true" />
                </div>
              </a>
            ))}
          </div>
        </section>

        {/* CLOSING CENTERED CTA */}
        <section className="border-t border-line py-20 text-center">
          <pre
            aria-hidden="true"
            className="mx-auto mb-6 inline-block text-[10px] leading-tight text-text-3"
          >
            {`─────┬───────────────────────┬─────
     │   ./strata.rl  v0.2.2 │
─────┴───────────────────────┴─────`}
          </pre>

          <h2 className="mx-auto max-w-xl text-[36px] leading-[1.06] tracking-[-0.035em] text-text-1 sm:text-[46px]">
            Debug what your agent
            <br />
            <span className="selected px-2 text-accent-text">remembers.</span>
          </h2>

          <p className="mx-auto mt-4 max-w-md type-body text-text-2">
            One local file. Seven MCP tools. Full bitemporal time-travel built on Relate by Neo4j.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
            <CopyCommandButton command="pip install strata-graph" variant="slab" size="lg" />
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="edged tx-press inline-flex h-10 items-center gap-1.5 px-4 type-code-sm"
            >
              Read docs on GitHub
              <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
            </a>
          </div>
        </section>
      </main>

      {/* DARK SODIUM FOOTER */}
      <footer data-theme="dark" className="sodium border-t border-line bg-page text-text-1">
        <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-12">
            <div className="md:col-span-6">
              <pre
                aria-label="Strata ASCII wordmark"
                className="ascii-pre text-[11px] leading-[1.2] text-accent-text"
              >
                {ASCII_WORDMARK}
              </pre>
              <p className="mt-4 max-w-sm type-caption text-text-3">
                Local-first bitemporal memory graph and visual time-travel debugger for AI coding agents, built on Relate by Neo4j.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 md:col-span-6">
              <div>
                <div className="type-micro text-text-3">PRODUCT</div>
                <ul className="mt-3 space-y-2 type-caption text-text-2">
                  <li><a href="#debugger" className="hover:text-text-1">Debugger</a></li>
                  <li><a href="#agents" className="hover:text-text-1">MCP &amp; Hooks</a></li>
                  <li><a href="#quarantine" className="hover:text-text-1">Quarantine</a></li>
                  <li><a href="#schema" className="hover:text-text-1">Graph Schema</a></li>
                </ul>
              </div>
              <div>
                <div className="type-micro text-text-3">PACKAGE</div>
                <ul className="mt-3 space-y-2 type-caption text-text-2">
                  <li><a href={PYPI_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">PyPI (0.2.2)</a></li>
                  <li><a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">GitHub Repo</a></li>
                  <li><a href="#changelog" className="hover:text-text-1">Changelog</a></li>
                  <li><a href={DEVPOST_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">Relate Hackathon</a></li>
                </ul>
              </div>
              <div>
                <div className="type-micro text-text-3">STACK</div>
                <ul className="mt-3 space-y-2 type-caption text-text-2">
                  <li>Relate by Neo4j</li>
                  <li>FastAPI + MCP</li>
                  <li>React + Sodium UI</li>
                  <li>Apache-2.0</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 type-micro text-text-3">
            <span>STRATA · LOCAL-FIRST MEMORY GRAPH</span>
            <span>BUILT FOR RELATE BY NEO4J HACKATHON 2026</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
