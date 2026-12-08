import { describe, expect, it } from 'vitest';
import {
  buildSearchSuggestions,
  getCompactModalSuggestions,
  getTopGenreChips,
} from '../services/SearchSuggestionsService';
import { LocalFile, Media, MediaEngagementEntry, MediaHistory, PlaybackProgress } from '../types/media';

const makeMedia = (id: string, overrides: Partial<Media> = {}): Media => ({
  id,
  type: overrides.type || 'Film',
  title: overrides.title || `Title ${id}`,
  genres: overrides.genres || ['Action'],
  created_at: overrides.created_at || '2026-01-01T00:00:00.000Z',
  updated_at: overrides.updated_at || '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('SearchSuggestionsService', () => {
  it('ranks and deduplicates across Continue/Recent, Frequent/Opened, Unplayed Local, and Recently Added', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
    const media: Media[] = [
      makeMedia('m1', { title: 'In Progress Movie', created_at: '2026-01-01T00:00:00.000Z' }),
      makeMedia('m2', { title: 'Frequently Searched', created_at: '2026-02-01T00:00:00.000Z' }),
      makeMedia('m3', { title: 'Unplayed Local', created_at: '2026-03-01T00:00:00.000Z' }),
      makeMedia('m4', { title: 'Recently Added', created_at: '2026-12-07T00:00:00.000Z' }),
    ];

    const progress: PlaybackProgress[] = [
      {
        id: 'p1',
        media_id: 'm1',
        position_seconds: 120,
        duration_seconds: 600,
        updated_at: '2026-12-08T10:00:00.000Z',
        is_completed: false,
      },
    ];

    const history: MediaHistory[] = [
      {
        id: 'h1',
        media_id: 'm1',
        status: 'Currently',
        source: 'Manual',
        created_at: '2026-12-08T09:00:00.000Z',
      },
    ];

    const files: LocalFile[] = [
      {
        id: 'f1',
        media_id: 'm3',
        path: '/movies/unplayed.mkv',
        filename: 'unplayed.mkv',
        extension: 'mkv',
        size: 1000,
        discovered_at: '2026-12-01T00:00:00.000Z',
        last_seen_at: '2026-12-01T00:00:00.000Z',
        exists: true,
        file_type: 'movie',
      },
    ];

    const engagement: Record<string, MediaEngagementEntry> = {
      // m1 is already in Continue/Recent so it should be deduplicated out of Frequent
      m1: { openCount: 10, searchHitCount: 5, lastSearchedAt: '2026-12-08T10:00:00.000Z' },
      m2: { openCount: 3, searchHitCount: 4, lastSearchedAt: '2026-12-07T10:00:00.000Z' },
      // deleted-id should be ignored safely
      'deleted-id': { openCount: 99, searchHitCount: 99, lastOpenedAt: '2026-12-08T11:00:00.000Z' },
    };

    const sections = buildSearchSuggestions({
      media,
      files,
      history,
      progress,
      engagement,
      nowMs,
    });

    expect(sections.map(s => s.id)).toEqual([
      'continue_recent',
      'frequent_opened',
      'unplayed_local',
      'recently_added',
    ]);
    expect(sections[0].items.map(i => i.id)).toEqual(['m1']);
    expect(sections[1].items.map(i => i.id)).toEqual(['m2']);
    expect(sections[2].items.map(i => i.id)).toEqual(['m3']);
    expect(sections[3].items.map(i => i.id)).toEqual(['m4']);
  });

  it('caps compact modal suggestions to requested limit', () => {
    const media = Array.from({ length: 12 }, (_, idx) =>
      makeMedia(`m${idx}`, { created_at: `2026-12-0${(idx % 9) + 1}T00:00:00.000Z` })
    );

    const compact = getCompactModalSuggestions(
      { media, files: [], history: [], progress: [] },
      6
    );
    expect(compact.length).toBe(6);
  });

  it('formats top genre chips with hyphens for single-token filter parsing', () => {
    const media: Media[] = [
      makeMedia('1', { genres: ['Sci Fi', 'Action'] }),
      makeMedia('2', { genres: ['Sci Fi', 'Drama'] }),
    ];

    const chips = getTopGenreChips(media, 3);
    expect(chips[0]).toEqual({ label: 'Sci Fi', token: 'genre:Sci-Fi' });
  });
});
