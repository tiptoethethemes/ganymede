'use client';

import { usePlayer } from '@videojs/react/video';

export type TimelineRange = {
  start: number;
  end: number;
  label?: string;
};

export interface TimelineRangesProps {
  ranges: readonly TimelineRange[];
}

// Shaded spans on the seek bar (detected breaks). Purely visual.
export function TimelineRanges({ ranges }: TimelineRangesProps) {
  const duration = usePlayer((state) => (state as unknown as { duration: number }).duration);

  if (!Number.isFinite(duration) || duration <= 0 || ranges.length === 0) {
    return null;
  }

  return (
    <div className="video-timeline-ranges" aria-hidden="true">
      {ranges.map((range) => {
        const start = Math.max(0, Math.min(range.start, duration));
        const end = Math.max(start, Math.min(range.end, duration));
        if (end - start <= 0) return null;
        return (
          <span
            key={`${range.start}-${range.end}`}
            className="video-timeline-range"
            title={range.label}
            style={{ left: `${(start / duration) * 100}%`, width: `${((end - start) / duration) * 100}%` }}
          />
        );
      })}
    </div>
  );
}
