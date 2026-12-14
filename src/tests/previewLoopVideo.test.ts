import { describe, expect, it } from 'vitest';
import { getPreviewLoopBounds } from '../components/PreviewLoopVideo';

describe('getPreviewLoopBounds', () => {
  it('returns a 3-second window starting at startTime for standard videos', () => {
    expect(getPreviewLoopBounds(120, 42)).toEqual({ loopStart: 42, loopEnd: 45 });
  });

  it('clamps loopStart to at least 0.5s before video end', () => {
    expect(getPreviewLoopBounds(60, 59.9)).toEqual({ loopStart: 59.5, loopEnd: 60 });
  });

  it('loops from 0 when video duration is shorter than 3 seconds', () => {
    expect(getPreviewLoopBounds(2.2, 1.5)).toEqual({ loopStart: 0, loopEnd: 2.2 });
  });

  it('handles unknown or non-finite duration gracefully', () => {
    expect(getPreviewLoopBounds(Number.NaN, 15)).toEqual({ loopStart: 15, loopEnd: 18 });
  });
});
