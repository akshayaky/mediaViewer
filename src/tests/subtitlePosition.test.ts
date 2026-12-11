import { describe, expect, it } from 'vitest';
import {
  BoxRect,
  computeNativeSubPos,
  computeSubtitleBottomPercent
} from '../helper/subtitlePosition';

const makeRect = (left: number, top: number, width: number, height: number): BoxRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height
});

describe('computeSubtitleBottomPercent', () => {
  const viewport = makeRect(0, 0, 1920, 1080);
  // Seekbar near bottom: top at 990 (90px from bottom)
  const seekbar = makeRect(24, 990, 1872, 20);
  // Logo on bottom-left: x=24..424, y=820..950
  const logo = makeRect(24, 820, 400, 130);

  it('keeps resting position when controls are hidden', () => {
    const sub = makeRect(760, 1000, 400, 50);
    expect(computeSubtitleBottomPercent(0, false, viewport, sub, seekbar, logo)).toBe(2);
    expect(computeSubtitleBottomPercent(15, false, viewport, sub, seekbar, logo)).toBe(15);
  });

  it('clears only the seekbar when centered subtitle does not horizontally overlap logo', () => {
    // Centered narrow subtitle: x=760..1160 (does not touch logo x=24..424)
    const sub = makeRect(760, 1000, 400, 50);
    // Required bottom = 1080 - (990 - 8) = 98px -> 98 / 1080 * 100 = 9.07%
    const pct = computeSubtitleBottomPercent(0, true, viewport, sub, seekbar, logo);
    expect(pct).toBeCloseTo(9.07, 2);
  });

  it('clears the logo when wide subtitle horizontally overlaps logo', () => {
    // Wide subtitle: x=300..1620 (overlaps logo x=24..424)
    const sub = makeRect(300, 1000, 1320, 80);
    // Required bottom = 1080 - (820 - 8) = 268px -> 268 / 1080 * 100 = 24.81%
    const pct = computeSubtitleBottomPercent(0, true, viewport, sub, seekbar, logo);
    expect(pct).toBeCloseTo(24.81, 2);
  });

  it('does not move subtitle up if verticalPosition is already above seekbar and does not overlap logo', () => {
    const sub = makeRect(760, 880, 400, 50);
    // 12% of 1080 = 129.6px > 98px seekbar clearance
    expect(computeSubtitleBottomPercent(12, true, viewport, sub, seekbar, logo)).toBe(12);
  });

  it('does not move subtitle up if verticalPosition is already above both seekbar and logo', () => {
    const sub = makeRect(300, 680, 1320, 80);
    // 30% of 1080 = 324px > 268px logo clearance
    expect(computeSubtitleBottomPercent(30, true, viewport, sub, seekbar, logo)).toBe(30);
  });

  it('ignores logo in portrait layout (logoRect = null)', () => {
    const portraitViewport = makeRect(0, 0, 400, 225);
    const portraitSeekbar = makeRect(12, 185, 376, 12);
    const sub = makeRect(40, 180, 320, 30);
    // Required bottom = 225 - (185 - 8) = 48px -> 48 / 225 * 100 = 21.33%
    expect(computeSubtitleBottomPercent(0, true, portraitViewport, sub, portraitSeekbar, null)).toBeCloseTo(21.33, 2);
    // Already above seekbar
    expect(computeSubtitleBottomPercent(25, true, portraitViewport, sub, portraitSeekbar, null)).toBe(25);
  });
});

describe('computeNativeSubPos', () => {
  const viewport = makeRect(0, 0, 1920, 1080);
  const seekbar = makeRect(24, 990, 1872, 20);

  it('returns 100 - verticalPosition when controls are hidden', () => {
    const logo = makeRect(24, 820, 400, 130);
    expect(computeNativeSubPos(0, false, viewport, seekbar, logo)).toBe('100');
    expect(computeNativeSubPos(20, false, viewport, seekbar, logo)).toBe('80');
  });

  it('clears only seekbar on wide screens where logo stays in left 28%', () => {
    // logo right = 424 <= 1920 * 0.28 (537.6)
    const logo = makeRect(24, 820, 400, 130);
    // 98 / 1080 = 9.07% -> rounded 9% -> sub-pos 91
    expect(computeNativeSubPos(0, true, viewport, seekbar, logo)).toBe('91');
    // Already above seekbar (12% > 9%) -> stays at 12% (sub-pos 88)
    expect(computeNativeSubPos(12, true, viewport, seekbar, logo)).toBe('88');
  });

  it('clears logo on narrower screens where logo extends into centered subtitle zone', () => {
    const narrowViewport = makeRect(0, 0, 960, 540);
    const narrowSeekbar = makeRect(24, 460, 912, 20);
    // logo right = 380 > 960 * 0.28 (268.8)
    const wideLogo = makeRect(24, 340, 356, 100);
    // logo clearance = 540 - (340 - 8) = 208px -> 208 / 540 = 38.5% -> 39% -> sub-pos 61
    expect(computeNativeSubPos(0, true, narrowViewport, narrowSeekbar, wideLogo)).toBe('61');
    // Already above logo (45%) -> stays at 45% (sub-pos 55)
    expect(computeNativeSubPos(45, true, narrowViewport, narrowSeekbar, wideLogo)).toBe('55');
  });
});
