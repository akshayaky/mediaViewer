import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Building,
  FileVideo,
  Film,
  Gamepad2,
  Globe,
  Loader2,
  Minimize2,
  Plus,
  Search,
  Sparkles,
  Tv,
  X,
} from 'lucide-react';
import { LocalFile, Media, MediaType, SelectMediaOptions } from '../types/media';
import { dbService } from '../services/DatabaseService';
import { localLauncherService } from '../services/LocalLauncherService';
import { resolveCompanyLogo } from '../services/MediaTextFilter';
import { getPortraitGridColumnCount } from '../helper/mediaCardSizing';
import { getLastWatchedEpisodeArtwork } from '../helper/episodeProgress';
import { useLibrarySearch } from '../hooks/useLibrarySearch';
import { useExternalMetadataSearch } from '../hooks/useExternalMetadataSearch';
import { MetadataSearchResult } from '../providers/interfaces';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { HighlightedFilterInput } from '../components/HighlightedFilterInput';
import { MediaCard } from '../components/MediaCard';
import { useTvMode } from '../tv/TvModeContext';
import { focusElementSafely } from '../tv/spatialNavigation';

const INITIAL_GRID_LIMIT = 36;
const GRID_PAGE_INCREMENT = 36;

interface FullScreenSearchViewProps {
  query: string;
  onQueryChange: (nextQuery: string) => void;
  onSelectMedia: (media: Media, clickedCardRect?: DOMRect, options?: SelectMediaOptions) => void;
  onClose?: () => void;
  onShrinkToModal?: (originRect: DOMRect | null) => void;
  onOpenIntegrations?: () => void;
  isCollapsed?: boolean;
  showBackButton?: boolean;
  expandOriginRect?: DOMRect | null;
  onExpandAnimationDone?: () => void;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
}

function getFileTypeIcon(file: LocalFile, mediaType?: MediaType) {
  const type =
    mediaType ||
    (file.file_type === 'game_executable'
      ? 'VideoGame'
      : file.file_type === 'tv_episode'
        ? 'TV Series'
        : 'Film');
  if (type === 'Film') return <Film className="h-4 w-4 text-[#E27D12]" />;
  if (type === 'TV Series') return <Tv className="h-4 w-4 text-sky-400" />;
  return <Gamepad2 className="h-4 w-4 text-purple-400" />;
}

function toggleFilterToken(currentQuery: string, token: string, replacePrefix?: string): string {
  const trimmedToken = token.trim();
  const escaped = trimmedToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRegex = new RegExp(`(^|\\s)${escaped}(?=\\s|$)`, 'i');

  if (exactRegex.test(currentQuery)) {
    const removed = currentQuery.replace(exactRegex, '$1').replace(/\s+/g, ' ').trimStart();
    return removed;
  }

  let next = currentQuery;
  if (replacePrefix) {
    const prefixEscaped = replacePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prefixRegex = new RegExp(`(^|\\s)${prefixEscaped}[^\\s"]+(?=\\s|$)`, 'gi');
    next = next.replace(prefixRegex, '$1').replace(/\s+/g, ' ').trim();
  } else {
    next = next.trim();
  }

  return next ? `${next} ${trimmedToken} ` : `${trimmedToken} `;
}

export const FullScreenSearchView: React.FC<FullScreenSearchViewProps> = ({
  query,
  onQueryChange,
  onSelectMedia,
  onClose,
  onShrinkToModal,
  onOpenIntegrations,
  isCollapsed,
  showBackButton = false,
  expandOriginRect = null,
  onExpandAnimationDone,
  scrollContainerRef,
}) => {
  const { isTvMode } = useTvMode();
  const { isDesktop, pagePadding } = useSidebarPadding(isCollapsed);
  const rootRef = useRef<HTMLDivElement>(null);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  const [gridWidth, setGridWidth] = useState(0);
  const [visibleCount, setVisibleCount] = useState(INITIAL_GRID_LIMIT);
  const [fileError, setFileError] = useState('');
  const [addingExternalKey, setAddingExternalKey] = useState<string | null>(null);

  const {
    media,
    companyLogos,
    isLoading,
    errorMessage,
    parsedQuery,
    ghostCompletion,
    mediaResults,
    fileResults,
    combinedResults,
    suggestionSections,
    topGenreChips,
  } = useLibrarySearch({ enabled: true, query });

  const {
    externalEntries,
    isSearchingApi,
    externalError,
    runExternalSearch,
    addExternalResult,
  } = useExternalMetadataSearch({
    enabled: true,
    query,
    parsedQuery,
    isLoadingLibrary: isLoading,
    localResultCount: combinedResults.length,
    media,
    autoFallback: true,
  });

  // Reset pagination when query changes
  useEffect(() => {
    setVisibleCount(INITIAL_GRID_LIMIT);
    setFileError('');
  }, [query]);

  // Measure grid width for responsive column counts
  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setGridWidth(el.clientWidth);
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        setGridWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Focus search input on mount (unless TV mode where box focus is handled safely)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (isTvMode) {
        focusElementSafely(inputRef.current, 'auto');
      } else {
        inputRef.current?.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [isTvMode]);

  // Smooth clip-path FLIP reveal when expanded from Ctrl+K modal
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!expandOriginRect || !el) return;

    const prefersReduced =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced || typeof el.animate !== 'function') {
      onExpandAnimationDone?.();
      return;
    }

    const targetRect = el.getBoundingClientRect();
    if (targetRect.width <= 0 || targetRect.height <= 0) {
      onExpandAnimationDone?.();
      return;
    }

    const topInset = Math.max(0, expandOriginRect.top - targetRect.top);
    const leftInset = Math.max(0, expandOriginRect.left - targetRect.left);
    const rightInset = Math.max(0, targetRect.right - expandOriginRect.right);
    const bottomInset = Math.max(0, targetRect.bottom - expandOriginRect.bottom);

    el.style.willChange = 'clip-path, opacity';
    const anim = el.animate(
      [
        {
          clipPath: `inset(${topInset}px ${rightInset}px ${bottomInset}px ${leftInset}px round 16px)`,
          opacity: 0.72,
        },
        {
          clipPath: 'inset(0px 0px 0px 0px round 0px)',
          opacity: 1,
        },
      ],
      {
        duration: 320,
        easing: 'cubic-bezier(0.05, 0.7, 0.1, 1.0)',
        fill: 'forwards',
      }
    );

    const cleanup = () => {
      el.style.clipPath = '';
      el.style.opacity = '';
      el.style.willChange = '';
      try {
        anim.cancel();
      } catch {
        // ignore
      }
      onExpandAnimationDone?.();
    };

    anim.onfinish = cleanup;
    anim.oncancel = cleanup;

    return () => {
      try {
        anim.cancel();
      } catch {
        // ignore
      }
    };
  }, [expandOriginRect, onExpandAnimationDone]);

  // Incremental pagination observer for active query results
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || visibleCount >= mediaResults.length) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(e => e.isIntersecting)) {
          setVisibleCount(prev => Math.min(mediaResults.length, prev + GRID_PAGE_INCREMENT));
        }
      },
      { root: scrollContainerRef?.current ?? null, rootMargin: '300px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [mediaResults.length, visibleCount, scrollContainerRef]);

  const handleAcceptGhost = useCallback(() => {
    if (!ghostCompletion) return;
    onQueryChange(`${query.slice(0, ghostCompletion.tokenStartIndex)}${ghostCompletion.completedToken} `);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [ghostCompletion, onQueryChange, query]);

  const handleOpenMediaCard = useCallback(
    (item: Media, rect?: DOMRect, options?: SelectMediaOptions) => {
      void dbService.recordMediaEngagement(item.id, 'search_hit');
      onSelectMedia(item, rect, options);
    },
    [onSelectMedia]
  );

  const handleOpenFileHit = useCallback(
    async (file: LocalFile, linkedMedia?: Media) => {
      setFileError('');
      if (linkedMedia) {
        void dbService.recordMediaEngagement(linkedMedia.id, 'search_hit');
        onSelectMedia(linkedMedia, undefined, { autoPlay: true });
        return;
      }
      if (!file.exists) {
        setFileError('This local file is currently unavailable.');
        return;
      }
      const launchResult = await localLauncherService.launchFile(file);
      if (!launchResult.success) {
        setFileError(launchResult.message);
      }
    },
    [onSelectMedia]
  );

  const handleAddExternal = useCallback(
    async (candidate: MetadataSearchResult, rect?: DOMRect) => {
      const key = `${candidate.provider}-${candidate.external_id}`;
      if (addingExternalKey) return;
      setAddingExternalKey(key);
      setFileError('');
      try {
        const added = await addExternalResult(candidate);
        void dbService.recordMediaEngagement(added.id, 'search_hit');
        onSelectMedia(added, rect);
      } catch (err) {
        console.error('Failed to add external search result:', err);
        setFileError(err instanceof Error ? err.message : 'Could not add this title to your library.');
      } finally {
        setAddingExternalKey(null);
      }
    },
    [addExternalResult, addingExternalKey, onSelectMedia]
  );

  const rowGap =
    typeof window !== 'undefined' && window.innerWidth >= 768
      ? 20
      : typeof window !== 'undefined' && window.innerWidth >= 640
        ? 16
        : 10;
  const effectiveWidth = gridWidth || (typeof window !== 'undefined' ? window.innerWidth - 32 : 360);
  const portraitCols = getPortraitGridColumnCount(
    effectiveWidth,
    rowGap,
    typeof window !== 'undefined' ? window.innerWidth : 0,
    isTvMode
  );

  const hasActiveQuery = Boolean(parsedQuery.query.trim() || parsedQuery.filters.length > 0);
  const visibleMediaResults = useMemo(
    () => mediaResults.slice(0, visibleCount),
    [mediaResults, visibleCount]
  );
  const hasPublisherFilter = parsedQuery.filters.some(f => f.kind === 'publisher');

  const quickTypeChips = [
    { label: 'Movies', token: 'type:movie', replacePrefix: 'type:' },
    { label: 'TV Shows', token: 'type:show', replacePrefix: 'type:' },
    { label: 'Games', token: 'type:game', replacePrefix: 'type:' },
    { label: 'Available Locally', token: 'local:available' },
  ];

  const isChipActive = (token: string) =>
    new RegExp(`(^|\\s)${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'i').test(query);

  return (
    <div
      ref={rootRef}
      data-focus-zone="search"
      className="min-h-full bg-[#0c0d10] pb-28 sidebar:pb-10 transition-all duration-300"
      style={{
        paddingLeft: pagePadding,
        paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : '1rem',
        paddingTop: isTvMode
          ? 'var(--tv-safe-y, 24px)'
          : isDesktop
            ? '1.5rem'
            : 'calc(env(safe-area-inset-top, 0px) + 0.75rem)',
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' && e.ctrlKey) {
          e.preventDefault();
          void runExternalSearch(query);
        } else if (e.key === 'Escape' && onClose && !isTvMode) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {/* Sticky Search Header */}
      <div className="sticky top-0 z-20 -mx-2 px-2 pt-1 pb-3 bg-[#0c0d10]/85 backdrop-blur-xl border-b border-white/5 space-y-3">
        <div className="flex items-center gap-2.5">
          {showBackButton && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Back"
              data-tv-focusable="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white cursor-pointer touch-target"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}

          <div className="relative flex flex-1 items-center gap-2.5 rounded-2xl border border-white/12 bg-[#141722]/90 px-3.5 focus-within:border-[#E27D12] focus-within:ring-1 focus-within:ring-[#E27D12]/40">
            <Search className="h-5 w-5 shrink-0 text-white/45" />
            <HighlightedFilterInput
              ref={inputRef}
              value={query}
              onChange={onQueryChange}
              placeholder="Search your library (type / for filters)..."
              ariaLabel="Search your library"
              wrapperClassName="flex-1 min-w-0"
              inputClassName="h-12 w-full bg-transparent text-base sm:text-lg outline-none placeholder:text-white/35"
              highlightClassName="text-base sm:text-lg"
              highlightStyle={{
                fontFamily: 'inherit',
                fontSize: typeof window !== 'undefined' && window.innerWidth >= 640 ? '1.125rem' : '1rem',
                lineHeight: '1.5rem',
                letterSpacing: 'normal',
              }}
              scope="library"
              ghostSuffix={ghostCompletion?.remainingText}
              onAcceptGhost={handleAcceptGhost}
            />
            {(isLoading || isSearchingApi) && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-white/45" />}
            {parsedQuery.query.trim().length > 0 && (
              <button
                type="button"
                onClick={() => void runExternalSearch(query)}
                aria-label="Search online"
                title="Search online (Ctrl+Enter)"
                disabled={isSearchingApi}
                className="rounded-lg p-1.5 text-white/50 hover:bg-white/10 hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <Globe className="h-4 w-4" />
              </button>
            )}
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onQueryChange('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                title="Clear search"
                className="rounded-lg p-1.5 text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            {onShrinkToModal && !isTvMode && (
              <button
                type="button"
                onClick={() => onShrinkToModal(rootRef.current?.getBoundingClientRect() ?? null)}
                aria-label="Shrink to quick search modal"
                title="Quick search modal (Ctrl+K)"
                className="hidden sidebar:inline-flex rounded-lg p-1.5 text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <Minimize2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Quick Filter Chips */}
        <div
          data-no-tab-swipe="true"
          className="flex items-center gap-2 overflow-x-auto scrollbar-hide pb-0.5"
        >
          {quickTypeChips.map(chip => {
            const active = isChipActive(chip.token);
            return (
              <button
                key={chip.token}
                type="button"
                data-tv-focusable="true"
                onClick={() => onQueryChange(toggleFilterToken(query, chip.token, chip.replacePrefix))}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-[#E27D12] bg-[#E27D12]/20 text-white'
                    : 'border-white/12 bg-white/5 text-gray-300 hover:border-white/25 hover:text-white'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
          {topGenreChips.map(chip => {
            const active = isChipActive(chip.token);
            return (
              <button
                key={chip.token}
                type="button"
                data-tv-focusable="true"
                onClick={() => onQueryChange(toggleFilterToken(query, chip.token))}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-[#E27D12] bg-[#E27D12]/20 text-white'
                    : 'border-white/10 bg-white/[0.03] text-gray-400 hover:border-white/25 hover:text-white'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content */}
      <div ref={gridContainerRef} className="mt-5 space-y-8">
        {(errorMessage || fileError || externalError) && (
          <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm text-rose-300">
            {errorMessage || fileError || externalError}
          </p>
        )}

        {!hasActiveQuery ? (
          media.length === 0 && !isLoading ? (
            <div className="rounded-2xl border border-white/10 bg-[#141722]/85 p-8 text-center space-y-4 max-w-xl mx-auto mt-8">
              <Sparkles className="h-8 w-8 text-[#E27D12] mx-auto" />
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-white">Your library is empty</h2>
                <p className="text-sm text-gray-400">
                  Add movies, TV shows, or games to see personalized search suggestions here.
                </p>
              </div>
              {onOpenIntegrations && (
                <button
                  type="button"
                  onClick={onOpenIntegrations}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E27D12] hover:bg-[#f08b22] px-4 py-2.5 text-sm font-semibold text-white cursor-pointer"
                >
                  Open Settings &amp; Integrations
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-8">
              {suggestionSections.map(section => (
                <section key={section.id} className="space-y-3">
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-white tracking-tight">
                      {section.title}
                    </h2>
                    <p className="text-xs text-gray-400">{section.subtitle}</p>
                  </div>
                  <div
                    className="grid gap-2.5 sm:gap-4 md:gap-5"
                    style={{ gridTemplateColumns: `repeat(${portraitCols}, minmax(0, 1fr))` }}
                  >
                    {section.items.map(item => (
                      <MediaCard
                        key={`${section.id}:${item.id}`}
                        media={item}
                        onClick={(clickedMedia, rect, opts) =>
                          handleOpenMediaCard(clickedMedia, rect, opts)
                        }
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )
        ) : !isLoading && !isSearchingApi && mediaResults.length === 0 && fileResults.length === 0 && externalEntries.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-[#14161f] p-8 text-center space-y-3 max-w-lg mx-auto mt-8">
            <p className="text-sm sm:text-base font-medium text-gray-300">
              No matches in your library or online{parsedQuery.query.trim() ? ` for "${parsedQuery.query.trim()}"` : ''}.
            </p>
            <div className="flex items-center justify-center gap-2">
              {parsedQuery.query.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => void runExternalSearch(query)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/20 cursor-pointer"
                >
                  <Globe className="h-3.5 w-3.5" />
                  Search online
                </button>
              )}
              <button
                type="button"
                onClick={() => onQueryChange('')}
                className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
              >
                Clear search &amp; filters
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {/* Poster Grid for Media Results */}
            {visibleMediaResults.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">
                    Library Matches ({mediaResults.length})
                  </h2>
                </div>

                {hasPublisherFilter ? (
                  <div className="space-y-6">
                    {(() => {
                      const groups = new Map<string, typeof visibleMediaResults>();
                      for (const res of visibleMediaResults) {
                        const pub = res.matchedPublisher || res.media.publisher || 'Other';
                        const list = groups.get(pub) || [];
                        list.push(res);
                        groups.set(pub, list);
                      }
                      return Array.from(groups.entries()).map(([pubName, items]) => {
                        const logoUrl = resolveCompanyLogo(pubName, companyLogos, items[0]?.media.publisher_logo);
                        return (
                          <div key={pubName} className="space-y-3">
                            <div className="flex items-center gap-2.5 text-sm font-semibold text-white/85">
                              {logoUrl ? (
                                <span className="inline-flex h-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 backdrop-blur-md">
                                  <img src={logoUrl} alt={pubName} className="h-5 max-w-[96px] w-auto object-contain" />
                                </span>
                              ) : (
                                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-[#E27D12]">
                                  <Building className="h-4 w-4" />
                                </span>
                              )}
                              <span>{pubName}</span>
                              <span className="text-xs font-normal text-gray-500">{items.length}</span>
                            </div>
                            <div
                              className="grid gap-2.5 sm:gap-4 md:gap-5"
                              style={{ gridTemplateColumns: `repeat(${portraitCols}, minmax(0, 1fr))` }}
                            >
                              {items.map(res => (
                                <MediaCard
                                  key={`search:${res.media.id}`}
                                  media={res.media}
                                  state={res.state}
                                  onClick={(clickedMedia, rect, opts) =>
                                    handleOpenMediaCard(clickedMedia, rect, {
                                      ...opts,
                                      initialHistory: res.history,
                                      initialBackdrop: getLastWatchedEpisodeArtwork(clickedMedia, res.history || []).still || opts?.initialBackdrop,
                                    })
                                  }
                                />
                              ))}
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                ) : (
                  <div
                    className="grid gap-2.5 sm:gap-4 md:gap-5"
                    style={{ gridTemplateColumns: `repeat(${portraitCols}, minmax(0, 1fr))` }}
                  >
                    {visibleMediaResults.map(res => (
                      <MediaCard
                        key={`search:${res.media.id}`}
                        media={res.media}
                        state={res.state}
                        onClick={(clickedMedia, rect, opts) =>
                          handleOpenMediaCard(clickedMedia, rect, {
                            ...opts,
                            initialHistory: res.history,
                            initialBackdrop: getLastWatchedEpisodeArtwork(clickedMedia, res.history || []).still || opts?.initialBackdrop,
                          })
                        }
                      />
                    ))}
                  </div>
                )}

                {visibleCount < mediaResults.length && (
                  <div ref={loadMoreSentinelRef} className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() =>
                        setVisibleCount(prev => Math.min(mediaResults.length, prev + GRID_PAGE_INCREMENT))
                      }
                      className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
                    >
                      Show more ({mediaResults.length - visibleCount} remaining)
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Compact Strip for Posterless Local Files */}
            {fileResults.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">
                  Matching Local Files ({fileResults.length})
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {fileResults.slice(0, 18).map(res => (
                    <button
                      key={`file:${res.file.id}`}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => void handleOpenFileHit(res.file, res.media)}
                      className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#141722]/85 px-3.5 py-2.5 text-left hover:border-[#E27D12]/50 hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/5">
                        {res.media ? getFileTypeIcon(res.file, res.media.type) : <FileVideo className="h-4 w-4 text-gray-400" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-white">
                          {res.file.parsed_title || res.file.filename}
                        </span>
                        <span className="block truncate text-xs text-gray-400">
                          {res.media ? `${res.media.title} · ` : ''}
                          {res.file.filename}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          res.file.exists
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {res.file.exists ? 'Available' : 'Missing'}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {/* External Online Results (TMDB / IGDB) */}
            {(isSearchingApi || externalEntries.length > 0) && (
              <section className="space-y-3">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-sky-400" />
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">
                    Online Results {externalEntries.length > 0 ? `(${externalEntries.length})` : ''}
                  </h2>
                  {isSearchingApi && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
                </div>
                {externalEntries.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {externalEntries.map(entry => {
                      const key = `${entry.candidate.provider}-${entry.candidate.external_id}`;
                      const isAdding = addingExternalKey === key;
                      return (
                        <button
                          key={`external:${key}`}
                          type="button"
                          data-tv-focusable="true"
                          disabled={Boolean(addingExternalKey)}
                          onClick={e =>
                            void handleAddExternal(
                              entry.candidate,
                              e.currentTarget.getBoundingClientRect()
                            )
                          }
                          className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#141722]/85 px-3.5 py-2.5 text-left hover:border-sky-400/50 hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-60"
                        >
                          {entry.candidate.poster ? (
                            <img
                              src={entry.candidate.poster}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="h-12 w-9 shrink-0 rounded-md object-cover"
                            />
                          ) : (
                            <span className="flex h-12 w-9 shrink-0 items-center justify-center rounded-md bg-white/5 text-white/55">
                              {entry.candidate.type === 'Film' ? (
                                <Film className="h-4 w-4" />
                              ) : entry.candidate.type === 'TV Series' ? (
                                <Tv className="h-4 w-4" />
                              ) : (
                                <Gamepad2 className="h-4 w-4" />
                              )}
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-white">
                              {entry.candidate.title}
                            </span>
                            <span className="block truncate text-xs text-gray-400">
                              {entry.candidate.type}
                              {entry.candidate.release_year ? ` · ${entry.candidate.release_year}` : ''}
                            </span>
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-300">
                            {isAdding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                            Add
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
