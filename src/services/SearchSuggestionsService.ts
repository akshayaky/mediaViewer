import { LocalFile, Media, MediaEngagementEntry, MediaHistory, PlaybackProgress } from '../types/media';

export interface SuggestionSection {
  id: 'continue_recent' | 'frequent_opened' | 'unplayed_local' | 'recently_added';
  title: string;
  subtitle: string;
  items: Media[];
}

export interface BuildSuggestionsInput {
  media: Media[];
  files: LocalFile[];
  history: MediaHistory[];
  progress: PlaybackProgress[];
  engagement?: Record<string, MediaEngagementEntry>;
  sectionLimit?: number;
  nowMs?: number;
}

const DEFAULT_SECTION_LIMIT = 8;
const RECENT_HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const ACTIVE_HISTORY_STATUSES = new Set(['Currently', 'Watched Episode', 'Finished']);

function parseTimeMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function buildSearchSuggestions({
  media,
  files,
  history,
  progress,
  engagement = {},
  sectionLimit = DEFAULT_SECTION_LIMIT,
  nowMs = Date.now(),
}: BuildSuggestionsInput): SuggestionSection[] {
  if (media.length === 0) return [];

  const mediaById = new Map(media.map(m => [m.id, m]));
  const usedIds = new Set<string>();

  const takeUnique = (candidates: Media[], limit: number): Media[] => {
    const out: Media[] = [];
    for (const item of candidates) {
      if (usedIds.has(item.id)) continue;
      usedIds.add(item.id);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };

  // 1. Continue & Recent (in-progress playback first, then recent active history within 30d)
  const inProgressRank = new Map<string, number>();
  for (const p of progress) {
    if (!p.is_completed && p.position_seconds > 10 && mediaById.has(p.media_id)) {
      const ts = parseTimeMs(p.updated_at);
      const prev = inProgressRank.get(p.media_id) ?? -1;
      if (ts > prev) inProgressRank.set(p.media_id, ts);
    }
  }

  const recentHistoryRank = new Map<string, number>();
  for (const h of history) {
    if (!ACTIVE_HISTORY_STATUSES.has(h.status) || !mediaById.has(h.media_id)) continue;
    const ts = parseTimeMs(h.completed_at || h.started_at || h.created_at);
    if (nowMs - ts <= RECENT_HISTORY_WINDOW_MS) {
      const prev = recentHistoryRank.get(h.media_id) ?? -1;
      if (ts > prev) recentHistoryRank.set(h.media_id, ts);
    }
  }

  const continueRecentCandidates: Media[] = [
    ...Array.from(inProgressRank.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => mediaById.get(id)!),
    ...Array.from(recentHistoryRank.entries())
      .filter(([id]) => !inProgressRank.has(id))
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => mediaById.get(id)!),
  ];
  const continueRecent = takeUnique(continueRecentCandidates, sectionLimit);

  // 2. Frequently Searched & Recently Opened (pruned against active mediaById)
  const engagementCandidates = Object.entries(engagement)
    .filter(([id, entry]) => mediaById.has(id) && ((entry.searchHitCount || 0) > 0 || (entry.openCount || 0) > 0))
    .sort(([, a], [, b]) => {
      const scoreA = (a.searchHitCount || 0) * 2 + (a.openCount || 0);
      const scoreB = (b.searchHitCount || 0) * 2 + (b.openCount || 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      const timeA = Math.max(parseTimeMs(a.lastSearchedAt), parseTimeMs(a.lastOpenedAt));
      const timeB = Math.max(parseTimeMs(b.lastSearchedAt), parseTimeMs(b.lastOpenedAt));
      return timeB - timeA;
    })
    .map(([id]) => mediaById.get(id)!);
  const frequentOpened = takeUnique(engagementCandidates, sectionLimit);

  // 3. Unplayed Local Files (exists === true, zero history, zero progress)
  const playedMediaIds = new Set<string>();
  for (const h of history) playedMediaIds.add(h.media_id);
  for (const p of progress) playedMediaIds.add(p.media_id);

  const localAvailableIds = new Set<string>();
  for (const f of files) {
    if (f.exists && f.media_id && mediaById.has(f.media_id)) {
      localAvailableIds.add(f.media_id);
    }
  }

  const unplayedLocalCandidates = Array.from(localAvailableIds)
    .filter(id => !playedMediaIds.has(id))
    .map(id => mediaById.get(id)!)
    .sort((a, b) => parseTimeMs(b.created_at) - parseTimeMs(a.created_at));
  const unplayedLocal = takeUnique(unplayedLocalCandidates, sectionLimit);

  // 4. Recently Added
  const recentlyAddedCandidates = [...media].sort(
    (a, b) => parseTimeMs(b.created_at) - parseTimeMs(a.created_at)
  );
  const recentlyAdded = takeUnique(recentlyAddedCandidates, sectionLimit);

  const sections: SuggestionSection[] = [
    {
      id: 'continue_recent',
      title: 'Continue & Recently Played',
      subtitle: 'Pick up where you left off',
      items: continueRecent,
    },
    {
      id: 'frequent_opened',
      title: 'Frequently Searched & Opened',
      subtitle: 'Your most visited titles',
      items: frequentOpened,
    },
    {
      id: 'unplayed_local',
      title: 'Ready to Play Locally',
      subtitle: 'Available local files not yet watched',
      items: unplayedLocal,
    },
    {
      id: 'recently_added',
      title: 'Recently Added',
      subtitle: 'Latest additions to your library',
      items: recentlyAdded,
    },
  ];

  return sections.filter(s => s.items.length > 0);
}

export function getCompactModalSuggestions(
  input: BuildSuggestionsInput,
  totalLimit: number = 6
): Media[] {
  const sections = buildSearchSuggestions({ ...input, sectionLimit: totalLimit });
  const result: Media[] = [];
  for (const section of sections) {
    for (const item of section.items) {
      result.push(item);
      if (result.length >= totalLimit) return result;
    }
  }
  return result;
}

export function getTopGenreChips(
  media: Media[],
  limit: number = 6
): Array<{ label: string; token: string }> {
  const counts = new Map<string, number>();
  for (const item of media) {
    for (const rawGenre of item.genres || []) {
      const genre = rawGenre.trim();
      if (!genre) continue;
      counts.set(genre, (counts.get(genre) || 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([genre]) => ({
      label: genre,
      token: `genre:${genre.replace(/\s+/g, '-')}`,
    }));
}
