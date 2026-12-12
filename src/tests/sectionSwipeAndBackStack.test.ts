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

  it('restores history sentinel when a new handler registers before async history.back() popstate fires', () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const historyEntries: Array<{ isSheetOpen?: boolean } | null> = [null];
    let historyIndex = 0;

    const mockWindow = {
      history: {
        get state() {
          return historyEntries[historyIndex];
        },
        pushState(state: { isSheetOpen?: boolean } | null) {
          historyEntries.splice(historyIndex + 1, historyEntries.length, state);
          historyIndex = historyEntries.length - 1;
        },
        back() {
          if (historyIndex > 0) {
            historyIndex -= 1;
          }
        },
      },
    };

    (globalThis as { window?: unknown }).window = mockWindow;
    try {
      const unsubDrilldown = registerMobileBackHandler(() => true);
      expect(mockWindow.history.state?.isSheetOpen).toBe(true);

      // Simulate Analytics drilldown closing and MediaDetailView opening in the same commit
      // before the async popstate from history.back() has fired.
      unsubDrilldown();
      let detailClosed = false;
      const unsubDetail = registerMobileBackHandler(() => {
        detailClosed = true;
        return true;
      });

      // Async popstate from unsubDrilldown's history.back() arrives
      expect(dispatchMobileBack()).toBe(true);
      expect(detailClosed).toBe(false);
      // Sentinel must have been re-pushed so the user's actual back press still works
      expect(mockWindow.history.state?.isSheetOpen).toBe(true);

      // User presses hardware/browser back button
      mockWindow.history.back();
      expect(dispatchMobileBack()).toBe(true);
      expect(detailClosed).toBe(true);

      unsubDetail();
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
