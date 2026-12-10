import { useMemo } from 'react';
import { formatShortTick, formatUtcTimestamp, type GraphMode } from '@/api';
import { ChevronLeft, ChevronRight, Icon, Time, Undo } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { Frame, FrameActions, FrameBody, FrameHeader, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { SegmentedControl, SegmentedControlItem } from '@/components/sodium/ui/segmented-control';
import { Slider } from '@/components/sodium/ui/slider';
import { Tag } from '@/components/sodium/ui/tag';

interface TimeSliderProps {
  timeline: string[];
  at: string | null;
  mode: GraphMode;
  onAtChange: (nextAt: string | null) => void;
  onModeChange: (nextMode: GraphMode) => void;
}

interface TimelineBucket {
  at: string;
  firstAt: string;
  count: number;
  timestamps: string[];
}

const BUCKET_WINDOW_MS = 60_000;
const MAX_TICK_BUTTONS = 6;

function buildTimelineBuckets(timeline: string[]): TimelineBucket[] {
  const buckets: TimelineBucket[] = [];
  for (const ts of timeline) {
    const ms = Date.parse(ts);
    const prev = buckets[buckets.length - 1];
    if (prev && !Number.isNaN(ms)) {
      const prevStart = Date.parse(prev.firstAt);
      if (!Number.isNaN(prevStart) && Math.abs(ms - prevStart) < BUCKET_WINDOW_MS) {
        prev.at = ts;
        prev.count += 1;
        prev.timestamps.push(ts);
        continue;
      }
    }
    buckets.push({
      at: ts,
      firstAt: ts,
      count: 1,
      timestamps: [ts],
    });
  }
  return buckets;
}

function selectTickIndices(total: number, activeIndex: number, maxTicks = MAX_TICK_BUTTONS): number[] {
  if (total <= maxTicks) {
    return Array.from({ length: total }, (_, i) => i);
  }
  const indices = new Set<number>([0, total - 1]);
  if (activeIndex >= 0 && activeIndex < total) {
    indices.add(activeIndex);
  }
  const slots = maxTicks - indices.size;
  if (slots > 0) {
    const step = (total - 1) / (maxTicks - 1);
    for (let i = 1; i < maxTicks - 1 && indices.size < maxTicks; i += 1) {
      indices.add(Math.round(i * step));
    }
  }
  return Array.from(indices).sort((a, b) => a - b);
}

export function TimeSlider({ timeline, at, mode, onAtChange, onModeChange }: TimeSliderProps) {
  const buckets = useMemo(() => buildTimelineBuckets(timeline), [timeline]);
  const count = buckets.length;

  const activeIndex = useMemo(() => {
    if (!at || count === 0) return Math.max(0, count - 1);
    const exact = buckets.findIndex((b) => b.at === at || b.timestamps.includes(at));
    if (exact >= 0) return exact;
    return count - 1;
  }, [at, buckets, count]);

  const clampedIndex = count > 0 ? Math.min(Math.max(0, activeIndex), count - 1) : 0;
  const currentBucket = count > 0 ? buckets[clampedIndex] : null;
  const isLive = at === null;

  const tickIndices = useMemo(
    () => selectTickIndices(count, isLive ? -1 : clampedIndex, MAX_TICK_BUTTONS),
    [count, isLive, clampedIndex],
  );

  const handleSliderChange = (value: number | readonly number[]) => {
    if (count === 0) return;
    const raw = Array.isArray(value) ? value[0] : value;
    const idx = Math.min(Math.max(0, Math.round(raw)), count - 1);
    onAtChange(buckets[idx]?.at ?? null);
  };

  const handleStep = (delta: number) => {
    if (count === 0) return;
    const base = isLive ? count - 1 : clampedIndex;
    const nextIdx = Math.min(Math.max(0, base + delta), count - 1);
    onAtChange(buckets[nextIdx]?.at ?? null);
  };

  const modeCaption =
    mode === 'belief'
      ? 'Shows what the agent believed at this checkpoint.'
      : 'Shows what was actually true after later fixes.';

  return (
    <Frame aria-label="Memory timeline">
      <FrameHeader>
        <FrameTitle>Timeline</FrameTitle>
        <FrameValue meta className="hidden sm:inline">
          {isLive
            ? 'Latest memory'
            : `${formatUtcTimestamp(at)} (${clampedIndex + 1} of ${count})`}
        </FrameValue>
        <FrameActions>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous checkpoint"
            disabled={count === 0 || (!isLive && clampedIndex <= 0)}
            onClick={() => handleStep(-1)}
          >
            <Icon icon={ChevronLeft} size={14} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next checkpoint"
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
            Latest
          </Button>
        </FrameActions>
      </FrameHeader>

      <FrameBody className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              size="sm"
              value={mode}
              aria-label="Memory view mode"
              onValueChange={(next) => {
                if (next === 'belief' || next === 'truth') {
                  onModeChange(next);
                }
              }}
            >
              <SegmentedControlItem value="belief">What agent thought</SegmentedControlItem>
              <SegmentedControlItem value="truth">What was actually true</SegmentedControlItem>
            </SegmentedControl>
            <p key={mode} className="strata-text-swap type-caption text-text-2">
              {modeCaption}
            </p>
          </div>

          <div className="flex items-center gap-2 text-text-2">
            <Icon icon={Time} size={14} />
            <span key={at ?? 'live'} className="strata-text-swap type-code-sm text-text-1">
              {isLive ? 'Latest' : formatUtcTimestamp(at)}
            </span>
            {currentBucket && currentBucket.count > 1 ? (
              <Tag size="sm" variant="neutral">
                {currentBucket.count} updates
              </Tag>
            ) : null}
          </div>
        </div>

        {count > 1 ? (
          <div className="flex flex-col gap-1.5">
            <Slider
              aria-label="Scrub memory timeline"
              min={0}
              max={count - 1}
              step={1}
              value={clampedIndex}
              onValueChange={handleSliderChange}
            />
            <div className="flex flex-wrap items-center justify-between gap-1">
              {tickIndices.map((idx) => {
                const bucket = buckets[idx];
                const selected = !isLive && idx === clampedIndex;
                return (
                  <Button
                    key={bucket.at}
                    variant={selected ? 'secondary' : 'ghost'}
                    size="sm"
                    aria-pressed={selected}
                    onClick={() => onAtChange(bucket.at)}
                  >
                    <span className="type-micro">T{idx + 1}</span>
                    <span className="type-code-sm">{formatShortTick(bucket.at)}</span>
                    {bucket.count > 1 ? (
                      <span className="type-micro text-text-3">({bucket.count})</span>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="type-caption text-text-3">
            {count === 1 && currentBucket
              ? `Single checkpoint: ${formatUtcTimestamp(currentBucket.at)}${currentBucket.count > 1 ? ` (${currentBucket.count} updates)` : ''}.`
              : 'Save memories from your coding agent to scrub through time.'}
          </p>
        )}
      </FrameBody>
    </Frame>
  );
}
