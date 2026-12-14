import React, { useLayoutEffect, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { LocalFile, LocalFileStatus, Media, MediaState, SelectMediaOptions } from '../types/media';
import { Film, Tv, Gamepad2, Play, RefreshCw, PauseCircle, FolderX } from 'lucide-react';
import { artworkCacheProvider } from '../providers/ArtworkCacheProvider';
import { dbService } from '../services/DatabaseService';
import { useHorizontalDragScrollGlow } from './HorizontalDragScroll';
import { useTvMode } from '../tv/TvModeContext';
import { getGenreTitleFontFamily } from '../helper/genreTitleFont';
import { localFileStatusLabel } from '../services/LocalFileAccess';
import { calculateResumeTarget, getResumeSeasonPoster } from '../helper/episodeProgress';
import { PreviewLoopVideo } from './PreviewLoopVideo';
import './MediaCard.css';

// One observer for the entire grid. Release offscreen image elements while
// retaining the card's progress so scrolling back doesn't re-query SQLite.
const visibilityHandlers = new WeakMap<Element, (visible: boolean) => void>();
let cardObserver: IntersectionObserver | undefined;

interface MediaCardProps {
  media: Media;
  state?: MediaState;
  score?: number;
  landscape?: boolean;
  landscapeImage?: string;
  fileWarning?: Exclude<LocalFileStatus, 'available'>;
  onPlayMedia?: (media: Media) => void;
  onClick: (media: Media, clickedCardRect?: DOMRect, options?: SelectMediaOptions) => void;
  onPreviewStart?: (media: Media, rect: DOMRect) => void;
  onPreviewEnd?: () => void;
}

export const MediaCard = React.memo<MediaCardProps>(({
  media,
  state,
  landscape = false,
  landscapeImage,
  fileWarning,
  onPlayMedia,
  onClick,
  onPreviewStart,
  onPreviewEnd
}) => {
  const cardRef = React.useRef<HTMLDivElement>(null);
  const [posterUrl, setPosterUrl] = useState<string | undefined>(media.poster);
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const [usePosterFallback, setUsePosterFallback] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [progressPct, setProgressPct] = useState<number>(0);
  const [hasPlayableFile, setHasPlayableFile] = useState(false);
  const [previewLoopTarget, setPreviewLoopTarget] = useState<{ filePath: string; startTime: number } | null>(null);
  const [hoverEpisodeCover, setHoverEpisodeCover] = useState<{ stillUrl: string; season: number; episode: number } | null>(null);
  const [isPlayButtonHovered, setIsPlayButtonHovered] = useState(false);
  const [isNearViewport, setIsNearViewport] = useState(false);
  const [hasEnteredViewport, setHasEnteredViewport] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const prevMediaIdRef = React.useRef(media.id);
  const imageSource = !isNearViewport
    ? undefined
    : imgFailed
    ? undefined
    : landscape && !usePosterFallback
      ? landscapeImage || media.backdrop || posterUrl
      : posterUrl;
  const cardImageUrl = imageSource?.replace(
    /^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w1280)\//,
    landscape ? '$1w780/' : '$1w500/'
  );

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const update = (visible: boolean) => {
      setIsNearViewport(visible);
      if (visible) setHasEnteredViewport(true);
    };
    if (!('IntersectionObserver' in window)) {
      update(true);
      return;
    }
    cardObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) visibilityHandlers.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: '400px' });
    visibilityHandlers.set(card, update);
    cardObserver.observe(card);
    return () => {
      cardObserver?.unobserve(card);
      visibilityHandlers.delete(card);
    };
  }, []);

  useEffect(() => {
    setUsePosterFallback(false);
    setLogoFailed(false);
    setIsPlayButtonHovered(false);
    setPreviewLoopTarget(null);
    setHoverEpisodeCover(null);
  }, [media.id, landscapeImage]);

  useEffect(() => {
    setLogoFailed(false);
  }, [media.logo]);

  useEffect(() => {
    const handleProgressUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ mediaId?: string }>).detail;
      if (!detail?.mediaId || detail.mediaId === media.id) {
        setRefreshTick(t => t + 1);
      }
    };
    const handleLibraryScanned = () => setRefreshTick(t => t + 1);
    window.addEventListener('veyview:media-progress-updated', handleProgressUpdate);
    window.addEventListener('library-scanned', handleLibraryScanned);
    return () => {
      window.removeEventListener('veyview:media-progress-updated', handleProgressUpdate);
      window.removeEventListener('library-scanned', handleLibraryScanned);
    };
  }, [media.id]);

  useEffect(() => {
    if (!hasEnteredViewport) return;
    let isMounted = true;
    const isSameMedia = prevMediaIdRef.current === media.id;
    prevMediaIdRef.current = media.id;
    if (!isSameMedia) {
      setPosterUrl(media.poster);
      setImgFailed(false);
    }

    const isTvWithSeasons = media.type === 'TV Series' && Boolean(media.seasons?.length);
    let resolvedSeasonPoster = false;
    let resolvedFallbackPoster = media.poster;

    const progressPromise = dbService.getAllPlaybackProgressForMedia(media.id);
    const filesPromise = (onPlayMedia || isTvWithSeasons)
      ? dbService.getLocalFilesForMedia(media.id)
      : Promise.resolve<LocalFile[]>([]);
    const historyPromise = isTvWithSeasons
      ? dbService.getHistoryForMedia(media.id)
      : Promise.resolve([]);
    const skipSegmentsPromise = isTvWithSeasons
      ? dbService.getAllSkipSegmentsForMedia(media.id)
      : Promise.resolve([]);

    Promise.all([progressPromise, filesPromise, historyPromise, skipSegmentsPromise])
      .then(([progs, files, history, skipSegs]) => {
        if (!isMounted) return;

        if (progs.length === 0) {
          setProgressPct(0);
        } else {
          const active = progs.find(p => !p.is_completed && p.position_seconds > 10) || progs[0];
          if (active && !active.is_completed && active.duration_seconds > 0) {
            const pct = Math.min(100, Math.round((active.position_seconds / active.duration_seconds) * 100));
            setProgressPct(pct > 1 && pct < 90 ? pct : 0);
          } else {
            setProgressPct(0);
          }
        }

        if (onPlayMedia) {
          setHasPlayableFile(files.some(file => file.exists));
          const resumeTarget = media.type !== 'VideoGame'
            ? calculateResumeTarget(media, files, progs, history, skipSegs)
            : null;
          if (resumeTarget?.file?.path && resumeTarget.hasSavedProgress && resumeTarget.position > 0) {
            setPreviewLoopTarget({
              filePath: resumeTarget.file.path,
              startTime: resumeTarget.position,
            });
            setHoverEpisodeCover(null);
          } else if (
            media.type === 'TV Series' &&
            resumeTarget &&
            resumeTarget.season > 0 &&
            resumeTarget.episode > 0
          ) {
            // No saved progress: hovering the play button shows the episode cover instead of a video preview.
            const still = media.seasons
              ?.find(s => Number(s.season_number) === resumeTarget.season)
              ?.episodes?.find(e => Number(e.episode_number) === resumeTarget.episode)
              ?.still_path;
            if (still) {
              const sizedStill = still.replace(
                /^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w\d+|h\d+)\//,
                '$1w500/'
              );
              setHoverEpisodeCover({ stillUrl: sizedStill, season: resumeTarget.season, episode: resumeTarget.episode });
            } else {
              setHoverEpisodeCover(null);
            }
          } else {
            setPreviewLoopTarget(null);
            setHoverEpisodeCover(null);
          }
        } else {
          setPreviewLoopTarget(null);
        }

        if (isTvWithSeasons) {
          const seasonPoster = getResumeSeasonPoster(media, files, progs, history, skipSegs);
          if (seasonPoster) {
            resolvedSeasonPoster = true;
            setPosterUrl(seasonPoster);
            setImgFailed(false);
          } else {
            setPosterUrl(resolvedFallbackPoster);
            setImgFailed(false);
          }
        } else {
          setPosterUrl(resolvedFallbackPoster);
        }
      })
      .catch(error => console.warn(`Failed to load playback progress for "${media.title}":`, error));

    if (!media.poster) {
      artworkCacheProvider.resolveArtworkForMedia(media).then(res => {
        if (isMounted && res.poster) {
          resolvedFallbackPoster = res.poster;
          if (!resolvedSeasonPoster) {
            setPosterUrl(res.poster);
          }
          if (res.source !== 'placeholder' && !media.poster) {
            try {
              void dbService.saveMedia({
                ...media,
                poster: res.poster,
                backdrop: res.backdrop || media.backdrop,
                logo: res.logo || media.logo
              }).catch(err => console.warn('Failed to auto-save resolved poster:', err));
            } catch (err) {
              console.warn('Failed to auto-save resolved poster:', err);
            }
          }
        }
      }).catch(error => console.warn(`Failed to resolve artwork for "${media.title}":`, error));
    }

    return () => {
      isMounted = false;
    };
  }, [hasEnteredViewport, media.id, media.poster, media.type, media.seasons, onPlayMedia, refreshTick]);

  const handleImageError = () => {
    if (posterUrl && media.poster && posterUrl !== media.poster) {
      setPosterUrl(media.poster);
      setImgFailed(false);
      return;
    }
    setImgFailed(true);
    artworkCacheProvider.resolveArtworkForMedia(media).then(res => {
      if (res.poster && res.poster !== posterUrl) {
        setPosterUrl(res.poster);
        setImgFailed(false);
      }
    }).catch(error => console.warn(`Failed to recover artwork for "${media.title}":`, error));
  };

  const { isTvMode } = useTvMode();
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  const getTypeIcon = () => {
    switch (media.type) {
      case 'Film':
        return <Film className="w-3.5 h-3.5 text-[#E27D12]" />;
      case 'TV Series':
        return <Tv className="w-3.5 h-3.5 text-sky-400" />;
      case 'VideoGame':
        return <Gamepad2 className="w-3.5 h-3.5 text-purple-400" />;
      default:
        return null;
    }
  };

  const renderBadge = () => {
    if (!state) return null;
    
    // Show badges on hover or keyboard/TV focus
    if (!isHovered && !isFocused) return null;
    
    if (state.currently_watching_playing) {
      return (
        <span className="absolute top-2 left-2 bg-emerald-600/90 backdrop-blur-md text-white text-[11px] font-semibold px-2 py-0.5 rounded-md flex items-center space-x-1 shadow-md transition-opacity duration-200">
          <Play className="w-3 h-3 fill-current" />
          <span>Active</span>
        </span>
      );
    }
    if (state.rewatch_count > 0) {
      return (
        <span className="absolute top-2 left-2 bg-[#E27D12]/90 backdrop-blur-md text-white text-[11px] font-semibold px-2 py-0.5 rounded-md flex items-center space-x-1 shadow-md transition-opacity duration-200">
          <RefreshCw className="w-3 h-3" />
          <span>{state.rewatch_count > 1 ? `${state.rewatch_count}x Rewatched` : 'Rewatched'}</span>
        </span>
      );
    }
    if (state.current_status === 'Abandoned') {
      return (
        <span className="absolute top-2 left-2 bg-amber-600/90 backdrop-blur-md text-white text-[11px] font-semibold px-2 py-0.5 rounded-md flex items-center space-x-1 shadow-md transition-opacity duration-200">
          <PauseCircle className="w-3 h-3" />
          <span>Paused/Abandoned</span>
        </span>
      );
    }
    return null;
  };

  const isFinePointer = typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches;
  const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tiltRafRef = React.useRef<number | null>(null);

  const resetCardTilt = React.useCallback(() => {
    if (tiltRafRef.current !== null) {
      cancelAnimationFrame(tiltRafRef.current);
      tiltRafRef.current = null;
    }
    const el = cardRef.current;
    if (!el) return;
    el.style.setProperty('--card-tilt-x', '0deg');
    el.style.setProperty('--card-tilt-y', '0deg');
    el.style.setProperty('--card-img-tx', '0%');
    el.style.setProperty('--card-img-ty', '0%');
  }, []);

  const scheduleCardTilt = React.useCallback((clientX: number, clientY: number) => {
    if (!isFinePointer || isTvMode || prefersReducedMotion) return;
    if (tiltRafRef.current !== null) {
      cancelAnimationFrame(tiltRafRef.current);
    }
    tiltRafRef.current = requestAnimationFrame(() => {
      tiltRafRef.current = null;
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(-0.5, Math.min(0.5, (clientX - rect.left) / rect.width - 0.5));
      const ny = Math.max(-0.5, Math.min(0.5, (clientY - rect.top) / rect.height - 0.5));
      const rotateX = -ny * 10;
      const rotateY = nx * 10;
      const imgTx = -nx * 6;
      const imgTy = -ny * 6;
      el.style.setProperty('--card-tilt-x', `${rotateX.toFixed(2)}deg`);
      el.style.setProperty('--card-tilt-y', `${rotateY.toFixed(2)}deg`);
      el.style.setProperty('--card-img-tx', `${imgTx.toFixed(2)}%`);
      el.style.setProperty('--card-img-ty', `${imgTy.toFixed(2)}%`);
    });
  }, [isFinePointer, isTvMode, prefersReducedMotion]);

  useEffect(() => {
    return () => {
      if (tiltRafRef.current !== null) {
        cancelAnimationFrame(tiltRafRef.current);
      }
    };
  }, []);
  const glowContext = useHorizontalDragScrollGlow();
  const [portalGlowBounds, setPortalGlowBounds] = useState<{
    contentLeft: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!(isHovered || isFocused) || !cardImageUrl || !glowContext?.glowLayerEl || !glowContext.scrollEl || !cardRef.current) {
      setPortalGlowBounds(null);
      return;
    }
    const cardRect = cardRef.current.getBoundingClientRect();
    const layerRect = glowContext.glowLayerEl.getBoundingClientRect();
    const scrollLeft = glowContext.scrollEl.scrollLeft;
    setPortalGlowBounds({
      contentLeft: cardRect.left - layerRect.left + scrollLeft,
      top: cardRect.top - layerRect.top,
      width: cardRect.width,
      height: cardRect.height,
    });
  }, [isHovered, isFocused, cardImageUrl, glowContext]);

  const handleActivateCard = (el: HTMLDivElement) => {
    setIsHovered(false);
    setIsFocused(false);
    setIsPlayButtonHovered(false);
    resetCardTilt();
    const rect = el.getBoundingClientRect();
    onClick(media, rect, {
      cardElement: el,
      initialBackdrop: landscapeImage
    });
  };

  return (
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      aria-label={media.title}
      data-card-media-id={media.id}
      data-tv-focusable="true"
      onClick={event => handleActivateCard(event.currentTarget)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleActivateCard(event.currentTarget);
        } else if ((event.key === 'p' || event.key === 'P') && hasPlayableFile && onPlayMedia) {
          event.preventDefault();
          onPlayMedia(media);
        }
      }}
      onFocus={event => {
        if (isTvMode || event.currentTarget.matches(':focus-visible')) {
          setIsFocused(true);
        }
      }}
      onBlur={() => setIsFocused(false)}
      onMouseEnter={event => {
        setIsHovered(true);
        if (isFinePointer && !isTvMode) {
          scheduleCardTilt(event.clientX, event.clientY);
          const rect = event.currentTarget.getBoundingClientRect();
          onPreviewStart?.(media, rect);
        }
      }}
      onMouseMove={event => {
        if (isFinePointer && !isTvMode) {
          scheduleCardTilt(event.clientX, event.clientY);
        }
      }}
      onMouseLeave={() => {
        setIsHovered(false);
        setIsPlayButtonHovered(false);
        resetCardTilt();
        if (isFinePointer && !isTvMode) {
          onPreviewEnd?.();
        }
      }}
      className={`group relative cursor-pointer flex flex-col bg-[#151720] ${landscape ? 'rounded-[10px]' : 'rounded-sm'} ${isTvMode ? 'transition-transform duration-300 hover:-translate-y-1 tv:focus-visible:scale-[1.06] tv:focus-visible:z-20' : 'mdv-tilt-card'} focus-visible:outline-none touch-target`}
    >
      {/* Backlight Glow Effect */}
      {(isHovered || isFocused) && cardImageUrl && (
        glowContext?.glowLayerEl ? (
          portalGlowBounds ? createPortal(
            <div
              className="mdv-card-glow absolute blur-3xl pointer-events-none z-0"
              style={{
                left: portalGlowBounds.contentLeft - 16,
                top: portalGlowBounds.top - 16,
                width: portalGlowBounds.width + 32,
                height: portalGlowBounds.height + 32,
                transform: 'translateX(calc(var(--mdv-scroll-left, 0px) * -1))',
              }}
            >
              <img
                src={cardImageUrl}
                alt=""
                className="w-full h-full object-cover saturate-200"
              />
            </div>,
            glowContext.glowLayerEl
          ) : null
        ) : (
          <div className="mdv-card-glow absolute -inset-4 blur-3xl pointer-events-none z-0">
            <img
              src={cardImageUrl}
              alt=""
              className="w-full h-full object-cover saturate-200"
            />
          </div>
        )
      )}

      {/* Main Card Content */}
      <div className={`relative flex flex-col bg-[#151720] ${landscape ? 'rounded-[10px]' : 'rounded-sm'} overflow-hidden border border-transparent group-hover:border-white/10 hover:shadow-xl hover:shadow-black/50 transition-[border-color,box-shadow] duration-300 z-10`}>
        {/* Poster Image Container */}
        <div className={`relative w-full bg-[#1b1e2b] overflow-hidden ${landscape ? 'aspect-[16/10]' : 'aspect-[2/3]'}`}>
          {cardImageUrl ? (
            <img
              src={cardImageUrl}
              alt={media.title}
              onError={() => {
                if (landscape && !usePosterFallback && (landscapeImage || media.backdrop)) {
                  setUsePosterFallback(true);
                  return;
                }
                handleImageError();
              }}
              className="w-full h-full object-cover mdv-card-poster-img"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-gradient-to-b from-[#1b1e2b] to-[#12141d]">
              {getTypeIcon()}
              <span className="text-sm font-medium text-gray-300 mt-2 line-clamp-2">{media.title}</span>
            </div>
          )}
          {isPlayButtonHovered && previewLoopTarget && (
            <PreviewLoopVideo
              filePath={previewLoopTarget.filePath}
              startTime={previewLoopTarget.startTime}
              className="absolute inset-0 w-full h-full object-cover transition-opacity duration-200"
            />
          )}
          {isPlayButtonHovered && !previewLoopTarget && hoverEpisodeCover?.stillUrl && (
            <img
              src={hoverEpisodeCover.stillUrl}
              alt={`S${String(hoverEpisodeCover.season).padStart(2, '0')}E${String(hoverEpisodeCover.episode).padStart(2, '0')} cover preview`}
              decoding="async"
              onError={() => setHoverEpisodeCover(prev => (prev ? { ...prev, stillUrl: '' } : prev))}
              className="absolute inset-0 w-full h-full object-cover transition-opacity duration-200"
            />
          )}
          {!landscape && (
            <div className="absolute inset-0 bg-gradient-to-t from-[#0c0d10] via-transparent to-black/20 opacity-80 group-hover:opacity-90 transition-opacity" />
          )}

          {/* Status Badge */}
          {renderBadge()}
          {fileWarning && (
            <span className="absolute right-2 top-2 z-20 rounded-md border border-amber-400/20 bg-black/70 p-1 text-amber-300"
              title={localFileStatusLabel[fileWarning]} role="img" aria-label={localFileStatusLabel[fileWarning]}>
              <FolderX className="h-3.5 w-3.5" />
            </span>
          )}

          {/* Subtle Bottom Progress Bar */}
          {progressPct > 0 && (
            <div className="absolute bottom-0 inset-x-0 bg-black/60 h-0.5 z-10">
              <div
                className="bg-[#E27D12] h-full transition-all duration-300 shadow-[0_0_8px_rgba(244,63,94,0.8)]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
          {landscape && (
            <div
              className="absolute inset-0 z-10 flex items-end px-3 pb-3 pt-10"
              style={{
                background: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.4) 50%, transparent 100%)'
              }}
            >
              {isNearViewport && media.logo && !logoFailed ? (
                <img
                  src={media.logo}
                  alt={media.title}
                  onError={() => setLogoFailed(true)}
                  className="max-w-[75%] object-contain object-left drop-shadow-lg"
                  style={{ height: 'clamp(24px, 2.4vw, 40px)' }}
                />
              ) : (
                <p
                  className="font-extrabold uppercase text-white drop-shadow"
                  style={{
                    fontSize: 'clamp(16px, 1.2vw, 24px)',
                    fontFamily: getGenreTitleFontFamily(media.genres)
                  }}
                >
                  {media.title}
                </p>
              )}
            </div>
          )}
          {!landscape && isTvMode && (
            <div
              className={`absolute inset-x-0 bottom-0 z-10 px-2.5 pb-2 pt-8 transition-opacity duration-200 bg-gradient-to-t from-black/90 via-black/55 to-transparent ${
                isFocused ? 'opacity-100' : 'opacity-0'
              }`}
            >
              <p className="text-xs font-bold text-white line-clamp-2 drop-shadow">{media.title}</p>
            </div>
          )}
          {hasPlayableFile && onPlayMedia && (
            <button
              type="button"
              tabIndex={isTvMode ? -1 : 0}
              data-tv-quick-play="true"
              aria-label={`Play ${media.title} from saved progress`}
              title="Play from saved progress"
              onMouseEnter={() => setIsPlayButtonHovered(true)}
              onMouseLeave={() => setIsPlayButtonHovered(false)}
              onClick={event => {
                event.stopPropagation();
                onPlayMedia(media);
              }}
              className={`absolute bottom-3 right-3 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-[#E27D12] text-white shadow-lg transition hover:scale-105 hover:bg-[#f08b1e] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 ${
                isTvMode ? (isFocused ? 'opacity-100' : '') : '[@media(hover:none)]:opacity-100'
              }`}
            >
              <Play className="h-5 w-5 fill-current" />
            </button>
          )}
        </div>
        {/* Score Badge */}
        {/* {score && (
          <span className="absolute top-2 right-2 bg-black/75 backdrop-blur-md text-amber-400 text-xs font-bold px-2 py-0.5 rounded-md flex items-center space-x-1 border border-amber-500/20">
            <Star className="w-3 h-3 fill-amber-400" />
            <span>{score}</span>
          </span>
        )} */}

        {/* Release Year & Type overlay on hover */}
        {/* <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-xs text-gray-300 opacity-90">
          <span className="flex items-center space-x-1 bg-black/60 backdrop-blur-md px-2 py-0.5 rounded text-[11px]">
            {getTypeIcon()}
            <span className="ml-1">{media.type}</span>
          </span>
          {media.release_year && (
            <span className="flex items-center space-x-1 bg-black/60 backdrop-blur-md px-2 py-0.5 rounded text-[11px]">
              <Calendar className="w-3 h-3 text-gray-400" />
              <span>{media.release_year}</span>
            </span>
          )}
        </div> */}
      </div>

      {/* Card Info */}
      {/* <div className="p-3.5 flex flex-col justify-between flex-1">
        <h3 className="font-semibold text-sm text-gray-100 group-hover:text-[#E27D12] transition-colors line-clamp-1">
          {media.title}
        </h3>
        <p className="text-xs text-gray-400 mt-1 line-clamp-1">
          {media.genres && media.genres.length > 0 ? media.genres.join(', ') : media.type}
        </p>
      </div> */}
    </div>
  );
});
