import { describe, it, expect } from 'vitest';
import {
  applyDelayToTextTrack,
  clampSubtitleDelay,
  formatSubtitleDelay,
  getActiveSubtitleTextAtTime,
  type CueTiming,
} from '../helper/subtitleDelay';

function createMockTrack(cues: Array<{ startTime: number; endTime: number; text: string }>): TextTrack {
  const cueList = Object.assign([...cues], {
    getCueById: () => null,
  }) as unknown as TextTrackCueList;

  return {
    cues: cueList,
  } as unknown as TextTrack;
}

describe('subtitleDelay helpers', () => {
  it('normalizes and rounds subtitle delay values without a 30s limit', () => {
    expect(clampSubtitleDelay(0)).toBe(0);
    expect(clampSubtitleDelay(-0)).toBe(0);
    expect(clampSubtitleDelay(0.1 + 0.2)).toBe(0.3);
    expect(clampSubtitleDelay(-0.1 - 0.2)).toBe(-0.3);
    expect(clampSubtitleDelay(99)).toBe(99);
    expect(clampSubtitleDelay(-99)).toBe(-99);
    expect(clampSubtitleDelay(120.44)).toBe(120.4);
    expect(clampSubtitleDelay(Number.NaN)).toBe(0);
    expect(clampSubtitleDelay(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('formats positive, negative, and zero subtitle delays', () => {
    expect(formatSubtitleDelay(0)).toBe('0.0s');
    expect(formatSubtitleDelay(-0)).toBe('0.0s');
    expect(formatSubtitleDelay(0.5)).toBe('+0.5s');
    expect(formatSubtitleDelay(-1.5)).toBe('-1.5s');
    expect(formatSubtitleDelay(99)).toBe('+99.0s');
    expect(formatSubtitleDelay(-99)).toBe('-99.0s');
  });

  it('shifts TextTrack cues positively and negatively without losing original timings', () => {
    const track = createMockTrack([
      { startTime: 1.0, endTime: 3.0, text: 'First' },
      { startTime: 5.0, endTime: 8.0, text: 'Second' },
    ]);
    const originalTimings = new WeakMap<TextTrackCue, CueTiming>();

    // Shift negative past 0 for first cue
    applyDelayToTextTrack(track, -4.0, originalTimings);
    expect(track.cues![0].startTime).toBe(0);
    expect(track.cues![0].endTime).toBe(0);
    expect(track.cues![1].startTime).toBe(1.0);
    expect(track.cues![1].endTime).toBe(4.0);

    // Shift positive
    applyDelayToTextTrack(track, 2.5, originalTimings);
    expect(track.cues![0].startTime).toBe(3.5);
    expect(track.cues![0].endTime).toBe(5.5);
    expect(track.cues![1].startTime).toBe(7.5);
    expect(track.cues![1].endTime).toBe(10.5);

    // Reset back to 0 restores exact original timings
    applyDelayToTextTrack(track, 0, originalTimings);
    expect(track.cues![0].startTime).toBe(1.0);
    expect(track.cues![0].endTime).toBe(3.0);
    expect(track.cues![1].startTime).toBe(5.0);
    expect(track.cues![1].endTime).toBe(8.0);
  });

  it('computes active subtitle text at a given playback time', () => {
    const track = createMockTrack([
      { startTime: 2.0, endTime: 4.0, text: 'Line 1' },
      { startTime: 3.0, endTime: 5.0, text: 'Line 2' },
    ]);

    expect(getActiveSubtitleTextAtTime(track, 1.5)).toBe('');
    expect(getActiveSubtitleTextAtTime(track, 2.5)).toBe('Line 1');
    expect(getActiveSubtitleTextAtTime(track, 3.5)).toBe('Line 1\nLine 2');
    expect(getActiveSubtitleTextAtTime(track, 5.0)).toBe('');
  });
});
