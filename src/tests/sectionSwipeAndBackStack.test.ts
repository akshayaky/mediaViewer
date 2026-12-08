import { afterEach, describe, expect, it } from 'vitest';
import {
  clearMobileBackStackForTests,
  dispatchMobileBack,
  registerMobileBackHandler,
} from '../helper/mobileBackStack';
import {
  EDGE_DEAD_ZONE_PX,
  evaluateSwipeGesture,
  shouldIgnoreSwipeStart,
} from '../hooks/useSectionSwipe';

describe('useSectionSwipe pure helpers', () => {
  it('enforces 28px Android left and right edge dead-zones', () => {
    expect(
      shouldIgnoreSwipeStart({ clientX: EDGE_DEAD_ZONE_PX - 1, viewportWidth: 400 })
    ).toBe(true);
    expect(
      shouldIgnoreSwipeStart({ clientX: 400 - EDGE_DEAD_ZONE_PX + 1, viewportWidth: 400 })
    ).toBe(true);
    expect(
      shouldIgnoreSwipeStart({ clientX: 200, viewportWidth: 400 })
    ).toBe(false);
  });

  it('ignores swipe starts inside open dialogs, no-swipe zones, and interactive controls', () => {
    expect(
      shouldIgnoreSwipeStart({ clientX: 200, viewportWidth: 400, hasOpenDialog: true })
    ).toBe(true);
    expect(
      shouldIgnoreSwipeStart({ clientX: 200, viewportWidth: 400, isInsideNoSwipeZone: true })
    ).toBe(true);
    expect(
      shouldIgnoreSwipeStart({ clientX: 200, viewportWidth: 400, isInteractiveElement: true })
    ).toBe(true);
  });

  it('locks horizontal axis, clamps at first/last tab, and commits past threshold', () => {
    // At index 0, swiping right (+dx) cannot switch past Home -> rubber-band clamp
    const atStart = evaluateSwipeGesture({
      dx: 120,
      dy: 8,
      width: 400,
      velocityX: 0.2,
      currentIndex: 0,
      tabCount: 4,
    });
    expect(atStart.shouldLockHorizontal).toBe(true);
    expect(atStart.canSwitch).toBe(false);
    expect(atStart.shouldCommit).toBe(false);
    expect(atStart.effectiveOffsetPx).toBeCloseTo(120 * 0.22);

    // At index 0, swiping left (-120px on 400px width) commits to index 1
    const commitNext = evaluateSwipeGesture({
      dx: -120,
      dy: 10,
      width: 400,
      velocityX: -0.2,
      currentIndex: 0,
      tabCount: 4,
    });
    expect(commitNext.shouldLockHorizontal).toBe(true);
    expect(commitNext.direction).toBe(1);
    expect(commitNext.canSwitch).toBe(true);
    expect(commitNext.shouldCommit).toBe(true);

    // Vertical scroll aborts horizontal lock
    const verticalScroll = evaluateSwipeGesture({
      dx: 10,
      dy: 32,
      width: 400,
      velocityX: 0,
      currentIndex: 1,
      tabCount: 4,
    });
    expect(verticalScroll.shouldAbortVertical).toBe(true);
    expect(verticalScroll.shouldLockHorizontal).toBe(false);
  });
});

describe('mobileBackStack LIFO ordering', () => {
  afterEach(() => {
    clearMobileBackStackForTests();
  });

  it('invokes only the topmost handler on each back dispatch', () => {
    const order: string[] = [];
    const unsubFilters = registerMobileBackHandler(() => {
      order.push('filters');
      return true;
    });
    const unsubConfirm = registerMobileBackHandler(() => {
      order.push('confirm');
      return true;
    });

    expect(dispatchMobileBack()).toBe(true);
    expect(order).toEqual(['confirm']);

    expect(dispatchMobileBack()).toBe(true);
    expect(order).toEqual(['confirm', 'filters']);

    expect(dispatchMobileBack()).toBe(false);
    unsubConfirm();
    unsubFilters();
  });
});
