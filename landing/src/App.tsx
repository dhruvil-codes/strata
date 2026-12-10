import { useEffect, useState } from 'react';
import { ArrowUpRight, Moon, Sun } from 'lucide-react';
import { CopyCommandButton } from './components/CopyCommandButton';
import { TimeTravelDemo } from './components/TimeTravelDemo';

const GITHUB_URL = 'https://github.com/dhruvil-codes/strata';
const PYPI_URL = 'https://pypi.org/project/strata-graph/';

const MARK = `╶────────────╴
  ╶────────╴
    ╶────╴`;

const POINTS = [
  { k: '01', title: 'One local file', body: 'Memory lives in ./strata.rl. No server, no cloud.' },
  { k: '02', title: 'Two clocks per fact', body: 'What was true, and when your agent learned it.' },
  { k: '03', title: 'One-click undo', body: 'Block a bad source. The right facts come back.' },
];

const SETUP = [
  ['pip install strata-graph', 'install'],
  ['strata install', 'connect your agents'],
  ['strata', 'open the debugger'],
];

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    document.body.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="min-h-dvh bg-page text-text-1">
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4 sm:px-6">
          <a href="#" className="type-label text-text-1">STRATA</a>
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
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="edged tx-press inline-flex h-8 items-center gap-1 px-3 type-micro"
            >
              GITHUB
              <ArrowUpRight size={12} strokeWidth={1.6} aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 sm:px-6">
        <section className="pt-20 pb-16 text-center sm:pt-28">
          <pre aria-hidden="true" className="ascii-pre mx-auto inline-block text-left text-[12px] text-accent-text">
            {MARK}
          </pre>
          <h1 className="mx-auto mt-8 max-w-2xl text-[40px] leading-[1.04] tracking-[-0.04em] text-balance sm:text-[56px]">
            Own your agent&apos;s memory.
          </h1>
          <p className="mx-auto mt-4 max-w-md type-body text-text-2 text-balance">
            A local memory graph for coding agents. See what they believed, and undo bad sources in one click.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
            <CopyCommandButton command="pip install strata-graph" size="lg" />
          </div>
        </section>

        <section aria-label="Interactive demo" className="pb-24">
          <TimeTravelDemo />
        </section>

        <section className="frame grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {POINTS.map((p) => (
            <div key={p.k} className="p-5">
              <span className="type-micro text-accent-text">{p.k}</span>
              <h2 className="mt-2 type-heading-sm">{p.title}</h2>
              <p className="mt-1 type-body-sm text-text-2">{p.body}</p>
            </div>
          ))}
        </section>

        <section className="py-24">
          <h2 className="type-heading text-center">Three commands.</h2>
          <div className="frame mx-auto mt-8 max-w-lg divide-y divide-line-faint">
            {SETUP.map(([cmd, note], i) => (
              <div key={cmd} className="flex items-center justify-between gap-4 px-4 py-3">
                <code className="type-code text-text-1">
                  <span className="text-text-3">{i + 1} $ </span>
                  {cmd}
                </code>
                <span className="type-caption text-text-3">{note}</span>
              </div>
            ))}
          </div>
          <p className="mt-4 text-center type-caption text-text-3">
            Works with Claude Code, Cursor, Windsurf, Codex, Gemini CLI and Droid.
          </p>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-6 type-micro text-text-3 sm:px-6">
          <span>STRATA · BUILT ON RELATE BY NEO4J</span>
          <div className="flex gap-4">
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">GITHUB</a>
            <a href={PYPI_URL} target="_blank" rel="noreferrer" className="hover:text-text-1">PYPI</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
