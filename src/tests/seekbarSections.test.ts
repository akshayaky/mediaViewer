import { describe, it, expect } from 'vitest';
import { buildSeekbarSections, getSeekbarSectionAtTime } from '../helper/seekbarSections';
import type { MediaSkipSegments } from '../types/media';

function makeSegments(overrides: Partial<MediaSkipSegments> = {}): MediaSkipSegments {
  return {
    id: 'seg-1',
    external_id: 'tt1234567',
    provider: 'introdb',
    media_type: 'tv',
    season: 1,
    episode: 1,
    intro: null,
    recap: null,
    outro: null,
    status: 'found',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('buildSeekbarSections', () => {
  it('returns empty array when skipSegments is null, not_found, or duration is invalid', () => {
    expect(buildSeekbarSections(null, 1200)).toEqual([]);
    expect(buildSeekbarSections(undefined, 1200)).toEqual([]);
    expect(buildSeekbarSections(makeSegments({ status: 'not_found', intro: { start: 10, end: 60 } }), 1200)).toEqual([]);
    expect(buildSeekbarSections(makeSegments({ intro: { start: 10, end: 60 } }), 0)).toEqual([]);
    expect(buildSeekbarSections(makeSegments({ intro: { start: 10, end: 60 } }), -10)).toEqual([]);
  });

  it('does not synthesize a 90% outro section when outro is absent from IntroDB', () => {
    const sections = buildSeekbarSections(
      makeSegments({
        intro: { start: 30, end: 90 },
        outro: null,
      }),
      1000
    );

    expect(sections.map(s => [s.type, s.start, s.end])).toEqual([
      ['content', 0, 30],
      ['intro', 30, 90],
      ['content', 90, 1000],
    ]);
    expect(sections.some(s => s.type === 'outro')).toBe(false);
  });

  it('partitions timeline into recap, intro, content, and outro sections', () => {
    const sections = buildSeekbarSections(
      makeSegments({
        recap: { start: 0, end: 45 },
        intro: { start: 45, end: 135 },
        outro: { start: 1200, end: 1300 },
      }),
      1300
    );

    expect(sections.map(s => ({ type: s.type, label: s.label, start: s.start, end: s.end }))).toEqual([
      { type: 'recap', label: 'Recap', start: 0, end: 45 },
      { type: 'intro', label: 'Intro', start: 45, end: 135 },
      { type: 'content', label: null, start: 135, end: 1200 },
      { type: 'outro', label: 'Outro', start: 1200, end: 1300 },
    ]);

    const totalWidth = sections.reduce((sum, s) => sum + s.widthPercent, 0);
    expect(totalWidth).toBeCloseTo(100, 6);
  });

  it('clamps segment bounds to [0, duration] and ignores out-of-range segments', () => {
    const sections = buildSeekbarSections(
      makeSegments({
        intro: { start: -5, end: 60 },
        outro: { start: 950, end: 1200 },
      }),
      1000
    );

    expect(sections.map(s => [s.type, s.start, s.end])).toEqual([
      ['intro', 0, 60],
      ['content', 60, 950],
      ['outro', 950, 1000],
    ]);

    const outOfRange = buildSeekbarSections(
      makeSegments({
        outro: { start: 1100, end: 1200 },
      }),
      1000
    );
    expect(outOfRange).toEqual([]);
  });

  it('handles overlapping segments without producing negative or duplicate ranges', () => {
    const sections = buildSeekbarSections(
      makeSegments({
        recap: { start: 0, end: 50 },
        intro: { start: 40, end: 100 },
      }),
      500
    );

    expect(sections.map(s => [s.type, s.start, s.end])).toEqual([
      ['recap', 0, 50],
      ['intro', 50, 100],
      ['content', 100, 500],
    ]);
  });
});

describe('getSeekbarSectionAtTime', () => {
  it('returns the matching section for a given timestamp', () => {
    const sections = buildSeekbarSections(
      makeSegments({
        intro: { start: 30, end: 90 },
        outro: { start: 900, end: 1000 },
      }),
      1000
    );

    expect(getSeekbarSectionAtTime(sections, 0)?.type).toBe('content');
    expect(getSeekbarSectionAtTime(sections, 30)?.type).toBe('intro');
    expect(getSeekbarSectionAtTime(sections, 60)?.label).toBe('Intro');
    expect(getSeekbarSectionAtTime(sections, 90)?.type).toBe('content');
    expect(getSeekbarSectionAtTime(sections, 950)?.label).toBe('Outro');
    expect(getSeekbarSectionAtTime(sections, 1000)?.label).toBe('Outro');
    expect(getSeekbarSectionAtTime([], 50)).toBeNull();
  });
});
