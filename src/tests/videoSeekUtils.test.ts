import { describe, expect, it } from 'vitest';
import {
  buildTvMultiSeekSlots,
  calculateMaxSeekSpeed,
  calculateSeekSpeed,
  computeAdaptiveSeekStep,
  DEFAULT_SEEK_ACCELERATION_CONFIG,
  DEFAULT_TV_HYBRID_SEEK_CONFIG,
  getActiveSeekArrowKey,
  getTvMultiSeekFetchOrder,
  INITIAL_SEEK_INDICATOR_STATE,
  nextSeekIndicatorState,
  pressSeekArrowKey,
  releaseSeekArrowKey,
  resolveSeekAccelerationConfig,
  resolveTvHybridSeekConfig,
  SEEK_ACCUMULATION_WINDOW_MS
} from '../helper/videoSeekUtils';

describe('videoSeekUtils', () => {
  it('accumulates seek seconds when pressed repeatedly in the same direction within the window', () => {
    let state = INITIAL_SEEK_INDICATOR_STATE;

    state = nextSeekIndicatorState(state, 10, 1000);
    expect(state).toEqual({ direction: 'right', amount: 10, count: 1, lastAt: 1000 });

    state = nextSeekIndicatorState(state, 10, 1500);
    expect(state).toEqual({ direction: 'right', amount: 20, count: 2, lastAt: 1500 });

    state = nextSeekIndicatorState(state, 10, 2000);
    expect(state).toEqual({ direction: 'right', amount: 30, count: 3, lastAt: 2000 });
  });

  it('resets accumulation when direction reverses or after the window expires', () => {
    let state = nextSeekIndicatorState(INITIAL_SEEK_INDICATOR_STATE, 10, 1000);
    state = nextSeekIndicatorState(state, 10, 1400);
    expect(state.amount).toBe(20);

    // Direction reversal resets
    state = nextSeekIndicatorState(state, -10, 1600);
    expect(state).toEqual({ direction: 'left', amount: 10, count: 1, lastAt: 1600 });

    // Expired window resets
    state = nextSeekIndicatorState(state, -10, 1600 + SEEK_ACCUMULATION_WINDOW_MS + 100);
    expect(state).toEqual({
      direction: 'left',
      amount: 10,
      count: 1,
      lastAt: 1600 + SEEK_ACCUMULATION_WINDOW_MS + 100
    });
  });

  it('continues accumulating when indicator is actively held', () => {
    let state = nextSeekIndicatorState(INITIAL_SEEK_INDICATOR_STATE, 10, 1000);
    state = nextSeekIndicatorState(state, 10, 5000, { isIndicatorActive: true });
    expect(state.amount).toBe(20);
    expect(state.count).toBe(2);
  });

  it('builds 5 TV multi-seek slots for -20, -10, current, +10, +20 with out-of-range bounds', () => {
    expect(buildTvMultiSeekSlots(100, 600)).toEqual([
      { offset: -20, time: 80, isCurrent: false },
      { offset: -10, time: 90, isCurrent: false },
      { offset: 0, time: 100, isCurrent: true },
      { offset: 10, time: 110, isCurrent: false },
      { offset: 20, time: 120, isCurrent: false }
    ]);

    expect(buildTvMultiSeekSlots(12, 600)).toEqual([
      { offset: -20, time: null, isCurrent: false },
      { offset: -10, time: 2, isCurrent: false },
      { offset: 0, time: 12, isCurrent: true },
      { offset: 10, time: 22, isCurrent: false },
      { offset: 20, time: 32, isCurrent: false }
    ]);

    expect(buildTvMultiSeekSlots(592, 600)).toEqual([
      { offset: -20, time: 572, isCurrent: false },
      { offset: -10, time: 582, isCurrent: false },
      { offset: 0, time: 592, isCurrent: true },
      { offset: 10, time: null, isCurrent: false },
      { offset: 20, time: null, isCurrent: false }
    ]);
  });

  it('orders TV multi-seek frame fetches center-outward', () => {
    expect(getTvMultiSeekFetchOrder(100, 600)).toEqual([100, 90, 110, 80, 120]);
    expect(getTvMultiSeekFetchOrder(12, 600)).toEqual([12, 2, 22, 32]);
  });

  it('tracks pressed seek arrow keys so a newly pressed direction takes precedence without interruption', () => {
    let pressed = pressSeekArrowKey([], 'ArrowRight');
    expect(getActiveSeekArrowKey(pressed)).toBe('ArrowRight');

    // Pressing the opposite direction while still holding the first switches to the new one
    pressed = pressSeekArrowKey(pressed, 'ArrowLeft');
    expect(pressed).toEqual(['ArrowRight', 'ArrowLeft']);
    expect(getActiveSeekArrowKey(pressed)).toBe('ArrowLeft');

    // Releasing the first key leaves the new key active
    pressed = releaseSeekArrowKey(pressed, 'ArrowRight');
    expect(pressed).toEqual(['ArrowLeft']);
    expect(getActiveSeekArrowKey(pressed)).toBe('ArrowLeft');

    // Releasing the remaining key clears active direction
    pressed = releaseSeekArrowKey(pressed, 'ArrowLeft');
    expect(getActiveSeekArrowKey(pressed)).toBeNull();
  });

  it('restores the remaining held seek arrow key if the newer key is released first', () => {
    let pressed = pressSeekArrowKey([], 'ArrowLeft');
    pressed = pressSeekArrowKey(pressed, 'ArrowRight');
    expect(getActiveSeekArrowKey(pressed)).toBe('ArrowRight');

    pressed = releaseSeekArrowKey(pressed, 'ArrowRight');
    expect(getActiveSeekArrowKey(pressed)).toBe('ArrowLeft');
  });

  it('resolves configurable TV hybrid seek timing thresholds with defaults', () => {
    expect(DEFAULT_TV_HYBRID_SEEK_CONFIG).toEqual({
      multiClickWindowMs: 400,
      commitDelayMs: 400,
      previewDismissDelayMs: 2000
    });

    expect(resolveTvHybridSeekConfig({ commitDelayMs: 600 })).toEqual({
      multiClickWindowMs: 400,
      commitDelayMs: 600,
      previewDismissDelayMs: 2000
    });

    expect(resolveTvHybridSeekConfig({
      multiClickWindowMs: -10,
      previewDismissDelayMs: 3000
    })).toEqual({
      multiClickWindowMs: 0,
      commitDelayMs: 400,
      previewDismissDelayMs: 3000
    });
  });

  it('calculates max seek speed as 3% of duration clamped between 15 and 300 seconds', () => {
    expect(calculateMaxSeekSpeed(0)).toBe(15);
    expect(calculateMaxSeekSpeed(120)).toBe(15);
    expect(calculateMaxSeekSpeed(600)).toBe(18);
    expect(calculateMaxSeekSpeed(3600)).toBe(108);
    expect(calculateMaxSeekSpeed(10000)).toBe(300);
    expect(calculateMaxSeekSpeed(20000)).toBe(300);
  });

  it('ramps seek speed along a smooth non-linear curve from 5s/s to max speed over 3 seconds', () => {
    const duration = 3600; // max speed = 108 s/s
    const speedAtStart = calculateSeekSpeed(duration, 0);
    const speedAtHalf = calculateSeekSpeed(duration, 1500);
    const speedAtThreeQuarters = calculateSeekSpeed(duration, 2250);
    const speedAtEnd = calculateSeekSpeed(duration, 3000);
    const speedBeyondEnd = calculateSeekSpeed(duration, 5000);

    expect(speedAtStart).toBe(5);
    expect(speedAtHalf).toBeGreaterThan(speedAtStart);
    expect(speedAtHalf).toBeLessThan((5 + 108) / 2); // ease-in: slower than linear midpoint
    expect(speedAtThreeQuarters).toBeGreaterThan(speedAtHalf);
    expect(speedAtEnd).toBe(108);
    expect(speedBeyondEnd).toBe(108);
  });

  it('clamps adaptive seek steps within video boundaries [0, duration]', () => {
    const forwardStep = computeAdaptiveSeekStep({
      currentTargetTime: 100,
      durationSeconds: 3600,
      direction: 1,
      holdElapsedMs: 0,
      dtMs: 200
    });
    expect(forwardStep.speedSecondsPerSec).toBe(5);
    expect(forwardStep.nextTargetTime).toBe(101);
    expect(forwardStep.deltaSeconds).toBe(1);

    const upperClamped = computeAdaptiveSeekStep({
      currentTargetTime: 598,
      durationSeconds: 600,
      direction: 1,
      holdElapsedMs: 3000,
      dtMs: 500
    });
    expect(upperClamped.nextTargetTime).toBe(600);
    expect(upperClamped.deltaSeconds).toBe(2);

    const lowerClamped = computeAdaptiveSeekStep({
      currentTargetTime: 1.5,
      durationSeconds: 600,
      direction: -1,
      holdElapsedMs: 3000,
      dtMs: 500
    });
    expect(lowerClamped.nextTargetTime).toBe(0);
    expect(lowerClamped.deltaSeconds).toBe(-1.5);

    const zeroDuration = computeAdaptiveSeekStep({
      currentTargetTime: 0,
      durationSeconds: 0,
      direction: 1,
      holdElapsedMs: 1000,
      dtMs: 100
    });
    expect(zeroDuration.nextTargetTime).toBe(0);
  });

  it('supports configurable seek acceleration parameters', () => {
    expect(DEFAULT_SEEK_ACCELERATION_CONFIG).toEqual({
      initialSpeedSecondsPerSec: 5,
      maxSpeedDurationRatio: 0.03,
      minMaxSpeedSecondsPerSec: 15,
      maxMaxSpeedSecondsPerSec: 300,
      rampDurationMs: 3000,
      curveExponent: 2,
      holdThresholdMs: 220,
      tickIntervalMs: 100
    });

    const custom = resolveSeekAccelerationConfig({
      initialSpeedSecondsPerSec: 8,
      rampDurationMs: 2000,
      maxMaxSpeedSecondsPerSec: 200
    });
    expect(custom.initialSpeedSecondsPerSec).toBe(8);
    expect(custom.rampDurationMs).toBe(2000);
    expect(custom.maxMaxSpeedSecondsPerSec).toBe(200);
    expect(calculateSeekSpeed(10000, 2000, custom)).toBe(200);
  });
});
