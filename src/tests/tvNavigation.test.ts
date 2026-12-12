import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

import { dbService } from '../services/DatabaseService';
import { getMediaCardMaxWidth, getMediaCardWidth, getPortraitGridColumnCount } from '../helper/mediaCardSizing';
import {
  clearFocusSnapshots,
  focusElementSafely,
  popFocusSnapshot,
  pushFocusSnapshot,
  scoreCandidate,
} from '../tv/spatialNavigation';
import { dispatchTvBack, registerTvBackHandler } from '../tv/useTvNavigation';

function rect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

describe('TV Spatial Navigation & Sizing', () => {
  it('scores aligned directional candidates higher than unaligned candidates', () => {
    const origin = rect(100, 100, 180, 260);
    const rightAligned = rect(300, 100, 180, 260);
    const rightMisaligned = rect(300, 420, 180, 260);
    const toTheLeft = rect(0, 100, 80, 260);

    const alignedScore = scoreCandidate(origin, rightAligned, 'right');
    const misalignedScore = scoreCandidate(origin, rightMisaligned, 'right');
    const invalidScore = scoreCandidate(origin, toTheLeft, 'right');

    expect(alignedScore).not.toBeNull();
    expect(misalignedScore).not.toBeNull();
    expect(alignedScore!).toBeLessThan(misalignedScore!);
    expect(invalidScore).toBeNull();
  });

  it('prefers closer rows when navigating vertically', () => {
    const origin = rect(200, 100, 200, 120);
    const row2SameCol = rect(200, 280, 200, 120);
    const row3SameCol = rect(200, 460, 200, 120);

    const scoreRow2 = scoreCandidate(origin, row2SameCol, 'down');
    const scoreRow3 = scoreCandidate(origin, row3SameCol, 'down');

    expect(scoreRow2).not.toBeNull();
    expect(scoreRow3).not.toBeNull();
    expect(scoreRow2!).toBeLessThan(scoreRow3!);
  });

  it('prefers the immediate next settings/form row over a distant horizontally aligned control', () => {
    const origin = rect(800, 100, 120, 36);
    const nextRowUnaligned = rect(200, 160, 180, 36);
    const distantAligned = rect(800, 620, 120, 36);

    const nextRowScore = scoreCandidate(origin, nextRowUnaligned, 'down');
    const distantScore = scoreCandidate(origin, distantAligned, 'down');

    expect(nextRowScore).not.toBeNull();
    expect(distantScore).not.toBeNull();
    expect(nextRowScore!).toBeLessThan(distantScore!);
  });

  it('computes 10-foot TV card dimensions and portrait grid columns', () => {
    expect(getMediaCardWidth('portrait', true)).toBe('clamp(180px, 14vw, 260px)');
    expect(getMediaCardWidth('landscape', true)).toBe('clamp(280px, 24vw, 420px)');
    expect(getMediaCardMaxWidth('portrait', true)).toBe('260px');
    expect(getMediaCardMaxWidth('landscape', true)).toBe('420px');

    const cols1080p = getPortraitGridColumnCount(1700, 20, 1920, true);
    expect(cols1080p).toBeGreaterThanOrEqual(5);
    expect(cols1080p).toBeLessThanOrEqual(8);
  });

  it('dispatches TV back handlers in LIFO order and falls back when unhandled', () => {
    const calls: string[] = [];
    const unsub1 = registerTvBackHandler(() => {
      calls.push('first');
      return false;
    });
    const unsub2 = registerTvBackHandler(() => {
      calls.push('second');
      return true;
    });

    let fallbackCalled = false;
    const handled = dispatchTvBack(() => {
      fallbackCalled = true;
    });

    expect(handled).toBe(true);
    expect(calls).toEqual(['second']);
    expect(fallbackCalled).toBe(false);

    unsub2();
    const handledAfterPop = dispatchTvBack(() => {
      fallbackCalled = true;
    });

    expect(handledAfterPop).toBe(false);
    expect(calls).toEqual(['second', 'first']);
    expect(fallbackCalled).toBe(true);

    unsub1();
  });
});

describe('TV Mode Settings Persistence', () => {
  beforeEach(async () => {
    const { resetMockTauriDatabase } = await import('./tauriSqlMock');
    await dbService.init();
    resetMockTauriDatabase();
  });

  it('persists tv_mode, tv_overscan_padding, and tv_fullscreen_on_desktop in SQLite', async () => {
    await dbService.saveSetting('tv_mode', 'on');
    await dbService.saveSetting('tv_overscan_padding', 64);
    await dbService.saveSetting('tv_fullscreen_on_desktop', false);

    const settings = await dbService.getSettings();
    expect(settings.tv_mode).toBe('on');
    expect(settings.tv_overscan_padding).toBe(64);
    expect(settings.tv_fullscreen_on_desktop).toBe(false);
  });
});

describe('Focus Snapshot & Rail Scroll Restoration', () => {
  class MockHtmlElement {
    isConnected = true;
    attrs: Record<string, string> = {};
    focus = vi.fn();
    scrollIntoView = vi.fn();
    private insideRail: boolean;

    constructor(insideRail = false, attrs: Record<string, string> = {}) {
      this.insideRail = insideRail;
      this.attrs = attrs;
    }

    getAttribute(name: string): string | null {
      return this.attrs[name] ?? null;
    }

    closest(selector: string): HTMLElement | null {
      if (selector === '[data-focus-zone="rail"]' && this.insideRail) {
        return this as unknown as HTMLElement;
      }
      return null;
    }

    contains(other: unknown): boolean {
      return other === this;
    }

    getBoundingClientRect() {
      return { left: 20, top: 100, right: 200, bottom: 360, width: 180, height: 260 };
    }
  }

  class MockInputElement {}
  class MockTextAreaElement {}

  function setupDomMocks(tvMode: string | null, tvInput: string | null) {
    const body = new MockHtmlElement(false);
    const rootAttrs: Record<string, string> = {};
    if (tvMode !== null) rootAttrs['data-tv-mode'] = tvMode;
    if (tvInput !== null) rootAttrs['data-tv-input'] = tvInput;
    const documentElement = new MockHtmlElement(false, rootAttrs);

    const doc = {
      body,
      documentElement,
      activeElement: body as unknown as HTMLElement,
      querySelector: vi.fn(() => null),
    };

    vi.stubGlobal('HTMLElement', MockHtmlElement);
    vi.stubGlobal('HTMLInputElement', MockInputElement);
    vi.stubGlobal('HTMLTextAreaElement', MockTextAreaElement);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', {
      getComputedStyle: () => ({ display: 'flex', visibility: 'visible', pointerEvents: 'auto' }),
    });

    return { doc, body };
  }

  afterEach(() => {
    clearFocusSnapshots();
    vi.unstubAllGlobals();
  });

  it('does not scroll horizontal rails when restoring focus snapshot in pointer/non-TV mode', () => {
    const { doc } = setupDomMocks(null, 'pointer');
    const railCard = new MockHtmlElement(true, { 'data-card-media-id': 'movie-1' });
    doc.activeElement = railCard as unknown as HTMLElement;

    pushFocusSnapshot('[data-card-media-id="movie-1"]', railCard as unknown as HTMLElement);
    expect(popFocusSnapshot()).toBe(true);

    expect(railCard.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(railCard.scrollIntoView).not.toHaveBeenCalled();
  });

  it('uses inline nearest (not center) when restoring focus snapshot in TV D-pad mode', () => {
    const { doc } = setupDomMocks('true', 'dpad');
    const railCard = new MockHtmlElement(true, { 'data-card-media-id': 'movie-2' });
    doc.activeElement = railCard as unknown as HTMLElement;

    pushFocusSnapshot('[data-card-media-id="movie-2"]', railCard as unknown as HTMLElement);
    expect(popFocusSnapshot()).toBe(true);

    expect(railCard.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(railCard.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'auto',
      block: 'nearest',
      inline: 'nearest',
    });
  });

  it('still centers rail items during direct focusElementSafely (D-pad rail navigation)', () => {
    setupDomMocks('true', 'dpad');
    const railCard = new MockHtmlElement(true, { 'data-card-media-id': 'movie-3' });

    expect(focusElementSafely(railCard as unknown as HTMLElement)).toBe(true);
    expect(railCard.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'center',
    });
  });

  it('prefers the clicked card element when document.activeElement is document.body', () => {
    setupDomMocks(null, 'pointer');
    const clickedCard = new MockHtmlElement(true, { 'data-card-media-id': 'movie-4' });

    pushFocusSnapshot('[data-card-media-id="movie-4"]', clickedCard as unknown as HTMLElement);
    expect(popFocusSnapshot()).toBe(true);

    expect(clickedCard.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(clickedCard.scrollIntoView).not.toHaveBeenCalled();
  });
});
