import { useState, useEffect, useCallback, useRef } from 'react';
import { Media, LocalFile, MediaHistory, MediaState, Availability, PlaybackProgress, MediaSkipSegments, GameSession } from '../types/media';
import { dbService } from '../services/DatabaseService';
import { ActiveGameSession, gameTrackingService } from '../services/GameTrackingService';
import { localLauncherService } from '../services/LocalLauncherService';
import { tmdbProvider } from '../providers/TMDBProvider';
import { igdbProvider } from '../providers/IGDBProvider';
import { artworkCacheProvider } from '../providers/ArtworkCacheProvider';
import { MetadataSearchResult } from '../providers/interfaces';
import { searchMediaMetadata } from '../services/MediaSearchService';
import { calculateResumeTarget } from '../helper/episodeProgress';
import { localScannerService } from '../services/LocalScannerService';

async function getCheckedLocalFiles(mediaId: string) {
  const files = await dbService.getLocalFilesForMedia(mediaId);
  try {
    return await localScannerService.refreshAvailability(files);
  } catch (error) {
    console.warn('Could not check local file availability:', error);
    return files;
  }
}

export function useMediaDetail(initialMedia: Media, isTransitioning = false, initialHistory?: MediaHistory[]) {
  const [currentMedia, setCurrentMedia] = useState<Media>(initialMedia);
  const [historyList, setHistoryList] = useState<MediaHistory[]>(initialHistory || []);
  const [state, setState] = useState<MediaState>({
    media_id: initialMedia.id,
    current_status: 'Planned',
    total_watch_play_count: 0,
    rewatch_count: 0,
    abandoned_count: 0,
    currently_watching_playing: false
  });
  const [localFiles, setLocalFiles] = useState<LocalFile[]>([]);
  const [availabilities, setAvailabilities] = useState<Availability[]>([]);
  const [allProgress, setAllProgress] = useState<PlaybackProgress[]>([]);
  const [allSkipSegments, setAllSkipSegments] = useState<MediaSkipSegments[]>([]);
  const [gameSessions, setGameSessions] = useState<GameSession[]>([]);
  const [activeGameSession, setActiveGameSession] = useState<ActiveGameSession | null>(null);

  // Related media state
  const [relatedMedia, setRelatedMedia] = useState<MetadataSearchResult[]>([]);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);
  const [addedExternalIds, setAddedExternalIds] = useState<Set<string>>(new Set());

  // Artwork state
  const [artwork, setArtwork] = useState<{ poster?: string; backdrop?: string; logo?: string }>({
    poster: initialMedia.poster,
    backdrop: initialMedia.backdrop,
    logo: initialMedia.logo
  });

  // UI status messages
  const [isRefreshingMetadata, setIsRefreshingMetadata] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [launchMessage, setLaunchMessage] = useState('');
  const backfilledLogosRef = useRef<Set<string>>(new Set());

  // Lazily backfill missing publisher/developer logos for existing library items
  useEffect(() => {
    if (isTransitioning) return;
    const needsPublisherLogo = Boolean(currentMedia.publisher && !currentMedia.publisher_logo);
    const needsDeveloperLogo = Boolean(currentMedia.developer && !currentMedia.developer_logo);
    if (!needsPublisherLogo && !needsDeveloperLogo) return;
    if (backfilledLogosRef.current.has(currentMedia.id)) return;

    const targetExt = currentMedia.type === 'VideoGame'
      ? currentMedia.external_ids?.find(e => e.provider === 'IGDB')
      : currentMedia.external_ids?.find(e => e.provider === 'TMDB');
    if (!targetExt) return;

    backfilledLogosRef.current.add(currentMedia.id);
    let isMounted = true;

    const provider = currentMedia.type === 'VideoGame' ? igdbProvider : tmdbProvider;
    provider.getMediaDetails(targetExt.external_id)
      .then(async (details) => {
        if (!isMounted) return;
        const nextPublisherLogo = currentMedia.publisher_logo || details.publisher_logo;
        const nextDeveloperLogo = currentMedia.developer_logo || details.developer_logo;
        if (!nextPublisherLogo && !nextDeveloperLogo) return;

        const updated: Media = {
          ...currentMedia,
          publisher_logo: nextPublisherLogo,
          developer_logo: nextDeveloperLogo,
          keywords: currentMedia.keywords?.length ? currentMedia.keywords : details.keywords,
          updated_at: new Date().toISOString()
        };
        setCurrentMedia(updated);
        await dbService.saveMedia(updated);
      })
      .catch(err => {
        console.warn('Lazy company logo backfill failed:', err);
      });

    return () => {
      isMounted = false;
    };
  }, [
    isTransitioning,
    currentMedia.id,
    currentMedia.type,
    currentMedia.publisher,
    currentMedia.publisher_logo,
    currentMedia.developer,
    currentMedia.developer_logo,
    currentMedia.external_ids
  ]);

  // Synchronize added external IDs from database
  const refreshAddedExternalIds = useCallback(async () => {
    const allMedia = await dbService.getAllMedia();
    const set = new Set<string>();
    for (const m of allMedia) {
      if (m.external_ids) {
        for (const ext of m.external_ids) {
          set.add(ext.external_id);
          set.add(`${ext.provider}:${ext.external_id}`);
        }
      }
    }
    setAddedExternalIds(set);
  }, []);

  useEffect(() => {
    if (isTransitioning) return;
    void refreshAddedExternalIds();
  }, [isTransitioning, refreshAddedExternalIds, initialMedia.id]);

  useEffect(() => {
    let isMounted = true;
    Promise.all([
      dbService.getMediaById(currentMedia.id),
      dbService.getHistoryForMedia(currentMedia.id),
      dbService.getMediaState(currentMedia.id),
      getCheckedLocalFiles(currentMedia.id),
      dbService.getAvailabilityForMedia(currentMedia.id),
      dbService.getAllPlaybackProgressForMedia(currentMedia.id),
      dbService.getAllSkipSegmentsForMedia(currentMedia.id),
      currentMedia.type === 'VideoGame' ? dbService.getGameSessionsForMedia(currentMedia.id) : Promise.resolve([])
    ]).then(([latestMedia, history, mediaState, files, availability, progress, skipSegs, sessions]) => {
      if (!isMounted) return;
      if (latestMedia) {
        setCurrentMedia(latestMedia);
      }
      setHistoryList(history);
      setState(mediaState);
      setLocalFiles(files);
      setAvailabilities(availability);
      setAllProgress(progress);
      setAllSkipSegments(skipSegs);
      setGameSessions(sessions);
    }).catch(err => console.error('Failed to load media details:', err));
    return () => {
      isMounted = false;
    };
  }, [currentMedia.id, currentMedia.type]);

  useEffect(() => {
    if (currentMedia.type !== 'VideoGame') {
      setActiveGameSession(null);
      return;
    }
    const unsub = gameTrackingService.subscribe(sessions => {
      const match = sessions.find(s => s.mediaId === currentMedia.id) || null;
      setActiveGameSession(match);
    });
    const refreshSessions = () => {
      void dbService.getGameSessionsForMedia(currentMedia.id).then(setGameSessions).catch(console.error);
    };
    window.addEventListener('veyview:game-sessions-updated', refreshSessions);
    return () => {
      unsub();
      window.removeEventListener('veyview:game-sessions-updated', refreshSessions);
    };
  }, [currentMedia.id, currentMedia.type]);

  // Fetch related media asynchronously
  useEffect(() => {
    if (isTransitioning) return;
    let isMounted = true;
    setIsLoadingRelated(true);

    const extId = currentMedia.external_ids && currentMedia.external_ids.length > 0
      ? currentMedia.external_ids[0].external_id
      : currentMedia.title;

    const provider = currentMedia.type === 'VideoGame' ? igdbProvider : tmdbProvider;

    if (provider.getRelatedMedia) {
      provider.getRelatedMedia(extId).then(items => {
        if (isMounted) {
          setRelatedMedia(items || []);
          setIsLoadingRelated(false);
        }
      }).catch(err => {
        console.warn('Failed to fetch related media:', err);
        if (isMounted) {
          setRelatedMedia([]);
          setIsLoadingRelated(false);
        }
      });
    } else {
      setIsLoadingRelated(false);
    }

    return () => {
      isMounted = false;
    };
  }, [isTransitioning, currentMedia.id, currentMedia.external_ids, currentMedia.type, currentMedia.title]);

  // Resolve artwork
  useEffect(() => {
    if (isTransitioning) return;
    let isMounted = true;
    artworkCacheProvider.resolveArtworkForMedia(currentMedia).then(res => {
      if (isMounted) {
        setArtwork({
          poster: res.poster || currentMedia.poster,
          backdrop: res.backdrop || currentMedia.backdrop,
          logo: res.logo || currentMedia.logo
        });
      }
    });
    return () => {
      isMounted = false;
    };
  }, [isTransitioning, currentMedia]);

  const handleAddRelatedToLibrary = async (candidate: MetadataSearchResult): Promise<Media> => {
    // Check if external_id already exists in local DB
    if (candidate.external_id) {
      const existing = await dbService.getMediaByExternalId(candidate.provider, candidate.external_id);
      if (existing) {
        await refreshAddedExternalIds();
        return existing;
      }
    }

    let details: Partial<Media> = {};
    const provider = candidate.type === 'VideoGame' ? igdbProvider : tmdbProvider;
    try {
      details = await provider.getMediaDetails(candidate.external_id);
    } catch (err) {
      console.warn('Failed to fetch full details for related item:', err);
    }

    const now = new Date().toISOString();
    const mediaId = `media_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    const newMedia: Media = {
      id: mediaId,
      type: candidate.type,
      title: details.title || candidate.title,
      original_title: details.original_title || candidate.original_title,
      release_year: details.release_year || candidate.release_year,
      language: details.language,
      description: details.description || candidate.description,
      genres: details.genres || [],
      keywords: details.keywords,
      runtime: details.runtime,
      poster: details.poster || candidate.poster,
      backdrop: details.backdrop || candidate.backdrop,
      logo: details.logo,
      publisher: details.publisher,
      developer: details.developer,
      cast: details.cast,
      seasons: details.seasons,
      metadata_source: details.metadata_source || candidate.provider,
      metadata_refreshed_at: now,
      created_at: now,
      updated_at: now,
      external_ids: candidate.external_id ? [
        {
          id: `ext_${Date.now()}`,
          media_id: mediaId,
          provider: candidate.provider,
          external_id: candidate.external_id
        }
      ] : []
    };

    await dbService.saveMedia(newMedia);
    await dbService.saveHistory({
      id: `hist_${Date.now()}`,
      media_id: mediaId,
      status: 'Planned',
      source: 'Import',
      created_at: now
    });

    window.dispatchEvent(new CustomEvent('library-scanned'));
    await refreshAddedExternalIds();
    return newMedia;
  };

  const updateCurrentMedia = useCallback(async (newMedia: Media) => {
    setCurrentMedia(newMedia);
    const [history, mediaState, files, availability] = await Promise.all([
      dbService.getHistoryForMedia(newMedia.id),
      dbService.getMediaState(newMedia.id),
      dbService.getLocalFilesForMedia(newMedia.id),
      dbService.getAvailabilityForMedia(newMedia.id)
    ]);
    setHistoryList(history);
    setState(mediaState);
    setLocalFiles(files);
    setAvailabilities(availability);
    setArtwork({
      poster: newMedia.poster,
      backdrop: newMedia.backdrop,
      logo: newMedia.logo
    });
  }, []);

  const refreshLocalFiles = useCallback(async () => {
    const [files, progress, skipSegs] = await Promise.all([
      getCheckedLocalFiles(currentMedia.id),
      dbService.getAllPlaybackProgressForMedia(currentMedia.id),
      dbService.getAllSkipSegmentsForMedia(currentMedia.id)
    ]);
    setLocalFiles(files);
    setAllProgress(progress);
    setAllSkipSegments(skipSegs);
  }, [currentMedia.id]);

  useEffect(() => {
    const refresh = () => { void refreshLocalFiles().catch(console.error); };
    window.addEventListener('focus', refresh);
    window.addEventListener('library-scanned', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('library-scanned', refresh);
    };
  }, [refreshLocalFiles]);

  const refreshHistoryAndState = useCallback(async () => {
    const [history, mediaState, progress, skipSegments] = await Promise.all([
      dbService.getHistoryForMedia(currentMedia.id),
      dbService.getMediaState(currentMedia.id),
      dbService.getAllPlaybackProgressForMedia(currentMedia.id),
      dbService.getAllSkipSegmentsForMedia(currentMedia.id)
    ]);
    setHistoryList(history);
    setState(mediaState);
    setAllProgress(progress);
    setAllSkipSegments(skipSegments);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('veyview:media-progress-updated', { detail: { mediaId: currentMedia.id } }));
    }
  }, [currentMedia.id]);

  const handleManualMetadataRefresh = async () => {
    setIsRefreshingMetadata(true);
    setRefreshMessage('');

    try {
      let extId = currentMedia.external_ids?.find(ext =>
        currentMedia.type === 'VideoGame'
          ? ext.provider === 'IGDB' || ext.provider === 'RAWG'
          : ext.provider === 'TMDB'
      )?.external_id;
      let matchedProviderResult: MetadataSearchResult | undefined;

      let freshDetails: Partial<Media> = {};

      if (currentMedia.type === 'VideoGame') {
        if (!extId || (!extId.startsWith('igdb:') && !extId.startsWith('rawg:'))) {
          const searchRes = await searchMediaMetadata(currentMedia.title, 'VideoGame');
          if (searchRes.length > 0) {
            matchedProviderResult = searchRes[0];
            extId = matchedProviderResult.external_id;
          }
        }
        if (extId) {
          freshDetails = await igdbProvider.getMediaDetails(extId);
        } else {
          freshDetails = await igdbProvider.getMediaDetails(currentMedia.title);
        }
      } else {
        if (!extId || (!extId.startsWith('movie:') && !extId.startsWith('tv:'))) {
          const searchRes = await searchMediaMetadata(currentMedia.title, currentMedia.type);
          if (searchRes.length > 0) {
            matchedProviderResult = searchRes[0];
            extId = matchedProviderResult.external_id;
          }
        }
        if (extId) {
          freshDetails = await tmdbProvider.getMediaDetails(extId);
        } else {
          freshDetails = await tmdbProvider.getMediaDetails(currentMedia.title);
        }
      }

      if (!freshDetails || Object.keys(freshDetails).length === 0) {
        throw new Error('No metadata returned from provider.');
      }

      const now = new Date().toISOString();
      const externalIds = [...(currentMedia.external_ids || [])];
      if (
        matchedProviderResult
        && !externalIds.some(ext =>
          ext.provider === matchedProviderResult?.provider
          && ext.external_id === matchedProviderResult.external_id
        )
      ) {
        const alreadyLinkedMedia = await dbService.getMediaByExternalId(
          matchedProviderResult.provider,
          matchedProviderResult.external_id
        );
        if (!alreadyLinkedMedia || alreadyLinkedMedia.id === currentMedia.id) {
          externalIds.push({
            id: `ext_${matchedProviderResult.provider.toLowerCase()}_${currentMedia.id}`,
            media_id: currentMedia.id,
            provider: matchedProviderResult.provider,
            external_id: matchedProviderResult.external_id
          });
        }
      }

      const updatedMedia: Media = {
        ...currentMedia,
        ...freshDetails,
        id: currentMedia.id,
        external_ids: externalIds,
        metadata_refreshed_at: now,
        updated_at: now
      };

      await dbService.saveMedia(updatedMedia);
      setCurrentMedia(updatedMedia);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('library-scanned'));
      }

      if (updatedMedia.poster || updatedMedia.backdrop || updatedMedia.logo) {
        artworkCacheProvider.setCachedArtwork(
          currentMedia.id,
          {
            poster: updatedMedia.poster,
            backdrop: updatedMedia.backdrop,
            logo: updatedMedia.logo
          },
          'metadata_provider'
        );
        setArtwork({
          poster: updatedMedia.poster,
          backdrop: updatedMedia.backdrop,
          logo: updatedMedia.logo
        });
      }

      setRefreshMessage('Metadata & artwork successfully refreshed from provider!');
      setTimeout(() => setRefreshMessage(''), 4000);
    } catch (err: any) {
      console.error('Failed to refresh metadata:', err);
      setRefreshMessage(`Failed to refresh metadata: ${err?.message || 'Check title or API key'}`);
    } finally {
      setIsRefreshingMetadata(false);
    }
  };

  const handlePlayFile = async (file?: LocalFile) => {
    const activeLocalFile = localFiles.find(lf => lf.exists);
    const targetFile = file || activeLocalFile;
    if (!targetFile) return;

    const res = await localLauncherService.launchFile(targetFile);
    setLaunchMessage(res.message);
    setTimeout(() => setLaunchMessage(''), 4000);
  };

  const logSessionHistory = async (params: {
    status: MediaHistory['status'];
    score?: number;
    context?: string;
    thoughts?: string;
    started_at?: string;
    completed_at?: string;
  }) => {
    const now = new Date().toISOString();
    await dbService.saveHistory({
      id: `hist_manual_${Date.now()}`,
      media_id: currentMedia.id,
      started_at: params.started_at,
      completed_at: params.completed_at || now.split('T')[0],
      status: params.status,
      score: params.score,
      context: params.context?.trim() || undefined,
      thoughts: params.thoughts?.trim() || undefined,
      source: 'Manual',
      created_at: now
    });
    await refreshHistoryAndState();
  };

  const updateHistoryEntry = async (history: MediaHistory) => {
    await dbService.saveHistory({
      ...history,
      media_id: currentMedia.id,
      updated_at: new Date().toISOString()
    });
    await refreshHistoryAndState();
  };

  const deleteHistoryEntry = async (historyId: string) => {
    await dbService.deleteHistory(historyId);
    await refreshHistoryAndState();
  };

  const deleteGameSessionEntry = async (sessionId: string) => {
    await dbService.deleteGameSession(sessionId);
    const sessions = await dbService.getGameSessionsForMedia(currentMedia.id);
    setGameSessions(sessions);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('veyview:game-sessions-updated'));
    }
  };

  const addCustomFilePath = async (customPath: string, episode?: { season: number; episode: number }) => {
    const result = await localScannerService.scanPaths([customPath.trim()], currentMedia.type, undefined, {
      mediaId: currentMedia.id,
      ...episode,
    });
    await refreshLocalFiles();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('library-scanned'));
    }
    return result;
  };

  const updateLocalFilePath = async (file: LocalFile, newPath: string) => {
    if (!newPath.trim()) return;
    await localScannerService.locateFile(file, newPath.trim());
    await refreshLocalFiles();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('library-scanned'));
    }
  };

  const deleteLocalFile = async (fileId: string) => {
    await dbService.deleteLocalFile(fileId);
    await refreshLocalFiles();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('library-scanned'));
    }
  };

  const toggleEpisodeWatchStatus = async (seasonNumber: number, episodeNumber: number, isCurrentlyWatched: boolean) => {
    const padS = String(seasonNumber).padStart(2, '0');
    const padE = String(episodeNumber).padStart(2, '0');
    const contextTag = `S${padS}E${padE}`;

    if (isCurrentlyWatched) {
      await dbService.deleteHistoryForEpisode(currentMedia.id, seasonNumber, episodeNumber);
    } else {
      const now = new Date().toISOString();
      await dbService.saveHistory({
        id: `hist_ep_${Date.now()}_${seasonNumber}_${episodeNumber}`,
        media_id: currentMedia.id,
        completed_at: now.split('T')[0],
        status: 'Watched Episode',
        context: contextTag,
        source: 'Manual',
        created_at: now
      });
    }
    await refreshHistoryAndState();
  };

  const linkFileToEpisode = async (fileId: string, seasonNumber: number, episodeNumber: number) => {
    await dbService.updateLocalFileAssociation(fileId, currentMedia.id, seasonNumber, episodeNumber);
    await refreshLocalFiles();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('veyview:media-progress-updated', { detail: { mediaId: currentMedia.id } }));
    }
  };

  const getResumeTarget = useCallback(() => {
    return calculateResumeTarget(currentMedia, localFiles, allProgress, historyList, allSkipSegments);
  }, [currentMedia, localFiles, allProgress, historyList, allSkipSegments]);

  return {
    currentMedia,
    historyList,
    state,
    localFiles,
    availabilities,
    artwork,
    isRefreshingMetadata,
    refreshMessage,
    launchMessage,
    handleManualMetadataRefresh,
    handlePlayFile,
    logSessionHistory,
    updateHistoryEntry,
    deleteHistoryEntry,
    addCustomFilePath,
    updateLocalFilePath,
    deleteLocalFile,
    relatedMedia,
    isLoadingRelated,
    addedExternalIds,
    handleAddRelatedToLibrary,
    updateCurrentMedia,
    allProgress,
    allSkipSegments,
    gameSessions,
    activeGameSession,
    deleteGameSessionEntry,
    getResumeTarget,
    toggleEpisodeWatchStatus,
    linkFileToEpisode,
    refreshLocalFiles,
    refreshHistoryAndState
  };
}
