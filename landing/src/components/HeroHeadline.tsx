import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const PHRASES = ['an undo.', 'receipts.', 'a timeline.', 'a trace.', 'one file.'];
const HOLD_MS = 2600;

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

export function HeroHeadline() {
  const reduced = useReducedMotion();
  const [i, setI] = useState(0);
  const [width, setWidth] = useState<number>();
  const sizers = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    if (reduced) {
      setI(0);
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) setI((n) => (n + 1) % PHRASES.length);
    }, HOLD_MS);
    return () => window.clearInterval(id);
  }, [reduced]);

  useLayoutEffect(() => {
    const measure = () => setWidth(sizers.current[i]?.offsetWidth);
    measure();
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(measure);
    return () => window.removeEventListener('resize', measure);
  }, [i]);

  return (
    <h1 className="mt-6 text-[44px] leading-[1.0] tracking-[-0.045em] sm:text-[64px]">
      <span className="sr-only">Your agent&apos;s memory, with an undo, receipts, a timeline, and a trace, in one file.</span>
      <span aria-hidden="true">
        Your agent&apos;s memory,
        <br />
        <span className="whitespace-nowrap">
          with{' '}
          <span className="hero-rotor selected text-accent-text" style={{ width }}>
            <span key={i} className="hero-rotor-word px-1.5">
              {PHRASES[i]}
            </span>
          </span>
        </span>
        <span className="hero-rotor-sizers">
          {PHRASES.map((p, n) => (
            <span key={p} ref={(el) => { sizers.current[n] = el; }} className="px-1.5">
              {p}
            </span>
          ))}
        </span>
      </span>
    </h1>
  );
}
