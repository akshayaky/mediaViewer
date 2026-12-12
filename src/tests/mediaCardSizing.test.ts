import { describe, expect, it } from 'vitest';
import { getLandscapeGridColumnCount, getPortraitGridColumnCount } from '../helper/mediaCardSizing';

describe('mediaCardSizing', () => {
  it('computes portrait grid column counts from container and viewport width', () => {
    expect(getPortraitGridColumnCount(0, 20, 1440, false)).toBe(2);
    expect(getPortraitGridColumnCount(0, 20, 1920, true)).toBe(5);
    expect(getPortraitGridColumnCount(1200, 20, 1440, false)).toBe(5);
    expect(getPortraitGridColumnCount(360, 8, 390, false)).toBe(2);
  });

  it('computes landscape grid column counts from container and viewport width', () => {
    expect(getLandscapeGridColumnCount(0, 20, 1440, false)).toBe(2);
    expect(getLandscapeGridColumnCount(0, 20, 1920, true)).toBe(3);
    expect(getLandscapeGridColumnCount(1200, 20, 1440, false)).toBe(4);
    expect(getLandscapeGridColumnCount(360, 8, 390, false)).toBe(2);
  });
});
