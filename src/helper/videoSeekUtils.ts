export const SEEK_ACCUMULATION_WINDOW_MS = 1200;
export const TV_MULTI_SEEK_OFFSETS = [-20, -10, 0, 10, 20] as const;

export interface TvHybridSeekConfig {
  multiClickWindowMs: number;
  commitDelayMs: number;
  previewDismissDelayMs: number;
}

export const DEFAULT_TV_HYBRID_SEEK_CONFIG: TvHybridSeekConfig = {
  multiClickWindowMs: 400,
  commitDelayMs: 400,
  previewDismissDelayMs: 2000
};

export interface SeekAccelerationConfig {
  /** Minimum/initial seek speed when holding starts (video seconds per real second). */
  initialSpeedSecondsPerSec: number;
  /** Fraction of total video duration used to compute max seek speed (e.g. 0.03 = 3%). */
  maxSpeedDurationRatio: number;
  /** Lower clamp for maximum seek speed (video seconds per real second). */
  minMaxSpeedSecondsPerSec: number;
  /** Upper clamp for maximum seek speed (video seconds per real second). */
  maxMaxSpeedSecondsPerSec: number;
  /** Hold duration in ms required to reach maximum seek speed. */
  rampDurationMs: number;
  /** Non-linear curve exponent (> 1 for smooth ease-in acceleration). */
  curveExponent: number;
  /** Delay in ms before a press transitions into continuous hold-seeking. */
  holdThresholdMs: number;
  /** Tick interval in ms while hold-seeking is active. */
  tickIntervalMs: number;
}

export const DEFAULT_SEEK_ACCELERATION_CONFIG: SeekAccelerationConfig = {
  initialSpeedSecondsPerSec: 100,
  maxSpeedDurationRatio: 0.10,
  minMaxSpeedSecondsPerSec: 30,
  maxMaxSpeedSecondsPerSec: 3000,
  rampDurationMs: 3000,
  curveExponent: 0.8,
  holdThresholdMs: 220,
  tickIntervalMs: 100
};

/**
 * Merges partial adaptive seek acceleration overrides with defaults.
 */
export function resolveSeekAccelerationConfig(
  overrides?: Partial<SeekAccelerationConfig>
): SeekAccelerationConfig {
  const minMax = Math.max(0, overrides?.minMaxSpeedSecondsPerSec ?? DEFAULT_SEEK_ACCELERATION_CONFIG.minMaxSpeedSecondsPerSec);
  const maxMax = Math.max(minMax, overrides?.maxMaxSpeedSecondsPerSec ?? DEFAULT_SEEK_ACCELERATION_CONFIG.maxMaxSpeedSecondsPerSec);

  return {
    initialSpeedSecondsPerSec: Math.max(0, overrides?.initialSpeedSecondsPerSec ?? DEFAULT_SEEK_ACCELERATION_CONFIG.initialSpeedSecondsPerSec),
    maxSpeedDurationRatio: Math.max(0, overrides?.maxSpeedDurationRatio ?? DEFAULT_SEEK_ACCELERATION_CONFIG.maxSpeedDurationRatio),
    minMaxSpeedSecondsPerSec: minMax,
    maxMaxSpeedSecondsPerSec: maxMax,
    rampDurationMs: Math.max(1, overrides?.rampDurationMs ?? DEFAULT_SEEK_ACCELERATION_CONFIG.rampDurationMs),
    curveExponent: Math.max(0.1, overrides?.curveExponent ?? DEFAULT_SEEK_ACCELERATION_CONFIG.curveExponent),
    holdThresholdMs: Math.max(0, overrides?.holdThresholdMs ?? DEFAULT_SEEK_ACCELERATION_CONFIG.holdThresholdMs),
    tickIntervalMs: Math.max(16, overrides?.tickIntervalMs ?? DEFAULT_SEEK_ACCELERATION_CONFIG.tickIntervalMs)
  };
}

/**
 * Calculates maximum seek speed as a percentage of video duration, clamped to [min, max].
 */
export function calculateMaxSeekSpeed(
  durationSeconds: number,
  config?: Partial<SeekAccelerationConfig>
): number {
  const resolved = resolveSeekAccelerationConfig(config);
  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  const rawMax = safeDuration * resolved.maxSpeedDurationRatio;
  return Math.min(resolved.maxMaxSpeedSecondsPerSec, Math.max(resolved.minMaxSpeedSecondsPerSec, rawMax));
}

/**
 * Computes instantaneous seek speed (video seconds per real second) along a smooth
 * non-linear acceleration curve from initial speed to max speed over rampDurationMs.
 */
export function calculateSeekSpeed(
  durationSeconds: number,
  holdElapsedMs: number,
  config?: Partial<SeekAccelerationConfig>
): number {
  const resolved = resolveSeekAccelerationConfig(config);
  const maxSpeed = calculateMaxSeekSpeed(durationSeconds, resolved);
  const initialSpeed = Math.min(resolved.initialSpeedSecondsPerSec, maxSpeed);
  const progress = Math.min(1, Math.max(0, holdElapsedMs / resolved.rampDurationMs));
  const curveFactor = Math.pow(progress, resolved.curveExponent);
  return initialSpeed + (maxSpeed - initialSpeed) * curveFactor;
}

export interface AdaptiveSeekStepParams {
  currentTargetTime: number;
  durationSeconds: number;
  direction: -1 | 1;
  holdElapsedMs: number;
  dtMs: number;
  config?: Partial<SeekAccelerationConfig>;
}

export interface AdaptiveSeekStepResult {
  nextTargetTime: number;
  speedSecondsPerSec: number;
  deltaSeconds: number;
}

/**
 * Advances a hold-seek target time by one tick using adaptive seek speed and
 * clamps the result within [0, durationSeconds].
 */
export function computeAdaptiveSeekStep(params: AdaptiveSeekStepParams): AdaptiveSeekStepResult {
  const safeDuration = Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
    ? params.durationSeconds
    : 0;
  const clampedCurrent = Math.min(Math.max(0, params.currentTargetTime), safeDuration);
  const speedSecondsPerSec = calculateSeekSpeed(safeDuration, params.holdElapsedMs, params.config);
  const dtSeconds = Math.max(0, params.dtMs / 1000);
  const rawNext = clampedCurrent + params.direction * speedSecondsPerSec * dtSeconds;
  const nextTargetTime = Math.min(Math.max(0, rawNext), safeDuration);

  return {
    nextTargetTime,
    speedSecondsPerSec,
    deltaSeconds: nextTargetTime - clampedCurrent
  };
}

/**
 * Merges partial TV hybrid seek timing overrides with defaults.
 */
export function resolveTvHybridSeekConfig(
  overrides?: Partial<TvHybridSeekConfig>
): TvHybridSeekConfig {
  return {
    multiClickWindowMs: Math.max(0, overrides?.multiClickWindowMs ?? DEFAULT_TV_HYBRID_SEEK_CONFIG.multiClickWindowMs),
    commitDelayMs: Math.max(0, overrides?.commitDelayMs ?? DEFAULT_TV_HYBRID_SEEK_CONFIG.commitDelayMs),
    previewDismissDelayMs: Math.max(0, overrides?.previewDismissDelayMs ?? DEFAULT_TV_HYBRID_SEEK_CONFIG.previewDismissDelayMs)
  };
}

export type SeekDirection = 'left' | 'right';
export type SeekArrowKey = 'ArrowLeft' | 'ArrowRight';

/**
 * Tracks pressed seek arrow keys in press order so the most recently pressed
 * key takes precedence without interrupting an active hold seek.
 */
export function pressSeekArrowKey(
  pressed: readonly SeekArrowKey[],
  key: SeekArrowKey
): SeekArrowKey[] {
  return [...pressed.filter(k => k !== key), key];
}

/**
 * Removes a released seek arrow key from the pressed key stack.
 */
export function releaseSeekArrowKey(
  pressed: readonly SeekArrowKey[],
  key: SeekArrowKey
): SeekArrowKey[] {
  return pressed.filter(k => k !== key);
}

/**
 * Returns the currently active seek arrow key (most recently pressed), or null.
 */
export function getActiveSeekArrowKey(
  pressed: readonly SeekArrowKey[]
): SeekArrowKey | null {
  return pressed.length > 0 ? pressed[pressed.length - 1] : null;
}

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
