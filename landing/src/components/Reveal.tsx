import { useEffect, useRef, type ReactNode } from 'react';

export function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    document.documentElement.classList.add('reveal-ready');
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} className={`reveal ${className}`}>
      {children}
    </div>
  );
}

export function SectionHead({ eyebrow, title, sub, aside }: { eyebrow: string; title: string; sub?: string; aside?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-col justify-between gap-3 md:flex-row md:items-end">
      <div className="max-w-xl">
        <div className="mb-2 type-micro text-text-3">{eyebrow}</div>
        <h2 className="type-title text-balance text-text-1">{title}</h2>
        {sub && <p className="mt-2 type-body text-text-2">{sub}</p>}
      </div>
      {aside}
    </div>
  );
}
