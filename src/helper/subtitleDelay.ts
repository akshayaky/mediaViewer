export const SUBTITLE_DELAY_MIN = -30;
export const SUBTITLE_DELAY_MAX = 30;
export const SUBTITLE_DELAY_STEP = 0.5;
export const SUBTITLE_DELAY_FINE_STEP = 0.1;

export interface CueTiming {
  startTime: number;
  endTime: number;
}

/** Clamps subtitle delay in seconds to [-30, 30] and rounds to 0.1s precision. */
export function clampSubtitleDelay(delaySeconds: number): number {
  if (!Number.isFinite(delaySeconds)) return 0;
  const clamped = Math.min(SUBTITLE_DELAY_MAX, Math.max(SUBTITLE_DELAY_MIN, delaySeconds));
  const rounded = Math.round(clamped * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** Formats subtitle delay in seconds for display (e.g. "0.0s", "+0.5s", "-1.5s"). */
export function formatSubtitleDelay(delaySeconds: number): string {
  const normalized = clampSubtitleDelay(delaySeconds);
  if (normalized === 0) return '0.0s';
  return `${normalized > 0 ? '+' : ''}${normalized.toFixed(1)}s`;
}

/**
 * Shifts all cues in an HTML5 TextTrack by `delaySeconds` relative to their
 * original timings stored in `originalTimings`.
 */
export function applyDelayToTextTrack(
  track: TextTrack,
  delaySeconds: number,
  originalTimings: WeakMap<TextTrackCue, CueTiming>
): void {
  const cues = track.cues;
  if (!cues) return;

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    let orig = originalTimings.get(cue);
    if (!orig) {
      orig = { startTime: cue.startTime, endTime: cue.endTime };
      originalTimings.set(cue, orig);
    }

    const shiftedStart = orig.startTime + delaySeconds;
    const shiftedEnd = orig.endTime + delaySeconds;
    if (shiftedEnd <= 0) {
      cue.startTime = 0;
      cue.endTime = 0;
    } else {
      cue.startTime = Math.max(0, shiftedStart);
      cue.endTime = Math.max(cue.startTime, shiftedEnd);
    }
  }
}

/**
 * Computes active subtitle text at `currentTime` directly from `track.cues`.
 */
export function getActiveSubtitleTextAtTime(track: TextTrack, currentTime: number): string {
  const cues = track.cues;
  if (!cues) return '';

  const texts: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startTime <= currentTime && currentTime < cue.endTime) {
      const text = 'text' in cue && typeof (cue as VTTCue).text === 'string'
        ? (cue as VTTCue).text
        : '';
      if (text) {
        texts.push(text);
      }
    }
  }
  return texts.join('\n');
}
