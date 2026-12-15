export const SEEK_ACCUMULATION_WINDOW_MS = 1200;
export const TV_MULTI_SEEK_OFFSETS = [-20, -10, 0, 10, 20] as const;

export type SeekDirection = 'left' | 'right';

export interface SeekIndicatorState {
  direction: SeekDirection | null;
  amount: number;
  count: number;
  lastAt: number;
}

export const INITIAL_SEEK_INDICATOR_STATE: SeekIndicatorState = {
  direction: null,
  amount: 0,
  count: 0,
  lastAt: 0
};

/**
 * Updates accumulated seek seconds and consecutive seek count when seeks occur
 * in the same direction within the accumulation window.
 */
export function nextSeekIndicatorState(
  prev: SeekIndicatorState,
  deltaSeconds: number,
  now: number,
  options?: { isIndicatorActive?: boolean; windowMs?: number }
): SeekIndicatorState {
  const direction: SeekDirection = deltaSeconds < 0 ? 'left' : 'right';
  const absDelta = Math.round(Math.abs(deltaSeconds));
  const windowMs = options?.windowMs ?? SEEK_ACCUMULATION_WINDOW_MS;
  const withinWindow =
    prev.direction === direction &&
    (options?.isIndicatorActive || (prev.lastAt > 0 && now - prev.lastAt <= windowMs));

  return {
    direction,
    amount: withinWindow ? prev.amount + absDelta : absDelta,
    count: withinWindow ? prev.count + 1 : 1,
    lastAt: now
  };
}

export interface TvMultiSeekSlot {
  offset: number;
  time: number | null;
  isCurrent: boolean;
}

/**
 * Builds the 5-slot TV thumbnail strip centered on `targetTime` (-20s, -10s, 0, +10s, +20s).
 * Out-of-range slots return `time: null` so the center thumbnail stays centered.
 */
export function buildTvMultiSeekSlots(targetTime: number, duration: number): TvMultiSeekSlot[] {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const clampedTarget = Math.min(Math.max(0, targetTime), safeDuration);

  return TV_MULTI_SEEK_OFFSETS.map(offset => {
    const slotTime = clampedTarget + offset;
    const isValid = safeDuration > 0 && slotTime >= 0 && slotTime <= safeDuration;
    return {
      offset,
      time: isValid ? slotTime : null,
      isCurrent: offset === 0
    };
  });
}

/**
 * Orders valid TV multi-seek timestamps center-outward so the current frame renders first.
 */
export function getTvMultiSeekFetchOrder(targetTime: number, duration: number): number[] {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (safeDuration <= 0) return [];
  const clampedTarget = Math.min(Math.max(0, targetTime), safeDuration);

  const priorityOffsets = [0, -10, 10, -20, 20];
  const ordered: number[] = [];
  for (const offset of priorityOffsets) {
    const slotTime = clampedTarget + offset;
    if (slotTime >= 0 && slotTime <= safeDuration) {
      ordered.push(slotTime);
    }
  }
  return ordered;
}
