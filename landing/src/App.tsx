import { useEffect, useState } from 'react';
import { ArrowUpRight, Moon, Sun } from 'lucide-react';
import { AGENT_NAMES, AgentLogo } from './components/AgentLogo';
import { CopyCommandButton } from './components/CopyCommandButton';
import { HeroShowcase } from './components/HeroShowcase';
import { Reveal, SectionHead } from './components/Reveal';
import { AgentsSection, GraphSection, SafetySection, SchemaSection } from './components/Sections';
import { TimeTravelDemo } from './components/TimeTravelDemo';

const GITHUB_URL = 'https://github.com/dhruvil-codes/strata';
const PYPI_URL = 'https://pypi.org/project/strata-graph/';

const NAV = [
  ['Debugger', '#debugger'],
  ['Agents', '#agents'],
  ['Safety', '#safety'],
  ['Changelog', '#changelog'],
] as const;

const CHANGELOG = [
  { v: 'v0.2.2', date: 'DEC 10', title: 'Live Cypher, scoped batches', href: `${GITHUB_URL}/commit/9099ec2` },
  { v: 'v0.2.1', date: 'DEC 10', title: 'Safer proxy, Windows hooks', href: `${GITHUB_URL}/commit/1250984` },
  { v: 'v0.2.0', date: 'DEC 09', title: 'Context briefings, guided tour', href: `${GITHUB_URL}/commit/610c292` },
];

const WORDMARK = `┌───┐ ───┬─── ┌──┐  ┌──┐ ───┬─── ┌──┐
└───┐    │    ├──┴┐ ├──┤    │    ├──┤
└───┘    ┴    ┴   ┴ ┴  ┴    ┴    ┴  ┴`;

function GithubButton({ big = false }: { big?: boolean }) {
  return (
    <a
      href={GITHUB_URL}
      target="_blank"
      rel="noreferrer"
      className={`edged tx-press inline-flex items-center gap-1.5 ${big ? 'h-10 px-4 type-code-sm' : 'h-8 px-3 type-micro'}`}
    >
      {big ? 'GitHub' : 'GITHUB'}
      <ArrowUpRight size={big ? 14 : 12} strokeWidth={1.6} aria-hidden="true" />
    </a>
  );
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    document.body.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="min-h-dvh bg-page text-text-1">
      <header className="sticky top-0 z-30 border-b border-line bg-page/90 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <a href="#" className="inline-flex items-center gap-2.5">
            <span aria-hidden="true" className="inline-flex h-6 w-6 items-center justify-center border border-accent-edge bg-selected type-code-sm text-accent-text">
              S
            </span>
            <span className="type-label text-text-1">STRATA</span>
          </a>
          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            {NAV.map(([label, href]) => (
              <a key={href} href={href} className="type-caption text-text-2 transition-colors hover:text-text-1">
                {label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
              className="quiet tx-press inline-flex h-8 w-8 items-center justify-center"
            >
              <span key={theme} className="tx-icon-in">
                {theme === 'light' ? <Moon size={14} strokeWidth={1.6} /> : <Sun size={14} strokeWidth={1.6} />}
              </span>
            </button>
            <span className="hidden sm:inline-flex">
              <GithubButton />
            </span>
            <a href="#install" className="slab tx-press inline-flex h-8 items-center px-3 type-micro">
              INSTALL
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 sm:px-6">
        <section className="pt-16 pb-16 text-center sm:pt-24">
          <a
            href="https://relate.devpost.com/"
            target="_blank"
            rel="noreferrer"
            className="tx-press inline-flex items-center gap-2 border border-line bg-panel px-3 py-1 type-micro text-text-2 hover:text-text-1"
          >
            <span className="tx-pulse text-accent-text">●</span>
            BUILT ON RELATE BY NEO4J
          </a>
          <h1 className="mx-auto mt-6 max-w-3xl text-[42px] leading-[1.02] tracking-[-0.04em] text-balance sm:text-[60px]">
            Own your agent&apos;s <span className="selected px-2 text-accent-text">memory.</span>
          </h1>
          <p className="mx-auto mt-5 max-w-md type-body text-balance text-text-2">
            See what your coding agent believed. Undo bad sources in one click.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
            <CopyCommandButton command="pip install strata-graph" size="lg" />
            <GithubButton big />
          </div>
          <HeroShowcase />
        </section>

        <section aria-label="Works with" className="border-y border-line py-5">
          <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3">
            <span className="type-micro text-text-3">WORKS WITH</span>
            {AGENT_NAMES.map((a) => (
              <span key={a} className="group inline-flex items-center gap-2 text-text-2 transition-colors hover:text-text-1">
                <AgentLogo name={a} size={18} hoverColor />
                <span className="type-body-sm">{a}</span>
              </span>
            ))}
          </div>
        </section>

        <div className="space-y-28 py-24">
          <section id="debugger" className="scroll-mt-20">
            <Reveal>
              <SectionHead eyebrow="01 · DEBUGGER" title="Rewind what your agent believed." sub="Pick a day. Flip the clock. Block the bad source." />
              <div className="frame overflow-hidden">
                <div className="flex items-center gap-3 border-b border-line bg-panel px-3 py-2">
                  <span aria-hidden="true" className="flex gap-1.5">
                    <span className="h-2 w-2 border border-line-control" />
                    <span className="h-2 w-2 border border-line-control" />
                    <span className="h-2 w-2 border border-line-control" />
                  </span>
                  <span className="mx-auto type-code-sm text-text-3">localhost:8765</span>
                  <span className="w-[30px]" aria-hidden="true" />
                </div>
                <div className="p-3 sm:p-5">
                  <TimeTravelDemo />
                </div>
              </div>
            </Reveal>
          </section>

          <AgentsSection />
          <SafetySection />
          <GraphSection />
          <SchemaSection />

          <section id="changelog" className="scroll-mt-20">
            <Reveal>
              <SectionHead
                eyebrow="RELEASES"
                title="Changelog"
                aside={
                  <a href={PYPI_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 type-code-sm text-text-2 hover:text-text-1">
                    PyPI
                    <ArrowUpRight size={13} strokeWidth={1.6} aria-hidden="true" />
                  </a>
                }
              />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {CHANGELOG.map((c) => (
                  <a key={c.v} href={c.href} target="_blank" rel="noreferrer" className="frame tx-lift group flex flex-col gap-3 p-5 hover:bg-panel">
                    <div className="flex items-center justify-between">
                      <span className="selected px-1.5 py-0.5 type-micro text-accent-text">{c.v}</span>
                      <span className="type-micro text-text-3">{c.date}</span>
                    </div>
                    <div className="type-heading-sm text-text-1">{c.title}</div>
                    <span className="inline-flex items-center gap-1 type-micro text-text-3 group-hover:text-text-1">
                      COMMIT
                      <ArrowUpRight size={11} strokeWidth={1.6} aria-hidden="true" className="transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </span>
                  </a>
                ))}
              </div>
            </Reveal>
          </section>
        </div>

        <section className="border-t border-line py-24 text-center">
          <Reveal>
            <h2 className="mx-auto max-w-xl text-[36px] leading-[1.06] tracking-[-0.035em] sm:text-[48px]">
              Debug what your agent <span className="selected px-2 text-accent-text">remembers.</span>
            </h2>
            <p className="mt-4 type-body text-text-2">One file. Your machine.</p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
              <CopyCommandButton command="pip install strata-graph" size="lg" />
              <GithubButton big />
            </div>
          </Reveal>
        </section>
      </main>

      <footer data-theme="dark" className="sodium bg-page text-text-1">
        <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <div className="flex flex-col justify-between gap-8 md:flex-row">
            <pre aria-label="Strata" className="ascii-pre text-[10px] leading-[1.2] text-accent-text sm:text-[11px]">{WORDMARK}</pre>
            <div className="grid grid-cols-2 gap-10">
              <ul className="space-y-2 type-caption text-text-2">
                {NAV.map(([label, href]) => (
                  <li key={href}><a href={href} className="hover:text-text-1">{label}</a></li>
                ))}
              </ul>
              <ul className="space-y-2 type-caption text-text-2">
                <li><a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">GitHub</a></li>
                <li><a href={PYPI_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">PyPI</a></li>
                <li><a href="https://relate.devpost.com/" target="_blank" rel="noreferrer" className="hover:text-text-1">Hackathon</a></li>
                <li className="text-text-3">Apache-2.0</li>
              </ul>
            </div>
          </div>
          <div className="mt-10 border-t border-line pt-5 type-micro text-text-3">STRATA · BUILT ON RELATE BY NEO4J</div>
        </div>
      </footer>
    </div>
  );
}
