import { useState } from 'react';

type Lens = 'belief' | 'truth';

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: readonly [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex border border-line bg-page">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`tx-press px-2 py-0.5 type-micro ${value === v ? 'selected text-text-1' : 'text-text-3 hover:text-text-1'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function HeroShowcase() {
  const [tab, setTab] = useState<'recall' | 'write'>('recall');
  const [lens, setLens] = useState<Lens>('belief');

  const stats =
    lens === 'belief'
      ? [['Active', 3, 'text-ok-text'], ['Replaced', 2, 'text-text-2'], ['Blocked', 0, 'text-text-3'], ['Decisions', 3, 'text-text-1']]
      : [['Active', 3, 'text-ok-text'], ['Replaced', 0, 'text-text-2'], ['Blocked', 2, 'text-fail-text'], ['Decisions', 1, 'text-text-1']];

  return (
    <div className="relative mx-auto mt-14 max-w-5xl text-left">
      <div aria-hidden="true" className="dots absolute -inset-x-6 -inset-y-5 hidden border border-line-faint lg:block" />
      <div className="relative grid grid-cols-1 gap-4 md:grid-cols-3">
        <section className="frame tx-lift flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">SESSION</span>
            <Seg label="Session view" value={tab} onChange={setTab} options={[['recall', 'READ'], ['write', 'WRITE']] as const} />
          </div>
          <div className="flex flex-1 flex-col justify-between p-4">
            <pre key={tab} className="tx-text-swap ascii-pre text-[11.5px] text-text-2">
              {tab === 'recall'
                ? `> strata_context()

  auth_mode = "OAuth2"
  src  docs/auth.md

  3 active · 0 blocked`
                : `> strata_remember()

  + auth_mode = "OAuth2"
  + currency  = "USD"

  saved to ./strata.rl`}
            </pre>
            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span>MCP</span>
              <span className="text-ok-text"><span className="tx-pulse">●</span> CONNECTED</span>
            </div>
          </div>
        </section>

        <section className="frame tx-lift flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">TWO CLOCKS</span>
            <Seg label="Time lens" value={lens} onChange={setLens} options={[['belief', 'BELIEVED'], ['truth', 'TRUE']] as const} />
          </div>
          <div className="flex flex-1 flex-col justify-between p-4">
            <pre key={lens} className="tx-text-swap ascii-pre text-[11.5px] text-text-2">
              {lens === 'belief'
                ? `true   ──●────────●──────▶
         OAuth2   API key
                     ▲
learned──●────────●──────▶
        Dec 1    Dec 2`
                : `true   ──●────────✕──────▶
         OAuth2   blocked
           ▲
learned──●────────●──────▶
        Dec 1    Dec 4`}
            </pre>
            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span>AGENT SAW</span>
              <span key={lens} className={`tx-text-swap ${lens === 'belief' ? 'text-warn-text' : 'text-ok-text'}`}>
                {lens === 'belief' ? 'API KEY' : 'OAUTH2'}
              </span>
            </div>
          </div>
        </section>

        <section className="frame tx-lift flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">./STRATA.RL</span>
            <span className="type-micro text-text-3">RELATE</span>
          </div>
          <div className="flex flex-1 flex-col justify-between p-4">
            <div className="divide-y divide-line-faint">
              {stats.map(([label, value, tone]) => (
                <div key={label as string} className="flex items-center justify-between py-1.5">
                  <span className="type-caption text-text-2">{label}</span>
                  <span key={`${label}-${value}`} className={`tx-number-pop type-code-sm ${tone}`}>{value}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span>ONE FILE</span>
              <span>LOCAL</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
