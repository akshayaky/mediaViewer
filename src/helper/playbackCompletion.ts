import type { PlaybackProgress } from '../types/media';

type Checkpoint = Pick<PlaybackProgress, 'position_seconds' | 'duration_seconds' | 'is_completed'>;

const COMPLETION_FRACTION = 0.9;

export function getValidOutroStart(outroStart: number | null | undefined, duration: number): number | undefined {
  if (outroStart == null || !Number.isFinite(outroStart) || outroStart <= 0) return undefined;
  return duration > 0 && outroStart > duration ? undefined : outroStart;
}

export function isPlaybackCompleted(progress: Checkpoint, outroStart?: number | null): boolean {
  const outro = getValidOutroStart(outroStart, progress.duration_seconds);
  if (outro !== undefined) return progress.position_seconds >= outro;
  return progress.is_completed || (
    progress.duration_seconds > 0 && progress.position_seconds >= progress.duration_seconds * COMPLETION_FRACTION
  );
}

/** Identifies a checkpoint that could have triggered the old percentage-based completion. */
export function isBeforeOutroAfterFallback(progress: Checkpoint, outroStart?: number | null): boolean {
  const outro = getValidOutroStart(outroStart, progress.duration_seconds);
  return outro !== undefined && progress.position_seconds < outro &&
    progress.duration_seconds > 0 && progress.position_seconds >= progress.duration_seconds * COMPLETION_FRACTION;
}
