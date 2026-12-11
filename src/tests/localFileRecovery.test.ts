import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockTauriDatabase } from './tauriSqlMock';
import { dbService } from '../services/DatabaseService';
import { FileInspection, localFileAccess, localFilePathKey } from '../services/LocalFileAccess';
import { LocalScannerService } from '../services/LocalScannerService';
import { LocalFile, Media } from '../types/media';
import { calculateResumeTarget } from '../helper/episodeProgress';
import { matchesMediaTextFilter } from '../services/MediaTextFilter';
import { tmdbProvider } from '../providers/TMDBProvider';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

const timestamp = '2025-01-01T00:00:00.000Z';
const film: Media = {
  id: 'film', type: 'Film', title: 'Fixture', description: 'Existing metadata',
  genres: [], created_at: timestamp, updated_at: timestamp,
};
const originalPath = 'C:\\Old\\Fixture.mkv';
const newPath = 'D:\\New\\Fixture.mkv';
const original: LocalFile = {
  id: 'original', media_id: film.id, path: originalPath, filename: 'Fixture.mkv',
  size: 1024, size_verified: true, fingerprint: 'sample-v1:fixture', extension: 'mkv',
  discovered_at: timestamp, last_seen_at: timestamp, exists: true, file_type: 'movie', launch_info: originalPath,
};

let inspections: Map<string, FileInspection>;
let scanner: LocalScannerService;

function addAccessible(path: string, fingerprint = original.fingerprint) {
  inspections.set(path, { path, status: 'available', filename: original.filename, size: original.size, fingerprint });
}

describe('Local file recovery', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await dbService.init();
    resetMockTauriDatabase();
    await dbService.saveMedia(film);
    await dbService.saveLocalFile(original);
    inspections = new Map([[originalPath, { path: originalPath, status: 'missing' }]]);
    scanner = new LocalScannerService();
    vi.spyOn(localFileAccess, 'inspect').mockImplementation(async (paths, fingerprint) =>
      paths.flatMap(path => {
        const inspection = inspections.get(path);
        return inspection ? [{ ...inspection, fingerprint: fingerprint ? inspection.fingerprint : undefined }] : [];
      }));
  });

  it('updates the original association and preserves media, playback data, and history when a file moves', async () => {
    addAccessible(newPath);
    await dbService.saveHistory({ id: 'history', media_id: film.id, status: 'Finished', source: 'Manual', created_at: timestamp });
    await dbService.savePlaybackProgress({
      id: 'progress', media_id: film.id, season: 0, episode: 0, position_seconds: 150,
      duration_seconds: 3400, updated_at: timestamp, is_completed: false,
    });
    await dbService.saveCustomSubtitleForFile(original.id, 'C:\\Subtitles\\Fixture.srt');
    await dbService.saveLocalFilePlaybackPreferences(original.id, { subtitleId: 'english', subtitleDelay: -42.5 });

    const result = await scanner.scanPaths([newPath, newPath], 'Film');
    expect(result).toMatchObject({ relinkedCount: 1, totalScanned: 1, unmatchedCount: 0, ambiguousMatches: [] });
    expect(await dbService.getAllLocalFiles()).toEqual([expect.objectContaining({
      id: original.id, path: newPath, launch_info: newPath, media_id: film.id,
      size: original.size, discovered_at: original.discovered_at, exists: true, availability: 'available',
    })]);
    expect(await dbService.getAllMedia()).toEqual([expect.objectContaining(film)]);
    expect(await dbService.getHistoryForMedia(film.id)).toEqual([expect.objectContaining({ id: 'history' })]);
    expect(await dbService.getPlaybackProgress(film.id, 0, 0)).toMatchObject({ position_seconds: 150 });
    expect(await dbService.getCustomSubtitlesForFile(original.id)).toEqual(['C:\\Subtitles\\Fixture.srt']);
    expect(await dbService.getLocalFilePlaybackPreferences(original.id)).toMatchObject({ subtitleId: 'english', subtitleDelay: -42.5 });

    const retry = await scanner.scanPaths([newPath], 'Film');
    expect(retry).toMatchObject({ alreadyLinkedCount: 1, relinkedCount: 0, newMediaCount: 0 });
  });

  it('shows disconnected drives separately and keeps another accessible file playable', async () => {
    inspections.set(originalPath, { path: originalPath, status: 'disconnected' });
    addAccessible(newPath);
    await dbService.saveLocalFile({ ...original, id: 'alternative', path: newPath });
    const files = await scanner.refreshAvailability(await dbService.getLocalFilesForMedia(film.id));

    expect(files).toContainEqual(expect.objectContaining({ id: original.id, exists: false, availability: 'disconnected' }));
    expect(matchesMediaTextFilter({ local_files: [files.find(file => file.id === original.id)!] },
      [{ kind: 'local', value: 'missing' }])).toBe(false);
    expect(calculateResumeTarget(film, files, [], [])?.file.id).toBe('alternative');
    expect(await scanner.scanPaths([newPath], 'Film')).toMatchObject({ alreadyLinkedCount: 1, relinkedCount: 0 });
  });

  it('does not move a disconnected association to a different drive during a scan', async () => {
    inspections.set(originalPath, { path: originalPath, status: 'disconnected' });
    addAccessible(newPath);
    const scan = await scanner.scanPaths([newPath], 'Film');
    expect(scan).toMatchObject({ relinkedCount: 0, autoMatchedCount: 1 });
    expect(await dbService.getAllLocalFiles()).toContainEqual(
      expect.objectContaining({ id: original.id, path: originalPath, availability: 'disconnected' })
    );
  });

  it('holds ambiguous files without creating duplicates and relinks only after the user chooses', async () => {
    const secondPath = 'E:\\Old\\Fixture.mkv';
    await dbService.saveLocalFile({ ...original, id: 'second', path: secondPath });
    inspections.set(secondPath, { path: secondPath, status: 'missing' });
    addAccessible(newPath);
    const scan = await scanner.scanPaths([newPath], 'Film');
    expect(scan.relinkedCount).toBe(0);
    expect(scan.ambiguousMatches).toHaveLength(1);
    expect(scan.ambiguousMatches[0].candidates.map(({ file }) => file.id)).toEqual([original.id, 'second']);
    expect(await dbService.getAllLocalFiles()).toHaveLength(2);

    await scanner.resolveAmbiguousMatch(scan.ambiguousMatches[0], 'second');
    expect(await dbService.getAllLocalFiles()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: original.id, path: originalPath, exists: false }),
      expect.objectContaining({ id: 'second', path: newPath, exists: true, media_id: film.id }),
    ]));
    await expect(scanner.resolveAmbiguousMatch(scan.ambiguousMatches[0], original.id)).rejects.toThrow(/already in the library/i);
    expect(await dbService.getAllLocalFiles()).toHaveLength(2);
  });

  it('uses a matching fingerprint to narrow same-name, same-size candidates', async () => {
    const secondPath = 'E:\\Old\\Fixture.mkv';
    await dbService.saveLocalFile({ ...original, id: 'second', path: secondPath, fingerprint: 'sample-v1:different' });
    inspections.set(secondPath, { path: secondPath, status: 'missing' });
    addAccessible(newPath);
    const scan = await scanner.scanPaths([newPath], 'Film');
    expect(scan).toMatchObject({ relinkedCount: 1, ambiguousMatches: [] });
    expect(await dbService.getAllLocalFiles()).toContainEqual(expect.objectContaining({ id: original.id, path: newPath }));
  });

  it('requires confirmation when a legacy size was a placeholder', async () => {
    await dbService.deleteLocalFile(original.id);
    await dbService.saveLocalFile({ ...original, fingerprint: undefined, size_verified: undefined, size: 1500000000 });
    addAccessible(newPath);
    const scan = await scanner.scanPaths([newPath], 'Film');
    expect(scan.relinkedCount).toBe(0);
    expect(scan.ambiguousMatches).toHaveLength(1);
    expect(await dbService.getAllLocalFiles()).toHaveLength(1);
  });

  it('requires confirmation when two discoveries could replace the same association', async () => {
    const alternatePath = 'E:\\New\\Fixture.mkv';
    addAccessible(newPath);
    addAccessible(alternatePath);
    const scan = await scanner.scanPaths([newPath, alternatePath], 'Film');
    expect(scan.relinkedCount).toBe(0);
    expect(scan.ambiguousMatches).toHaveLength(2);
    expect(await dbService.getAllLocalFiles()).toHaveLength(1);
  });

  it('supports a manual locate for renamed files and rejects paths already associated with another record', async () => {
    addAccessible(newPath);
    const renamed = 'D:\\New\\Renamed.mkv';
    inspections.set(renamed, { path: renamed, status: 'available', filename: 'Renamed.mkv', size: 1200 });
    await dbService.saveLocalFile({ ...original, id: 'other', path: newPath });
    await expect(scanner.locateFile(original, newPath)).rejects.toThrow(/already in the library/i);
    await scanner.locateFile(original, renamed);
    expect(await dbService.getAllLocalFiles()).toContainEqual(expect.objectContaining({
      id: original.id, media_id: film.id, path: renamed, filename: 'Renamed.mkv', size: 1200,
    }));
  });

  it('serializes overlapping imports and creates one canonical record for a verified metadata match', async () => {
    const path = 'D:\\New\\Identified.2024.mkv';
    inspections.set(path, { path, status: 'available', filename: 'Identified.2024.mkv', size: 1024 });
    await dbService.saveSetting('tmdb_api_key', 'test-only');
    const search = vi.spyOn(tmdbProvider, 'searchMedia').mockResolvedValue([
      { external_id: 'movie:123', provider: 'TMDB', type: 'Film', title: 'Identified', release_year: 2024 },
    ]);
    vi.spyOn(tmdbProvider, 'getMediaDetails').mockResolvedValue({ title: 'Identified', release_year: 2024 });
    const scans = await Promise.all([scanner.scanPaths([path], 'Film'), scanner.scanPaths([path], 'Film')]);
    expect(scans.reduce((count, result) => count + result.newMediaCount, 0)).toBe(1);
    expect(scans.reduce((count, result) => count + result.alreadyLinkedCount, 0)).toBe(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect((await dbService.getAllLocalFiles()).filter(file => file.path === path)).toHaveLength(1);
    expect((await dbService.getAllMedia()).filter(media => media.title === 'Identified')).toHaveLength(1);
  });

  it('deduplicates Android document picker and folder picker URIs without folding case', () => {
    const direct = 'content://com.android.externalstorage.documents/document/primary%3AFilms%2FFixture.mkv';
    const tree = 'content://com.android.externalstorage.documents/tree/primary%3AFilms/document/primary%3AFilms%2FFixture.mkv';
    expect(localFilePathKey(tree)).toBe(localFilePathKey(direct));
    expect(localFilePathKey(direct)).not.toBe(localFilePathKey(direct.replace('Fixture.mkv', 'fixture.mkv')));
  });

  it('uses the current series to link clearly numbered new episodes during a detail scan', async () => {
    const series: Media = { ...film, id: 'series', title: 'The Office', type: 'TV Series' };
    const other: Media = { ...film, id: 'other-series', title: 'Other Show', type: 'TV Series' };
    await dbService.saveMedia(series);
    await dbService.saveMedia(other);
    const range = 'D:\\Downloads\\S02E05-E06.mkv';
    const otherEpisode = 'D:\\Downloads\\The Office\\Season 02\\Other.Show.S02E03.mkv';
    for (const path of [range, otherEpisode]) {
      inspections.set(path, { path, status: 'available', filename: path.split('\\').pop(), size: 2048 });
    }

    const result = await scanner.scanPaths([range, otherEpisode], 'TV Series', undefined, {
      mediaId: series.id, preferParsedEpisodes: true,
    });
    expect(result.discoveredFiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: range, media_id: series.id, season: 2, episode: 5, end_episode: 6 }),
      expect.objectContaining({ path: otherEpisode, media_id: other.id, season: 2, episode: 3 }),
    ]));
    expect(result.unmatchedCount).toBe(0);
  });

  it('links full Friends release filenames and recovers a previously unidentified file on rescan', async () => {
    const series: Media = { ...film, id: 'friends', title: 'Friends', release_year: 1994, type: 'TV Series' };
    await dbService.saveMedia(series);
    const longName = "Friends_S08E11_The_One_With_Ross's_Step_Forward_720p_BluRay_2CH.mkv";
    const previousPath = `D:\\Downloads\\${longName}`;
    const newEpisodeName = 'Friends_S08E12_The_One_Where_Joey_Dates_Rachel_720p_BluRay_2CH.mkv';
    const newEpisodePath = `D:\\Downloads\\${newEpisodeName}`;
    await dbService.saveLocalFile({
      ...original, id: 'old-unidentified', media_id: undefined, path: previousPath, filename: longName,
    });
    inspections.set(previousPath, { path: previousPath, status: 'available', filename: longName, size: 2048 });
    inspections.set(newEpisodePath, { path: newEpisodePath, status: 'available', filename: newEpisodeName, size: 2048 });

    const scan = await scanner.scanPaths([previousPath, newEpisodePath], 'TV Series', undefined, {
      mediaId: series.id, preferParsedEpisodes: true,
    });
    expect(scan).toMatchObject({ autoMatchedCount: 2, unmatchedCount: 0 });
    const files = await dbService.getLocalFilesForMedia(series.id);
    expect(files).toHaveLength(2);
    expect(files).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'old-unidentified', path: previousPath, season: 8, episode: 11 }),
      expect.objectContaining({ path: newEpisodePath, season: 8, episode: 12 }),
    ]));
  });

  it('retains Android season folder names through file inspection and persists the detected episode', async () => {
    const series: Media = { ...film, id: 'series', title: 'The Office', type: 'TV Series' };
    await dbService.saveMedia(series);
    const path = 'content://example.documents/tree/135/document/162';
    inspections.set(path, { path, status: 'available', filename: '05 - Halloween.mkv', size: 2048 });
    const result = await scanner.scanPaths([{
      path, parsePath: 'The Office (2005)/Season 02/05 - Halloween.mkv',
    }], 'TV Series');

    expect(result.discoveredFiles).toMatchObject([{ path, media_id: series.id, season: 2, episode: 5 }]);
    expect(await dbService.getLocalFilesForMedia(series.id)).toMatchObject([{ path, season: 2, episode: 5 }]);
  });
});
