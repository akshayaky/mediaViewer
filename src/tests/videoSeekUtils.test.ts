import { describe, expect, it } from 'vitest';
import {
  buildTvMultiSeekSlots,
  getTvMultiSeekFetchOrder,
  INITIAL_SEEK_INDICATOR_STATE,
  nextSeekIndicatorState,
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
});
