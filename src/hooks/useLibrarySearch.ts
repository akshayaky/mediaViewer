import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LocalFile,
  LocalFileStatus,
  Media,
  MediaEngagementEntry,
  MediaHistory,
  MediaState,
  MediaType,
  PlaybackProgress,
} from '../types/media';
import { dbService } from '../services/DatabaseService';
import { localFileStatus, localFileWarning } from '../services/LocalFileAccess';
import { syncEngine } from '../sync/syncEngine';
import {
  classifyMediaSearchMatch,
  computeSingleFilterGhostCompletion,
  findMatchedTagKeyword,
  getMatchScore,
  matchesMediaTextFilter,
  parseMediaTextFilter,
  SingleFilterGhostCompletion,
} from '../services/MediaTextFilter';
import {
  buildSearchSuggestions,
  getCompactModalSuggestions,
  getTopGenreChips,
  SuggestionSection,
} from '../services/SearchSuggestionsService';

export type LibrarySearchResult =
  | {
      kind: 'media';
      media: Media;
      score: number;
      file?: LocalFile;
      matchedKeyword?: string;
      matchedPublisher?: string;
      state?: MediaState;
      history?: MediaHistory[];
    }
  | {
      kind: 'file';
      file: LocalFile;
      media?: Media;
      score: number;
    };

export interface UseLibrarySearchOptions {
  enabled: boolean;
  query: string;
}

export interface UseLibrarySearchResult {
  media: Media[];
  files: LocalFile[];
  companyLogos: Record<string, string>;
  historyByMediaId: Map<string, MediaHistory>;
  isLoading: boolean;
  errorMessage: string;
  parsedQuery: ReturnType<typeof parseMediaTextFilter>;
  filterCandidatesByKind: {
    cast: string[];
    publisher: string[];
    developer: string[];
  };
  ghostCompletion: SingleFilterGhostCompletion | null;
  mediaResults: Extract<LibrarySearchResult, { kind: 'media' }>[];
  fileResults: Extract<LibrarySearchResult, { kind: 'file' }>[];
  combinedResults: LibrarySearchResult[];
  suggestionSections: SuggestionSection[];
  compactSuggestions: Media[];
  topGenreChips: Array<{ label: string; token: string }>;
  refresh: () => Promise<void>;
}

interface LibrarySearchSnapshotCache {
  media: Media[];
  files: LocalFile[];
  history: MediaHistory[];
  progress: PlaybackProgress[];
  companyLogos: Record<string, string>;
  engagement: Record<string, MediaEngagementEntry>;
}

let librarySnapshotCache: LibrarySearchSnapshotCache | null = null;

function isTestEnv(): boolean {
  return typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
}

export function useLibrarySearch({ enabled, query }: UseLibrarySearchOptions): UseLibrarySearchResult {
  const initialCache = !isTestEnv() ? librarySnapshotCache : null;
  const [media, setMedia] = useState<Media[]>(() => initialCache?.media ?? []);
  const [files, setFiles] = useState<LocalFile[]>(() => initialCache?.files ?? []);
  const [history, setHistory] = useState<MediaHistory[]>(() => initialCache?.history ?? []);
  const [progress, setProgress] = useState<PlaybackProgress[]>(() => initialCache?.progress ?? []);
  const [companyLogos, setCompanyLogos] = useState<Record<string, string>>(
    () => initialCache?.companyLogos ?? {}
  );
  const [engagement, setEngagement] = useState<Record<string, MediaEngagementEntry>>(
    () => initialCache?.engagement ?? {}
  );
  const [remoteAvailableIds, setRemoteAvailableIds] = useState<Set<string>>(() =>
    syncEngine.getCachedPeerAvailableMediaIds()
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const refresh = useCallback(async () => {
    // Only show loading spinner if we don't already have cached media to display
    if (!librarySnapshotCache || isTestEnv()) {
      setIsLoading(true);
    }
    setErrorMessage('');
    try {
      void syncEngine
        .queryAllPeersAvailableMediaIds()
        .then(ids => setRemoteAvailableIds(ids))
        .catch(() => {});

      // Fetch media first/independently so title/cast matches appear immediately
      // without waiting on heavier local_files / history / playback_progress queries on Android.
      const mediaPromise = dbService.getAllMedia().then(loadedMedia => {
        setMedia(loadedMedia);
        return loadedMedia;
      });

      const [loadedMedia, loadedFiles, loadedHistory, loadedProgress, loadedCompanyLogos, settings] =
        await Promise.all([
          mediaPromise,
          dbService.getAllLocalFiles(),
          dbService.getAllHistory(),
          dbService.getAllPlaybackProgress(),
          dbService.getCompanyLogos(),
          dbService.getSettings(),
        ]);

      setFiles(loadedFiles);
      setHistory(loadedHistory);
      setProgress(loadedProgress);
      setCompanyLogos(loadedCompanyLogos);
      const nextEngagement = settings.search_engagement || {};
      setEngagement(nextEngagement);

      if (!isTestEnv()) {
        librarySnapshotCache = {
          media: loadedMedia,
          files: loadedFiles,
          history: loadedHistory,
          progress: loadedProgress,
          companyLogos: loadedCompanyLogos,
          engagement: nextEngagement,
        };
      }
    } catch (err) {
      console.error('Failed to load local search data:', err);
      setErrorMessage('Could not search the local library.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();

    const handleLibraryScanned = () => {
      void refresh();
    };
    window.addEventListener('library-scanned', handleLibraryScanned);
    return () => {
      window.removeEventListener('library-scanned', handleLibraryScanned);
    };
  }, [enabled, refresh]);

  const parsedQuery = useMemo(() => parseMediaTextFilter(query), [query]);

  const historyByMediaId = useMemo(() => {
    const map = new Map<string, MediaHistory>();
    for (const h of history) {
      if (!map.has(h.media_id)) {
        map.set(h.media_id, h);
      }
    }
    return map;
  }, [history]);

  const historiesListByMediaId = useMemo(() => {
    const map = new Map<string, MediaHistory[]>();
    for (const h of history) {
      const list = map.get(h.media_id) || [];
      list.push(h);
      map.set(h.media_id, list);
    }
    return map;
  }, [history]);

  const filterCandidatesByKind = useMemo(() => {
    const castSet = new Set<string>();
    const publisherSet = new Set<string>();
    const developerSet = new Set<string>();
    const tagSet = new Set<string>();

    for (const item of media) {
      if (item.cast) {
        for (const c of item.cast) {
          if (c.name) castSet.add(c.name.trim());
        }
      }
      if (item.publisher) publisherSet.add(item.publisher.trim());
      if (item.developer) developerSet.add(item.developer.trim());
      if (item.keywords) {
        for (const kw of item.keywords) {
          if (kw) tagSet.add(kw.trim());
        }
      }
    }

    return {
      cast: Array.from(castSet),
      publisher: Array.from(publisherSet),
      developer: Array.from(developerSet),
      tag: Array.from(tagSet),
    };
  }, [media]);

  const ghostCompletion = useMemo(
    () => computeSingleFilterGhostCompletion(query, filterCandidatesByKind),
    [query, filterCandidatesByKind]
  );

  const { mediaResults, fileResults } = useMemo(() => {
    const normalizedQuery = parsedQuery.query.trim().toLocaleLowerCase();
    if (!normalizedQuery && !parsedQuery.filters.length) {
      return {
        mediaResults: [] as Extract<LibrarySearchResult, { kind: 'media' }>[],
        fileResults: [] as Extract<LibrarySearchResult, { kind: 'file' }>[],
      };
    }

    const mediaById = new Map(media.map(item => [item.id, item]));
    const filesByMedia = new Map<string, LocalFile[]>();
    for (const file of files) {
      if (!file.media_id) continue;
      const associatedFiles = filesByMedia.get(file.media_id) || [];
      associatedFiles.push(file);
      filesByMedia.set(file.media_id, associatedFiles);
    }

    const matchingMedia: Extract<LibrarySearchResult, { kind: 'media' }>[] = [];
    for (const item of media) {
      const hist = historyByMediaId.get(item.id);
      const itemHistories = historiesListByMediaId.get(item.id) || [];
      const itemFiles = filesByMedia.get(item.id) || [];
      const availableFile = itemFiles.find(file => file.exists);
      const local_status: LocalFileStatus | 'none' = availableFile
        ? 'available'
        : localFileWarning(itemFiles) ?? 'none';
      const enriched = {
        ...item,
        status: hist?.status,
        score: hist?.score,
        rating: hist?.score,
        last_watched: hist?.completed_at || hist?.created_at,
        local_files: itemFiles,
        local_status,
        remote_available: remoteAvailableIds.has(item.id),
      };
      if (!matchesMediaTextFilter(enriched, parsedQuery.filters)) continue;

      const state = dbService.deriveMediaState(item.id, itemHistories);
      const matchedTagKeyword = findMatchedTagKeyword(item.keywords, parsedQuery.filters);
      if (!normalizedQuery) {
        matchingMedia.push({
          kind: 'media',
          media: item,
          score: 0,
          file: availableFile,
          matchedKeyword: matchedTagKeyword,
          state,
          history: itemHistories,
        });
      } else {
        const match = classifyMediaSearchMatch(item, normalizedQuery);
        if (match) {
          matchingMedia.push({
            kind: 'media',
            media: item,
            score: match.score,
            file: availableFile,
            matchedKeyword: match.matchedKeyword ?? matchedTagKeyword,
            matchedPublisher: match.matchedPublisher,
            state,
            history: itemHistories,
          });
        }
      }
    }

    const matchingFiles: Extract<LibrarySearchResult, { kind: 'file' }>[] = [];
    for (const file of files) {
      const fileType: MediaType =
        file.file_type === 'game_executable'
          ? 'VideoGame'
          : file.file_type === 'tv_episode'
            ? 'TV Series'
            : 'Film';
      const associatedMedia = file.media_id ? mediaById.get(file.media_id) : undefined;
      const fileLocalStatus = localFileStatus(file);
      const fileFilterTarget = associatedMedia
        ? {
            ...associatedMedia,
            local_files: [file],
            local_status: fileLocalStatus,
          }
        : {
            type: fileType,
            release_year: file.parsed_year,
            local_files: [file],
            local_status: fileLocalStatus,
          };
      if (!matchesMediaTextFilter(fileFilterTarget, parsedQuery.filters)) continue;

      const score = normalizedQuery
        ? Math.min(
            ...[
              getMatchScore(file.filename, normalizedQuery),
              file.parsed_title ? getMatchScore(file.parsed_title, normalizedQuery) : -1,
            ].filter(value => value >= 0)
          )
        : 0;
      if (!Number.isFinite(score)) continue;
      matchingFiles.push({
        kind: 'file',
        file,
        media: associatedMedia,
        score,
      });
    }

    matchingMedia.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      if (a.matchedPublisher && b.matchedPublisher) {
        return a.matchedPublisher.localeCompare(b.matchedPublisher);
      }
      return a.media.title.localeCompare(b.media.title);
    });
    matchingFiles.sort((a, b) => a.score - b.score);

    return {
      mediaResults: matchingMedia,
      fileResults: matchingFiles,
    };
  }, [files, media, historyByMediaId, historiesListByMediaId, parsedQuery, remoteAvailableIds]);

  const combinedResults = useMemo<LibrarySearchResult[]>(
    () => [...mediaResults, ...fileResults].slice(0, 30),
    [mediaResults, fileResults]
  );

  const suggestionSections = useMemo(
    () =>
      buildSearchSuggestions({
        media,
        files,
        history,
        progress,
        engagement,
      }),
    [media, files, history, progress, engagement]
  );

  const compactSuggestions = useMemo(
    () =>
      getCompactModalSuggestions({
        media,
        files,
        history,
        progress,
        engagement,
      }),
    [media, files, history, progress, engagement]
  );

  const topGenreChips = useMemo(() => getTopGenreChips(media, 6), [media]);

  return {
    media,
    files,
    companyLogos,
    historyByMediaId,
    isLoading,
    errorMessage,
    parsedQuery,
    filterCandidatesByKind,
    ghostCompletion,
    mediaResults,
    fileResults,
    combinedResults,
    suggestionSections,
    compactSuggestions,
    topGenreChips,
    refresh,
  };
}
