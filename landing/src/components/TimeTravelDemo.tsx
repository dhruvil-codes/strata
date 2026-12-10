import { useState } from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';

type Lens = 'belief' | 'truth';
type Tone = 'ok' | 'warn';

interface Step {
  day: string;
  label: string;
  note: string;
  tone: Tone;
  belief: string;
  truth: string;
}

const DAY4 = `  oldblog.dev/2023               [BLOCKED]
     │
     └─▶ auth_mode = "X-API-Key"  [BLOCKED]
            ▲
            ├── rewrite middleware  [REVIEW]
            └── drop OAuth2 tests   [REVIEW]

  docs/auth.md ─▶ "OAuth2"        [RESTORED]`;

const DAY1 = `  docs/auth.md
     │
     └─▶ auth_mode = "OAuth2"     [ACTIVE]
            ▲
            └── build token client  [OK]`;

const STEPS: Step[] = [
  { day: 'DAY 1', label: 'Docs', note: 'Clean start.', tone: 'ok', belief: DAY1, truth: DAY1 },
  {
    day: 'DAY 2',
    label: 'Blog',
    note: 'A stale blog replaced the truth.',
    tone: 'warn',
    belief: `  oldblog.dev/2023
     │
     └─▶ auth_mode = "X-API-Key"  [ACTIVE]
            │
            └── replaces "OAuth2"   [OLD]`,
    truth: `  oldblog.dev/2023
     │
     └─▶ auth_mode = "X-API-Key"  [WRONG]

  docs/auth.md ─▶ "OAuth2"        [ACTIVE]`,
  },
  {
    day: 'DAY 3',
    label: 'Ship',
    note: 'Two changes were built on it.',
    tone: 'warn',
    belief: `  oldblog.dev/2023
     │
     └─▶ auth_mode = "X-API-Key"  [ACTIVE]
            ▲
            ├── rewrite middleware
            └── drop OAuth2 tests`,
    truth: `  docs/auth.md
     │
     └─▶ auth_mode = "OAuth2"     [ACTIVE]

  2 changes rest on a bad source.`,
  },
  { day: 'DAY 4', label: 'Undo', note: 'Blocked. OAuth2 is back.', tone: 'ok', belief: DAY4, truth: DAY4 },
];

export function TimeTravelDemo() {
  const [idx, setIdx] = useState(2);
  const [lens, setLens] = useState<Lens>('belief');
  const step = STEPS[idx];

  return (
    <div data-theme="dark" className="sodium frame">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2.5">
        <span className="type-code-sm text-text-3">demo/strata.rl</span>
        <div className="relative grid grid-cols-2 border border-line bg-page p-0.5">
          <div
            aria-hidden="true"
            className="tx-seg-indicator pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] border border-accent-edge bg-selected"
            style={{ transform: lens === 'truth' ? 'translateX(100%)' : 'translateX(0)' }}
          />
          {(['belief', 'truth'] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={lens === l}
              onClick={() => setLens(l)}
              className={`relative z-10 px-3 py-1 type-micro ${lens === l ? 'text-accent-text' : 'text-text-3 hover:text-text-1'}`}
            >
              {l === 'belief' ? 'BELIEVED' : 'TRUE'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-4 border-b border-line">
        {STEPS.map((s, i) => (
          <button
            key={s.day}
            type="button"
            aria-pressed={i === idx}
            onClick={() => setIdx(i)}
            className={`rule-col tx-press min-w-0 px-3 py-2.5 text-left ${i === idx ? 'selected' : 'hover:bg-hover'}`}
          >
            <span className={`block type-micro ${i === idx ? 'text-accent-text' : 'text-text-3'}`}>{s.day}</span>
            <span className={`block truncate type-code-sm ${i === idx ? 'text-text-1' : 'text-text-2'}`}>{s.label}</span>
          </button>
        ))}
      </div>

      <div className="px-4 py-8 sm:px-8">
        <pre key={`${idx}-${lens}`} className="tx-text-swap ascii-pre text-[11px] text-text-1 sm:text-[13px]">
          {lens === 'belief' ? step.belief : step.truth}
        </pre>
      </div>

      <div className="flex min-h-12 items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2">
        <span key={idx} className={`tx-text-swap type-caption ${step.tone === 'ok' ? 'text-ok-text' : 'text-warn-text'}`}>
          {step.note}
        </span>
        {idx === 1 || idx === 2 ? (
          <button
            type="button"
            onClick={() => {
              setIdx(3);
              setLens('belief');
            }}
            className="slab tx-press inline-flex h-7 shrink-0 items-center gap-1.5 px-3 type-micro"
          >
            <ShieldAlert size={12} strokeWidth={1.8} aria-hidden="true" />
            BLOCK SOURCE
          </button>
        ) : idx === 3 ? (
          <button
            type="button"
            onClick={() => setIdx(2)}
            className="edged tx-press inline-flex h-7 shrink-0 items-center gap-1.5 px-3 type-micro"
          >
            <RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" />
            REPLAY
          </button>
        ) : null}
      </div>
    </div>
  );
}
