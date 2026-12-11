import type { MediaSkipSegments, SkipSegmentBounds } from '../types/media';

export type SeekbarSectionType = 'recap' | 'intro' | 'outro' | 'content';

export interface SeekbarSection {
  id: string;
  type: SeekbarSectionType;
  label: string | null;
  start: number;
  end: number;
  startPercent: number;
  widthPercent: number;
}

const MIN_SECTION_GAP_SECONDS = 0.01;

interface CandidateSegment {
  type: Exclude<SeekbarSectionType, 'content'>;
  label: string;
  start: number;
  end: number;
}

const SECTION_PRIORITY: Record<CandidateSegment['type'], number> = {
  recap: 0,
  intro: 1,
  outro: 2,
};

function clampSegmentBounds(
  bounds: SkipSegmentBounds | null | undefined,
  duration: number
): { start: number; end: number } | null {
  if (!bounds) return null;
  if (!Number.isFinite(bounds.start) || !Number.isFinite(bounds.end)) return null;

  const start = Math.max(0, bounds.start);
  const end = Math.min(duration, bounds.end);
  if (end <= start) return null;

  return { start, end };
}

/**
 * Builds YouTube-style timeline sections from IntroDB skip segments.
 * Only uses explicit segments from `skipSegments` (never synthesizes a 90% outro).
 */
export function buildSeekbarSections(
  skipSegments: MediaSkipSegments | null | undefined,
  duration: number
): SeekbarSection[] {
  if (!skipSegments || skipSegments.status !== 'found') return [];
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const candidates: CandidateSegment[] = [];
  const entries: Array<{ type: CandidateSegment['type']; label: string; bounds: SkipSegmentBounds | null | undefined }> = [
    { type: 'recap', label: 'Recap', bounds: skipSegments.recap },
    { type: 'intro', label: 'Intro', bounds: skipSegments.intro },
    { type: 'outro', label: 'Outro', bounds: skipSegments.outro },
  ];

  for (const entry of entries) {
    const clamped = clampSegmentBounds(entry.bounds, duration);
    if (clamped) {
      candidates.push({
        type: entry.type,
        label: entry.label,
        start: clamped.start,
        end: clamped.end,
      });
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    return SECTION_PRIORITY[a.type] - SECTION_PRIORITY[b.type];
  });

  const sections: SeekbarSection[] = [];
  let cursor = 0;

  const pushSection = (type: SeekbarSectionType, label: string | null, start: number, end: number) => {
    sections.push({
      id: `${type}-${start}-${end}`,
      type,
      label,
      start,
      end,
      startPercent: (start / duration) * 100,
      widthPercent: ((end - start) / duration) * 100,
    });
  };

  for (const candidate of candidates) {
    let segStart = Math.max(cursor, candidate.start);
    if (segStart >= candidate.end) continue;

    if (segStart - cursor > MIN_SECTION_GAP_SECONDS) {
      pushSection('content', null, cursor, segStart);
    } else {
      segStart = cursor;
    }

    pushSection(candidate.type, candidate.label, segStart, candidate.end);
    cursor = candidate.end;
  }

  if (duration - cursor > MIN_SECTION_GAP_SECONDS) {
    pushSection('content', null, cursor, duration);
  } else if (sections.length > 0 && cursor < duration) {
    const last = sections[sections.length - 1];
    last.end = duration;
    last.widthPercent = ((duration - last.start) / duration) * 100;
  }

  return sections;
}

/**
 * Returns the seekbar section containing `time`, or null if no sections exist.
 */
export function getSeekbarSectionAtTime(
  sections: SeekbarSection[],
  time: number
): SeekbarSection | null {
  if (sections.length === 0 || !Number.isFinite(time)) return null;

  const clampedTime = Math.max(0, time);
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    const isLast = i === sections.length - 1;
    if (clampedTime >= section.start && (isLast ? clampedTime <= section.end : clampedTime < section.end)) {
      return section;
    }
  }

  return null;
}
