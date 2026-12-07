import { formatShortTick, formatUtcTimestamp, type GraphMode } from '@/api';
import { ChevronLeft, ChevronRight, Icon, Time, Undo } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { Frame, FrameActions, FrameBody, FrameHeader, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { SegmentedControl, SegmentedControlItem } from '@/components/sodium/ui/segmented-control';
import { Slider } from '@/components/sodium/ui/slider';

interface TimeSliderProps {
  timeline: string[];
  at: string | null;
  mode: GraphMode;
  onAtChange: (nextAt: string | null) => void;
  onModeChange: (nextMode: GraphMode) => void;
}

export function TimeSlider({ timeline, at, mode, onAtChange, onModeChange }: TimeSliderProps) {
  const count = timeline.length;
  const activeIndex = at ? timeline.indexOf(at) : count - 1;
  const clampedIndex = count > 0 ? Math.max(0, activeIndex === -1 ? count - 1 : activeIndex) : 0;
  const isLive = at === null;

  const handleSliderChange = (value: number | readonly number[]) => {
    if (count === 0) return;
    const raw = Array.isArray(value) ? value[0] : value;
    const idx = Math.min(Math.max(0, Math.round(raw)), count - 1);
    onAtChange(timeline[idx] ?? null);
  };

  const handleStep = (delta: number) => {
    if (count === 0) return;
    const base = isLive ? count - 1 : clampedIndex;
    const nextIdx = Math.min(Math.max(0, base + delta), count - 1);
    onAtChange(timeline[nextIdx] ?? null);
  };

  const modeCaption =
    mode === 'belief'
      ? 'What the agent thought at this timestamp.'
      : 'What was actually valid at this timestamp after review.';

  return (
    <Frame aria-label="Bitemporal timeline">
      <FrameHeader>
        <FrameTitle>Timeline</FrameTitle>
        <FrameValue meta className="hidden sm:inline">
          {isLive ? 'Live full graph' : `${formatUtcTimestamp(at)} (${clampedIndex + 1} of ${count})`}
        </FrameValue>
        <FrameActions>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous timestamp"
            disabled={count === 0 || (!isLive && clampedIndex <= 0)}
            onClick={() => handleStep(-1)}
          >
            <Icon icon={ChevronLeft} size={14} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next timestamp"
            disabled={count === 0 || isLive || clampedIndex >= count - 1}
            onClick={() => handleStep(1)}
          >
            <Icon icon={ChevronRight} size={14} />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={isLive}
            onClick={() => onAtChange(null)}
          >
            <Icon icon={Undo} size={14} />
            Live view
          </Button>
        </FrameActions>
      </FrameHeader>

      <FrameBody className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              size="sm"
              value={mode}
              aria-label="Graph time mode"
              onValueChange={(next) => {
                if (next === 'belief' || next === 'truth') {
                  onModeChange(next);
                }
              }}
            >
              <SegmentedControlItem value="belief">Belief</SegmentedControlItem>
              <SegmentedControlItem value="truth">Truth</SegmentedControlItem>
            </SegmentedControl>
            <p className="type-caption text-text-2">{modeCaption}</p>
          </div>

          <div className="flex items-center gap-2 text-text-2">
            <Icon icon={Time} size={14} />
            <span className="type-code-sm text-text-1">
              {isLive ? 'Current store state' : formatUtcTimestamp(at)}
            </span>
          </div>
        </div>

        {count > 1 ? (
          <div className="flex flex-col gap-2">
            <Slider
              aria-label="Scrub memory timeline"
              min={0}
              max={count - 1}
              step={1}
              value={clampedIndex}
              onValueChange={handleSliderChange}
            />
            <div className="flex flex-wrap items-center gap-1">
              {timeline.map((ts, index) => {
                const selected = !isLive && ts === at;
                return (
                  <Button
                    key={ts}
                    variant={selected ? 'secondary' : 'ghost'}
                    size="sm"
                    aria-pressed={selected}
                    onClick={() => onAtChange(ts)}
                  >
                    <span className="type-micro">T{index + 1}</span>
                    <span className="type-code-sm">{formatShortTick(ts)}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="type-caption text-text-3">
            {count === 1
              ? `Single recorded timestamp: ${formatUtcTimestamp(timeline[0])}.`
              : 'Record episodes and facts to scrub across time.'}
          </p>
        )}
      </FrameBody>
    </Frame>
  );
}
