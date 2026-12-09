import { describe, it, expect, vi } from 'vitest';
import { subtitleService } from '../services/SubtitleService';
import { dbService } from '../services/DatabaseService';
import { PlaybackProgress } from '../types/media';
import { resetMockTauriDatabase } from './tauriSqlMock';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

describe('Playback Progress & Subtitle Services', () => {
  it('converts SRT format subtitles to WebVTT format', () => {
    const srt = `1\n00:00:01,000 --> 00:00:04,500\nHello World\n\n2\n00:00:05,200 --> 00:00:08,100\nSecond line`;
    const vtt = subtitleService.convertSrtToVtt(srt);

    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:01.000 --> 00:00:04.500');
    expect(vtt).toContain('Hello World');
    expect(vtt).not.toContain('00:00:01,000');
  });

  it('calculates completion correctly when position exceeds 90%', async () => {
    const prog: PlaybackProgress = {
      id: 'test_prog_1',
      media_id: 'media_test_1',
      season: 1,
      episode: 3,
      position_seconds: 920,
      duration_seconds: 1000,
      updated_at: new Date().toISOString(),
      is_completed: false
    };

    await dbService.savePlaybackProgress(prog);
    const fetched = await dbService.getPlaybackProgress('media_test_1', 1, 3);

    expect(fetched).not.toBeNull();
    expect(fetched?.is_completed).toBe(true);
    expect(fetched?.position_seconds).toBe(920);
  });

  it('preserves incomplete status when position is under 90%', async () => {
    const prog: PlaybackProgress = {
      id: 'test_prog_2',
      media_id: 'media_test_2',
      season: 0,
      episode: 0,
      position_seconds: 400,
      duration_seconds: 1000,
      updated_at: new Date().toISOString(),
      is_completed: false
    };

    await dbService.savePlaybackProgress(prog);
    const fetched = await dbService.getPlaybackProgress('media_test_2', 0, 0);

    expect(fetched).not.toBeNull();
    expect(fetched?.is_completed).toBe(false);
    expect(fetched?.position_seconds).toBe(400);
  });

  it('honors a cached outro in SQLite and reinterprets older checkpoints without removing history', async () => {
    await dbService.init();
    resetMockTauriDatabase();
    const media_id = 'outro-series';
    const updated_at = '2026-12-09T11:00:00.000Z';
    await dbService.saveMedia({ id: media_id, title: 'Outro fixture', type: 'TV Series',
      genres: [], created_at: updated_at, updated_at });
    const checkpoint: PlaybackProgress = {
      id: 'p-outro', media_id, season: 1, episode: 3, position_seconds: 950, duration_seconds: 1000,
      updated_at, is_completed: false,
    };
    await dbService.savePlaybackProgress(checkpoint); // Emulate a checkpoint saved before an outro was available.
    expect(await dbService.getHistoryForMedia(media_id)).toHaveLength(1);
    await dbService.saveSkipSegments({
      id: 'outro-3', media_id, external_id: 'tv:123', provider: 'introdb', media_type: 'tv', season: 1, episode: 3,
      outro: { start: 955, end: 1000 }, status: 'found', updated_at,
    });
    expect(await dbService.getPlaybackProgress(media_id, 1, 3)).toMatchObject({
      is_completed: false, position_seconds: 950,
    });
    expect(await dbService.getAllPlaybackProgressForMedia(media_id)).toMatchObject([{ is_completed: false }]);
    expect(await dbService.getHistoryForMedia(media_id)).toHaveLength(1);

    const next = { ...checkpoint, id: 'p-next', episode: 4, position_seconds: 954.9 };
    await dbService.saveSkipSegments({
      id: 'outro-4', media_id, external_id: 'tv:123', provider: 'introdb', media_type: 'tv', season: 1, episode: 4,
      outro: { start: 955, end: 1000 }, status: 'found', updated_at,
    });
    expect(await dbService.savePlaybackProgress(next)).toBe(false);
    expect(await dbService.savePlaybackProgress({ ...next, is_completed: true })).toBe(false);
    expect(await dbService.getHistoryForMedia(media_id)).toHaveLength(1);
    expect(await dbService.savePlaybackProgress({ ...next, position_seconds: 955 })).toBe(true);
    expect(await dbService.getHistoryForMedia(media_id)).toContainEqual(expect.objectContaining({
      context: 'S01E04', status: 'Watched Episode', source: 'Player',
    }));

    const pending = { ...checkpoint, id: 'p-pending', episode: 5 };
    expect(await dbService.savePlaybackProgress(pending, { deferFallback: true })).toBe(false);
    expect(await dbService.getPlaybackProgress(media_id, 1, 5)).toMatchObject({ is_completed: false, position_seconds: 950 });
    expect(await dbService.savePlaybackProgress(pending)).toBe(true);
  });
});
