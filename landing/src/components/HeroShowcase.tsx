import { useState } from 'react';

type SessionTab = 'recall' | 'write';
type TimeMode = 'belief' | 'truth';

export function HeroShowcase() {
  const [sessionTab, setSessionTab] = useState<SessionTab>('recall');
  const [timeMode, setTimeMode] = useState<TimeMode>('belief');

  const storeStats =
    timeMode === 'belief'
      ? { active: 3, replaced: 2, blocked: 0, decisions: 3, status: 'BELIEF · DEC 03' }
      : { active: 3, replaced: 0, blocked: 2, decisions: 1, status: 'TRUTH · RESTORED' };

  return (
    <div className="relative mx-auto mt-10 max-w-5xl">
      {/* Whisper-quiet architectural ASCII graph grid behind the 3 frames */}
      <div
        aria-hidden="true"
        className="dots absolute -inset-x-5 -inset-y-4 hidden border border-line-faint lg:block"
      />

      <div className="relative grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Card 1: Session / MCP tool call */}
        <section className="frame flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">01 · SESSION</span>
            <div
              role="tablist"
              aria-label="Session view"
              className="inline-flex border border-line bg-page"
            >
              {(['recall', 'write'] as const).map((tab) => {
                const active = sessionTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSessionTab(tab)}
                    className={`tx-press px-2 py-0.5 type-micro ${
                      active ? 'selected text-text-1' : 'quiet text-text-3'
                    }`}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>
          </div>

          <div key={sessionTab} className="tx-text-swap flex flex-1 flex-col justify-between p-inset">
            {sessionTab === 'recall' ? (
              <pre className="ascii-pre text-[11.5px] text-text-2">{`> strata_context("payment auth")

┌─ VERIFIED MEMORY ───────────────┐
│ PaymentService / auth_mode      │
│ OAuth2 client credentials       │
│ src: docs/auth.md · 2026-12-01  │
└─────────────────────────────────┘
  ✓ 3 active · 0 quarantined`}</pre>
            ) : (
              <pre className="ascii-pre text-[11.5px] text-text-2">{`> strata_remember_batch(2 facts)

┌─ ATOMIC RELATE TX ──────────────┐
│ + PaymentService::auth_mode     │
│ + BillingWorker::currency       │
│ → linked Decision (BASED_ON)    │
└─────────────────────────────────┘
  ✓ committed to ./strata.rl`}</pre>
            )}

            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span>MCP · STDIO PROXY</span>
              <span className="text-ok-text">● CONNECTED</span>
            </div>
          </div>
        </section>

        {/* Card 2: Bitemporal axis */}
        <section className="frame flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">02 · BITEMPORAL</span>
            <div
              role="tablist"
              aria-label="Bitemporal lens"
              className="inline-flex border border-line bg-page"
            >
              {(['belief', 'truth'] as const).map((m) => {
                const active = timeMode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTimeMode(m)}
                    className={`tx-press px-2 py-0.5 type-micro ${
                      active ? 'selected text-text-1' : 'quiet text-text-3'
                    }`}
                  >
                    {m === 'belief' ? 'BELIEF' : 'TRUTH'}
                  </button>
                );
              })}
            </div>
          </div>

          <div key={timeMode} className="tx-text-swap flex flex-1 flex-col justify-between p-inset">
            {timeMode === 'belief' ? (
              <pre className="ascii-pre text-[11.5px] text-text-2">{`validFrom  ──●─────────●────────▶
            OAuth2    X-API-Key
                         ▲
recordedAt ──●─────────●────────▶
           Dec 01    Dec 02 (blog)

  Agent believed: X-API-Key`}</pre>
            ) : (
              <pre className="ascii-pre text-[11.5px] text-text-2">{`validFrom  ──●─────────✕────────▶
            OAuth2   [BLOCKED]
               ▲
recordedAt ──●─────────●────────▶
           Dec 01    Dec 04 (undo)

  Verified truth: OAuth2`}</pre>
            )}

            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span>2 TIME AXES</span>
              <span className={timeMode === 'belief' ? 'text-warn-text' : 'text-ok-text'}>
                {timeMode === 'belief' ? 'AS-BELIEVED' : 'AS-TRUE'}
              </span>
            </div>
          </div>
        </section>

        {/* Card 3: Live ./strata.rl readout */}
        <section className="frame flex flex-col">
          <div className="panel-head justify-between">
            <span className="type-label-sm text-text-2">03 · ./STRATA.RL</span>
            <span className="type-micro text-text-3">RELATE DB</span>
          </div>

          <div className="flex flex-1 flex-col justify-between p-inset">
            <div className="divide-y divide-line-faint">
              {[
                { label: 'Active memories', value: storeStats.active, tone: 'text-ok-text' },
                { label: 'Superseded', value: storeStats.replaced, tone: 'text-text-2' },
                { label: 'Quarantined', value: storeStats.blocked, tone: storeStats.blocked > 0 ? 'text-fail-text' : 'text-text-3' },
                { label: 'Verified decisions', value: storeStats.decisions, tone: 'text-text-1' },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between py-1.5">
                  <span className="type-caption text-text-2">{row.label}</span>
                  <span
                    key={`${row.label}-${row.value}`}
                    className={`tx-number-pop type-code-sm ${row.tone}`}
                  >
                    {row.value}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-line-faint pt-2 type-micro text-text-3">
              <span key={storeStats.status} className="tx-text-swap">
                {storeStats.status}
              </span>
              <span>1 FILE · 48 KB</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
