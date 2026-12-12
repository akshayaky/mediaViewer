import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

import { dbService, AnalyticsDataset } from '../services/DatabaseService';
import {
  buildAnalyticsReport,
  DEFAULT_ANALYTICS_FILTERS,
  packCalendarWeeks,
  parseAnalyticsDate,
} from '../services/AnalyticsService';
import { Media, MediaHistory } from '../types/media';

function makeMedia(overrides: Partial<Media> & Pick<Media, 'id' | 'type' | 'title'>): Media {
  return {
    genres: [],
    created_at: '2026-01-01T10:00:00.000Z',
    updated_at: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeHistory(
  overrides: Partial<MediaHistory> & Pick<MediaHistory, 'id' | 'media_id' | 'status'>
): MediaHistory {
  return {
    source: 'Manual',
    created_at: '2026-01-15T12:00:00.000Z',
    ...overrides,
  };
}

describe('AnalyticsService', () => {
  it('parses YYYY-MM-DD, ISO timestamps, and human Notion dates without UTC shift', () => {
    const isoDate = parseAnalyticsDate('2026-03-10');
    expect(isoDate).not.toBeNull();
    expect(isoDate!.dayKey).toBe('2026-03-10');
    expect(isoDate!.hasExplicitTime).toBe(false);

    const notionDate = parseAnalyticsDate('September 26, 2026');
    expect(notionDate).not.toBeNull();
    expect(notionDate!.dayKey).toBe('2026-09-26');
    expect(notionDate!.hasExplicitTime).toBe(false);

    const fullIso = parseAnalyticsDate('2026-04-05T19:45:00');
    expect(fullIso).not.toBeNull();
    expect(fullIso!.dayKey).toBe('2026-04-05');
    expect(fullIso!.hasExplicitTime).toBe(true);
    expect(fullIso!.hour).toBe(19);

    expect(parseAnalyticsDate('   ')).toBeNull();
    expect(parseAnalyticsDate('not-a-date')).toBeNull();
  });

  it('computes type, status, abandonment comebacks, rewatches, and monthly velocity', () => {
    const film1 = makeMedia({
      id: 'f1',
      type: 'Film',
      title: 'Dune',
      genres: ['Sci-Fi', 'Adventure'],
      language: 'English',
      release_year: 2021,
      runtime: 155,
      cast: [{ id: 'c1', name: 'Timothee Chalamet' }],
      created_at: '2026-01-05',
    });
    const show1 = makeMedia({
      id: 't1',
      type: 'TV Series',
      title: 'Severance',
      genres: ['Sci-Fi', 'Thriller'],
      language: 'English',
      release_year: 2022,
      runtime: 50,
      seasons: [{ season_number: 1, name: 'Season 1', episode_count: 9 }],
      created_at: '2026-01-10',
    });
    const game1 = makeMedia({
      id: 'g1',
      type: 'VideoGame',
      title: 'Hollow Knight',
      genres: ['Metroidvania'],
      release_year: 2017,
      developer: 'Team Cherry',
      publisher: 'Team Cherry',
      created_at: '2026-02-01',
    });

    const history: MediaHistory[] = [
      makeHistory({
        id: 'h1',
        media_id: 'f1',
        status: 'Finished',
        started_at: '2026-01-06',
        completed_at: '2026-01-06',
        score: 4.5,
        source: 'Notion',
        created_at: '2026-01-06T20:00:00',
      }),
      makeHistory({
        id: 'h2',
        media_id: 'f1',
        status: 'Finished',
        completed_at: '2026-03-01',
        context: 'Rewatch',
        score: 5,
        source: 'Manual',
        created_at: '2026-03-01T21:00:00',
      }),
      makeHistory({
        id: 'h3',
        media_id: 't1',
        status: 'Abandoned',
        completed_at: '2026-01-20',
        score: 2.5,
        created_at: '2026-01-20T18:00:00',
      }),
      makeHistory({
        id: 'h4',
        media_id: 't1',
        status: 'Finished',
        started_at: '2026-02-05',
        completed_at: '2026-02-12',
        score: 5,
        created_at: '2026-02-12T22:00:00',
      }),
      makeHistory({
        id: 'h5',
        media_id: 'g1',
        status: 'Abandoned',
        started_at: '2026-02-02',
        completed_at: '2026-02-10',
        score: 2,
        created_at: '2026-02-10T15:00:00',
      }),
    ];

    const dataset: AnalyticsDataset = {
      media: [film1, show1, game1],
      history,
      playbackProgress: [],
      localFiles: [],
      gameSessions: [],
      searchEngagement: {},
    };

    const report = buildAnalyticsReport(dataset, DEFAULT_ANALYTICS_FILTERS, new Date(2026, 2, 15));

    expect(report.kpis.totalLibraryTitles).toBe(3);
    expect(report.kpis.finishedCount).toBe(3); // f1 x2 + t1 x1
    expect(report.kpis.uniqueFinishedTitles).toBe(2);
    expect(report.kpis.rewatchCount).toBe(1);
    expect(report.kpis.abandonedCount).toBe(2);
    expect(report.kpis.completionRatePct).toBe(60); // 3 / (3 + 2)
    expect(report.kpis.abandonmentRatePct).toBe(40);
    // Film 155*2 = 310 + TV 9*50 = 450 => 760 minutes
    expect(report.kpis.estimatedWatchMinutes).toBe(760);
    expect(report.breakdowns.abandonedComebacks).toHaveLength(1);
    expect(report.breakdowns.abandonedComebacks[0].media.id).toBe('t1');
    expect(report.breakdowns.rewatchLeaders[0].media.id).toBe('f1');
    expect(report.breakdowns.rewatchScoreDelta.avgFirstScore).toBe(4.5);
    expect(report.breakdowns.rewatchScoreDelta.avgRewatchScore).toBe(5);
    expect(report.breakdowns.byGenre[0].name).toBe('Sci-Fi');
    expect(report.breakdowns.ratingHistogram.some(b => b.ratingValue === 4.5 && b.count === 1)).toBe(true);
    expect(report.trends.map(t => t.bucketKey)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(report.trends[2].cumulativeLibrarySize).toBe(3);
  });

  it('tracks watch density streaks, date-only vs timestamped hours, and time-to-finish', () => {
    const film = makeMedia({ id: 'f1', type: 'Film', title: 'Alien', created_at: '2026-05-01' });
    const history: MediaHistory[] = [
      makeHistory({
        id: 'd1',
        media_id: 'f1',
        status: 'Watched Episode',
        completed_at: '2026-05-10', // date-only -> excluded from hourOfDay
        created_at: '2026-05-10T10:00:00',
      }),
      makeHistory({
        id: 'd2',
        media_id: 'f1',
        status: 'Watched Episode',
        completed_at: '2026-05-11T20:15:00',
        created_at: '2026-05-11T20:15:00',
      }),
      makeHistory({
        id: 'd3',
        media_id: 'f1',
        status: 'Finished',
        started_at: '2026-05-10',
        completed_at: '2026-05-12',
        created_at: '2026-05-12T21:00:00',
      }),
    ];

    const report = buildAnalyticsReport(
      { media: [film], history, playbackProgress: [], localFiles: [], gameSessions: [], searchEngagement: {} },
      DEFAULT_ANALYTICS_FILTERS,
      new Date(2026, 4, 12)
    );

    expect(report.density.streaks.longestStreakDays).toBe(3);
    expect(report.density.streaks.currentStreakDays).toBe(3);
    expect(report.density.dateOnlyEventCount).toBe(2); // d1 + d3 completed_at
    expect(report.density.timestampedEventCount).toBe(1); // d2
    expect(report.density.hourOfDay[20].count).toBe(1);
    expect(report.density.medianDaysToFinish).toBe(2);
  });

  it('computes overlapping calendar intervals, TV episode roll-ups, lane packing, and concurrency', () => {
    const film = makeMedia({ id: 'f1', type: 'Film', title: 'Heat' });
    const tv = makeMedia({ id: 't1', type: 'TV Series', title: 'Andor' });
    const game = makeMedia({ id: 'g1', type: 'VideoGame', title: 'Hades' });

    const history: MediaHistory[] = [
      makeHistory({
        id: 'ov1',
        media_id: 't1',
        status: 'Watched Episode',
        completed_at: '2026-06-03',
        context: 'S01E01',
        created_at: '2026-06-03T19:00:00',
      }),
      makeHistory({
        id: 'ov2',
        media_id: 't1',
        status: 'Watched Episode',
        completed_at: '2026-06-05',
        context: 'S01E02',
        created_at: '2026-06-05T19:00:00',
      }),
      makeHistory({
        id: 'ov3',
        media_id: 'g1',
        status: 'Currently',
        started_at: '2026-06-04',
        created_at: '2026-06-04T12:00:00',
      }),
      makeHistory({
        id: 'ov4',
        media_id: 'f1',
        status: 'Finished',
        completed_at: '2026-06-05',
        created_at: '2026-06-05T22:00:00',
      }),
    ];

    const dataset: AnalyticsDataset = {
      media: [film, tv, game],
      history,
      playbackProgress: [],
      localFiles: [],
      gameSessions: [],
      searchEngagement: {},
    };

    const nowJune7 = new Date(2026, 5, 7);
    const rolledUpReport = buildAnalyticsReport(dataset, DEFAULT_ANALYTICS_FILTERS, nowJune7);

    // Rolled up: Andor 06-03..06-05 (1 cluster), Hades 06-04..06-07 (ongoing), Heat 06-05 (1-day)
    expect(rolledUpReport.overlap.intervals).toHaveLength(3);
    expect(rolledUpReport.overlap.concurrencyByDay['2026-06-05']).toBe(3);
    expect(rolledUpReport.overlap.peakConcurrency.count).toBe(3);
    expect(rolledUpReport.overlap.crossTypeOverlapDays).toBeGreaterThanOrEqual(2);

    const packedWeeks = packCalendarWeeks(2026, 6, rolledUpReport.overlap.intervals);
    const firstWeek = packedWeeks.find(w => w.days.includes('2026-06-05'))!;
    expect(firstWeek.laneCount).toBe(3);
    const lanesOnJune5 = firstWeek.segments
      .filter(s => s.startCol <= 4 && s.startCol + s.spanCols - 1 >= 4)
      .map(s => s.lane);
    expect(new Set(lanesOnJune5).size).toBe(3);

    const unrolledReport = buildAnalyticsReport(
      dataset,
      { ...DEFAULT_ANALYTICS_FILTERS, rollUpTvEpisodes: false },
      nowJune7
    );
    expect(unrolledReport.overlap.intervals).toHaveLength(4);
  });

  it('loads SQLite dataset via dbService.getAnalyticsDataset and detects storage, checkpoints, and stale active titles', async () => {
    const { resetMockTauriDatabase } = await import('./tauriSqlMock');
    await dbService.init();
    resetMockTauriDatabase();

    await dbService.saveMedia(
      makeMedia({
        id: 'db-1',
        type: 'Film',
        title: 'Arrival',
        genres: ['Sci-Fi'],
        runtime: 116,
        created_at: '2025-10-01T00:00:00.000Z',
        updated_at: '2025-10-01T00:00:00.000Z',
      })
    );
    await dbService.saveHistory(
      makeHistory({
        id: 'db-h1',
        media_id: 'db-1',
        status: 'Currently',
        started_at: '2025-10-02',
        created_at: '2025-10-02T10:00:00.000Z',
        updated_at: '2025-10-02T10:00:00.000Z',
      })
    );
    await dbService.saveLocalFile({
      id: 'lf-1',
      media_id: 'db-1',
      path: 'C:\\Movies\\Arrival.mkv',
      filename: 'Arrival.mkv',
      extension: 'mkv',
      size: 4_500_000_000,
      discovered_at: '2025-10-01T00:00:00.000Z',
      last_seen_at: '2025-10-01T00:00:00.000Z',
      exists: true,
      availability: 'available',
      file_type: 'movie',
    });
    await dbService.savePlaybackProgress({
      id: 'prog_db-1_0_0',
      media_id: 'db-1',
      season: 0,
      episode: 0,
      position_seconds: 1800,
      duration_seconds: 6960,
      updated_at: '2025-10-02T11:00:00.000Z',
      is_completed: false,
    });
    await dbService.recordMediaEngagement('db-1', 'open');

    const dataset = await dbService.getAnalyticsDataset();
    expect(dataset.media).toHaveLength(1);
    expect(dataset.history).toHaveLength(1);
    expect(dataset.localFiles).toHaveLength(1);
    expect(dataset.playbackProgress).toHaveLength(1);

    const report = buildAnalyticsReport(dataset, DEFAULT_ANALYTICS_FILTERS, new Date(2026, 2, 1));
    expect(report.libraryHealth.totalBytes).toBe(4_500_000_000);
    expect(report.libraryHealth.localBackedPct).toBe(100);
    expect(report.libraryHealth.inProgressCheckpoints).toHaveLength(1);
    expect(report.libraryHealth.staleCurrentlyItems).toHaveLength(1);
    expect(report.libraryHealth.topEngagedMedia[0].openCount).toBe(1);
  });
});
