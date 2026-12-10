import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Checkmark, Close, Icon } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';

export const TOUR_STORAGE_KEY = 'strata.tour.v1.seen';

interface TourStep {
  id: string;
  target: string;
  title: string;
  body: string;
  hint?: string;
  preferPlacement: 'bottom' | 'top' | 'left' | 'right';
}

const TOUR_STEPS: TourStep[] = [
  {
    id: 'status',
    target: '[data-tour="status"]',
    title: 'What your AI remembers right now',
    body: 'See everything your AI has saved: what it uses today, older notes that were updated, bad notes you turned off, and changes that need a look. Click any number to jump straight to it.',
    preferPlacement: 'bottom',
  },
  {
    id: 'timeline',
    target: '[data-tour="timeline"]',
    title: 'Go back in time',
    body: 'Slide this bar to see what your AI knew on any day. Switch between What agent thought and What was actually true to spot when it picked up wrong info.',
    preferPlacement: 'bottom',
  },
  {
    id: 'graph',
    target: '[data-tour="graph"]',
    title: 'See how everything links up',
    body: 'Each shape is a note, file, or code change. Search to find anything fast, or click any item to see where the AI read it and which code changes used it.',
    preferPlacement: 'right',
  },
  {
    id: 'inspector',
    target: '[data-tour="inspector"]',
    title: 'Read details and undo mistakes',
    body: 'Click any item to see the full note and where it came from. If the AI learned something wrong, click Block & restore to turn off the bad note and bring back the right one.',
    preferPlacement: 'left',
  },
  {
    id: 'connect',
    target: '[data-tour="connect"]',
    title: 'Connect your coding tools',
    body: 'Switch between project memory files, turn on live refresh while you code, or click Connect agent to copy setup steps and a ready-made prompt for your AI.',
    preferPlacement: 'bottom',
  },
];

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface OnboardingTourProps {
  open: boolean;
  hasAnyMemories: boolean;
  demoSeeding: boolean;
  onClose: () => void;
  onSeedDemo: () => void;
}

const CARD_WIDTH = 368;
const CARD_ESTIMATED_HEIGHT = 264;
const PAD = 6;
const GAP = 14;
const VIEWPORT_MARGIN = 12;

function computeCardPosition(
  rect: RectBox,
  prefer: TourStep['preferPlacement'],
): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardW = Math.min(CARD_WIDTH, vw - VIEWPORT_MARGIN * 2);
  const clampX = (x: number) => Math.max(VIEWPORT_MARGIN, Math.min(x, vw - cardW - VIEWPORT_MARGIN));
  const clampY = (y: number) =>
    Math.max(VIEWPORT_MARGIN, Math.min(y, vh - CARD_ESTIMATED_HEIGHT - VIEWPORT_MARGIN));

  const tryPlace = (placement: TourStep['preferPlacement']) => {
    switch (placement) {
      case 'bottom': {
        const top = rect.top + rect.height + GAP;
        if (top + CARD_ESTIMATED_HEIGHT <= vh - VIEWPORT_MARGIN) {
          return { left: clampX(rect.left + rect.width / 2 - cardW / 2), top };
        }
        return null;
      }
      case 'top': {
        const top = rect.top - CARD_ESTIMATED_HEIGHT - GAP;
        if (top >= VIEWPORT_MARGIN) {
          return { left: clampX(rect.left + rect.width / 2 - cardW / 2), top };
        }
        return null;
      }
      case 'right': {
        const left = rect.left + rect.width + GAP;
        if (left + cardW <= vw - VIEWPORT_MARGIN) {
          return { left, top: clampY(rect.top + 16) };
        }
        return null;
      }
      case 'left': {
        const left = rect.left - cardW - GAP;
        if (left >= VIEWPORT_MARGIN) {
          return { left, top: clampY(rect.top + 16) };
        }
        return null;
      }
    }
  };

  const order: TourStep['preferPlacement'][] = [prefer, 'bottom', 'top', 'left', 'right'];
  for (const p of order) {
    const pos = tryPlace(p);
    if (pos) return pos;
  }

  return {
    left: clampX(vw / 2 - cardW / 2),
    top: clampY(vh - CARD_ESTIMATED_HEIGHT - 24),
  };
}

export function OnboardingTour({
  open,
  hasAnyMemories,
  demoSeeding,
  onClose,
  onSeedDemo,
}: OnboardingTourProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const step = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  useEffect(() => {
    if (open) {
      setStepIndex(0);
    }
  }, [open]);

  const measureTarget = useCallback(() => {
    if (!open) return;
    const el = document.querySelector<HTMLElement>(step.target);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setTargetRect({
      left: Math.max(4, r.left - PAD),
      top: Math.max(4, r.top - PAD),
      width: Math.min(window.innerWidth - 8, r.width + PAD * 2),
      height: Math.min(window.innerHeight - 8, r.height + PAD * 2),
    });
  }, [open, step.target]);

  useLayoutEffect(() => {
    if (!open) return;
    measureTarget();
    const frameId = window.requestAnimationFrame(measureTarget);
    const onChange = () => measureTarget();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [open, measureTarget, hasAnyMemories]);

  useEffect(() => {
    if (open && targetRect) {
      cardRef.current?.focus();
    }
  }, [open, stepIndex, targetRect]);

  const finishTour = useCallback(() => {
    try {
      window.localStorage.setItem(TOUR_STORAGE_KEY, '1');
    } catch {
      // ignore storage errors in private browsing
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishTour();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (isLast) finishTour();
        else setStepIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStepIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isLast, finishTour]);

  if (!open || !targetRect) return null;

  const cardPos = computeCardPosition(targetRect, step.preferPlacement);

  const spotlightVars = {
    '--tour-x': `${targetRect.left}px`,
    '--tour-y': `${targetRect.top}px`,
    '--tour-w': `${targetRect.width}px`,
    '--tour-h': `${targetRect.height}px`,
  } as CSSProperties;

  const cardVars = {
    '--card-x': `${cardPos.left}px`,
    '--card-y': `${cardPos.top}px`,
  } as CSSProperties;

  return (
    <div
      className="strata-tour-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Strata walkthrough: ${step.title}`}
      onClick={finishTour}
    >
      <div className="strata-tour-spotlight" style={spotlightVars} />

      <div
        ref={cardRef}
        tabIndex={-1}
        className="strata-tour-card flex flex-col"
        style={cardVars}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-inset py-2">
          <span className="type-micro text-text-3">
            STEP {stepIndex + 1} OF {TOUR_STEPS.length}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label="Close walkthrough" onClick={finishTour}>
            <Icon icon={Close} size={14} />
          </Button>
        </div>

        <div key={step.id} className="strata-text-swap flex flex-col gap-2 p-inset">
          <h2 className="type-heading text-text-1">{step.title}</h2>
          <p className="type-body-sm text-text-2">{step.body}</p>

          {!hasAnyMemories && isFirst ? (
            <div className="pt-1">
              <Button
                variant="secondary"
                size="sm"
                pending={demoSeeding}
                pendingLabel="Loading demo"
                onClick={onSeedDemo}
              >
                Load sample project
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line bg-well px-inset py-2">
          <div className="flex items-center gap-1" aria-hidden="true">
            {TOUR_STEPS.map((item, idx) => (
              <span
                key={item.id}
                className={`h-1 w-4 ${idx <= stepIndex ? 'bg-accent-fill' : 'bg-line-control'}`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {!isFirst ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              >
                <Icon icon={ArrowLeft} size={14} />
                Back
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={finishTour}>
                Skip
              </Button>
            )}

            {isLast ? (
              <Button variant="primary" size="sm" onClick={finishTour}>
                <Icon icon={Checkmark} size={14} />
                Done
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setStepIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1))}
              >
                Next
                <Icon icon={ArrowRight} size={14} />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
