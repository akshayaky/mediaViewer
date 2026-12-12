import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockTauriDatabase } from './tauriSqlMock';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

import { dbService, AnalyticsDataset } from '../services/DatabaseService';
import {
  buildAnalyticsReport,
  buildGamingAnalyticsReport,
  DEFAULT_ANALYTICS_FILTERS,
} from '../services/AnalyticsService';
import { applyDelta, exportDeltaSince } from '../sync/sqliteDelta';
import { formatLiveSessionClock, formatPlaytimeSeconds } from '../services/GameTrackingService';
import { GameSession, Media } from '../types/media';

function makeGame(id: string, title: string): Media {
  return {
    id,
    type: 'VideoGame',
    title,
    genres: ['Action'],
    created_at: '2026-01-01T10:00:00.000Z',
    updated_at: '2026-01-01T10:00:00.000Z',
  };
}

function makeSession(overrides: Partial<GameSession> & Pick<GameSession, 'id' | 'media_id' | 'started_at'>): GameSession {
  return {
    launch_source: 'veyview',
    last_heartbeat: overrides.ended_at || overrides.started_at,
    total_duration_seconds: 1800,
    foreground_duration_seconds: 1500,
    status: 'normal',
    device_id: 'dev_pc_1',
    created_at: overrides.started_at,
    updated_at: overrides.ended_at || overrides.started_at,
    ...overrides,
  };
}

describe('Game Playtime Tracking & Analytics', () => {
  beforeEach(async () => {
    await dbService.init();
    resetMockTauriDatabase();
  });

  it('formats playtime durations and live session clocks cleanly', () => {
    expect(formatPlaytimeSeconds(0)).toBe('0m');
    expect(formatPlaytimeSeconds(42)).toBe('42s');
    expect(formatPlaytimeSeconds(900)).toBe('15m');
    expect(formatPlaytimeSeconds(5400)).toBe('1h 30m');
    expect(formatLiveSessionClock(65)).toBe('1:05');
    expect(formatLiveSessionClock(3665)).toBe('1:01:05');
  });

  it('persists, queries, merges, and soft-deletes game sessions in SQLite', async () => {
    const g1 = makeGame('game_1', 'Elden Ring');
    const g2 = makeGame('game_2', 'Elden Ring Duplicate');
    await dbService.saveMedia(g1);
    await dbService.saveMedia(g2);

    const s1 = makeSession({
      id: 'gs_1',
      media_id: 'game_1',
      executable_path: 'D:\\Games\\Elden Ring\\eldenring.exe',
      process_name: 'eldenring.exe',
      started_at: '2026-12-01T18:00:00.000Z',
      ended_at: '2026-12-01T19:30:00.000Z',
      total_duration_seconds: 5400,
      foreground_duration_seconds: 5100,
      status: 'normal',
    });
    const s2 = makeSession({
      id: 'gs_2',
      media_id: 'game_2',
      started_at: '2026-12-02T20:00:00.000Z',
      ended_at: '2026-12-02T20:30:00.000Z',
      total_duration_seconds: 1800,
      foreground_duration_seconds: 1800,
      status: 'crashed',
      exit_code: -1073741819,
    });

    await dbService.saveGameSession(s1);
    await dbService.saveGameSession(s2);

    expect(await dbService.getGameSessionsForMedia('game_1')).toHaveLength(1);
    expect(await dbService.getAllGameSessions()).toHaveLength(2);

    // Merging duplicate game relinks its sessions to the surviving game
    await dbService.mergeMediaEntities('game_1', 'game_2');
    const mergedSessions = await dbService.getGameSessionsForMedia('game_1');
    expect(mergedSessions).toHaveLength(2);

    // Deleting a single session uses soft-delete tombstone
    await dbService.deleteGameSession('gs_2');
    expect(await dbService.getGameSessionsForMedia('game_1')).toHaveLength(1);

    // Deleting the game cascades soft-delete to remaining sessions
    await dbService.deleteMedia('game_1');
    expect(await dbService.getAllGameSessions()).toHaveLength(0);
  });

  it('merges by the originating device and rolls back all relinks on failure', async () => {
    const db = await dbService.getSqliteExecutor();
    const started_at = '2026-12-01T10:00:00Z';
    await dbService.saveMedia(makeGame('keep', 'Game'));
    await dbService.saveMedia(makeGame('dup', 'Duplicate'));
    await dbService.saveHistory({ id: 'log', media_id: 'dup', status: 'Currently', source: 'Manual', created_at: started_at });
    await dbService.saveSetting('search_engagement', { dup: { openCount: 1, searchHitCount: 2 } });
    for (const [id, media_id, device_id] of [
      ['original', 'keep', 'pc1'], ['duplicate', 'dup', 'pc1'], ['other', 'dup', 'pc2'], ['third', 'dup', 'pc3']
    ]) {
      await dbService.saveGameSession(makeSession({ id, media_id, device_id, started_at, status: 'active' }));
    }
    await db.execute(`CREATE TRIGGER fail_merge BEFORE UPDATE OF media_id ON game_sessions
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    try {
      await expect(dbService.mergeMediaEntities('keep', 'dup')).rejects.toThrow('simulated failure');
      expect(await dbService.getHistoryForMedia('dup')).toHaveLength(1);
      expect(await dbService.getGameSessionsForMedia('dup')).toHaveLength(3);
    } finally {
      await db.execute('DROP TRIGGER fail_merge');
    }
    await dbService.mergeMediaEntities('keep', 'dup');
    const sessions = await dbService.getGameSessionsForMedia('keep');
    expect(sessions.map(s => s.device_id).sort()).toEqual(['pc1', 'pc2', 'pc3']);
    expect(sessions.some(s => s.id === 'duplicate')).toBe(false);
    expect((await dbService.getSettings()).search_engagement).toEqual({ keep: { openCount: 1, searchHitCount: 2 } });
  });

  it('splits running and foreground counters at local midnight and counts a session once per bucket', () => {
    const dataset: AnalyticsDataset = {
      media: [makeGame('g', 'Game')], history: [], playbackProgress: [], localFiles: [], searchEngagement: {},
      gameSessions: [makeSession({
        id: 'night', media_id: 'g', started_at: '2026-12-31T23:00:00', ended_at: '2027-01-01T02:00:00',
        total_duration_seconds: 9000, foreground_duration_seconds: 5400,
      })],
    };
    const full = buildAnalyticsReport(dataset);
    expect(full.gaming.totalSessions).toBe(1);
    expect(full.gaming.bucketsByGranularity.weekly[0].sessionCount).toBe(1);
    expect(full.gaming.bucketsByGranularity.yearly.map(b => b.totalSeconds)).toEqual([3000, 6000]);
    expect(full.gaming.heatmap.longestStreakDays).toBe(2);
    expect(full.gaming.heatmap.dailyMap['2027-01-01'].sessions[0].session.foreground_duration_seconds).toBe(3600);
    const scoped = buildAnalyticsReport(dataset, {
      ...DEFAULT_ANALYTICS_FILTERS, timeframe: 'custom', customDateStart: '2027-01-01', customDateEnd: '2027-01-01',
    });
    expect(scoped.gaming.totalRunningSeconds).toBe(6000);
    expect(scoped.gaming.longestSession?.durationSeconds).toBe(6000);
    expect(scoped.breakdowns.byType.find(t => t.type === 'VideoGame')?.estimatedMinutes).toBe(100);
    expect(buildAnalyticsReport(dataset, { ...DEFAULT_ANALYTICS_FILTERS, mediaType: 'Film' }).gaming.totalSessions).toBe(0);
    expect(buildAnalyticsReport(dataset, { ...DEFAULT_ANALYTICS_FILTERS, status: 'Finished' }).gaming.totalSessions).toBe(0);
    expect(buildGamingAnalyticsReport(dataset, { ...DEFAULT_ANALYTICS_FILTERS, status: 'Planned' }).totalSessions).toBe(1);
  });

  it('syncs game sessions across devices via delta export/apply and prevents duplicates', async () => {
    const g1 = makeGame('game_sync_1', 'Hades');
    await dbService.saveMedia(g1);

    const session = makeSession({
      id: 'gs_sync_1',
      media_id: 'game_sync_1',
      started_at: '2026-12-05T14:00:00.000Z',
      ended_at: '2026-12-05T15:00:00.000Z',
      total_duration_seconds: 3600,
      foreground_duration_seconds: 3200,
      device_id: 'dev_remote_pc',
    });

    const delta = await exportDeltaSince(null);
    delta.tables.game_sessions.push({
      id: session.id,
      media_id: session.media_id,
      local_file_id: null,
      executable_path: 'D:\\Games\\Hades\\Hades.exe',
      process_name: 'Hades.exe',
      pid: null,
      process_start_time: null,
      launch_source: 'external',
      started_at: session.started_at,
      ended_at: session.ended_at!,
      last_heartbeat: session.last_heartbeat,
      total_duration_seconds: session.total_duration_seconds,
      foreground_duration_seconds: session.foreground_duration_seconds,
      status: 'normal',
      exit_code: 0,
      created_at: session.created_at,
      updated_at: session.updated_at,
      deleted_at: null,
      device_id: 'dev_remote_pc',
    });

    const stats1 = await applyDelta(delta);
    expect(stats1.byTable.game_sessions.inserted).toBe(1);
    expect(await dbService.getGameSessionsForMedia('game_sync_1')).toHaveLength(1);

    // Applying a duplicate session with a different ID but identical natural key (device_id, media_id, started_at)
    // and older/equal timestamp must be skipped without creating a duplicate row.
    const dupDelta = await exportDeltaSince(null);
    dupDelta.tables.game_sessions = [
      {
        ...delta.tables.game_sessions[0],
        id: 'gs_sync_duplicate_id',
      },
    ];
    const stats2 = await applyDelta(dupDelta);
    expect(stats2.byTable.game_sessions.skipped).toBe(1);
    expect(await dbService.getGameSessionsForMedia('game_sync_1')).toHaveLength(1);
  });

  it('computes gaming analytics metrics, granularities, heatmap, and filters', () => {
    const g1 = makeGame('g1', 'Hades');
    const g2 = makeGame('g2', 'Celeste');

    const sessions: GameSession[] = [
      makeSession({
        id: 's1',
        media_id: 'g1',
        started_at: '2026-11-10T18:00:00',
        ended_at: '2026-11-10T20:00:00',
        total_duration_seconds: 7200,
        foreground_duration_seconds: 6000,
        status: 'normal',
        launch_source: 'veyview',
      }),
      makeSession({
        id: 's2',
        media_id: 'g1',
        started_at: '2026-11-11T19:00:00',
        ended_at: '2026-11-11T20:00:00',
        total_duration_seconds: 3600,
        foreground_duration_seconds: 3000,
        status: 'crashed',
        launch_source: 'external',
      }),
      makeSession({
        id: 's3',
        media_id: 'g2',
        started_at: '2026-12-01T21:00:00',
        ended_at: '2026-12-01T21:30:00',
        total_duration_seconds: 1800,
        foreground_duration_seconds: 1800,
        status: 'interrupted',
        launch_source: 'external',
      }),
    ];

    const dataset: AnalyticsDataset = {
      media: [g1, g2],
      history: [],
      playbackProgress: [],
      localFiles: [],
      gameSessions: sessions,
      searchEngagement: {},
    };

    const full = buildAnalyticsReport(dataset, DEFAULT_ANALYTICS_FILTERS, new Date(2026, 11, 2));
    expect(full.gaming.totalRunningSeconds).toBe(12600);
    expect(full.gaming.totalForegroundSeconds).toBe(10800);
    expect(full.gaming.totalBackgroundSeconds).toBe(1800);
    expect(full.gaming.totalSessions).toBe(3);
    expect(full.gaming.averageSessionSeconds).toBe(4200);
    expect(full.gaming.longestSession?.session.id).toBe('s1');
    expect(full.gaming.mostPlayedGames[0].media.id).toBe('g1');
    expect(full.gaming.mostPlayedGames[0].sharePct).toBeCloseTo(85.7, 1);
    expect(full.gaming.bucketsByGranularity.daily).toHaveLength(3);
    expect(full.gaming.bucketsByGranularity.weekly).toHaveLength(2);
    expect(full.gaming.bucketsByGranularity.monthly).toHaveLength(2);
    expect(full.gaming.bucketsByGranularity.yearly).toHaveLength(1);
    expect(full.gaming.heatmap.longestStreakDays).toBe(2);
    expect(full.gaming.heatmap.peakDay?.dayKey).toBe('2026-11-10');
    expect(full.breakdowns.byType.find(t => t.type === 'VideoGame')?.estimatedMinutes).toBe(210);

    // Date range filter
    const filteredDate = buildGamingAnalyticsReport(
      dataset,
      {
        ...DEFAULT_ANALYTICS_FILTERS,
        timeframe: 'custom',
        customDateStart: '2026-11-11',
        customDateEnd: '2026-12-01',
      },
      undefined,
      new Date(2026, 11, 2)
    );
    expect(filteredDate.totalSessions).toBe(2);
    expect(filteredDate.totalRunningSeconds).toBe(5400);

    // Game-specific filter
    const filteredGame = buildGamingAnalyticsReport(
      dataset,
      {
        ...DEFAULT_ANALYTICS_FILTERS,
        gameId: 'g2',
      },
      undefined,
      new Date(2026, 11, 2)
    );
    expect(filteredGame.totalSessions).toBe(1);
    expect(filteredGame.totalRunningSeconds).toBe(1800);
    expect(filteredGame.mostPlayedGames[0].media.id).toBe('g2');
  });
});
