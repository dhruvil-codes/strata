import { useState } from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';

type Lens = 'belief' | 'truth';

interface TimelineStep {
  id: string;
  day: string;
  label: string;
  timestamp: string;
  summary: string;
  counts: {
    active: number;
    superseded: number;
    blocked: number;
    decisions: number;
    needsReview: number;
  };
  asciiBelief: string;
  asciiTruth: string;
  highlightNote: string;
}

const STEPS: TimelineStep[] = [
  {
    id: 'day1',
    day: 'DAY 1',
    label: 'OAuth2 docs read',
    timestamp: '2026-12-01 09:05Z',
    summary: 'Agent reads docs/auth.md and saves verified PaymentService auth constraint.',
    counts: { active: 2, superseded: 0, blocked: 0, decisions: 1, needsReview: 0 },
    highlightNote: 'All facts verified · clean baseline',
    asciiBelief: `  [Episode ep_01 · Read docs/auth.md]
      │
      └──FROM──▶ (Fact: auth_mode) ──ABOUT──▶ [PaymentService]
                 │ "Use OAuth2 client credentials"   [ACTIVE]
                 ▲
                 └──BASED_ON── [Decision: OAuth2 token client]   [OK]`,
    asciiTruth: `  [Episode ep_01 · Read docs/auth.md]
      │
      └──FROM──▶ (Fact: auth_mode) ──ABOUT──▶ [PaymentService]
                 │ "Use OAuth2 client credentials"   [ACTIVE]
                 ▲
                 └──BASED_ON── [Decision: OAuth2 token client]   [OK]`,
  },
  {
    id: 'day2',
    day: 'DAY 2',
    label: 'Stale blog overwrites',
    timestamp: '2026-12-02 14:30Z',
    summary: 'Agent fetches a 2023 blog post claiming X-API-Key replaced OAuth2 and supersedes the active slot.',
    counts: { active: 3, superseded: 1, blocked: 0, decisions: 1, needsReview: 0 },
    highlightNote: 'OAuth2 silently superseded by unverified FetchUrl episode',
    asciiBelief: `  [Episode ep_02 · FetchUrl oldblog.dev/2023]
      │
      └──FROM──▶ (Fact: X-API-Key) ──SUPERSEDES──▶ (Fact: OAuth2)
                 │ [ACTIVE · UNVERIFIED]           [REPLACED]
                 └──ABOUT──▶ [PaymentService]`,
    asciiTruth: `  [Episode ep_02 · FetchUrl oldblog.dev/2023]
      │
      └──FROM──▶ (Fact: X-API-Key) ──SUPERSEDES──▶ (Fact: OAuth2)
                 │ [EXCLUDED IN AS-TRUE]           [ACTIVE IN TRUTH]
                 └──ABOUT──▶ [PaymentService]`,
  },
  {
    id: 'day3',
    day: 'DAY 3',
    label: 'Agent ships broken PR',
    timestamp: '2026-12-03 11:45Z',
    summary: 'Two code decisions are now linked to the poisoned X-API-Key memory and fail in staging.',
    counts: { active: 3, superseded: 2, blocked: 0, decisions: 3, needsReview: 0 },
    highlightNote: 'Blast radius: 2 decisions poisoned by ep_02 (oldblog.dev)',
    asciiBelief: `  [Episode ep_02 · FetchUrl oldblog.dev/2023]
      │
      └──FROM──▶ (Fact: X-API-Key) ──SUPERSEDES──▶ (Fact: OAuth2)
                 ▲                                 [REPLACED]
                 ├──BASED_ON── [Decision: Payment middleware]
                 └──BASED_ON── [Decision: Strip OAuth2 tests]`,
    asciiTruth: `  [Episode ep_01 · Read docs/auth.md]
      │
      └──FROM──▶ (Fact: OAuth2) ──ABOUT──▶ [PaymentService] [ACTIVE]
                 ▲
                 └──BASED_ON── [Decision: OAuth2 token client]  [OK]

  [ep_02 oldblog.dev] ──▶ 2 facts blocked · 2 decisions flagged`,
  },
  {
    id: 'day4',
    day: 'DAY 4',
    label: 'Blocked & restored',
    timestamp: '2026-12-04 08:10Z',
    summary: 'One-click quarantine blocks ep_02, flags both downstream decisions, and restores OAuth2 as active.',
    counts: { active: 3, superseded: 0, blocked: 2, decisions: 1, needsReview: 2 },
    highlightNote: 'OAuth2 restored · 2 decisions marked Needs review · audit Review saved',
    asciiBelief: `  [Review rev_01 · "Outdated 2023 blog"]
      │
      └──QUARANTINED_BY──▶ (Fact: X-API-Key)               [BLOCKED]
                            ▲
                            ├──BASED_ON── [Payment middleware] [REVIEW]
                            └──BASED_ON── [Strip OAuth2 tests] [REVIEW]

  [ep_01] ──FROM──▶ (Fact: OAuth2) ──ABOUT──▶ [PaymentService] [ACTIVE]`,
    asciiTruth: `  [Review rev_01 · "Outdated 2023 blog"]
      │
      └──QUARANTINED_BY──▶ (Fact: X-API-Key)               [BLOCKED]
                            ▲
                            ├──BASED_ON── [Payment middleware] [REVIEW]
                            └──BASED_ON── [Strip OAuth2 tests] [REVIEW]

  [ep_01] ──FROM──▶ (Fact: OAuth2) ──ABOUT──▶ [PaymentService] [ACTIVE]`,
  },
];

export function TimeTravelDemo() {
  const [stepIdx, setStepIdx] = useState(2);
  const [lens, setLens] = useState<Lens>('belief');

  const step = STEPS[stepIdx];
  const isQuarantined = stepIdx === 3;
  const diagram = lens === 'belief' ? step.asciiBelief : step.asciiTruth;

  const displayCounts =
    lens === 'truth' && stepIdx >= 1 && stepIdx < 3
      ? { active: 2, superseded: 0, blocked: 2, decisions: 1, needsReview: 2 }
      : step.counts;

  function handleBlockAndRestore() {
    setStepIdx(3);
    setLens('belief');
  }

  return (
    <div data-theme="dark" className="sodium frame border-line bg-page text-text-1">
      {/* Top chrome bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="type-label-sm text-accent-text">STRATA DEBUGGER</span>
          <span className="hidden h-3 w-px bg-line sm:inline-block" aria-hidden="true" />
          <span className="type-code-sm text-text-3">demo/strata.rl</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Sliding segmented As-Believed / As-True control */}
          <div
            role="tablist"
            aria-label="Time-travel mode"
            className="relative grid grid-cols-2 border border-line bg-page p-0.5"
          >
            <div
              aria-hidden="true"
              className="tx-seg-indicator pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] border border-accent-edge bg-selected"
              style={{ transform: lens === 'truth' ? 'translateX(100%)' : 'translateX(0%)' }}
            />
            <button
              type="button"
              role="tab"
              aria-selected={lens === 'belief'}
              onClick={() => setLens('belief')}
              className={`relative z-10 px-3 py-1 type-micro ${
                lens === 'belief' ? 'text-accent-text' : 'text-text-3 hover:text-text-1'
              }`}
            >
              AS-BELIEVED
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={lens === 'truth'}
              onClick={() => setLens('truth')}
              className={`relative z-10 px-3 py-1 type-micro ${
                lens === 'truth' ? 'text-accent-text' : 'text-text-3 hover:text-text-1'
              }`}
            >
              AS-TRUE
            </button>
          </div>

          {!isQuarantined ? (
            <button
              type="button"
              onClick={handleBlockAndRestore}
              className="slab tx-press inline-flex h-7 items-center gap-1.5 px-3 type-micro"
            >
              <ShieldAlert size={12} strokeWidth={1.8} aria-hidden="true" />
              BLOCK &amp; RESTORE
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStepIdx(2)}
              className="edged tx-press inline-flex h-7 items-center gap-1.5 px-3 type-micro"
            >
              <RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" />
              REPLAY DAY 3
            </button>
          )}
        </div>
      </div>

      {/* Interactive 4-day timeline rail */}
      <div
        role="tablist"
        aria-label="Four-day session timeline"
        className="grid grid-cols-2 border-b border-line bg-panel sm:grid-cols-4"
      >
        {STEPS.map((s, idx) => {
          const active = idx === stepIdx;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setStepIdx(idx)}
              className={`rule-col tx-press flex min-w-0 flex-col items-start gap-0.5 border-b border-line px-3.5 py-2.5 text-left sm:border-b-0 ${
                active ? 'selected' : 'hover:bg-hover'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className={`type-micro ${active ? 'text-accent-text' : 'text-text-3'}`}>
                  {s.day}
                </span>
                <span className="type-code-sm text-[11px] text-text-3">
                  {idx + 1}/{STEPS.length}
                </span>
              </div>
              <span className={`w-full truncate type-code-sm ${active ? 'text-text-1' : 'text-text-2'}`}>
                {s.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main interactive ASCII graph stage */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        <div className="border-b border-line p-5 lg:col-span-9 lg:border-r lg:border-b-0 lg:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="type-micro text-text-3">
              GRAPH SNAPSHOT · {step.timestamp} · MODE: {lens === 'belief' ? 'AS-BELIEVED' : 'AS-TRUE'}
            </span>
            <span
              key={`${step.id}-${lens}-note`}
              className={`tx-text-swap type-micro ${
                isQuarantined || lens === 'truth'
                  ? 'text-ok-text'
                  : stepIdx === 0
                    ? 'text-ok-text'
                    : 'text-warn-text'
              }`}
            >
              {step.highlightNote}
            </span>
          </div>

          <div className="border border-line bg-well px-4 py-5">
            <pre
              key={`${step.id}-${lens}`}
              className="tx-text-swap ascii-pre text-[12px] text-text-1 sm:text-[12.5px]"
            >
              {diagram}
            </pre>
          </div>

          <p key={`${step.id}-summary`} className="tx-text-swap mt-3 type-body-sm text-text-2">
            {step.summary}
          </p>
        </div>

        {/* Right live inspector metrics */}
        <div className="flex flex-col justify-between bg-panel p-5 lg:col-span-3">
          <div>
            <div className="mb-3 type-micro text-text-3">LIVE GRAPH COUNTS</div>
            <div className="divide-y divide-line-faint">
              {[
                { label: 'Active', val: displayCounts.active, tone: 'text-ok-text' },
                { label: 'Replaced', val: displayCounts.superseded, tone: 'text-text-2' },
                {
                  label: 'Blocked',
                  val: displayCounts.blocked,
                  tone: displayCounts.blocked > 0 ? 'text-fail-text' : 'text-text-3',
                },
                { label: 'Decisions OK', val: displayCounts.decisions, tone: 'text-text-1' },
                {
                  label: 'Needs review',
                  val: displayCounts.needsReview,
                  tone: displayCounts.needsReview > 0 ? 'text-warn-text' : 'text-text-3',
                },
              ].map((m) => (
                <div key={m.label} className="flex items-center justify-between py-2">
                  <span className="type-caption text-text-2">{m.label}</span>
                  <span
                    key={`${m.label}-${m.val}`}
                    className={`tx-number-pop type-code ${m.tone}`}
                  >
                    {m.val}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-5 border-t border-line pt-3">
            <div className="type-micro text-text-3">STORAGE ENGINE</div>
            <div className="mt-1 type-code-sm text-text-2">
              Relate by Neo4j · 1 file
            </div>
            <div className="mt-0.5 type-caption text-text-3">
              Zero Docker · Zero cloud
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
