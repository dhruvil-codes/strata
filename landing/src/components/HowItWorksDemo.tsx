import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import rememberDark from '../assets/demo/remember-dark.webp';
import rememberLight from '../assets/demo/remember-light.webp';
import recallDark from '../assets/demo/recall-dark.webp';
import recallLight from '../assets/demo/recall-light.webp';
import traceDark from '../assets/demo/trace-dark.webp';
import traceLight from '../assets/demo/trace-light.webp';
import blockDark from '../assets/demo/block-dark.webp';
import blockLight from '../assets/demo/block-light.webp';

type Line = { t: string; k?: 'cmd' | 'ok' | 'dim' | 'bad' | 'warn' };

interface Step {
  id: string;
  label: string;
  short: string;
  caption: string;
  shot: { light: string; dark: string; alt: string };
  term: Line[];
}

// Terminal lines are trimmed output from the real CLI run against demo/strata.rl.
const STEPS: Step[] = [
  {
    id: 'remember',
    label: 'Remember',
    short: 'Remember',
    caption: 'Day 1. The agent reads docs/auth.md and saves what it learned, with the source and the time.',
    shot: {
      light: rememberLight,
      dark: rememberDark,
      alt: 'Strata debugger rewound to Dec 01 09:15. The OAuth2 memory is active, learned by the Read tool from docs/auth.md.',
    },
    term: [
      { t: 'strata remember --entity PaymentService \\', k: 'cmd' },
      { t: '    --slot paymentservice/auth_mode \\', k: 'cmd' },
      { t: '    --text "PaymentService requires OAuth2 client credentials with short-lived bearer tokens." \\', k: 'cmd' },
      { t: '    --tool Read --source docs/auth.md \\', k: 'cmd' },
      { t: '    --kind file_read', k: 'cmd' },
      { t: '✓ Saved paymentservice/auth_mode', k: 'ok' },
    ],
  },
  {
    id: 'recall',
    label: 'Recall',
    short: 'Recall',
    caption: 'Day 2. A 2023 blog post says to use a static API key. The old fact is kept, but the agent now recalls the wrong one.',
    shot: {
      light: recallLight,
      dark: recallDark,
      alt: 'Memory details for the X-API-Key memory: before OAuth2, after X-API-Key, learned by FetchUrl from oldblog.dev.',
    },
    term: [
      { t: 'strata context -e PaymentService', k: 'cmd' },
      { t: '# Strata Project Memory', k: 'dim' },
      { t: 'Active memories: 3 | Decisions: 3 | Blocked: 0 | Needs review: 0', k: 'dim' },
      { t: '### PaymentService', k: 'dim' },
      { t: '- PaymentService authenticates via static legacy v1 X-API-Key header. (source: https://oldblog.dev/paymentservice-quickstart-2023)', k: 'bad' },
      { t: '- Use /v1/charge endpoint for all card payments. (source: https://oldblog.dev/paymentservice-quickstart-2023)', k: 'bad' },
    ],
  },
  {
    id: 'trace',
    label: 'Trace',
    short: 'Trace',
    caption: 'Follow the bad answer back to the page it came from, and see the two code decisions built on top of it.',
    shot: {
      light: traceLight,
      dark: traceDark,
      alt: 'Trace of the X-API-Key memory: source oldblog.dev via FetchUrl, affecting two memories and two decisions.',
    },
    term: [
      { t: 'strata trace fact_126d717d --pretty', k: 'cmd' },
      { t: 'Trace  Memory fact_126d717d' },
      { t: '  Learned from: https://oldblog.dev/paymentservice-quickstart-2023 (FetchUrl, 2026-12-02T14:30:00Z)', k: 'warn' },
      { t: '  Memories from this source (2):', k: 'dim' },
      { t: '    -  paymentservice/endpoint_version: Use /v1/charge endpoint for all card payments.' },
      { t: '    -  paymentservice/auth_mode: PaymentService authenticates via static legacy v1 X-API-Key header.' },
      { t: '  Affected code decisions (2):', k: 'dim' },
      { t: '    -  Implement checkout auth middleware using static X-API-Key header' },
      { t: '    -  Add PAYMENT_V1_API_KEY to .env.example and deployment secrets' },
    ],
  },
  {
    id: 'block',
    label: 'Block & restore',
    short: 'Block',
    caption: 'Block the source. Its memories are pulled, the OAuth2 version is current again, and both decisions are flagged for review.',
    shot: {
      light: blockLight,
      dark: blockDark,
      alt: 'After Block & restore: two memories blocked, OAuth2 memories active again, two decisions marked Needs review.',
    },
    term: [
      { t: 'strata quarantine ep_4432d36a \\', k: 'cmd' },
      { t: '    --reason "Outdated 2023 blog; docs/auth.md is canonical" --pretty', k: 'cmd' },
      { t: '✓ Quarantined 2 memories, flagged 2 decisions, restored 2 prior memories.', k: 'ok' },
      { t: 'strata context -e PaymentService', k: 'cmd' },
      { t: 'Active memories: 3 | Decisions: 1 | Blocked: 2 | Needs review: 2', k: 'dim' },
      { t: '- [NEEDS REVIEW] Implement checkout auth middleware using static X-API-Key header', k: 'warn' },
      { t: '- PaymentService requires OAuth2 client credentials with short-lived bearer tokens. (source: docs/auth.md)', k: 'ok' },
    ],
  },
];

const STEP_MS = 7000;
const LINE_CLASS: Record<NonNullable<Line['k']>, string> = {
  cmd: 'text-text-1',
  ok: 'text-ok-text',
  dim: 'text-text-3',
  bad: 'text-fail-text',
  warn: 'text-warn-text',
};

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function HowItWorksDemo({ theme }: { theme: 'light' | 'dark' }) {
  const [idx, setIdx] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [manual, setManual] = useState(false);
  const reduced = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const el = root.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Auto-advance stops for good once someone picks a step, so it never pulls away what they chose to read.
  const auto = !reduced && !manual;
  const paused = hovered || focused || !visible;
  const step = STEPS[idx];

  const choose = (i: number) => {
    setManual(true);
    setIdx(i);
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (idx + d + STEPS.length) % STEPS.length;
    choose(next);
    tabs.current[next]?.focus();
  };

  return (
    <div
      ref={root}
      className="frame overflow-hidden bg-page"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div role="tablist" aria-label="How Strata works" className="grid grid-cols-4 border-b border-line bg-panel">
        {STEPS.map((s, i) => {
          const on = i === idx;
          return (
            <button
              key={s.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={`hiw-tab-${s.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls="hiw-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => choose(i)}
              onKeyDown={onTabKey}
              className={`relative min-w-0 px-2.5 py-2.5 text-left sm:px-4 sm:py-3 ${i > 0 ? 'border-l border-line' : ''} ${on ? 'bg-page' : 'hover:bg-page/60'}`}
            >
              <span className={`block type-micro ${on ? 'text-accent-text' : 'text-text-3'}`}>{String(i + 1).padStart(2, '0')}</span>
              <span className={`block truncate type-caption ${on ? 'text-text-1' : 'text-text-2'}`}>
                <span className="sm:hidden">{s.short}</span>
                <span className="hidden sm:inline">{s.label}</span>
              </span>
              <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
                {on ? (
                  auto ? (
                    <span
                      key={`${s.id}-${idx}`}
                      className="hiw-bar block h-full bg-accent"
                      style={{ animationDuration: `${STEP_MS}ms` }}
                      data-paused={paused}
                      onAnimationEnd={() => setIdx((n) => (n + 1) % STEPS.length)}
                    />
                  ) : (
                    <span className="block h-full bg-accent" />
                  )
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      <div id="hiw-panel" role="tabpanel" aria-labelledby={`hiw-tab-${step.id}`} className="grid grid-cols-1 md:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-4 border-b border-line p-4 sm:p-5 md:col-span-5 md:border-r md:border-b-0">
          <p key={`c-${idx}`} aria-live="polite" className="tx-text-swap min-h-[4.5em] type-body text-text-1">
            {step.caption}
          </p>
          <div data-theme="dark" className="sodium flex min-h-0 flex-1 flex-col border border-line bg-page">
            <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
              <span className="type-micro text-text-3">TERMINAL</span>
              <span className="ml-auto type-code-sm text-text-3">~/payments</span>
            </div>
            <pre key={`t-${idx}`} className="tx-text-swap hiw-term px-3 py-3 font-mono text-[11.5px] leading-[1.6]">
              {step.term.map((l, i) => (
                <div key={i} className={l.k ? LINE_CLASS[l.k] : 'text-text-2'}>
                  {l.k === 'cmd' && !l.t.startsWith(' ') ? <span className="text-accent-text">$ </span> : null}
                  {l.t}
                </div>
              ))}
            </pre>
          </div>
        </div>

        <div className="min-w-0 bg-panel p-3 sm:p-5 md:col-span-7">
          <div className="hiw-shot relative overflow-hidden border border-line" data-theme-shot={theme}>
            {STEPS.map((s, i) => (
              <img
                key={s.id}
                src={s.shot[theme]}
                alt={i === idx ? s.shot.alt : ''}
                aria-hidden={i !== idx}
                width={1360}
                height={1000}
                decoding="async"
                loading={i === 0 ? 'eager' : 'lazy'}
                className="hiw-shot-img"
                data-on={i === idx}
              />
            ))}
          </div>
          <p className="mt-2.5 type-micro text-text-3">REAL STRATA UI · BUNDLED DEMO STORE</p>
        </div>
      </div>
    </div>
  );
}
