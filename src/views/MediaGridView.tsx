import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MediaCard } from '../components/MediaCard';
import { AddMediaModal } from '../components/AddMediaModal';
import { LocalFile, Media, MediaCardOrientation, MediaGridGroupField, MediaGridPreferences, MediaGridSortField, MediaHistory, MediaType, SelectMediaOptions } from '../types/media';
import { dbService } from '../services/DatabaseService';
import { localFileWarning } from '../services/LocalFileAccess';
import { localScannerService } from '../services/LocalScannerService';
import { syncEngine } from '../sync/syncEngine';
import { ArrowDownUp, Building, Search, Filter, Plus, X, RotateCcw, ChevronRight, ChevronUp, LayoutGrid, GalleryHorizontal, RectangleVertical, RectangleHorizontal } from 'lucide-react';
import { HorizontalDragScroll } from '../components/HorizontalDragScroll';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { getLastWatchedEpisodeArtwork } from '../helper/episodeProgress';
import { classifyMediaSearchMatch, matchesMediaTextFilter, MediaSearchMatch, parseMediaTextFilter, resolveCompanyLogo } from '../services/MediaTextFilter';
import { HighlightedFilterInput } from '../components/HighlightedFilterInput';
import { getLandscapeGridColumnCount, getMediaCardMaxWidth, getMediaCardWidth, getPortraitGridColumnCount } from '../helper/mediaCardSizing';
import { useIsVirtualKeyboardOpen, useMobileBackHandler } from '../helper/mobileBackStack';
import { useTvMode } from '../tv/TvModeContext';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { TvSelectModal } from '../components/TvSelectModal';
import { focusElementSafely, getActiveModalRoot } from '../tv/spatialNavigation';

const DEFAULT_GRID_PREFERENCES: MediaGridPreferences = {
  sortBy: 'created_at',
  sortDescending: true,
  groupBy: 'none',
  groupDescending: false,
  groupLayout: 'grid'
};

const SORT_OPTIONS: { value: MediaGridSortField; label: string }[] = [
  { value: 'title', label: 'Title' },
  { value: 'release_year', label: 'Release year' },
  { value: 'created_at', label: 'Date added' },
  { value: 'last_watched', label: 'Last watched' },
  { value: 'completion_date', label: 'Completion date' },
  { value: 'rating', label: 'Rating' },
  { value: 'type', label: 'Media type' },
  { value: 'genre', label: 'Genre' },
  { value: 'language', label: 'Language' },
  { value: 'status', label: 'Status' },
  { value: 'publisher', label: 'Publisher' },
  { value: 'developer', label: 'Developer' },
  { value: 'runtime', label: 'Runtime' }
];

const GROUP_OPTIONS: { value: MediaGridGroupField; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'type', label: 'Media type' },
  { value: 'release_year', label: 'Release year' },
  { value: 'genre', label: 'Genre' },
  { value: 'language', label: 'Language' },
  { value: 'status', label: 'Status' },
  { value: 'rating', label: 'Rating' },
  { value: 'last_watched', label: 'Last watched' },
  { value: 'completion_date', label: 'Completion date' },
  { value: 'publisher', label: 'Publisher' },
  { value: 'developer', label: 'Developer' }
];

const SORT_FIELDS = new Set<MediaGridSortField>(SORT_OPTIONS.map(option => option.value));
const GROUP_FIELDS = new Set<MediaGridGroupField>(GROUP_OPTIONS.map(option => option.value));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseDate(value: string | undefined): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

interface MediaGridViewProps {
  typeFilter?: MediaType;
  title: string;
  subtitle: string;
  onSelectMedia: (media: Media, clickedCardRect?: DOMRect, options?: SelectMediaOptions) => void;
  onPlayMedia?: (media: Media) => void;
  onPreviewStart?: (media: Media, rect: DOMRect) => void;
  onPreviewEnd?: () => void;
  onAddNewMedia?: () => void;
  onOpenIntegrations?: () => void;
  isCollapsed?: boolean;
  isDetailsOpen?: boolean;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
}

export const MediaGridView: React.FC<MediaGridViewProps> = React.memo(({
  typeFilter,
  title,
  subtitle,
  onSelectMedia,
  onPlayMedia,
  onPreviewStart,
  onPreviewEnd,
  onAddNewMedia,
  onOpenIntegrations,
  isCollapsed,
  isDetailsOpen,
  scrollContainerRef
}) => {
  const { isTvMode } = useTvMode();
  const { isDesktop, pagePadding } = useSidebarPadding(isCollapsed);
  const isVirtualKeyboardOpen = useIsVirtualKeyboardOpen();

  const mediaGridRef = useRef<HTMLDivElement>(null);
  const [mediaGridWidth, setMediaGridWidth] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [languageFilter, setLanguageFilter] = useState<string>('All');
  const [typeFilterValue, setTypeFilterValue] = useState<string>('All');
  const [yearFilter, setYearFilter] = useState<string>('All');
  const [ratingFilter, setRatingFilter] = useState<string>('All');
  const [publisherFilter, setPublisherFilter] = useState<string>('All');
  const [developerFilter, setDeveloperFilter] = useState<string>('All');
  const [runtimeFilter, setRuntimeFilter] = useState<string>('All');
  const [watchFilter, setWatchFilter] = useState<string>('All');
  const [completionFilter, setCompletionFilter] = useState<string>('All');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [isAdvancedFiltersOpen, setIsAdvancedFiltersOpen] = useState(false);
  const [tvPickerKind, setTvPickerKind] = useState<'sort' | 'group' | 'orientation' | null>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const [mediaList, setMediaList] = useState<Media[]>([]);
  const [stateByMediaId, setStateByMediaId] = useState<Record<string, Awaited<ReturnType<typeof dbService.getMediaState>>>>({});
  const [scoreByMediaId, setScoreByMediaId] = useState<Record<string, number | undefined>>({});
  const [historyByMediaId, setHistoryByMediaId] = useState<Record<string, MediaHistory[]>>({});
  const [localFilesByMediaId, setLocalFilesByMediaId] = useState<Record<string, LocalFile[]>>({});
  const availabilityCheck = useRef(0);
  const [remoteAvailableIds, setRemoteAvailableIds] = useState<Set<string>>(() =>
    syncEngine.getCachedPeerAvailableMediaIds()
  );
  const [companyLogos, setCompanyLogos] = useState<Record<string, string>>({});
  const [landscapeImageByMediaId, setLandscapeImageByMediaId] = useState<Record<string, string | undefined>>({});
  const [orientationByType, setOrientationByType] = useState<Partial<Record<MediaType, MediaCardOrientation>>>({});
  const [gridPreferences, setGridPreferences] = useState<MediaGridPreferences>(DEFAULT_GRID_PREFERENCES);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [orientationPreferenceError, setOrientationPreferenceError] = useState<string | null>(null);
  const [pullOffset, setPullOffset] = useState<number>(0);
  const [showBackToTop, setShowBackToTop] = useState(false);
  //const [crossedThreshold, setCrossedThreshold] = useState<boolean>(false);
  const crossedThresholdRef = useRef<boolean>(false);
  const preferencesLoadedRef = useRef(false);
  const uiPreferencesLoadedRef = useRef(false);
  const preferenceChangedBeforeLoadRef = useRef(false);
  const preferenceSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const orientationSaveQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Add this near your state definitions
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;

    const handleScroll = () => setShowBackToTop(scrollContainer.scrollTop > 320);
    handleScroll();
    scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
    return () => scrollContainer.removeEventListener('scroll', handleScroll);
  }, [scrollContainerRef]);

  const updateGridPreferences = (update: (current: MediaGridPreferences) => MediaGridPreferences) => {
    if (!preferencesLoadedRef.current) preferenceChangedBeforeLoadRef.current = true;
    setGridPreferences(update);
  };

  const refreshList = async () => {
    const check = ++availabilityCheck.current;
    try {
      const [media, allLocalFiles, loadedCompanyLogos, allHistory] = await Promise.all([
        dbService.getAllMedia(),
        dbService.getAllLocalFiles(),
        dbService.getCompanyLogos(),
        dbService.getAllHistory()
      ]);
      if (availabilityCheck.current !== check) return;
      const historyMap: Record<string, MediaHistory[]> = {};
      for (const h of allHistory) {
        if (!historyMap[h.media_id]) historyMap[h.media_id] = [];
        historyMap[h.media_id].push(h);
      }
      const byMedia = (files: LocalFile[]) => {
        const map: Record<string, LocalFile[]> = {};
        for (const file of files) {
          if (file.media_id) (map[file.media_id] ??= []).push(file);
        }
        return map;
      };
      setMediaList(media);
      setLocalFilesByMediaId(byMedia(allLocalFiles));
      const visibleMedia = new Set(media.filter(item => !typeFilter || item.type === typeFilter).map(item => item.id));
      void localScannerService.refreshAvailability(allLocalFiles.filter(file => file.media_id && visibleMedia.has(file.media_id)))
        .then(checked => {
          if (availabilityCheck.current === check) setLocalFilesByMediaId({ ...byMedia(allLocalFiles), ...byMedia(checked) });
        })
        .catch(error => console.warn('Could not verify file availability:', error));
      void syncEngine.queryAllPeersAvailableMediaIds().then(ids => {
        setRemoteAvailableIds(ids);
      }).catch(() => {});
      setCompanyLogos(loadedCompanyLogos);
      setStateByMediaId(
        Object.fromEntries(
          media.map(item => [item.id, dbService.deriveMediaState(item.id, historyMap[item.id] || [])])
        )
      );
      setScoreByMediaId(Object.fromEntries(media.map(item => [item.id, historyMap[item.id]?.[0]?.score])));
      setHistoryByMediaId(Object.fromEntries(media.map(item => [item.id, historyMap[item.id] || []])));
      setLandscapeImageByMediaId(Object.fromEntries(media.map(item => {
        const itemHist = historyMap[item.id] || [];
        return [
          item.id,
          item.type === 'TV Series'
            ? getLastWatchedEpisodeArtwork(item, itemHist).still || item.backdrop
            : item.backdrop
        ];
      })));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!isLoading) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 150);
    return () => window.clearTimeout(timer);
  }, [isLoading]);
  

  useEffect(() => {
    const handleScanned = () => { void refreshList(); };
    void refreshList();
    void dbService.getSettings().then(settings => {
      const saved = settings.media_grid_preferences;
      const savedOrientations = isRecord(settings.ui_preferences?.card_orientation_by_type)
        ? settings.ui_preferences.card_orientation_by_type
        : {};
      setOrientationByType({
        Film: savedOrientations.Film === 'landscape' ? 'landscape' : 'portrait',
        'TV Series': savedOrientations['TV Series'] === 'landscape' ? 'landscape' : 'portrait',
        VideoGame: savedOrientations.VideoGame === 'landscape' ? 'landscape' : 'portrait'
      });
      uiPreferencesLoadedRef.current = true;
      if (isRecord(saved) && !preferenceChangedBeforeLoadRef.current) {
        setGridPreferences({
          sortBy: typeof saved.sortBy === 'string' && SORT_FIELDS.has(saved.sortBy as MediaGridSortField)
            ? saved.sortBy as MediaGridSortField
            : DEFAULT_GRID_PREFERENCES.sortBy,
          sortDescending: typeof saved.sortDescending === 'boolean'
            ? saved.sortDescending
            : DEFAULT_GRID_PREFERENCES.sortDescending,
          groupBy: typeof saved.groupBy === 'string' && GROUP_FIELDS.has(saved.groupBy as MediaGridGroupField)
            ? saved.groupBy as MediaGridGroupField
            : DEFAULT_GRID_PREFERENCES.groupBy,
          groupDescending: typeof saved.groupDescending === 'boolean'
            ? saved.groupDescending
            : DEFAULT_GRID_PREFERENCES.groupDescending,
          groupLayout: saved.groupLayout === 'scroll' ? 'scroll' : 'grid',
        });
      }
      preferencesLoadedRef.current = true;
    }).catch(error => {
      preferencesLoadedRef.current = true;
      setPreferenceError('Could not load view preferences.');
      console.error('Failed to load media view preferences:', error);
    });
    window.addEventListener('library-scanned', handleScanned);
    window.addEventListener('veyview:media-progress-updated', handleScanned);
    window.addEventListener('focus', handleScanned);
    return () => {
      ++availabilityCheck.current;
      window.removeEventListener('library-scanned', handleScanned);
      window.removeEventListener('veyview:media-progress-updated', handleScanned);
      window.removeEventListener('focus', handleScanned);
    };
  }, []);

  useEffect(() => {
    if (!uiPreferencesLoadedRef.current) return;
    const timeout = window.setTimeout(() => {
      const saveUiPreferences = async () => {
        const settings = await dbService.getSettings();
        await dbService.saveSetting('ui_preferences', {
          ...settings.ui_preferences,
          card_orientation_by_type: {
            ...settings.ui_preferences?.card_orientation_by_type,
            ...orientationByType
          }
        });
      };
      orientationSaveQueueRef.current = orientationSaveQueueRef.current
        .catch(() => undefined)
        .then(saveUiPreferences)
        .then(() => setOrientationPreferenceError(null))
        .catch(error => {
          setOrientationPreferenceError('Could not save card orientation preferences.');
          console.error('Failed to save card orientation preferences:', error);
        });
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [orientationByType]);

  useEffect(() => {
    if (!preferencesLoadedRef.current) return;
    preferenceSaveQueueRef.current = preferenceSaveQueueRef.current
      .catch(() => undefined)
      .then(() => dbService.saveSetting('media_grid_preferences', gridPreferences))
      .then(() => setPreferenceError(null))
      .catch(error => {
        setPreferenceError('Could not save sorting and grouping preferences.');
        console.error('Failed to save media grid preferences:', error);
      });
  }, [gridPreferences]);

  useMobileBackHandler(isAdvancedFiltersOpen && !isTvMode, () => {
    setIsAdvancedFiltersOpen(false);
    return true;
  });

  useEffect(() => {
    if (!isAdvancedFiltersOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!filterPanelRef.current?.contains(event.target as Node)) {
        setIsAdvancedFiltersOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsAdvancedFiltersOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAdvancedFiltersOpen]);

  // Catch over-swipe/pull down at the top of the grid container to focus search
useEffect(() => {
  const scrollContainer = scrollContainerRef.current;
  if (!scrollContainer || isTvMode || isDetailsOpen || isAddModalOpen || isAdvancedFiltersOpen) return;
  let touchStartX = 0;
  let touchStartY = 0;
  let maxPullReached = 0;
  let verticalLocked = false;
  let aborted = false;
  const SWIPE_TRIGGER_THRESHOLD = 120;
  const RESISTANCE_FACTOR = 0.4;

  const handleTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    if (scrollContainer.scrollTop <= 0) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      maxPullReached = 0;
      verticalLocked = false;
      aborted = false;
    } else {
      touchStartY = 0;
      aborted = true;
    }
  };

  const handleTouchMove = (e: TouchEvent) => {
    if (aborted || touchStartY === 0 || e.touches.length !== 1) return;
    if (scrollContainer.dataset.swipeAxis === 'x') {
      aborted = true;
      setPullOffset(0);
      crossedThresholdRef.current = false;
      return;
    }

    const currentY = e.touches[0].clientY;
    const currentX = e.touches[0].clientX;
    const rawPullDistance = currentY - touchStartY;
    const deltaX = Math.abs(currentX - touchStartX);

    if (!verticalLocked) {
      if (deltaX > 12 && deltaX >= rawPullDistance) {
        aborted = true;
        return;
      }
      if (rawPullDistance > 12 && rawPullDistance > deltaX * 1.5) {
        verticalLocked = true;
      } else {
        return;
      }
    }

    if (rawPullDistance > 0) {
      let elasticOffset = rawPullDistance * RESISTANCE_FACTOR;
      setPullOffset(elasticOffset);
      if (elasticOffset > maxPullReached) {
        maxPullReached = elasticOffset;
      } else {
        elasticOffset = Math.max(0, maxPullReached - (maxPullReached - elasticOffset));
      }
      crossedThresholdRef.current = elasticOffset > SWIPE_TRIGGER_THRESHOLD;
    } else {
      searchInputRef.current?.blur();
      setPullOffset(0);
      crossedThresholdRef.current = false;
    }
  };

  const handleTouchEnd = () => {
    if (verticalLocked && crossedThresholdRef.current) {
      searchInputRef.current?.focus();
    }
    setPullOffset(0);
    crossedThresholdRef.current = false;
    touchStartY = 0;
    maxPullReached = 0;
    verticalLocked = false;
    aborted = false;
  };

  scrollContainer.addEventListener('touchstart', handleTouchStart, { passive: true });
  scrollContainer.addEventListener('touchmove', handleTouchMove, { passive: true });
  scrollContainer.addEventListener('touchend', handleTouchEnd, { passive: true });
  scrollContainer.addEventListener('touchcancel', handleTouchEnd, { passive: true });

  return () => {
    scrollContainer.removeEventListener('touchstart', handleTouchStart);
    scrollContainer.removeEventListener('touchmove', handleTouchMove);
    scrollContainer.removeEventListener('touchend', handleTouchEnd);
    scrollContainer.removeEventListener('touchcancel', handleTouchEnd);
  };
}, [scrollContainerRef, isTvMode, isDetailsOpen, isAddModalOpen, isAdvancedFiltersOpen]);



  // Filter by media type if specified
  const typeFilteredItems = useMemo(
    () => (typeFilter ? mediaList.filter(m => m.type === typeFilter) : mediaList),
    [mediaList, typeFilter]
  );
  const parsedTextFilter = useMemo(() => parseMediaTextFilter(searchQuery), [searchQuery]);

  const {
    availableGenres,
    availableLanguages,
    availableYears,
    availableRatings,
    availablePublishers,
    availableDevelopers,
    availableRuntimes,
  } = useMemo(() => {
    const sortedUniqueValues = (values: string[]) =>
      Array.from(new Set(values.filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
      );

    const genresSet = new Set<string>();
    const languageSet = new Set<string>();
    typeFilteredItems.forEach(m => {
      m.genres?.forEach(g => genresSet.add(g));
      if (m.language) languageSet.add(m.language);
    });

    return {
      availableGenres: ['All', ...Array.from(genresSet)],
      availableLanguages: ['All', ...Array.from(languageSet)],
      availableYears: sortedUniqueValues(typeFilteredItems.flatMap(media =>
        media.release_year === undefined ? [] : [String(media.release_year)]
      )),
      availableRatings: sortedUniqueValues(typeFilteredItems.flatMap(media => {
        const score = scoreByMediaId[media.id];
        return score === undefined ? [] : [String(score)];
      })),
      availablePublishers: sortedUniqueValues(typeFilteredItems.flatMap(media =>
        media.publisher ? [media.publisher] : []
      )),
      availableDevelopers: sortedUniqueValues(typeFilteredItems.flatMap(media =>
        media.developer ? [media.developer] : []
      )),
      availableRuntimes: sortedUniqueValues(typeFilteredItems.flatMap(media =>
        media.runtime === undefined ? [] : [String(media.runtime)]
      )),
    };
  }, [typeFilteredItems, scoreByMediaId]);

  // Active filter count
  const activeFilterCount = parsedTextFilter.filters.length +
    (selectedGenre !== 'All' ? 1 : 0) +
    (statusFilter !== 'All' ? 1 : 0) +
    (languageFilter !== 'All' ? 1 : 0) +
    (typeFilterValue !== 'All' ? 1 : 0) +
    (yearFilter !== 'All' ? 1 : 0) +
    (ratingFilter !== 'All' ? 1 : 0) +
    (publisherFilter !== 'All' ? 1 : 0) +
    (developerFilter !== 'All' ? 1 : 0) +
    (runtimeFilter !== 'All' ? 1 : 0) +
    (watchFilter !== 'All' ? 1 : 0) +
    (completionFilter !== 'All' ? 1 : 0);

  useEffect(() => {
    const hasRemoteFilter = parsedTextFilter.filters.some(
      f => f.kind === 'local' && f.value === 'remote'
    );
    if (!hasRemoteFilter) return;
    let isMounted = true;
    void syncEngine.queryAllPeersAvailableMediaIds().then(ids => {
      if (isMounted) setRemoteAvailableIds(ids);
    }).catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [parsedTextFilter.filters]);

  const compareValues = (a: string | number | null, b: string | number | null): number => {
    if (a === null || a === '') return b === null || b === '' ? 0 : 1;
    if (b === null || b === '') return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
  };

  const { sortedItems, searchMatchById } = useMemo(() => {
    let items = typeFilteredItems;

    // Apply recognized text operators before the remaining free-text query.
    if (parsedTextFilter.filters.length) {
      items = items.filter(media =>
        matchesMediaTextFilter(
          {
            ...media,
            status: stateByMediaId[media.id]?.current_status,
            rating: scoreByMediaId[media.id],
            score: scoreByMediaId[media.id],
            last_watched: stateByMediaId[media.id]?.last_watched_played,
            last_watched_played: stateByMediaId[media.id]?.last_watched_played,
            local_files: localFilesByMediaId[media.id] || [],
            remote_available: remoteAvailableIds.has(media.id)
          },
          parsedTextFilter.filters
        )
      );
    }

    const matchById = new Map<string, MediaSearchMatch>();
    if (parsedTextFilter.query) {
      const matchedItems: Media[] = [];
      for (const m of items) {
        const match = classifyMediaSearchMatch(m, parsedTextFilter.query);
        if (match) {
          matchById.set(m.id, match);
          matchedItems.push(m);
        }
      }
      items = matchedItems;
    }

    // Apply genre filter
    if (selectedGenre !== 'All') {
      items = items.filter(m => m.genres?.includes(selectedGenre));
    }

    // Apply status filter
    if (statusFilter !== 'All') {
      items = items.filter(m => stateByMediaId[m.id]?.current_status === statusFilter);
    }

    // Apply language filter
    if (languageFilter !== 'All') {
      items = items.filter(m => m.language?.includes(languageFilter));
    }

    if (typeFilterValue !== 'All') {
      items = items.filter(media => media.type === typeFilterValue);
    }
    if (yearFilter !== 'All') {
      items = items.filter(media => String(media.release_year ?? '') === yearFilter);
    }
    if (ratingFilter !== 'All') {
      items = items.filter(media => {
        const score = scoreByMediaId[media.id];
        return ratingFilter === 'unrated' ? score === undefined : String(score) === ratingFilter;
      });
    }
    if (publisherFilter !== 'All') {
      items = items.filter(media => media.publisher === publisherFilter);
    }
    if (developerFilter !== 'All') {
      items = items.filter(media => media.developer === developerFilter);
    }
    if (runtimeFilter !== 'All') {
      items = items.filter(media => String(media.runtime ?? '') === runtimeFilter);
    }
    if (watchFilter !== 'All') {
      items = items.filter(media => {
        const hasBeenWatched = parseDate(stateByMediaId[media.id]?.last_watched_played) !== null;
        return watchFilter === 'watched' ? hasBeenWatched : !hasBeenWatched;
      });
    }
    if (completionFilter !== 'All') {
      items = items.filter(media => {
        const hasCompleted = parseDate(stateByMediaId[media.id]?.most_recent_completion) !== null;
        return completionFilter === 'completed' ? hasCompleted : !hasCompleted;
      });
    }

    const getSortValue = (media: Media): string | number | null => {
      const state = stateByMediaId[media.id];
      switch (gridPreferences.sortBy) {
        case 'title': return media.title || null;
        case 'release_year': return media.release_year ?? null;
        case 'created_at': return parseDate(media.created_at);
        case 'last_watched': return parseDate(state?.last_watched_played);
        case 'completion_date': return parseDate(state?.most_recent_completion);
        case 'rating': return scoreByMediaId[media.id] ?? null;
        case 'type': return media.type || null;
        case 'genre': return media.genres?.[0] || null;
        case 'language': return media.language || null;
        case 'status': return state?.current_status || null;
        case 'publisher': return media.publisher || null;
        case 'developer': return media.developer || null;
        case 'runtime': return media.runtime ?? null;
      }
    };

    const compareMedia = (a: Media, b: Media): number => {
      const aValue = getSortValue(a);
      const bValue = getSortValue(b);
      const comparison = compareValues(aValue, bValue);
      if (aValue === null || aValue === '' || bValue === null || bValue === '') {
        return comparison;
      }
      return (gridPreferences.sortDescending ? -1 : 1) * comparison
        || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    };

    const sorted = [...items].sort((a, b) => {
      if (parsedTextFilter.query) {
        const scoreA = matchById.get(a.id)?.score ?? Infinity;
        const scoreB = matchById.get(b.id)?.score ?? Infinity;
        if (scoreA !== scoreB) return scoreA - scoreB;
      }
      return compareMedia(a, b);
    });

    return { sortedItems: sorted, searchMatchById: matchById };
  }, [
    typeFilteredItems,
    parsedTextFilter,
    selectedGenre,
    statusFilter,
    languageFilter,
    typeFilterValue,
    yearFilter,
    ratingFilter,
    publisherFilter,
    developerFilter,
    runtimeFilter,
    watchFilter,
    completionFilter,
    stateByMediaId,
    scoreByMediaId,
    localFilesByMediaId,
    remoteAvailableIds,
    gridPreferences.sortBy,
    gridPreferences.sortDescending,
  ]);
  useEffect(() => {
    const grid = mediaGridRef.current;
    if (!grid) return;

    const updateWidth = () => setMediaGridWidth(grid.getBoundingClientRect().width);
    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [sortedItems.length]);

  const getPublisherLogo = (publisherName?: string, groupItems?: Media[]): string | undefined => {
    if (!publisherName || publisherName === 'Unknown') return undefined;
    const itemLogo = groupItems?.find(item => item.publisher === publisherName && item.publisher_logo)?.publisher_logo;
    return resolveCompanyLogo(publisherName, companyLogos, itemLogo);
  };

  type MediaGridGroup = {
    key: string;
    label: string;
    logoUrl?: string;
    isPublisherHeader?: boolean;
    items: Media[];
  };

  const buildPublisherGroups = (sourceItems: Media[], keyPrefix: string): MediaGridGroup[] => {
    const byPublisher = new Map<string, Media[]>();
    for (const media of sourceItems) {
      const publisherName = media.publisher || 'Unknown';
      const list = byPublisher.get(publisherName) || [];
      list.push(media);
      byPublisher.set(publisherName, list);
    }
    return Array.from(byPublisher.entries()).map(([publisherName, pubItems]) => ({
      key: `${keyPrefix}:${publisherName}`,
      label: publisherName,
      logoUrl: getPublisherLogo(publisherName, pubItems),
      isPublisherHeader: publisherName !== 'Unknown',
      items: pubItems
    }));
  };

  const groupedItems = useMemo((): MediaGridGroup[] => {
    const hasPublisherFilter = publisherFilter !== 'All' || parsedTextFilter.filters.some(f => f.kind === 'publisher');

    if (gridPreferences.groupBy === 'none') {
      if (parsedTextFilter.query) {
        if (hasPublisherFilter) {
          return buildPublisherGroups(sortedItems, 'filter-publisher');
        }
        const titleMatches: Media[] = [];
        const publisherMatches: Media[] = [];
        const keywordMatches: Media[] = [];
        for (const media of sortedItems) {
          const match = searchMatchById.get(media.id);
          if (match?.kind === 'publisher') {
            publisherMatches.push(media);
          } else if (match?.kind === 'keyword') {
            keywordMatches.push(media);
          } else {
            titleMatches.push(media);
          }
        }
        if (publisherMatches.length > 0 || keywordMatches.length > 0) {
          const sections: MediaGridGroup[] = [];
          if (titleMatches.length > 0) {
            sections.push({ key: 'search-title', label: 'Title Matches', items: titleMatches });
          }
          if (publisherMatches.length > 0) {
            sections.push(...buildPublisherGroups(publisherMatches, 'search-publisher'));
          }
          if (keywordMatches.length > 0) {
            sections.push({ key: 'search-keyword', label: 'Keyword Matches', items: keywordMatches });
          }
          return sections;
        }
      } else if (hasPublisherFilter && sortedItems.length > 0) {
        return buildPublisherGroups(sortedItems, 'filter-publisher');
      }
      return [{ key: 'all', label: '', items: sortedItems }];
    }

    const groups = new Map<string, { label: string; value: string | number | null; items: Media[] }>();
    const addToGroup = (media: Media, key: string, label: string, value: string | number | null) => {
      const group = groups.get(key) || { label, value, items: [] };
      group.items.push(media);
      groups.set(key, group);
    };

    sortedItems.forEach(media => {
      const state = stateByMediaId[media.id];
      switch (gridPreferences.groupBy) {
        case 'type':
          addToGroup(media, `type:${media.type}`, media.type, media.type);
          break;
        case 'release_year':
          addToGroup(media, `year:${media.release_year ?? 'unknown'}`, media.release_year ? String(media.release_year) : 'Unknown', media.release_year ?? null);
          break;
        case 'genre': {
          const genres = [...new Set(media.genres?.map(genre => genre.trim()).filter(Boolean) || [])];
          if (genres.length) genres.forEach(genre => addToGroup(media, `genre:${genre}`, genre, genre));
          else addToGroup(media, 'genre:unknown', 'Unknown', null);
          break;
        }
        case 'language':
          addToGroup(media, `language:${media.language || 'unknown'}`, media.language || 'Unknown', media.language || null);
          break;
        case 'status':
          addToGroup(media, `status:${state?.current_status || 'unknown'}`, state?.current_status || 'Unknown', state?.current_status || null);
          break;
        case 'rating': {
          const score = scoreByMediaId[media.id];
          addToGroup(media, `rating:${score ?? 'unknown'}`, score === undefined ? 'Unrated' : `${score} / 5`, score ?? null);
          break;
        }
        case 'last_watched': {
          const watchedAt = state?.last_watched_played;
          const timestamp = parseDate(watchedAt);
          if (timestamp === null) {
            addToGroup(media, 'last-watched:unknown', 'Never watched', null);
          } else {
            const date = new Date(timestamp);
            const monthValue = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
            const monthLabel = new Intl.DateTimeFormat(undefined, {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC'
            }).format(date);
            addToGroup(media, `last-watched:${date.getUTCFullYear()}-${date.getUTCMonth()}`, monthLabel, monthValue);
          }
          break;
        }
        case 'completion_date': {
          const timestamp = parseDate(state?.most_recent_completion);
          if (timestamp === null) {
            addToGroup(media, 'completion-date:unknown', 'Not completed', null);
          } else {
            const date = new Date(timestamp);
            const monthValue = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
            const monthLabel = new Intl.DateTimeFormat(undefined, {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC'
            }).format(date);
            addToGroup(media, `completion-date:${date.getUTCFullYear()}-${date.getUTCMonth()}`, monthLabel, monthValue);
          }
          break;
        }
        case 'publisher':
          addToGroup(media, `publisher:${media.publisher || 'unknown'}`, media.publisher || 'Unknown', media.publisher || null);
          break;
        case 'developer':
          addToGroup(media, `developer:${media.developer || 'unknown'}`, media.developer || 'Unknown', media.developer || null);
          break;
      }
    });

    const entries = Array.from(groups.entries());
    if (!parsedTextFilter.query) {
      entries.sort(([, a], [, b]) => {
        const comparison = compareValues(a.value, b.value);
        return (gridPreferences.groupDescending ? -1 : 1) * comparison;
      });
    }
    return entries.map(([key, group]): MediaGridGroup => ({
      key,
      label: group.label,
      logoUrl: gridPreferences.groupBy === 'publisher' ? getPublisherLogo(group.label, group.items) : undefined,
      isPublisherHeader: gridPreferences.groupBy === 'publisher' && Boolean(group.value),
      items: group.items
    }));
  }, [
    sortedItems,
    searchMatchById,
    parsedTextFilter.query,
    parsedTextFilter.filters,
    publisherFilter,
    gridPreferences.groupBy,
    gridPreferences.groupDescending,
    stateByMediaId,
    scoreByMediaId,
    companyLogos,
  ]);

  const historyByMediaIdRef = useRef(historyByMediaId);
  historyByMediaIdRef.current = historyByMediaId;
  const landscapeImageByMediaIdRef = useRef(landscapeImageByMediaId);
  landscapeImageByMediaIdRef.current = landscapeImageByMediaId;

  const handleCardSelect = useCallback((clickedMedia: Media, rect?: DOMRect, opts?: SelectMediaOptions) => {
    const history = historyByMediaIdRef.current[clickedMedia.id];
    const lastStill = history ? getLastWatchedEpisodeArtwork(clickedMedia, history).still : undefined;
    onSelectMedia(clickedMedia, rect, {
      ...opts,
      initialBackdrop: lastStill || landscapeImageByMediaIdRef.current[clickedMedia.id] || opts?.initialBackdrop,
      initialHistory: history
    });
  }, [onSelectMedia]);

  const cardOrientation = typeFilter ? orientationByType[typeFilter] || 'portrait' : 'portrait';
  const useLandscapeCards = cardOrientation === 'landscape';
  const cardWidth = getMediaCardWidth(cardOrientation, isTvMode);
  const cardMaxWidth = getMediaCardMaxWidth(cardOrientation, isTvMode);
  const rowGap = typeof window !== 'undefined' && window.innerWidth >= 768
    ? 20
    : typeof window !== 'undefined' && window.innerWidth >= 640
      ? 16
      : 8;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
  const portraitGridColumnCount = getPortraitGridColumnCount(
    mediaGridWidth,
    rowGap,
    viewportWidth,
    isTvMode
  );
  const landscapeGridColumnCount = getLandscapeGridColumnCount(
    mediaGridWidth,
    rowGap,
    viewportWidth,
    isTvMode
  );
  const isGroupedScroll = gridPreferences.groupBy !== 'none' && gridPreferences.groupLayout === 'scroll';
  const renderGroupItems = (group: (typeof groupedItems)[number]) => {
    const isUngrouped = !group.label;
    if (!isUngrouped && isGroupedScroll) {
      return (
        <HorizontalDragScroll className="mt-2 flex items-start gap-2.5 sm:gap-4 md:gap-5 overflow-x-auto overflow-y-hidden scrollbar-none pt-1 pb-3 px-1">
          {group.items.map(media => (
            <div
              key={`${group.key}:${media.id}`}
              className="shrink-0"
              style={{ width: cardWidth, maxWidth: cardMaxWidth }}
            >
              <MediaCard
                media={media}
                state={stateByMediaId[media.id]}
                score={scoreByMediaId[media.id]}
                landscape={useLandscapeCards}
                landscapeImage={landscapeImageByMediaId[media.id]}
                onPlayMedia={onPlayMedia}
                onClick={handleCardSelect}
                onPreviewStart={onPreviewStart}
                onPreviewEnd={onPreviewEnd}
              />
            </div>
          ))}
        </HorizontalDragScroll>
      );
    }
    const columnCount = useLandscapeCards ? landscapeGridColumnCount : portraitGridColumnCount;
    const hasMultipleRows = group.items.length > columnCount;
    const shouldCenterGrid = isUngrouped && hasMultipleRows;
    const useCenteredPortraitFlex = !useLandscapeCards && shouldCenterGrid;
    const portraitFlexWidth = `calc((100% - ${(portraitGridColumnCount - 1) * rowGap}px) / ${portraitGridColumnCount})`;
    const cards = group.items.map(media => (
      <div
        key={`${group.key}:${media.id}`}
        className="min-w-0"
        style={{
          flex: useLandscapeCards ? `1 1 ${cardWidth}` : useCenteredPortraitFlex ? `0 0 ${portraitFlexWidth}` : undefined,
          maxWidth: useLandscapeCards
            ? `min(${cardMaxWidth}, calc(50% - 0.625rem))`
            : undefined
        }}
      >
        <MediaCard
          media={media}
          state={stateByMediaId[media.id]}
          score={scoreByMediaId[media.id]}
          landscape={useLandscapeCards}
          landscapeImage={landscapeImageByMediaId[media.id]}
          fileWarning={localFileWarning(localFilesByMediaId[media.id])}
          onPlayMedia={onPlayMedia}
          onClick={handleCardSelect}
          onPreviewStart={onPreviewStart}
          onPreviewEnd={onPreviewEnd}
        />
      </div>
    ));
    return (
      <div
        className={`mt-2 gap-2 sm:gap-4 md:gap-5 ${
          useLandscapeCards
            ? `flex flex-wrap ${shouldCenterGrid ? 'justify-center' : 'justify-start'}`
            : useCenteredPortraitFlex
              ? 'flex flex-wrap justify-center'
              : 'grid'
        }`}
        style={useLandscapeCards || useCenteredPortraitFlex
          ? undefined
          : { gridTemplateColumns: `repeat(${portraitGridColumnCount}, minmax(0, 1fr))` }}
      >
        {cards}
      </div>
    );
  };

  const handleAddButtonClick = () => {
    if (onAddNewMedia) {
      onAddNewMedia();
    } else if (typeFilter) {
      setIsAddModalOpen(true);
    }
  };

  const resetFilters = () => {
    setSelectedGenre('All');
    setStatusFilter('All');
    setLanguageFilter('All');
    setTypeFilterValue('All');
    setYearFilter('All');
    setRatingFilter('All');
    setPublisherFilter('All');
    setDeveloperFilter('All');
    setRuntimeFilter('All');
    setWatchFilter('All');
    setCompletionFilter('All');
    setSearchQuery('');
  };

  useTvBackHandler(isTvMode && isAdvancedFiltersOpen, () => {
    setIsAdvancedFiltersOpen(false);
    return true;
  });

  const lastAutoFocusedFilterRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isTvMode || isDetailsOpen || sortedItems.length === 0) return;
    const filterKey = typeFilter || 'all';
    if (lastAutoFocusedFilterRef.current === filterKey) return;
    if (getActiveModalRoot()) return;
    const activeEl = document.activeElement;
    if (!activeEl || activeEl === document.body) {
      lastAutoFocusedFilterRef.current = filterKey;
      requestAnimationFrame(() => {
        const firstCard = mediaGridRef.current?.querySelector<HTMLElement>('[data-card-media-id]');
        focusElementSafely(firstCard, 'auto');
      });
    }
  }, [isTvMode, isDetailsOpen, sortedItems.length, typeFilter]);

  return (
    <div
      data-focus-zone="grid"
      className="p-4 sm:p-6 md:p-8 pb-28 sidebar:pb-8 space-y-4 mx-auto max-w-none overflow-x-clip transition-all duration-300"
      style={{
        paddingLeft: pagePadding,
        paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : undefined,
        paddingTop: isTvMode ? 'var(--tv-safe-y, 24px)' : (isDesktop ? '' : 'calc(env(safe-area-inset-top, 0px) + 12px)'),
        paddingBottom: isTvMode ? 'calc(2rem + var(--tv-safe-y, 24px))' : undefined
      }}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1f222e] pb-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">{title}</h1>
          <p className="text-xs sm:text-sm text-gray-400 font-medium mt-1">{subtitle}</p>
        </div>

        {(onAddNewMedia || typeFilter) && (isDesktop || isTvMode) && (
          <button
            onClick={() => {
              handleAddButtonClick();
              if (!isTvMode && typeof navigator.vibrate === 'function') navigator.vibrate(15);
            }}
            className="flex items-center justify-center gap-2 rounded-lg border border-[#E27D12]/40 bg-[#E27D12] px-3.5 py-2 text-sm font-semibold text-white shadow-sm shadow-black/20 transition-colors hover:bg-[#f08a1b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E27D12] cursor-pointer touch-target w-full sm:w-auto"
          >
            <Plus className="h-4 w-4" />
            <span>Add Entry</span>
          </button>
        )}
      </div>

      {(onAddNewMedia || typeFilter) && !isDesktop && !isTvMode && !isVirtualKeyboardOpen && !isAdvancedFiltersOpen && (
        <button
          type="button"
          onClick={() => {
            handleAddButtonClick();
            if (typeof navigator.vibrate === 'function') navigator.vibrate(15);
          }}
          aria-label="Add Entry"
          title="Add Entry"
          className="fixed bottom-[calc(5.75rem+var(--sab,0px))] right-[calc(1rem+var(--sar,0px))] z-30 flex h-12 w-12 items-center justify-center rounded-full border border-[#E27D12]/40 bg-[#E27D12] text-white shadow-lg shadow-black/40 transition-colors hover:bg-[#f08a1b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E27D12] cursor-pointer touch-target"
        >
          <Plus className="h-5 w-5" />
        </button>
      )}

      <div className="relative -mx-1 px-1 py-2">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1 rounded-lg border border-[#343744] bg-[#191a20] focus-within:border-[#E27D12] focus-within:ring-1 focus-within:ring-[#E27D12]/40">
            <Search className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400 z-30" />
            <HighlightedFilterInput
              ref={searchInputRef}
              placeholder="Search titles, type / for filters (year:2024, genre:Action, type:game)..."
              value={searchQuery}
              onChange={setSearchQuery}
              wrapperClassName="w-full"
              inputClassName="relative h-11 w-full rounded-lg bg-transparent pl-11 pr-11 text-sm caret-white placeholder:text-gray-500 focus:outline-none"
              highlightClassName="pl-11 pr-11 text-sm h-11"
              highlightStyle={{ fontSize: '0.875rem', lineHeight: '1.25rem' }}
              ariaLabel="Search media library"
              scope="library"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 z-30 -translate-y-1/2 rounded-md p-1.5 text-gray-400 transition-colors hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div ref={filterPanelRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setIsAdvancedFiltersOpen(open => !open)}
              aria-expanded={isAdvancedFiltersOpen}
              aria-haspopup="dialog"
              className={`relative flex h-11 w-11 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E27D12] sm:h-9 sm:w-auto sm:gap-2 sm:px-3 ${
                isAdvancedFiltersOpen || activeFilterCount > 0
                  ? 'border-[#E27D12]/50 bg-[#E27D12]/10 text-white'
                  : 'border-[#30323a] bg-[#191a20] text-gray-300 hover:border-[#555862] hover:text-white'
              }`}
              aria-label={`Open filters${activeFilterCount > 0 ? `, ${activeFilterCount} active` : ''}`}
            >
              <Filter className="h-4 w-4 text-[#E27D12]" />
              <span className="hidden text-xs font-medium sm:inline">Filters</span>
              {activeFilterCount > 0 && (
                <span className="absolute -right-1 -top-1 hidden h-4 min-w-4 items-center justify-center rounded-full bg-[#E27D12] px-1 text-[10px] font-bold leading-none text-white sm:static sm:flex">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {isAdvancedFiltersOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close filters"
                  onClick={() => setIsAdvancedFiltersOpen(false)}
                  className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm sm:hidden"
                />
                <div
                  role="dialog"
                  aria-modal="true"
                  data-focus-zone={isTvMode ? 'modal' : undefined}
                  aria-label="Filters"
                  className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-white/10 bg-[#161822]/95 p-5 pb-[calc(6rem+var(--sab,0px))] shadow-2xl shadow-black/50 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:bottom-auto sm:mt-2 sm:max-h-[min(70vh,34rem)] sm:w-[min(38rem,calc(100vw-2rem))] sm:rounded-lg sm:border sm:border-[#343744] sm:bg-[#191a20] sm:p-4"
                  style={{
                    backdropFilter: 'blur(40px) saturate(180%)',
                    WebkitBackdropFilter: 'blur(40px) saturate(180%)'
                  }}
                >
                <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Filters</h2>
                    <p className="mt-0.5 text-xs text-gray-500">Refine your library view.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsAdvancedFiltersOpen(false)}
                    aria-label="Close filters"
                    className="rounded-md p-1.5 text-gray-400 hover:bg-white/5 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Genre</span>
                    <select
                      aria-label="Filter by genre"
                      value={selectedGenre}
                      onChange={event => setSelectedGenre(event.target.value)}
                      className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none"
                    >
                      {availableGenres.map(genre => <option key={genre} value={genre}>{genre === 'All' ? 'All genres' : genre}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Status</span>
                    <select
                      aria-label="Filter by status"
                      value={statusFilter}
                      onChange={event => setStatusFilter(event.target.value)}
                      className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none"
                    >
                      <option value="All">All statuses</option>
                      <option value="Finished">Finished</option>
                      <option value="Watched Episode">Watched Episode</option>
                      <option value="Currently">Currently active</option>
                      <option value="Abandoned">Abandoned</option>
                      <option value="Paused">Paused</option>
                      <option value="Planned">Planned</option>
                    </select>
                  </label>
                  {availableLanguages.length > 1 && (
                    <label className="space-y-1 text-xs text-gray-400">
                      <span className="block">Language</span>
                      <select
                        aria-label="Filter by language"
                        value={languageFilter}
                        onChange={event => setLanguageFilter(event.target.value)}
                        className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none"
                      >
                        {availableLanguages.map(language => <option key={language} value={language}>{language === 'All' ? 'All languages' : language}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {!typeFilter && (
                    <label className="space-y-1 text-xs text-gray-400">
                      <span className="block">Media type</span>
                      <select value={typeFilterValue} onChange={event => setTypeFilterValue(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                        <option value="All">All media types</option>
                        <option value="Film">Film</option>
                        <option value="TV Series">TV series</option>
                        <option value="VideoGame">Video game</option>
                      </select>
                    </label>
                  )}
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Release year</span>
                    <select value={yearFilter} onChange={event => setYearFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any year</option>
                      {availableYears.map(year => <option key={year} value={year}>{year}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Rating</span>
                    <select value={ratingFilter} onChange={event => setRatingFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any rating</option>
                      {availableRatings.map(rating => <option key={rating} value={rating}>{rating} / 5</option>)}
                      <option value="unrated">Unrated</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Publisher</span>
                    <select value={publisherFilter} onChange={event => setPublisherFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any publisher</option>
                      {availablePublishers.map(publisher => <option key={publisher} value={publisher}>{publisher}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Developer</span>
                    <select value={developerFilter} onChange={event => setDeveloperFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any developer</option>
                      {availableDevelopers.map(developer => <option key={developer} value={developer}>{developer}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Runtime</span>
                    <select value={runtimeFilter} onChange={event => setRuntimeFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any runtime</option>
                      {availableRuntimes.map(runtime => <option key={runtime} value={runtime}>{runtime} min</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Watch history</span>
                    <select value={watchFilter} onChange={event => setWatchFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any watch history</option>
                      <option value="watched">Previously watched</option>
                      <option value="unwatched">Never watched</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-gray-400">
                    <span className="block">Completion</span>
                    <select value={completionFilter} onChange={event => setCompletionFilter(event.target.value)} className="w-full rounded-md border border-[#30323a] bg-[#111217] px-2.5 py-2 text-sm text-gray-200 focus:border-[#E27D12] focus:outline-none">
                      <option value="All">Any completion state</option>
                      <option value="completed">Completed</option>
                      <option value="incomplete">Not completed</option>
                    </select>
                  </label>
                </div>
                <div className="mt-4 flex justify-end border-t border-white/5 pt-3">
                  <button type="button" onClick={resetFilters} className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-gray-400 transition-colors hover:bg-white/5 hover:text-white">
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset all filters
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAdvancedFiltersOpen(false)}
                  className="mt-3 w-full rounded-md bg-[#E27D12] px-3 py-2.5 text-sm font-semibold text-white hover:bg-[#f08a1b] sm:hidden"
                >
                  Done
                </button>
                </div>
              </>
            )}
          </div>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              title="Reset all filters"
              aria-label="Reset all filters"
              className="rounded-md p-2 text-gray-500 transition-colors hover:bg-white/5 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Compact Mobile Organize Bar (Sort, Group, Orientation) */}
        {!isTvMode && (
          <div
            data-no-tab-swipe="true"
            className="mt-2 flex items-center gap-2 overflow-x-auto scrollbar-hide pb-0.5 sm:hidden"
          >
            <select
              aria-label="Sort by"
              value={gridPreferences.sortBy}
              onChange={event => updateGridPreferences(current => ({ ...current, sortBy: event.target.value as MediaGridSortField }))}
              className="shrink-0 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 !text-xs font-medium text-gray-200 focus:border-[#E27D12] focus:outline-none"
            >
              {SORT_OPTIONS.map(option => <option key={option.value} value={option.value}>Sort: {option.label}</option>)}
            </select>
            <button
              type="button"
              onClick={() => updateGridPreferences(current => ({ ...current, sortDescending: !current.sortDescending }))}
              aria-label={`Reverse sort order, currently ${gridPreferences.sortDescending ? 'descending' : 'ascending'}`}
              className="flex shrink-0 items-center gap-1 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-xs font-medium text-gray-200 cursor-pointer"
            >
              <ArrowDownUp className="h-3.5 w-3.5 text-[#E27D12]" />
              <span>{gridPreferences.sortDescending ? 'Desc' : 'Asc'}</span>
            </button>
            <select
              aria-label="Group by"
              value={gridPreferences.groupBy}
              onChange={event => updateGridPreferences(current => ({ ...current, groupBy: event.target.value as MediaGridGroupField }))}
              className="shrink-0 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 !text-xs font-medium text-gray-200 focus:border-[#E27D12] focus:outline-none"
            >
              {GROUP_OPTIONS.map(option => <option key={option.value} value={option.value}>Group: {option.label}</option>)}
            </select>
            {gridPreferences.groupBy !== 'none' && (
              <button
                type="button"
                onClick={() => updateGridPreferences(current => ({ ...current, groupDescending: !current.groupDescending }))}
                aria-label={`Reverse group order, currently ${gridPreferences.groupDescending ? 'descending' : 'ascending'}`}
                className="flex shrink-0 items-center gap-1 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-xs font-medium text-gray-200 cursor-pointer"
              >
                <ArrowDownUp className="h-3.5 w-3.5 text-[#E27D12]" />
                <span>{gridPreferences.groupDescending ? 'Groups ↓' : 'Groups ↑'}</span>
              </button>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {gridPreferences.groupBy !== 'none' && (
                <button
                  type="button"
                  onClick={() => updateGridPreferences(current => ({
                    ...current,
                    groupLayout: current.groupLayout === 'scroll' ? 'grid' : 'scroll'
                  }))}
                  aria-label={`Group layout: ${gridPreferences.groupLayout === 'scroll' ? 'Horizontal scroll' : 'Grid'}`}
                  className="flex shrink-0 items-center gap-1 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-xs font-medium text-gray-200 cursor-pointer"
                >
                  {gridPreferences.groupLayout === 'scroll'
                    ? <GalleryHorizontal className="h-3.5 w-3.5 text-[#E27D12]" />
                    : <LayoutGrid className="h-3.5 w-3.5 text-[#E27D12]" />}
                  <span>{gridPreferences.groupLayout === 'scroll' ? 'Scroll' : 'Grid'}</span>
                </button>
              )}
              {typeFilter && (
                <button
                  type="button"
                  onClick={() => setOrientationByType(current => ({ ...current, [typeFilter]: cardOrientation === 'landscape' ? 'portrait' : 'landscape' }))}
                  aria-label={`Card orientation: ${cardOrientation}`}
                  className="flex shrink-0 items-center gap-1 rounded-full border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-xs font-medium text-gray-200 cursor-pointer"
                >
                  {cardOrientation === 'landscape'
                    ? <RectangleHorizontal className="h-3.5 w-3.5 text-[#E27D12]" />
                    : <RectangleVertical className="h-3.5 w-3.5 text-[#E27D12]" />}
                  <span>{cardOrientation === 'landscape' ? 'Landscape' : 'Portrait'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="hidden flex-wrap items-center gap-2 border-t border-white/5 pt-2 sm:flex">
          <span className="mr-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-gray-500">Organize</span>
          {isTvMode ? (
            <>
              <button
                type="button"
                onClick={() => setTvPickerKind('sort')}
                className="rounded-lg border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-sm text-gray-200 hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
              >
                Sort: {SORT_OPTIONS.find(o => o.value === gridPreferences.sortBy)?.label || gridPreferences.sortBy}
              </button>
              <button
                type="button"
                onClick={() => updateGridPreferences(current => ({ ...current, sortDescending: !current.sortDescending }))}
                aria-label={`Reverse sort order, currently ${gridPreferences.sortDescending ? 'descending' : 'ascending'}`}
                className="rounded-lg border border-[#30323a] bg-[#191a20] px-2.5 py-1.5 text-sm text-gray-300 hover:border-[#E27D12]/60 hover:text-white cursor-pointer flex items-center gap-1.5"
              >
                <ArrowDownUp className="h-4 w-4 text-[#E27D12]" />
                <span>{gridPreferences.sortDescending ? 'Desc' : 'Asc'}</span>
              </button>
              <button
                type="button"
                onClick={() => setTvPickerKind('group')}
                className="rounded-lg border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-sm text-gray-200 hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
              >
                Group: {GROUP_OPTIONS.find(o => o.value === gridPreferences.groupBy)?.label || gridPreferences.groupBy}
              </button>
              {gridPreferences.groupBy !== 'none' && (
                <button
                  type="button"
                  onClick={() => updateGridPreferences(current => ({ ...current, groupDescending: !current.groupDescending }))}
                  className="flex items-center gap-1.5 rounded-lg border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-sm text-gray-300 hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
                >
                  <ArrowDownUp className="h-4 w-4 text-[#E27D12]" />
                  <span>{gridPreferences.groupDescending ? 'Groups ↓' : 'Groups ↑'}</span>
                </button>
              )}
              {(gridPreferences.groupBy !== 'none' || typeFilter) && (
                <div className="ml-auto flex items-center gap-2">
                  {gridPreferences.groupBy !== 'none' && (
                    <button
                      type="button"
                      onClick={() => updateGridPreferences(current => ({
                        ...current,
                        groupLayout: current.groupLayout === 'scroll' ? 'grid' : 'scroll'
                      }))}
                      className="flex items-center gap-1.5 rounded-lg border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-sm text-gray-200 hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
                    >
                      {gridPreferences.groupLayout === 'scroll'
                        ? <GalleryHorizontal className="h-4 w-4 text-[#E27D12]" />
                        : <LayoutGrid className="h-4 w-4 text-[#E27D12]" />}
                      <span>{gridPreferences.groupLayout === 'scroll' ? 'Scroll' : 'Grid'}</span>
                    </button>
                  )}
                  {typeFilter && (
                    <button
                      type="button"
                      onClick={() => setTvPickerKind('orientation')}
                      className="rounded-lg border border-[#30323a] bg-[#191a20] px-3 py-1.5 text-sm text-gray-200 hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
                    >
                      Cards: {cardOrientation === 'landscape' ? 'Landscape' : 'Portrait'}
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <label className="flex min-w-[8rem] flex-1 items-center gap-2 text-xs text-gray-500 sm:flex-none">
                <span>Sort</span>
                <select
                  aria-label="Sort by"
                  value={gridPreferences.sortBy}
                  onChange={event => updateGridPreferences(current => ({ ...current, sortBy: event.target.value as MediaGridSortField }))}
                  className="min-w-0 flex-1 rounded-md border border-[#30323a] bg-[#191a20] px-2 py-1.5 text-xs text-gray-200 focus:border-[#E27D12] focus:outline-none sm:w-36 sm:flex-none"
                >
                  {SORT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <button
                type="button"
                onClick={() => updateGridPreferences(current => ({ ...current, sortDescending: !current.sortDescending }))}
                aria-label={`Reverse sort order, currently ${gridPreferences.sortDescending ? 'descending' : 'ascending'}`}
                title={`Sort ${gridPreferences.sortDescending ? 'descending' : 'ascending'}`}
                className="rounded-md border border-[#30323a] bg-[#191a20] p-1.5 text-gray-300 transition-colors hover:border-[#E27D12]/60 hover:text-white"
              >
                <ArrowDownUp className="h-3.5 w-3.5 text-[#E27D12]" />
              </button>
              <label className="flex min-w-[8rem] flex-1 items-center gap-2 text-xs text-gray-500 sm:flex-none">
                <span>Group</span>
                <select
                  aria-label="Group by"
                  value={gridPreferences.groupBy}
                  onChange={event => updateGridPreferences(current => ({ ...current, groupBy: event.target.value as MediaGridGroupField }))}
                  className="min-w-0 flex-1 rounded-md border border-[#30323a] bg-[#191a20] px-2 py-1.5 text-xs text-gray-200 focus:border-[#E27D12] focus:outline-none sm:w-36 sm:flex-none"
                >
                  {GROUP_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              {gridPreferences.groupBy !== 'none' && (
                <button
                  type="button"
                  onClick={() => updateGridPreferences(current => ({ ...current, groupDescending: !current.groupDescending }))}
                  aria-label={`Reverse group order, currently ${gridPreferences.groupDescending ? 'descending' : 'ascending'}`}
                  title={`Groups ${gridPreferences.groupDescending ? 'descending' : 'ascending'}`}
                  className="flex items-center gap-1.5 rounded-md border border-[#30323a] bg-[#191a20] px-2 py-1.5 text-xs text-gray-300 transition-colors hover:border-[#E27D12]/60 hover:text-white"
                >
                  <ArrowDownUp className="h-3.5 w-3.5 text-[#E27D12]" />
                  <span className="hidden sm:inline">{gridPreferences.groupDescending ? 'Groups ↓' : 'Groups ↑'}</span>
                </button>
              )}
              <div className="ml-auto flex items-center gap-2">
                {gridPreferences.groupBy !== 'none' && (
                  <button
                    type="button"
                    onClick={() => updateGridPreferences(current => ({
                      ...current,
                      groupLayout: current.groupLayout === 'scroll' ? 'grid' : 'scroll'
                    }))}
                    aria-label={`Group layout: ${gridPreferences.groupLayout === 'scroll' ? 'Horizontal scroll' : 'Grid'}`}
                    title={`Switch grouped layout (currently ${gridPreferences.groupLayout === 'scroll' ? 'Horizontal scroll' : 'Grid'})`}
                    className="flex items-center gap-1.5 rounded-md border border-[#30323a] bg-[#191a20] px-2.5 py-1.5 text-xs font-medium text-gray-200 transition-colors hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
                  >
                    {gridPreferences.groupLayout === 'scroll'
                      ? <GalleryHorizontal className="h-3.5 w-3.5 text-[#E27D12]" />
                      : <LayoutGrid className="h-3.5 w-3.5 text-[#E27D12]" />}
                    <span>{gridPreferences.groupLayout === 'scroll' ? 'Scroll' : 'Grid'}</span>
                  </button>
                )}
                {typeFilter && (
                  <button
                    type="button"
                    onClick={() => setOrientationByType(current => ({
                      ...current,
                      [typeFilter]: cardOrientation === 'landscape' ? 'portrait' : 'landscape'
                    }))}
                    aria-label={`Card orientation: ${cardOrientation}`}
                    title={`Switch card orientation (currently ${cardOrientation})`}
                    className="flex items-center gap-1.5 rounded-md border border-[#30323a] bg-[#191a20] px-2.5 py-1.5 text-xs font-medium text-gray-200 transition-colors hover:border-[#E27D12]/60 hover:text-white cursor-pointer"
                  >
                    {cardOrientation === 'landscape'
                      ? <RectangleHorizontal className="h-3.5 w-3.5 text-[#E27D12]" />
                      : <RectangleVertical className="h-3.5 w-3.5 text-[#E27D12]" />}
                    <span>{cardOrientation === 'landscape' ? 'Landscape' : 'Portrait'}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {preferenceError && (
        <p role="status" className="text-xs text-[#E27D12]">{preferenceError}</p>
      )}
      {orientationPreferenceError && (
        <p role="status" className="text-xs text-[#E27D12]">{orientationPreferenceError}</p>
      )}

      {showBackToTop && !isVirtualKeyboardOpen && !isAdvancedFiltersOpen && (
        <button
          type="button"
          onClick={() => scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
          aria-label="Back to top"
          title="Back to top"
          className="fixed bottom-[calc(5.75rem+var(--sab,0px))] left-[calc(1rem+var(--sal,0px))] z-30 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-[#191a20]/80 text-white/80 opacity-85 shadow-lg shadow-black/30 backdrop-blur-md transition-opacity hover:bg-[#191a20]/95 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E27D12] sidebar:left-auto sidebar:right-6 sidebar:bottom-6 cursor-pointer"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
      )}

      {/* Grid */}
      {isLoading && showSkeleton && mediaList.length === 0 ? (
        <div
          className={`grid gap-4 ${useLandscapeCards ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4' : ''}`}
          style={useLandscapeCards ? undefined : { gridTemplateColumns: `repeat(${portraitGridColumnCount}, minmax(0, 1fr))` }}
          aria-busy="true"
          aria-label="Loading media grid"
        >
          {Array.from({ length: 12 }).map((_, idx) => (
            <div
              key={idx}
              className={`${useLandscapeCards ? 'aspect-video' : 'aspect-[2/3]'} rounded-xl bg-white/[0.05] animate-pulse`}
            />
          ))}
        </div>
      ) : sortedItems.length === 0 && !isLoading ? (
      <div className="p-8 sm:p-12 text-center text-gray-400 bg-[#14161f] rounded-xl border border-[#232736]">
        <p className="text-sm sm:text-base font-medium">No media found matching your filter criteria.</p>
      </div>
    ) : (
      <div
        ref={mediaGridRef}
        className="space-y-7"
        style={{
          transform: pullOffset !== 0 ? `translateY(${pullOffset}px)` : undefined,
          willChange: pullOffset !== 0 ? 'transform' : undefined,
          transition: pullOffset === 0 ? 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)' : 'none'
        }}
      >
      {groupedItems.map(group => group.label ? (
        <details key={group.key} className="group/details mb-6" open>
            <summary className="relative z-10 flex items-center justify-between cursor-pointer list-none mb-3 text-sm font-semibold text-gray-300 select-none hover:text-white transition-colors">
              <div className="flex items-center gap-2.5">
                <ChevronRight 
                  className="w-4 h-4 text-gray-500 transition-transform duration-200 group-open/details:rotate-90" 
                />
                {group.isPublisherHeader && (
                  group.logoUrl ? (
                    <span className="inline-flex h-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 backdrop-blur-md">
                      <img
                        src={group.logoUrl}
                        alt={group.label}
                        className="h-5 max-w-[96px] w-auto object-contain"
                      />
                    </span>
                  ) : (
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-[#E27D12]">
                      <Building className="h-4 w-4" />
                    </span>
                  )
                )}
                <span>{group.label}</span>
                <span className="text-xs font-normal text-gray-500">{group.items.length}</span>
              </div>
            </summary>
          {renderGroupItems(group)}
        </details>
      ) : (
        <div key={group.key} className="mb-6">
          {renderGroupItems(group)}
        </div>
      ))}
      </div>
      )}

      {/* Add Media Modal */}
      {typeFilter && (
        <AddMediaModal
          type={typeFilter}
          isOpen={isAddModalOpen}
          onClose={() => setIsAddModalOpen(false)}
          onMediaAdded={() => refreshList()}
          onOpenIntegrations={onOpenIntegrations}
          isCollapsed={isCollapsed}
        />
      )}

      <TvSelectModal
        isOpen={tvPickerKind === 'sort'}
        title="Sort Library By"
        options={SORT_OPTIONS}
        value={gridPreferences.sortBy}
        onSelect={value => updateGridPreferences(current => ({ ...current, sortBy: value }))}
        onClose={() => setTvPickerKind(null)}
      />

      <TvSelectModal
        isOpen={tvPickerKind === 'group'}
        title="Group Library By"
        options={GROUP_OPTIONS}
        value={gridPreferences.groupBy}
        onSelect={value => updateGridPreferences(current => ({ ...current, groupBy: value }))}
        onClose={() => setTvPickerKind(null)}
      />

      {typeFilter && (
        <TvSelectModal
          isOpen={tvPickerKind === 'orientation'}
          title="Card Orientation"
          options={[
            { value: 'portrait', label: 'Portrait' },
            { value: 'landscape', label: 'Landscape' },
          ]}
          value={cardOrientation}
          onSelect={orientation => setOrientationByType(current => ({ ...current, [typeFilter]: orientation }))}
          onClose={() => setTvPickerKind(null)}
        />
      )}
    </div>
  );
});
