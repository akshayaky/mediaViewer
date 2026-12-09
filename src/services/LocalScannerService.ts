import { LocalFile, MediaType, Media } from '../types/media';
import { dbService } from './DatabaseService';
import { skipSegmentCache } from './skip/SkipSegmentCache';
import { invoke } from '@tauri-apps/api/core';
import { FileInspection, localFileAccess, localFilePathKey, localFileStatus, mediaFileExtensions } from './LocalFileAccess';
import { addMetadataResultToLibrary, searchMediaMetadata } from './MediaSearchService';

export const isTauri = (): boolean => {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
};

export interface ParsedFileInfo {
  cleanTitle: string;
  filenameTitle?: string;
  year?: number;
  season?: number;
  episode?: number;
  endEpisode?: number;
  fileType: 'movie' | 'tv_episode' | 'game_executable' | 'other';
}

export interface ScanResult {
  totalScanned: number;
  autoMatchedCount: number;
  newMediaCount: number;
  relinkedCount: number;
  alreadyLinkedCount: number;
  unmatchedCount: number;
  missingMarkedCount: number;
  failedCount: number;
  ambiguousMatches: AmbiguousFileMatch[];
  discoveredFiles: LocalFile[];
}

export interface ScannedFile {
  path: string;
  filename: string;
  parsePath?: string;
  size?: number;
  fingerprint?: string;
}

export interface ScanTarget {
  mediaId: string;
  season?: number;
  episode?: number;
  preferParsedEpisodes?: boolean;
}

type DiscoveredPath = { path: string; parsePath?: string | null };

export interface AmbiguousFileMatch {
  file: ScannedFile;
  mediaType: MediaType;
  target?: ScanTarget;
  candidates: { file: LocalFile; title: string }[];
}

function emptyResult(totalScanned: number): ScanResult {
  return {
    totalScanned, autoMatchedCount: 0, newMediaCount: 0, relinkedCount: 0,
    alreadyLinkedCount: 0, unmatchedCount: 0, missingMarkedCount: 0,
    failedCount: 0, ambiguousMatches: [], discoveredFiles: [],
  };
}

function knownSize(file: LocalFile): number | undefined {
  // Older native scans and custom paths wrote these constants without reading the file.
  const legacyKnownSize = file.size > 0 && ![1500000000, 2000000000].includes(file.size);
  return file.size > 0 && (file.size_verified ?? legacyKnownSize) ? file.size : undefined;
}

function filenameKey(filename: string) {
  return filename.normalize('NFC').toLowerCase();
}

function normalizedTitle(title: string) {
  return title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function comparableFingerprint(file: ScannedFile, old: LocalFile) {
  return Boolean(file.fingerprint && old.fingerprint &&
    file.fingerprint.split(':')[0] === old.fingerprint.split(':')[0]);
}

export class LocalScannerService {
  private writes: Promise<unknown> = Promise.resolve();
  private webFilesMap: Map<MediaType, File[]> = new Map();
  private webFilePathMap: Map<MediaType, Map<string, File>> = new Map();
  // Android's native document picker supplies content URIs. Unlike browser File
  // objects, these are safe to keep as the database identifier after this JS
  // process has been recreated.
  private nativeSelectedPaths: Map<MediaType, string[]> = new Map();

  public setWebSelectedFiles(mediaType: MediaType, files: File[]) {
    this.webFilesMap.set(mediaType, files);
    const filesByPath = new Map<string, File>();
    for (const file of files) {
      filesByPath.set(file.name.toLowerCase(), file);
      if (file.webkitRelativePath) {
        filesByPath.set(file.webkitRelativePath.replace(/\//g, '\\').toLowerCase(), file);
      }
    }
    this.webFilePathMap.set(mediaType, filesByPath);
  }

  public getWebSelectedFiles(mediaType: MediaType): File[] | undefined {
    return this.webFilesMap.get(mediaType);
  }

  public clearWebSelectedFiles(mediaType: MediaType) {
    this.webFilesMap.delete(mediaType);
    this.webFilePathMap.delete(mediaType);
  }

  public setNativeSelectedPaths(mediaType: MediaType, paths: string[]) {
    this.nativeSelectedPaths.set(mediaType, paths);
    this.clearWebSelectedFiles(mediaType);
  }

  public clearNativeSelectedPaths(mediaType: MediaType) {
    this.nativeSelectedPaths.delete(mediaType);
  }

  public getWebSelectedFile(mediaType: MediaType, filePath: string): File | undefined {
    const normalizedPath = filePath.replace(/\//g, '\\').toLowerCase();
    const filesByPath = this.webFilePathMap.get(mediaType);
    const directMatch = filesByPath?.get(normalizedPath);
    if (directMatch) return directMatch;

    const filename = normalizedPath.split('\\').pop();
    const matches = this.webFilesMap.get(mediaType)?.filter(file => file.name.toLowerCase() === filename) || [];
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Extracts clean title, year, season, and episode from file paths.
   */
  public parseFilePath(filepath: string, mediaType: MediaType): ParsedFileInfo {
    const normalized = filepath.replace(/\\/g, '/');
    const pathParts = normalized.split('/').filter(Boolean);
    const filenameWithExt = pathParts[pathParts.length - 1] || filepath;

    const lastDotIndex = filenameWithExt.lastIndexOf('.');
    const filenameNoExt = lastDotIndex > 0 ? filenameWithExt.substring(0, lastDotIndex) : filenameWithExt;

    const sxxexxRegex = /(?:\b|_)S(\d{1,2})[._ -]?E(\d{1,2})(?:(?:[-_~]E?|E)(\d{1,2})(?![a-z\d]))?/i;
    const seasonEpisodeRegex = /(?:\b|_)S(\d{1,2})[._ -]+(\d{1,2})(?:[-_~]E?(\d{1,2})(?![a-z\d]))?/i;
    const nxnRegex = /(?:\b|_)(\d{1,2})x(\d{1,2})(?:[-_~]?E?(\d{1,2})(?![a-z\d]))?(?=$|[\W_])/i;
    const episodeMatch = sxxexxRegex.exec(filenameNoExt) ??
      seasonEpisodeRegex.exec(filenameNoExt) ?? nxnRegex.exec(filenameNoExt);
    const yearRegex = /(?:^|[\(\. _-])(19\d\d|20\d\d)(?=$|[\)\. _-])/;
    const titlePart = episodeMatch ? filenameNoExt.slice(0, episodeMatch.index) : filenameNoExt;
    const yearMatch = yearRegex.exec(titlePart);

    let clean = yearMatch ? titlePart.replace(yearRegex, ' ') : titlePart;
    const extractedYear = yearMatch ? Number(yearMatch[1]) : undefined;
    let extractedSeason: number | undefined;
    let extractedEpisode: number | undefined;
    let extractedEndEpisode: number | undefined;
    let seriesTitle: string | undefined;

    if (episodeMatch) {
      extractedSeason = Number(episodeMatch[1]);
      extractedEpisode = Number(episodeMatch[2]);
      const endEpisode = Number(episodeMatch[3]);
      if (endEpisode > extractedEpisode) extractedEndEpisode = endEpisode;

      // The part after the episode marker can contain the episode title and release tags.
      // Keep it available when there is no series prefix to match.
      const prefix = clean.replace(/\[[^\]]*\]/g, ' ').replace(/[()]+/g, ' ')
        .replace(/[._-]/g, ' ').replace(/\s+/g, ' ').trim();
      if (/[\p{L}\p{N}]/u.test(prefix)) {
        seriesTitle = prefix;
      } else {
        clean = filenameNoExt.slice(episodeMatch.index + episodeMatch[0].length);
      }
    } else {
      const seasonDirMatch = /\bSeason\s*(\d{1,2})\b/i.exec(normalized);
      if (seasonDirMatch) {
        extractedSeason = Number(seasonDirMatch[1]);
        const epOnlyRegex = /\b(?:E|ep|episode)\.?\s*(\d{1,2})(?:[-_~]?E?(\d{1,2}))?\b/i;
        const epMatch = epOnlyRegex.exec(clean);
        if (epMatch) {
          extractedEpisode = Number(epMatch[1]);
          const endEpisode = Number(epMatch[2]);
          if (endEpisode > extractedEpisode) extractedEndEpisode = endEpisode;
          clean = clean.replace(epOnlyRegex, ' ');
        } else {
          const numPrefixMatch = /^\s*(\d{1,2})\s*[-_\.]\s*/.exec(clean);
          if (numPrefixMatch) {
            extractedEpisode = Number(numPrefixMatch[1]);
            clean = clean.replace(numPrefixMatch[0], ' ');
          }
        }
      }
    }

    // Strip bracketed or parenthetical contents [1080p], (2024), etc.
    clean = clean.replace(/\[[^\]]*\]/g, ' ').replace(/\([^\)]*\)/g, ' ').replace(/_/g, ' ');

    const noiseRegex = /\b(1080p|720p|480p|2160p|4k|uhd|webrip|web-dl|webdl|bluray|blu-ray|remux|x264|x265|hevc|h264|h265|av1|10bit|hdr|hdr10|dv|aac|dts|dd5\.1|5\.1|dvdrip|hdrip|hdtv|proper|repack|yify|rarbg|eztv|sva|fleet|shortcut|game|dual|multi|audio|subbed|dubbed|esub|eng|sub|hindi|telugu|tamil|malayalam|kannada|directors|director|cut|uncut|extended|edition|version)\b/gi;
    clean = clean.replace(noiseRegex, ' ').replace(/\b\d{1,2}ch\b/gi, ' ');
    clean = clean.replace(/[\._\-]/g, ' ').replace(/\s+/g, ' ').trim();
    const filenameTitle = seriesTitle ?? clean;
    clean = filenameTitle;

    if (extractedSeason !== undefined && pathParts.length >= 3 && /\b[Ss]eason\s*\d{1,2}\b/i.test(pathParts[pathParts.length - 2])) {
      const showFolder = pathParts[pathParts.length - 3];
      if (showFolder && showFolder.trim().length > 1) {
        clean = showFolder.replace(/\s*(?:\((?:19|20)\d{2}\)|\[(?:19|20)\d{2}\])$/, '')
          .replace(/[\._\-]/g, ' ').replace(/\s+/g, ' ').trim();
      }
    } else if ((!clean || /^\d+$/.test(clean) || clean.length < 3) && pathParts.length >= 2) {
      const parentFolder = pathParts[pathParts.length - 2];
      const seasonClean = parentFolder.replace(/\b[Ss]eason\s*\d{1,2}\b/gi, '').replace(/[\(\. _-](19\d\d|20\d\d)[\)\. _-]/g, '');
      if (seasonClean.trim().length > 2) {
        clean = seasonClean.replace(/[\._\-]/g, ' ').replace(/\s+/g, ' ').trim();
      } else if (pathParts.length >= 3) {
        clean = pathParts[pathParts.length - 3].replace(/[\._\-]/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }

    let fileType: 'movie' | 'tv_episode' | 'game_executable' | 'other' = 'movie';
    if (mediaType === 'TV Series' || extractedSeason !== undefined) {
      fileType = 'tv_episode';
    } else if (mediaType === 'VideoGame') {
      fileType = 'game_executable';
    }

    return {
      cleanTitle: clean,
      filenameTitle,
      year: extractedYear,
      season: extractedSeason,
      episode: extractedEpisode,
      endEpisode: extractedEndEpisode,
      fileType
    };
  }

  /** Scans a configured folder or a folder selected for a one-time import. */
  public async scanFolder(
    folderPath: string,
    mediaType: MediaType,
    samplePathsOverride?: string[],
    onProgress?: (scannedCount: number) => void,
    oneTimeFolder?: { documentTopTreeUri: string | null; target?: ScanTarget }
  ): Promise<ScanResult> {
    if (samplePathsOverride) {
      return this.processFiles(samplePathsOverride.map(path => ({ path, filename: this.filenameFromPath(path) })),
        mediaType, onProgress, oneTimeFolder?.target, folderPath);
    }

    const webFiles = !oneTimeFolder && this.webFilesMap.get(mediaType);
    const nativePaths = !oneTimeFolder && this.nativeSelectedPaths.get(mediaType);
    if (nativePaths && nativePaths.length) return this.scanPaths(nativePaths, mediaType, onProgress);
    if (webFiles && webFiles.length) return this.scanWebFiles(webFiles, mediaType, onProgress, folderPath);
    if (!isTauri()) return emptyResult(0);

    const discovered = await invoke<(string | DiscoveredPath)[]>('scan_directory', {
      folderPath,
      extensions: mediaFileExtensions(mediaType),
      documentTopTreeUri: oneTimeFolder?.documentTopTreeUri ?? null
    });
    return this.scanPaths(
      discovered, mediaType, onProgress, oneTimeFolder?.target, folderPath
    );
  }

  public async scanPaths(
    paths: (string | DiscoveredPath)[], mediaType: MediaType, onProgress?: (count: number) => void,
    target?: ScanTarget, folderPath?: string
  ): Promise<ScanResult> {
    const discovered = paths.map(item => typeof item === 'string' ? { path: item, parsePath: undefined } : item);
    const uniquePaths = [...new Map(discovered.map(item => [localFilePathKey(item.path), item])).values()];
    const displayPaths = new Map(uniquePaths.map(item => [item.path, item.parsePath]));
    const inspected = await localFileAccess.inspect(uniquePaths.map(item => item.path));
    const accessible = inspected.filter(file => file.status === 'available');
    const failed = uniquePaths.length - accessible.length;
    if (target && !target.preferParsedEpisodes && failed > 0) {
      throw new Error('This file could not be opened. Check its location and access permission.');
    }

    const result = await this.processFiles(accessible.map(file => this.toScannedFile(file, displayPaths.get(file.path))), mediaType, onProgress,
      target, folderPath, true);
    result.failedCount += failed;
    result.totalScanned += failed;
    return result;
  }

  public async scanWebFiles(
    files: File[], mediaType: MediaType, onProgress?: (count: number) => void, folderPath?: string, target?: ScanTarget
  ): Promise<ScanResult> {
    const filesByPath = this.webFilePathMap.get(mediaType) ?? new Map<string, File>();
    const extensions = mediaFileExtensions(mediaType);
    const selected = files.filter(file => extensions.includes(file.name.split('.').pop()?.toLowerCase() ?? ''));
    const items = selected.map(file => {
      const relativePath = file.webkitRelativePath || file.name;
      const prefix = folderPath?.replace(/[\\/]+$/, '');
      const path = prefix && !relativePath.startsWith(`${prefix}/`)
        ? `${prefix}/${relativePath}` : relativePath;
      filesByPath.set(path.toLowerCase(), file);
      return { path, filename: file.name, size: file.size };
    });
    this.webFilePathMap.set(mediaType, filesByPath);
    return this.processFiles(items, mediaType, onProgress, target);
  }

  public async refreshAvailability(files: LocalFile[]): Promise<LocalFile[]> {
    const inspected = await localFileAccess.inspect(files.map(file => file.path));
    const byPath = new Map(inspected.map(item => [item.path, item]));
    return Promise.all(files.map(async file => {
      const item = byPath.get(file.path);
      if (!item) return file;
      return this.applyInspection(file, item);
    }));
  }

  public async locateFile(file: LocalFile, path: string): Promise<void> {
    return this.serialize(async () => {
      const [replacement] = await localFileAccess.inspect([path], true);
      if (replacement?.status !== 'available') {
        throw new Error('The selected file could not be opened. Check its location and access permission.');
      }
      await this.relocate(file, this.toScannedFile(replacement));
    });
  }

  public async resolveAmbiguousMatch(match: AmbiguousFileMatch, candidateId?: string): Promise<ScanResult> {
    return this.serialize(async () => {
      const [check] = await localFileAccess.inspect([match.file.path], true);
      if (check && check.status !== 'available') throw new Error('The selected replacement is no longer accessible.');
      if (!check && isTauri()) throw new Error('Could not verify the selected replacement.');
      const replacement = check ? this.toScannedFile(check, match.file.parsePath) : match.file;
      if ((match.file.size !== undefined && replacement.size !== match.file.size) ||
        (match.file.fingerprint && replacement.fingerprint !== match.file.fingerprint)) {
        throw new Error('The replacement file changed after the scan. Scan it again before relinking.');
      }
      if (candidateId) {
        const candidate = match.candidates.find(item => item.file.id === candidateId);
        if (!candidate) throw new Error('Choose a file association to relink.');
        const [current] = await this.refreshAvailability([candidate.file]);
        if (localFileStatus(current) !== 'missing') {
          throw new Error('The original file is no longer missing. Refresh the scan to see its current status.');
        }
        await this.relocate(current, replacement, true);
        const result = emptyResult(1);
        result.relinkedCount = 1;
        return result;
      }
      return this.writeScan([replacement], match.mediaType, undefined, match.target, undefined, false, true);
    });
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.writes.then(task);
    this.writes = operation.catch(() => undefined);
    return operation;
  }

  private processFiles(
    items: ScannedFile[], mediaType: MediaType, onProgress?: (count: number) => void,
    target?: ScanTarget, folderPath?: string, useNativeFingerprints = false
  ): Promise<ScanResult> {
    return this.serialize(() => this.writeScan(items, mediaType, onProgress, target, folderPath, useNativeFingerprints));
  }

  private toScannedFile(item: FileInspection, parsePath?: string | null): ScannedFile {
    const documentId = item.path.startsWith('content://com.android.externalstorage.documents/')
      ? /\/document\/([^/?#]+)$/.exec(item.path)?.[1]
      : undefined;
    let documentPath: string | undefined;
    if (documentId) {
      try {
        const decoded = decodeURIComponent(documentId);
        documentPath = decoded.slice(decoded.indexOf(':') + 1);
      } catch {
        // A provider URI need not contain a human-readable path.
      }
    }
    return {
      path: item.path, filename: item.filename || this.filenameFromPath(item.path),
      parsePath: documentPath || parsePath || undefined,
      size: item.size ?? undefined, fingerprint: item.fingerprint ?? undefined,
    };
  }

  private async applyInspection(file: LocalFile, item: FileInspection): Promise<LocalFile> {
    const size = item.size ?? undefined;
    const fingerprint = item.fingerprint ?? undefined;
    const sizeChanged = size !== undefined && file.size !== size;
    if (file.availability !== item.status || sizeChanged ||
      (size !== undefined && !file.size_verified) || (fingerprint && file.fingerprint !== fingerprint)) {
      await dbService.updateLocalFileAvailability(file, item.status, size, fingerprint);
    }
    return {
      ...file,
      availability: item.status,
      exists: item.status === 'available',
      size: size ?? file.size,
      size_verified: size === undefined ? file.size_verified : true,
      fingerprint: fingerprint ?? (sizeChanged ? undefined : file.fingerprint),
    };
  }

  private async relocate(file: LocalFile, replacement: ScannedFile, requireMissing = false) {
    const key = localFilePathKey(replacement.path);
    const existing = (await dbService.getAllLocalFiles()).find(other =>
      other.id !== file.id && localFilePathKey(other.path) === key
    );
    if (existing) throw new Error('This path is already in the library. Choose a different file.');
    if (!await dbService.relocateLocalFile(file, replacement, requireMissing)) {
      throw new Error('The original file association changed. Scan again before relinking.');
    }
  }

  private async writeScan(
    items: ScannedFile[], mediaType: MediaType, onProgress?: (count: number) => void,
    target?: ScanTarget, folderPath?: string, useNativeFingerprints = false, skipRecovery = false
  ): Promise<ScanResult> {
    const [media, stored] = await Promise.all([dbService.getAllMedia(), dbService.getAllLocalFiles()]);
    const mediaById = new Map(media.map(item => [item.id, item]));
    const explicitTarget = target?.preferParsedEpisodes ? undefined : target;
    const preferredSeries = target?.preferParsedEpisodes ? mediaById.get(target.mediaId) : undefined;
    const files = [...new Map(items.map(item => [localFilePathKey(item.path), item])).values()];
    const result = emptyResult(files.length);
    const pathMap = new Map(stored.map(file => [localFilePathKey(file.path), file]));
    const incomingNames = new Set(files.map(item => filenameKey(item.filename)));
    const incomingPaths = new Set(files.map(item => localFilePathKey(item.path)));
    const folderKey = folderPath && localFilePathKey(folderPath).replace(/[\\/]+$/, '');
    const priorFiles = stored.filter(file => {
      const path = localFilePathKey(file.path);
      return !incomingPaths.has(path) && (Boolean(folderKey && path.startsWith(`${folderKey}/`)) ||
        (!skipRecovery && !!file.media_id && incomingNames.has(filenameKey(file.filename))));
    });
    const refreshed = await this.refreshAvailability(priorFiles);
    result.missingMarkedCount = refreshed.filter((file, index) =>
      localFileStatus(file) === 'missing' && localFileStatus(priorFiles[index]) !== 'missing'
    ).length;
    const missingByName = new Map<string, LocalFile[]>();
    for (const file of refreshed) {
      if (file.availability !== 'missing' || !file.media_id ||
        (explicitTarget && (file.media_id !== explicitTarget.mediaId ||
          (explicitTarget.episode !== undefined &&
            (file.season !== explicitTarget.season || file.episode !== explicitTarget.episode))))) continue;
      const name = filenameKey(file.filename);
      const matches = missingByName.get(name) ?? [];
      matches.push(file);
      missingByName.set(name, matches);
    }

    const inspectionPaths = files.filter(file => {
      const existing = pathMap.get(localFilePathKey(file.path));
      return !existing?.fingerprint || (file.size !== undefined && existing.size !== file.size);
    }).map(file => file.path);
    const fingerprints = useNativeFingerprints
      ? new Map((await localFileAccess.inspect(inspectionPaths, true)).map(file => [file.path, file]))
      : new Map<string, FileInspection>();
    const candidateUse = new Map<string, number>();
    const entries = files.map(file => {
      const existing = pathMap.get(localFilePathKey(file.path));
      const inspected = fingerprints.get(file.path);
      const item = inspected?.status === 'available' ? this.toScannedFile(inspected, file.parsePath) : file;
      const compatible = existing || skipRecovery ? [] : (missingByName.get(filenameKey(item.filename)) ?? [])
        .filter(old => {
          const size = knownSize(old);
          return (size === undefined || item.size === undefined || item.size === size) &&
            (!comparableFingerprint(item, old) || item.fingerprint === old.fingerprint);
        });
      const verified = compatible.filter(old => comparableFingerprint(item, old));
      const matches = verified.length > 0 ? verified : compatible;
      for (const old of matches) candidateUse.set(old.id, (candidateUse.get(old.id) ?? 0) + 1);
      return { item, existing, matches, accessible: !inspected || inspected.status === 'available' };
    });

    const settings = !explicitTarget && entries.some(entry => !entry.existing && !entry.matches.length)
      ? await dbService.getSettings() : undefined;
    const canSearch = mediaType === 'VideoGame'
      ? Boolean(settings?.twitch_client_id && settings.twitch_client_secret)
      : Boolean(settings?.tmdb_api_key);
    const lookedUp = new Set<string>();

    for (const [index, entry] of entries.entries()) {
      onProgress?.(index + 1);
      const { item, existing, matches } = entry;
      if (!entry.accessible) {
        result.failedCount++;
        continue;
      }
      const match = matches.length === 1 ? matches[0] : undefined;
      const confident = match && candidateUse.get(match.id) === 1 &&
        (comparableFingerprint(item, match) ||
          (!match.fingerprint && item.size !== undefined && item.size === knownSize(match)));
      if (matches.length && !confident) {
        result.ambiguousMatches.push({
          file: item, mediaType, target,
          candidates: matches.map(file => ({ file, title: mediaById.get(file.media_id!)?.title ?? file.filename })),
        });
        continue;
      }

      try {
        if (match && confident) {
          await this.relocate(match, item, true);
          result.relinkedCount++;
          result.discoveredFiles.push({ ...match, ...item, size: item.size ?? 0,
            availability: 'available', exists: true, launch_info: item.path });
          continue;
        }
        const parsed = this.parseFilePath(item.parsePath ?? (item.path.includes('://') ? item.filename : item.path), mediaType);
        if (existing?.media_id) {
          if (explicitTarget && explicitTarget.mediaId !== existing.media_id) {
            throw new Error('This file is already linked to another media entry.');
          }
          if (existing.path !== item.path) {
            if (!await dbService.relocateLocalFile(existing, item)) {
              throw new Error('The existing association changed during the scan.');
            }
          } else {
            await this.applyInspection(existing, { ...item, status: 'available' });
          }
          if (explicitTarget?.episode !== undefined) {
            await dbService.updateLocalFileAssociation(existing.id, explicitTarget.mediaId, explicitTarget.season, explicitTarget.episode);
          } else if (preferredSeries && existing.media_id === preferredSeries.id &&
            (existing.season === undefined || existing.episode === undefined) &&
            parsed.season !== undefined && parsed.episode !== undefined &&
            (existing.season === undefined || existing.season === parsed.season) &&
            (existing.episode === undefined || existing.episode === parsed.episode)) {
            await dbService.updateLocalFileAssociation(existing.id, existing.media_id,
              parsed.season, parsed.episode, existing.end_episode ?? parsed.endEpisode);
          }
          result.alreadyLinkedCount++;
          result.discoveredFiles.push({ ...existing, ...item, size: item.size ?? existing.size,
            path: item.path, exists: true, availability: 'available' });
          continue;
        }

        const inferredType = mediaType !== 'VideoGame' && parsed.season !== undefined ? 'TV Series' : mediaType;
        const namedSeries = !explicitTarget && inferredType === 'TV Series' && parsed.filenameTitle
          ? this.findHighConfidenceMatch({ ...parsed, cleanTitle: parsed.filenameTitle }, inferredType, media, false)
          : null;
        let matched = explicitTarget ? mediaById.get(explicitTarget.mediaId) :
          namedSeries ?? this.findHighConfidenceMatch(parsed, inferredType, media, false);
        if (explicitTarget && !matched) throw new Error('This media entry is no longer in your library.');
        if (!explicitTarget && preferredSeries?.type === 'TV Series' &&
          parsed.season !== undefined && parsed.episode !== undefined) {
          const filenameTitle = normalizedTitle(parsed.filenameTitle ?? '');
          const episode = preferredSeries.seasons?.find(season => season.season_number === parsed.season)
            ?.episodes?.find(episode => episode.episode_number === parsed.episode);
          if (!matched && (!filenameTitle || /^\d+$/.test(filenameTitle) ||
            (episode && normalizedTitle(episode.name) === filenameTitle))) {
            matched = preferredSeries;
          }
        }
        if (!matched && canSearch && parsed.year && parsed.cleanTitle) {
          const title = normalizedTitle(parsed.cleanTitle);
          const id = `${inferredType}:${title}:${parsed.year}`;
          if (!lookedUp.has(id) && !media.some(item => item.type === inferredType &&
            normalizedTitle(item.title) === title && (!item.release_year || item.release_year === parsed.year))) {
            lookedUp.add(id);
            try {
              const candidates = (await searchMediaMetadata(parsed.cleanTitle, inferredType, { releaseYear: parsed.year }))
                .filter(candidate => candidate.type === inferredType && candidate.release_year === parsed.year &&
                  [candidate.title, candidate.original_title].some(name => name && normalizedTitle(name) === title));
              const unique = new Map(candidates.map(candidate => [`${candidate.provider}:${candidate.external_id}`, candidate]));
              if (unique.size === 1) {
                const candidate = unique.values().next().value!;
                matched = await addMetadataResultToLibrary(candidate);
                if (!mediaById.has(matched.id)) {
                  media.push(matched);
                  mediaById.set(matched.id, matched);
                  result.newMediaCount++;
                }
              }
            } catch (error) {
              console.warn('Could not identify scanned file through the metadata provider:', error);
            }
          }
        }
        const now = new Date().toISOString();
        const record: LocalFile = {
          id: existing?.id ?? `lf_${crypto.randomUUID()}`,
          media_id: matched?.id,
          path: item.path,
          filename: item.filename,
          extension: item.filename.split('.').pop()?.toLowerCase() ?? '',
          size: item.size ?? existing?.size ?? 0,
          size_verified: item.size !== undefined ? true : existing?.size_verified,
          fingerprint: item.fingerprint ?? (existing?.size === item.size ? existing?.fingerprint : undefined),
          discovered_at: existing?.discovered_at ?? now,
          last_seen_at: now,
          exists: true,
          availability: 'available',
          file_type: parsed.fileType,
          launch_info: item.path,
          parsed_title: parsed.cleanTitle || existing?.parsed_title,
          parsed_year: parsed.year ?? existing?.parsed_year,
          season: explicitTarget?.season ?? parsed.season ?? existing?.season,
          episode: explicitTarget?.episode ?? parsed.episode ?? existing?.episode,
          end_episode: explicitTarget?.episode === undefined ? parsed.endEpisode ?? existing?.end_episode : undefined,
        };
        if (existing && existing.path !== item.path) {
          if (!await dbService.relocateLocalFile(existing, item)) {
            throw new Error('The existing association changed during the scan.');
          }
        } else if (existing) {
          await this.applyInspection(existing, { ...item, status: 'available' });
        }
        await dbService.saveLocalFile(record);
        result.discoveredFiles.push(record);
        if (matched) {
          result.autoMatchedCount++;
          skipSegmentCache.preloadSkipSegments(matched, record.season, record.episode);
        } else {
          result.unmatchedCount++;
        }
      } catch (error) {
        if (explicitTarget || skipRecovery) throw error;
        result.failedCount++;
        console.error('Could not process a scanned file:', error);
      }
    }
    return result;
  }

  private filenameFromPath(path: string): string {
    const pathWithoutQuery = path.split(/[?#]/, 1)[0];
    const filename = pathWithoutQuery.split(/\\|\//).pop() || path;
    try {
      return decodeURIComponent(filename);
    } catch {
      return filename;
    }
  }

  /**
   * Proposes candidates or exact matches for a parsed file info.
   */
  public findHighConfidenceMatch(
    parsed: ParsedFileInfo,
    mediaType: MediaType,
    existingMedia: Media[],
    allowPartial = true
  ): Media | null {
    if (!parsed.cleanTitle) return null;

    const title = normalizedTitle(parsed.cleanTitle);
    const compatible = existingMedia.filter(media => media.type === mediaType &&
      (!parsed.year || !media.release_year || parsed.year === media.release_year));
    const exact = compatible.filter(media => normalizedTitle(media.title) === title ||
      (media.original_title && normalizedTitle(media.original_title) === title));
    if (exact.length > 0) return exact.length === 1 ? exact[0] : null;
    if (!allowPartial) return null;

    const partial = compatible.filter(media => {
      const name = normalizedTitle(media.title);
      return title.length > 3 && name.length > 3 && (title.includes(name) || name.includes(title));
    });
    return partial.length === 1 ? partial[0] : null;
  }

}

export const localScannerService = new LocalScannerService();
