import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { LocalFile, Media, MediaHistory, MediaStatus, MediaType, GameSession } from '../types/media';
import { formatLiveSessionClock, formatPlaytimeSeconds } from '../services/GameTrackingService';
import { useMediaDetail } from '../hooks/useMediaDetail';
import { useCompanionHeadingFont } from '../hooks/useCompanionHeadingFont';
import { calculateResumeTarget } from '../helper/episodeProgress';
import { getValidOutroStart, isPlaybackCompleted } from '../helper/playbackCompletion';
import { useDominantColor } from '../helper/useDominantColour';
import { useWindowActive } from '../hooks/useWindowActive';
import {
  adjustCompanionHeadingColor,
  getMediaTheme,
  getModalSurfaceStyle,
  getModalTheme,
  needsLightBackdropShadow,
} from '../helper/mediaDetailTheme';
import { getHighQualityBackdropUrl, getLastWatchedEpisodeArtwork, isEpisodeWatched } from '../helper/episodeProgress';
import { captureVideoFrameAtTime, getCachedVideoFrame } from '../helper/videoFrameCapture';
import { dbService } from '../services/DatabaseService';
import { localFileAccess, localFileStatus, localFileStatusLabel } from '../services/LocalFileAccess';
import { AmbiguousFileMatch, localScannerService } from '../services/LocalScannerService';
import { useLibraryScanner } from '../hooks/useLibraryScanner';
import { LocalScanSummary } from '../components/LocalScanSummary';
import { SIDEBAR_BREAKPOINT } from '../constants/appConstants';
import { useBottomSheetDrag } from '../hooks/useBottomSheetDrag';
import { useMobileBackHandler } from '../helper/mobileBackStack';
import { getGenreTitleFontFamily } from '../helper/genreTitleFont';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import './MediaDetailView.css';
import { MetadataSearchResult } from '../providers/interfaces';
import { FixMatchModal } from '../components/FixMatchModal';
import { BackdropPickerModal } from '../components/BackdropPickerModal';
import { MergeDuplicateModal } from '../components/MergeDuplicateModal';
import { VideoPlayerModal } from '../components/VideoPlayerModal';
import type { FloatingBubbleOrigin } from '../components/UniversalSearchOverlay';
import { PlayOnDeviceModal } from '../components/PlayOnDeviceModal';
import { TitleBarPortal } from '../components/TitleBarDragRegion';
import { HorizontalDragScroll } from '../components/HorizontalDragScroll';
import { ConfirmModal } from '../components/ConfirmModal';
import { useTvMode } from '../tv/TvModeContext';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { focusElementSafely } from '../tv/spatialNavigation';
import { syncEngine } from '../sync/syncEngine';
import { LocalDeviceInfo, RemoteMediaFileInfo, RemotePeerAvailability } from '../sync/types';
import { toLanguageCode } from '../services/MediaTextFilter';
import { tmdbProvider } from '../providers/TMDBProvider';
import { igdbProvider } from '../providers/IGDBProvider';
import {
  ArrowLeft,
  Star,
  Calendar,
  Film,
  Tv,
  Gamepad2,
  FolderCheck,
  FolderOpen,
  FolderX,
  Cast,
  Globe,
  Plus,
  History,
  FileText,
  Building,
  Tag,
  Play,
  Edit3,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  User,
  CheckCircle2,
  Loader2,
  Clock,
  Layers,
  Code,
  MoreVertical,
  Trash2,
  Link as LinkIcon,
  Sparkles,
  X,
  Check,
  Wallpaper
} from 'lucide-react';

const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

function resizeTmdbArtwork(source: string, size: 'w185' | 'w300' | 'w1280') {
  return source.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:w\d+|h\d+|original)\//i, `$1${size}/`);
}

function setBackdropAspectRatio(event: React.SyntheticEvent<HTMLImageElement>) {
  const image = event.currentTarget;
  if (image.naturalHeight > 0) {
    image.style.setProperty('--mdv-artwork-ratio', String(image.naturalWidth / image.naturalHeight));
  }
}

// ============================================================================
// PHONE BACKDROP SCROLL & ZOOM CONFIGURATION (Easily editable)
// ============================================================================
export const PHONE_BACKDROP_CONFIG = {
  /** Screen width threshold (in px) below which phone backdrop behavior is active */
  PHONE_BREAKPOINT: 640,
  /** Initial backdrop height (in px) on phone screens before scroll */
  INITIAL_HEIGHT: 520,
  /** Rate at which backdrop height reduces relative to scroll (e.g. 0.5 = 1px shrink per 2px scroll) */
  SCROLL_SHRINK_RATE: 0.5,
  /** Target aspect ratio where image is no longer cropped on the sides (16:9 standard) */
  TARGET_ASPECT_RATIO: 16 / 9,
  /** Maximum zoom scale when pulling / overscrolling at the top */
  MAX_PULL_ZOOM: 1.35,
  /** Sensitivity of pull-to-zoom (higher = faster zoom per pixel of pull) */
  PULL_ZOOM_SENSITIVITY: 0.0025,
} as const;

interface MediaDetailViewProps {
  media: Media;
  onBack: () => void;
  isCollapsed: boolean;
  onSelectMedia?: (media: Media) => void;
  onSearchCast?: (castName: string, origin?: FloatingBubbleOrigin) => void;
  onSearchFilter?: (filterText: string, origin?: FloatingBubbleOrigin) => void;
  onAccentColorChange?: (color: string) => void;
  accentColorOverride?: string;
  remoteCommand?: {mediaId:string;requestId?:string;season?:number;episode?:number};
  autoPlayFileId?: string;
  autoPlayRemoteFile?: LocalFile;
  autoPlayPosition?: number;
  autoPlayOnOpen?: boolean;
  onAutoPlayHandled?: () => void;
  isTransitioning?: boolean;
  initialBackdrop?: string;
  initialHistory?: MediaHistory[];
}

interface DominantColorExtractorProps {
  imageSrc: string;
  onColorCalculated: (color: string) => void;
}

const DominantColorExtractor: React.FC<DominantColorExtractorProps> = ({
  imageSrc,
  onColorCalculated
}) => {
  const dominantColor = useDominantColor(imageSrc);
  const hasReportedColor = useRef<string | null>(null);

  useEffect(() => {
    // Check if the current dominantColor belongs to the expected imageSrc
    if (!dominantColor || hasReportedColor.current === imageSrc) return;

    hasReportedColor.current = imageSrc;
    onColorCalculated(`rgb(${dominantColor.join(',')})`);
  }, [dominantColor, imageSrc, onColorCalculated]);

  return null;
};

function getFileQualityRank(file: LocalFile): number {
  const str = (file.filename + ' ' + file.path).toLowerCase();
  if (str.includes('2160p') || str.includes('4k') || str.includes('uhd')) return 4;
  if (str.includes('1080p') || str.includes('fhd') || str.includes('bluray') || str.includes('remux')) return 3;
  if (str.includes('720p') || str.includes('hd')) return 2;
  if (str.includes('480p') || str.includes('dvd') || str.includes('sd')) return 1;
  return 0;
}

function getFileQualityLabel(file: LocalFile): string {
  const rank = getFileQualityRank(file);
  if (rank === 4) return '4K / 2160p';
  if (rank === 3) return '1080p';
  if (rank === 2) return '720p';
  if (rank === 1) return '480p';
  return 'SD / Default';
}

function getPreviewLoopBounds(duration: number, startTime: number): { loopStart: number; loopEnd: number } {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const loopStart = safeDuration < 3
    ? 0
    : Math.min(Math.max(0, startTime), Math.max(0, safeDuration - 0.5));
  const loopEnd = Math.min(safeDuration, loopStart + 3);
  return { loopStart, loopEnd };
}

function formatEpisodeWatchedHover(
  timestamp: string | undefined,
  label: 'Watched' | 'Last watched'
): string | undefined {
  if (!timestamp) return undefined;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;

  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) {
    const [year, month, day] = timestamp.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    if (Number.isNaN(date.getTime())) return undefined;
    const dayStart = date.getTime();
    if (dayStart === todayStart) return `${label} today`;
    if (dayStart === yesterdayStart) return `${label} yesterday`;
    return `${label} on ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
  }

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const timeStr = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (dayStart === todayStart) return `${label} today at ${timeStr}`;
  if (dayStart === yesterdayStart) return `${label} yesterday at ${timeStr}`;
  return `${label} on ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
}

function getEpisodeWatchedTimestamp(
  historyList: MediaHistory[],
  seasonNumber: number,
  episodeNumber: number,
  progress?: { updated_at?: string; position_seconds: number; duration_seconds: number; is_completed: boolean },
  outroStart?: number | null
): string | undefined {
  let bestTimestamp: string | undefined;
  let bestTimeMs = -1;

  for (const h of historyList) {
    if (!isEpisodeWatched([h], seasonNumber, episodeNumber, progress as never, outroStart)) continue;
    const fullTs = h.updated_at || h.created_at;
    let candidate = fullTs || h.completed_at;
    if (h.completed_at) {
      const completedDate = h.completed_at.slice(0, 10);
      const fullDate = fullTs?.slice(0, 10);
      if (fullTs && fullDate === completedDate) {
        candidate = fullTs;
      } else {
        candidate = h.completed_at;
      }
    }
    if (!candidate) continue;
    const ms = new Date(candidate).getTime();
    if (!Number.isNaN(ms) && ms >= bestTimeMs) {
      bestTimeMs = ms;
      bestTimestamp = candidate;
    }
  }

  if (progress && isPlaybackCompleted(progress as never, outroStart) && progress.updated_at) {
    const ms = new Date(progress.updated_at).getTime();
    if (!Number.isNaN(ms) && ms >= bestTimeMs) {
      bestTimestamp = progress.updated_at;
    }
  }

  return bestTimestamp;
}

export const MediaDetailView: React.FC<MediaDetailViewProps> = ({
  media: initialMedia,
  onBack,
  isCollapsed,
  onSelectMedia,
  onSearchCast,
  onSearchFilter,
  onAccentColorChange,
  accentColorOverride,
  remoteCommand,
  autoPlayFileId,
  autoPlayRemoteFile,
  autoPlayPosition,
  autoPlayOnOpen,
  onAutoPlayHandled,
  isTransitioning = false,
  initialBackdrop,
  initialHistory
}) => {
  const {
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
  } = useMediaDetail(initialMedia, isTransitioning, initialHistory);

  const { isTvMode } = useTvMode();
  const [playerModeSetting, setPlayerModeSetting] = useState<'builtin' | 'os_default'>('builtin');
  const [sidebarHideEnabled, setSidebarHideEnabled] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.body.classList.contains('sidebar-hide-enabled') : true
  );
  const [activePlayerSession, setActivePlayerSession] = useState<{
    file: LocalFile;
    season: number;
    episode: number;
    position: number;
    title?: string;
    previewFrame?: string | null;
    previewSourceRect?: { left: number; top: number; width: number; height: number } | null;
    logoSourceRect?: { left: number; top: number; width: number; height: number } | null;
    subtitleSourceRect?: { left: number; top: number; width: number; height: number } | null;
  } | null>(null);
  const resumeBackdropImgRef = useRef<HTMLImageElement>(null);
  const logoImgRef = useRef<HTMLImageElement>(null);
  const compactLogoRef = useRef<HTMLImageElement>(null);
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  const handledAutoPlayKey = useRef<string | null>(null);
  const [returningLogoMorph, setReturningLogoMorph] = useState<{
    src?: string;
    rect?: { left: number; top: number; width: number; height: number };
    subtitle?: {
      text: string;
      left: number;
      top: number;
      dx: number;
      dy: number;
      scale: number;
      active: boolean;
      fadeOut: boolean;
    } | null;
  } | null>(null);
  const returningLogoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (returningLogoTimerRef.current) {
        clearTimeout(returningLogoTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (activePlayerSession) {
      if (returningLogoTimerRef.current) {
        clearTimeout(returningLogoTimerRef.current);
        returningLogoTimerRef.current = null;
      }
      setReturningLogoMorph(null);
    }
  }, [activePlayerSession]);

  const getLogoSourceRect = useCallback(() => {
    const compactLogo = compactLogoRef.current;
    const compactTitle = compactLogo?.parentElement;
    const logo = compactTitle && Number(getComputedStyle(compactTitle).opacity) >= 0.5
      ? compactLogo
      : logoImgRef.current;
    const rawRect = logo?.getBoundingClientRect();
    return rawRect && rawRect.width > 0 && rawRect.height > 0
      ? { left: rawRect.left, top: rawRect.top, width: rawRect.width, height: rawRect.height }
      : null;
  }, []);

  const getSubtitleSourceRect = useCallback(() => {
    const compactTitle = compactTitleRef.current;
    const isCompactVisible = compactTitle && Number(getComputedStyle(compactTitle).opacity) >= 0.5;
    const el = isCompactVisible ? compactSubtitleRef.current : heroSubtitleRef.current;
    const rawRect = el?.getBoundingClientRect();
    return rawRect && rawRect.width > 0 && rawRect.height > 0
      ? { left: rawRect.left, top: rawRect.top, width: rawRect.width, height: rawRect.height }
      : null;
  }, []);

  const [fillVideoToScreen, setFillVideoToScreen] = useState<boolean>(false);

  const episodeFilesMap = useMemo(() => {
    const map = new Map<string, LocalFile[]>();
    for (const lf of localFiles) {
      if (lf.media_id !== currentMedia.id || lf.season === undefined || lf.episode === undefined) continue;
      const endEp = lf.end_episode !== undefined && lf.end_episode >= lf.episode ? lf.end_episode : lf.episode;
      for (let epNum = lf.episode; epNum <= endEp; epNum++) {
        const key = `${lf.season}_${epNum}`;
        const list = map.get(key);
        if (list) list.push(lf);
        else map.set(key, [lf]);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => getFileQualityRank(b) - getFileQualityRank(a) || b.size - a.size);
    }
    return map;
  }, [localFiles, currentMedia.id]);

  const episodeProgressMap = useMemo(() => {
    const map = new Map<string, (typeof allProgress)[number]>();
    for (const p of allProgress) {
      if (p.season !== undefined && p.episode !== undefined) {
        map.set(`${p.season}_${p.episode}`, p);
      }
    }
    return map;
  }, [allProgress]);

  const episodeOutros = useMemo(() => {
    const map = new Map<string, number>();
    for (const segment of allSkipSegments) {
      if (segment.status === 'found' && segment.outro) {
        const key = `${segment.season}_${segment.episode}`;
        const start = getValidOutroStart(segment.outro.start, episodeProgressMap.get(key)?.duration_seconds ?? 0);
        if (start !== undefined && !map.has(key)) map.set(key, start);
      }
    }
    return map;
  }, [allSkipSegments, episodeProgressMap]);

  const loadSettings = useCallback(() => {
    dbService.getSettings().then(s => {
      setPlayerModeSetting(s.player_mode || 'builtin');
      setSidebarHideEnabled(s.sidebar_hide_enabled !== false);
      if (typeof s.player_fill_to_screen === 'boolean') {
        setFillVideoToScreen(s.player_fill_to_screen);
      }
    });
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const updateBodyClass = () => {
      if (sidebarHideEnabled) {
        document.body.classList.add('sidebar-hide-enabled');
      } else {
        document.body.classList.remove('sidebar-hide-enabled');
      }
    };
    updateBodyClass();
  }, [sidebarHideEnabled]);

  // Three dot menu state
  const [showMenu, setShowMenu] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const closeMenuSheet = useCallback(() => setShowMenu(false), []);
  const {
    dragOffsetY: menuDragOffsetY,
    isDraggingSheet: isDraggingMenuSheet,
    sheetTouchProps: menuSheetTouchProps,
  } = useBottomSheetDrag({
    isOpen: isAndroid && showMenu,
    onDismiss: closeMenuSheet,
  });
  const [showFixMatchModal, setShowFixMatchModal] = useState(false);
  const [isDeletingMedia, setIsDeletingMedia] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<
    | { kind: 'delete-media' }
    | { kind: 'delete-history'; history: MediaHistory }
    | { kind: 'delete-game-session'; session: GameSession }
    | { kind: 'error'; message: string }
    | null
  >(null);

  useEffect(() => {
    if (!showMenu || isAndroid) return;
    const handleOutsideClick = (event: PointerEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setShowMenu(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => document.removeEventListener('pointerdown', handleOutsideClick);
  }, [showMenu]);

  // Duplicates & Merge modal state
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergePair, setMergePair] = useState<{ mediaA: Media; mediaB: Media } | null>(null);
  const [showBackdropPicker, setShowBackdropPicker] = useState(false);
  const [customBackdrop, setCustomBackdrop] = useState<string | null>(null);

  // Ephemeral preview modal for related items
  const [previewRelatedItem, setPreviewRelatedItem] = useState<MetadataSearchResult | null>(null);
  const [previewDetails, setPreviewDetails] = useState<Partial<Media> | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const metadataRefreshStartedFor = useRef<string | null>(null);

  const [failedBackdropSources, setFailedBackdropSources] = useState<string[]>([]);
  const [calculatedAccent, setCalculatedAccent] = useState<{ src: string; color: string } | null>(null);
  const [isPlayButtonStuck, setIsPlayButtonStuck] = useState(false);
  const playButtonRowRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const backdropOverlayRef = useRef<HTMLDivElement>(null);
  const heroContentRef = useRef<HTMLDivElement>(null);
  const heroTitleLockupRef = useRef<HTMLDivElement>(null);
  const heroTitleRef = useRef<HTMLHeadingElement>(null);
  const heroSubtitleRef = useRef<HTMLParagraphElement>(null);
  const compactTitleRef = useRef<HTMLDivElement>(null);
  const compactSubtitleRef = useRef<HTMLParagraphElement>(null);
  const useAndroidHeader = isAndroid && !isTvMode;

  const lastWatchedEpisodeArtwork = getLastWatchedEpisodeArtwork(currentMedia, historyList);

  const handleTriggerSearch = useCallback(
    (filterSyntax: string, origin?: FloatingBubbleOrigin) => {
      if (onSearchFilter) {
        onSearchFilter(filterSyntax, origin);
      } else if (onSearchCast && filterSyntax.startsWith('cast:')) {
        const rawName = filterSyntax.slice('cast:'.length).replace(/-/g, ' ');
        onSearchCast(rawName, origin);
      }
    },
    [onSearchFilter, onSearchCast]
  );

  const getTypeFilter = (type: MediaType) => {
    if (type === 'Film') return 'type:movie';
    if (type === 'TV Series') return 'type:show';
    return 'type:game';
  };

  const handleDeleteMedia = () => {
    setConfirmDialog({ kind: 'delete-media' });
  };

  const executeDeleteMedia = async () => {
    setConfirmDialog(null);
    setIsDeletingMedia(true);
    try {
      await dbService.deleteMedia(currentMedia.id);
      window.dispatchEvent(new CustomEvent('library-scanned'));
      onBack();
    } catch (err) {
      console.error('Failed to delete media:', err);
      setIsDeletingMedia(false);
      setConfirmDialog({ kind: 'error', message: 'Could not delete this item. Please try again.' });
    }
  };

  const [isDesktopLayout, setIsDesktopLayout] = useState(typeof window !== 'undefined' && window.innerWidth >= SIDEBAR_BREAKPOINT);
  const { pagePadding: sidebarPadding } = useSidebarPadding(isCollapsed, sidebarHideEnabled);
  const [isSidebarHovered, setIsSidebarHovered] = useState(false);

  useEffect(() => {
    let leaveTimer: ReturnType<typeof setTimeout> | null = null;
    const sidebar = document.querySelector<HTMLElement>('[data-media-sidebar]');
    const triggerZone = document.querySelector<HTMLElement>('.mdv-sidebar-trigger-zone');

    const handleMouseEnter = () => {
      if (leaveTimer) {
        clearTimeout(leaveTimer);
        leaveTimer = null;
      }
      setIsSidebarHovered(true);
    };

    const handleMouseLeave = () => {
      if (leaveTimer) clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => {
        setIsSidebarHovered(false);
        leaveTimer = null;
      }, 200);
    };

    sidebar?.addEventListener('mouseenter', handleMouseEnter);
    sidebar?.addEventListener('mouseleave', handleMouseLeave);
    triggerZone?.addEventListener('mouseenter', handleMouseEnter);
    triggerZone?.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      if (leaveTimer) clearTimeout(leaveTimer);
      sidebar?.removeEventListener('mouseenter', handleMouseEnter);
      sidebar?.removeEventListener('mouseleave', handleMouseLeave);
      triggerZone?.removeEventListener('mouseenter', handleMouseEnter);
      triggerZone?.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, []);

  const backButtonMarginLeft = isDesktopLayout
    ? (isSidebarHovered
        ? (isCollapsed ? '5rem' : '17rem')
        : (sidebarPadding && sidebarPadding !== '1rem' ? `calc(${sidebarPadding} - 1rem)` : '0px'))
    : '0px';

  useEffect(() => {
    const handleResize = () => {
      const isDesktop = window.innerWidth >= SIDEBAR_BREAKPOINT;
      setIsDesktopLayout(current => current === isDesktop ? current : isDesktop);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useLayoutEffect(() => {
    if (isTransitioning) return;
    const page = pageRef.current;
    const sidebar = document.querySelector<HTMLElement>('[data-media-sidebar]');
    if (!page || !sidebar) return;

    let animationFrame = 0;
    const updateContentPositions = () => {
      animationFrame = 0;
      const isSidebarVisible = !sidebarHideEnabled;
      const sidebarRight = window.innerWidth >= SIDEBAR_BREAKPOINT && isSidebarVisible
        ? Math.max(0, sidebar.getBoundingClientRect().right)
        : 0;
      const content = page.querySelectorAll<HTMLElement>('[data-sidebar-aware]');

      const shifts = Array.from(content, element => {
        const previousShift = Number.parseFloat(element.style.getPropertyValue('--mdv-sidebar-overlap-shift')) || 0;
        const naturalLeft = element.getBoundingClientRect().left
          - previousShift
          + (Number.parseFloat(window.getComputedStyle(element).paddingLeft) || 0);
        return {
          element,
          previousShift,
          nextShift: Math.max(0, sidebarRight + 24 - naturalLeft)
        };
      });

      shifts.forEach(({ element, previousShift, nextShift }) => {
        if (Math.abs(nextShift - previousShift) < 0.1) return;
        if (nextShift === 0) {
          element.style.removeProperty('--mdv-sidebar-overlap-shift');
        } else {
          element.style.setProperty('--mdv-sidebar-overlap-shift', `${nextShift}px`);
        }
      });
    };
    const scheduleUpdate = () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(updateContentPositions);
    };

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(page);
    resizeObserver.observe(sidebar);
    sidebar.addEventListener('transitionend', scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate);
    updateContentPositions();

    return () => {
      resizeObserver.disconnect();
      sidebar.removeEventListener('transitionend', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      if (animationFrame) cancelAnimationFrame(animationFrame);
    };
  }, [isTransitioning, sidebarHideEnabled]);
  const [selectedEpFiles, setSelectedEpFiles] = useState<Record<string, string>>({});
  const [activeEpMenu, setActiveEpMenu] = useState<string | null>(null);
  const [linkEpTarget, setLinkEpTarget] = useState<{ season: number; episode: number } | null>(null);
  const [selectedFileToLink, setSelectedFileToLink] = useState<string>('');

  const artworkCandidates = [
    customBackdrop ? (getHighQualityBackdropUrl(customBackdrop) || customBackdrop) : undefined,
    showBackdropPicker ? (getHighQualityBackdropUrl(artwork.backdrop) || artwork.backdrop) : undefined,
    getHighQualityBackdropUrl(lastWatchedEpisodeArtwork.still),
    getHighQualityBackdropUrl(lastWatchedEpisodeArtwork.seasonPoster),
    getHighQualityBackdropUrl(artwork.backdrop) || artwork.backdrop,
    getHighQualityBackdropUrl(initialBackdrop) || initialBackdrop,
    artwork.poster
  ].filter((source): source is string => Boolean(source));
  const artworkSource = artworkCandidates.find(source => !failedBackdropSources.includes(source));
  const isBackdrop = [customBackdrop, artwork.backdrop].some(source =>
    !!source && getHighQualityBackdropUrl(source) === artworkSource
  );
  const mobileBackdropSource = useAndroidHeader && isBackdrop && artworkSource
    ? resizeTmdbArtwork(artworkSource, 'w1280')
    : undefined;
  const backdropImageSource = mobileBackdropSource && !failedBackdropSources.includes(mobileBackdropSource)
    ? mobileBackdropSource : artworkSource;
  const isPoster = artworkSource === artwork.poster ||
    artworkSource === getHighQualityBackdropUrl(lastWatchedEpisodeArtwork.seasonPoster);
  const isEpisodeStill = artworkSource === getHighQualityBackdropUrl(lastWatchedEpisodeArtwork.still);
  const accentImageSource = useAndroidHeader && artworkSource
    ? (isPoster ? resizeTmdbArtwork(artworkSource, 'w185')
      : isBackdrop || isEpisodeStill ? resizeTmdbArtwork(artworkSource, 'w300') : artworkSource)
    : artworkSource;

  useEffect(() => {
    const needsMetadataRefresh = currentMedia.metadata_source === 'Notion Import'
      && !currentMedia.metadata_refreshed_at;
    if (!needsMetadataRefresh || isRefreshingMetadata || metadataRefreshStartedFor.current === currentMedia.id) return;

    metadataRefreshStartedFor.current = currentMedia.id;
    void handleManualMetadataRefresh();
  }, [
    currentMedia.id,
    currentMedia.metadata_source,
    currentMedia.metadata_refreshed_at,
    handleManualMetadataRefresh,
    isRefreshingMetadata
  ]);

  useEffect(() => {
    setFailedBackdropSources([]);
    setCustomBackdrop(null);
  }, [currentMedia.id]);

 // Resolve the accent color based on the current artwork source
  const accentColorForPage = (calculatedAccent && calculatedAccent.src === artworkSource
    ? calculatedAccent.color
    : undefined)
    || currentMedia.accent_color;

  const handleDominantColorCalculated = useCallback((color: string) => {
    if (!artworkSource) return;
    setCalculatedAccent({ src: artworkSource, color });
    onAccentColorChange?.(color);

    if (color === currentMedia.accent_color) return;

    try {
      void dbService.saveMedia({
        ...currentMedia,
        accent_color: color,
        updated_at: new Date().toISOString()
      }).then(() => {
        window.dispatchEvent(new CustomEvent('library-scanned'));
      }).catch(error => console.error('Failed to save calculated accent color:', error));
    } catch (error) {
      console.error('Failed to save calculated accent color:', error);
    }
  }, [currentMedia, artworkSource, onAccentColorChange]);

  const detailAccentColor = accentColorForPage || accentColorOverride;
  const theme = getMediaTheme(detailAccentColor);

  // Season accordion state
  const [expandedSeason, setExpandedSeason] = useState<number | null>(1);
  const [isHistoryCollapsed, setIsHistoryCollapsed] = useState(false);
  const [isGameSessionsCollapsed, setIsGameSessionsCollapsed] = useState(false);
  const [liveSessionTickMs, setLiveSessionTickMs] = useState(() => Date.now());
  const windowActive = useWindowActive();
  const activeSessionAnchorRef = useRef<{ sessionId: string; baseSeconds: number; receivedAtMs: number } | null>(null);

  useEffect(() => {
    if (!activeGameSession) {
      activeSessionAnchorRef.current = null;
      return;
    }
    activeSessionAnchorRef.current = {
      sessionId: activeGameSession.id,
      baseSeconds: activeGameSession.totalDurationSeconds,
      receivedAtMs: Date.now(),
    };
  }, [activeGameSession]);

  useEffect(() => {
    if (!activeGameSession || !windowActive) return;
    setLiveSessionTickMs(Date.now());
    const id = setInterval(() => setLiveSessionTickMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeGameSession?.id, windowActive]);

  const liveSessionDurationSeconds = useMemo(() => {
    if (!activeGameSession) return 0;
    const anchor = activeSessionAnchorRef.current;
    if (!anchor || anchor.sessionId !== activeGameSession.id) {
      return activeGameSession.totalDurationSeconds;
    }
    const extraSecs = Math.max(0, (liveSessionTickMs - anchor.receivedAtMs) / 1000);
    return anchor.baseSeconds + Math.min(extraSecs, 6);
  }, [activeGameSession, liveSessionTickMs]);

  const gamePlaytimeStats = useMemo(() => {
    let totalSeconds = 0;
    let foregroundSeconds = 0;
    let latestIso: string | undefined;
    for (const s of gameSessions) {
      if (activeGameSession && s.id === activeGameSession.id) continue;
      totalSeconds += s.total_duration_seconds || 0;
      foregroundSeconds += s.foreground_duration_seconds || 0;
      const candidate = s.ended_at || s.last_heartbeat || s.started_at;
      if (!latestIso || candidate > latestIso) latestIso = candidate;
    }
    if (activeGameSession) {
      totalSeconds += liveSessionDurationSeconds;
      foregroundSeconds += activeGameSession.foregroundDurationSeconds || 0;
      const candidate = activeGameSession.lastHeartbeat || activeGameSession.startedAt;
      if (!latestIso || candidate > latestIso) latestIso = candidate;
    }
    return {
      totalSeconds,
      foregroundSeconds,
      sessionCount: gameSessions.length + (activeGameSession && !gameSessions.some(s => s.id === activeGameSession.id) ? 1 : 0),
      lastPlayedIso: latestIso,
    };
  }, [gameSessions, activeGameSession, liveSessionDurationSeconds]);

  // Local launcher & modals state
  const [showAddHistoryModal, setShowAddHistoryModal] = useState(false);
  const [editingHistory, setEditingHistory] = useState<MediaHistory | null>(null);
  const [newStatus, setNewStatus] = useState<MediaStatus>('Finished');
  const [newScore, setNewScore] = useState<number | ''>(4);
  const [newContext, setNewContext] = useState<string>('Rewatch');
  const [newThoughts, setNewThoughts] = useState<string>('');
  const [newStartedAt, setNewStartedAt] = useState('');
  const [newCompletedAt, setNewCompletedAt] = useState('');
  const [historyError, setHistoryError] = useState('');

  const [showFilePickerModal, setShowFilePickerModal] = useState(false);
  const [editingLocalFile, setEditingLocalFile] = useState<LocalFile | null>(null);
  const [customPath, setCustomPath] = useState('');
  const [filePathError, setFilePathError] = useState('');
  const [isSavingFilePath, setIsSavingFilePath] = useState(false);
  const [fileMatchToReview, setFileMatchToReview] = useState<AmbiguousFileMatch | null>(null);
  const [reviewFileId, setReviewFileId] = useState('');
  const localFilesSectionRef = useRef<HTMLElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const { scanningType, scanProgressCount, scanResult, scanError, pickAndScan, scanWebFiles,
    reviewMatch, isReviewing } = useLibraryScanner();
  const folderScanTarget = currentMedia.type === 'TV Series'
    ? { mediaId: currentMedia.id, preferParsedEpisodes: true }
    : undefined;

  const scanLocalFolder = () => {
    if (isTauri()) void pickAndScan('folder', currentMedia.type, folderScanTarget);
    else folderInputRef.current?.click();
  };

  const activeLocalFile = localFiles.find(lf => lf.exists);
  const isAvailableLocally = Boolean(activeLocalFile);
  const unavailableLocalFile = localFiles.find(lf => localFileStatus(lf) === 'missing') ??
    localFiles.find(lf => !lf.exists);

  const [localDeviceInfo, setLocalDeviceInfo] = useState<LocalDeviceInfo | null>(null);
  const [peerSnapshot,setPeerSnapshot] = useState<{id:string;peers:RemotePeerAvailability[]}>(()=>({
    id:currentMedia.id,peers:syncEngine.cachedPeersFor(currentMedia.id)
  }));
  const peerAvailabilities = useMemo(()=>peerSnapshot.id===currentMedia.id ? peerSnapshot.peers :
    syncEngine.cachedPeersFor(currentMedia.id),[peerSnapshot,currentMedia.id]);
  const [isScanningPeers, setIsScanningPeers] = useState(false);
  const [remoteToast, setRemoteToast] = useState<string | null>(null);
  const [playOnDeviceTarget, setPlayOnDeviceTarget] = useState<{
    file?: LocalFile;
    season?: number;
    episode?: number;
    episodeTitle?: string;
    position?: number;
  } | null>(null);

  const peerQueryGeneration = useRef(0);
  const refreshPeerAvailabilities = useCallback(async () => {
    const generation = ++peerQueryGeneration.current;
    setIsScanningPeers(true);
    try {
      const [localInfo] = await Promise.all([
        syncEngine.getLocalDeviceInfo(),
        syncEngine.queryAllPeersMediaFiles(currentMedia.id, results => {
          if (generation === peerQueryGeneration.current) setPeerSnapshot({id:currentMedia.id,peers:results});
        }),
      ]);
      if (generation === peerQueryGeneration.current) setLocalDeviceInfo(localInfo);
    } catch {
      if (generation === peerQueryGeneration.current) setPeerSnapshot({id:currentMedia.id,peers:[]});
    } finally {
      if (generation === peerQueryGeneration.current) setIsScanningPeers(false);
    }
  }, [currentMedia.id]);

  useEffect(() => {
    if (currentMedia.type === 'VideoGame') return;
    void refreshPeerAvailabilities();
    let timer:ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer=setTimeout(()=>void refreshPeerAvailabilities(),250);
    };
    window.addEventListener('veyview:inventory',refresh);
    window.addEventListener('veyview:peer-address',refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('veyview:inventory',refresh);
      window.removeEventListener('veyview:peer-address',refresh);
      peerQueryGeneration.current++;
    };
  }, [currentMedia.type, refreshPeerAvailabilities]);

  const findMatchingPeerFile = useCallback(
    (files: RemoteMediaFileInfo[], season?: number, episode?: number): RemoteMediaFileInfo | undefined => {
      if (!files.length) return undefined;
      if (season !== undefined && episode !== undefined && season >= 0 && episode > 0) {
        return files.find(
          f =>
            Number(f.season) === Number(season) &&
            Number(f.episode) <= Number(episode) &&
            Number(f.end_episode ?? f.episode) >= Number(episode)
        );
      }
      return files[0];
    },
    []
  );

  const remoteSyntheticFiles = useMemo<LocalFile[]>(() => {
    const out: LocalFile[] = [];
    const seenEpisodeKeys = new Set<string>();
    for (const peer of peerAvailabilities) {
      if (!peer.online && !peer.checking) continue;
      for (const rf of peer.files) {
        if (rf.media_id !== currentMedia.id) continue;
        const epKey = rf.season !== undefined && rf.episode !== undefined
          ? `${rf.season}_${rf.episode}`
          : rf.id;
        if (seenEpisodeKeys.has(epKey)) continue;
        seenEpisodeKeys.add(epKey);
        out.push({
          id: rf.id,
          media_id: currentMedia.id,
          remoteOwnerId: peer.device.device_id,
          path: rf.filename,
          filename: rf.filename,
          extension: rf.extension,
          size: rf.size,
          discovered_at: '',
          last_seen_at: '',
          exists: true,
          file_type: (rf.file_type as LocalFile['file_type']) || 'movie',
          parsed_title: rf.parsed_title ?? undefined,
          parsed_year: rf.parsed_year ?? undefined,
          season: rf.season ?? undefined,
          episode: rf.episode ?? undefined,
          end_episode: rf.end_episode ?? undefined,
          remote_subtitles: rf.subtitles,
        });
      }
    }
    return out;
  }, [peerAvailabilities, currentMedia.id]);

  const allPlayableFiles = useMemo<LocalFile[]>(() => {
    const localEpisodeKeys = new Set<string>();
    for (const lf of localFiles) {
      if (!lf.exists) continue;
      if (lf.season !== undefined && lf.episode !== undefined) {
        localEpisodeKeys.add(`${lf.season}_${lf.episode}`);
      }
    }
    const remoteOnly = remoteSyntheticFiles.filter(rf => {
      if (rf.season !== undefined && rf.episode !== undefined) {
        return !localEpisodeKeys.has(`${rf.season}_${rf.episode}`);
      }
      return !localFiles.some(lf => lf.exists);
    });
    return [...localFiles, ...remoteOnly];
  }, [localFiles, remoteSyntheticFiles]);

  const getSavedPositionFor = useCallback(
    async (seasonNum: number, episodeNum: number): Promise<number> => {
      const s = currentMedia.type === 'TV Series' ? seasonNum : 0;
      const e = currentMedia.type === 'TV Series' ? episodeNum : 0;
      const inMem = allProgress.find(
        p => Number(p.season || 0) === Number(s) && Number(p.episode || 0) === Number(e)
      );
      if (inMem) {
        return !isPlaybackCompleted(inMem, episodeOutros.get(`${s}_${e}`)) && inMem.position_seconds > 0
          ? inMem.position_seconds : 0;
      }
      const fromDb = await dbService.getPlaybackProgress(currentMedia.id, s, e).catch(() => null);
      return fromDb && !fromDb.is_completed && fromDb.position_seconds > 0 ? fromDb.position_seconds : 0;
    },
    [allProgress, currentMedia.id, currentMedia.type, episodeOutros]
  );

  const handleStreamRemoteFile = async (
    peer: RemotePeerAvailability,
    remoteFile: RemoteMediaFileInfo,
    seasonNum?: number,
    episodeNum?: number,
    epTitle?: string,
    positionSeconds?: number
  ) => {
    const generation = peerQueryGeneration.current;
    try {
      remoteFile = await syncEngine.preparePeerFile(peer.device.device_id, currentMedia.id, remoteFile.id);
    } catch {
      if (generation === peerQueryGeneration.current) setRemoteToast('The selected source file is unavailable.');
      return;
    }
    if (generation !== peerQueryGeneration.current || !remoteFile.streamUrl) return;
    const resolvedSeason = seasonNum ?? remoteFile.season ?? 0;
    const resolvedEpisode = episodeNum ?? remoteFile.episode ?? 0;
    const matchedSeason = currentMedia.seasons?.find(s => Number(s.season_number) === Number(resolvedSeason));
    const matchedEpisode = matchedSeason?.episodes?.find(e => Number(e.episode_number) === Number(resolvedEpisode));
    const resolvedPosition =
      positionSeconds !== undefined
        ? positionSeconds
        : await getSavedPositionFor(resolvedSeason, resolvedEpisode);

    const syntheticFile: LocalFile = {
      id: remoteFile.id,
      media_id: currentMedia.id,
      remoteOwnerId: peer.device.device_id,
      path: remoteFile.streamUrl,
      filename: remoteFile.filename,
      extension: remoteFile.extension,
      size: remoteFile.size,
      discovered_at: '',
      last_seen_at: '',
      exists: true,
      file_type: (remoteFile.file_type as LocalFile['file_type']) || 'movie',
      parsed_title: remoteFile.parsed_title ?? undefined,
      parsed_year: remoteFile.parsed_year ?? undefined,
      season: remoteFile.season ?? undefined,
      episode: remoteFile.episode ?? undefined,
      end_episode: remoteFile.end_episode ?? undefined,
      remote_subtitles: remoteFile.subtitles,
    };

    setActivePlayerSession({
      file: syntheticFile,
      season: resolvedSeason,
      episode: resolvedEpisode,
      position: resolvedPosition,
      title: epTitle || matchedEpisode?.name || remoteFile.parsed_title || `${remoteFile.filename} (${peer.device.device_name})`,
      previewFrame: null,
      previewSourceRect: null,
      logoSourceRect: getLogoSourceRect(),
      subtitleSourceRect: getSubtitleSourceRect(),
    });
  };

  const handleTriggerRemotePlay = async (
    peer: RemotePeerAvailability,
    remoteFile?: RemoteMediaFileInfo,
    seasonNum?: number,
    episodeNum?: number,
    positionSeconds?: number,
    localSourceFile?: LocalFile,
    epTitle?: string,
    ownerDeviceId?: string
  ) => {
    const resolvedSeason = seasonNum ?? remoteFile?.season ?? localSourceFile?.season ?? 0;
    const resolvedEpisode = episodeNum ?? remoteFile?.episode ?? localSourceFile?.episode ?? 0;
    const resolvedPosition =
      positionSeconds !== undefined
        ? positionSeconds
        : await getSavedPositionFor(resolvedSeason, resolvedEpisode);

    const response = await syncEngine.triggerRemotePlay(peer.device.device_id, {
      mediaId: currentMedia.id,
      fileId: remoteFile?.id ?? localSourceFile?.id,
      ownerDeviceId: ownerDeviceId ?? (!remoteFile && localSourceFile ? localDeviceInfo?.deviceId : undefined),
      season: resolvedEpisode ? resolvedSeason : undefined,
      episode: resolvedEpisode || undefined,
      position: resolvedPosition,
      ...(!remoteFile && localSourceFile?.exists
        ? {
            localFilePath: localSourceFile.path,
            filename: localSourceFile.filename,
            extension: localSourceFile.extension,
            size: localSourceFile.size,
            fileType: localSourceFile.file_type,
            title: epTitle || localSourceFile.parsed_title || currentMedia.title,
          }
        : {}),
    });
    setRemoteToast(`Playback requested on ${peer.device.device_name}`);
    if (response.requestId) {
      await syncEngine.waitForPlayback(peer.device.device_id,response.requestId);
      setRemoteToast(`Playing on ${peer.device.device_name}`);
    }
    setTimeout(() => setRemoteToast(null), 4000);
  };
  const localResumeTarget = getResumeTarget();
  const effectiveResumeTarget = useMemo(() => {
    if (!remoteSyntheticFiles.length || (currentMedia.type !== 'TV Series' && localResumeTarget)) {
      return localResumeTarget;
    }
    const availableTarget = calculateResumeTarget(
      currentMedia, [...localFiles, ...remoteSyntheticFiles], allProgress, historyList, allSkipSegments
    );
    return availableTarget?.hasSavedProgress ? availableTarget : localResumeTarget ?? availableTarget;
  }, [localResumeTarget, remoteSyntheticFiles, localFiles, currentMedia, allProgress, historyList, allSkipSegments]);
  const resumePeer = effectiveResumeTarget && peerAvailabilities.find(peer =>
    peer.device.device_id === effectiveResumeTarget.file.remoteOwnerId
  );
  const resumeTarget = resumePeer ? null : effectiveResumeTarget;
  const [isHoveringPlay, setIsHoveringPlay] = useState(false);
  const [hoveredEpisodePlay, setHoveredEpisodePlay] = useState<{
    season: number;
    episode: number;
    filePath?: string;
    position: number;
  } | null>(null);
  const [capturedResumeFrame, setCapturedResumeFrame] = useState<{ path: string; position: number; frame: string } | null>(null);
  const [capturedHoveredEpisodeFrame, setCapturedHoveredEpisodeFrame] = useState<{
    path: string;
    position: number;
    frame: string;
  } | null>(null);
  const [displayedEpisodeCover, setDisplayedEpisodeCover] = useState<string | null>(null);
  const [displayedEpisodeSubtitle, setDisplayedEpisodeSubtitle] = useState<string | null>(null);
  const [isInstantPreviewFade, setIsInstantPreviewFade] = useState(false);
  const lastPreviewHoverEndRef = useRef<number | null>(null);
  const [isPreviewLoopReady, setIsPreviewLoopReady] = useState(false);
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
  const [isPreviewVideoPlaying, setIsPreviewVideoPlaying] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const hoverResumeFrame = capturedResumeFrame && capturedResumeFrame.path === resumeTarget?.file.path &&
    capturedResumeFrame.position === resumeTarget.position ? capturedResumeFrame.frame : null;

  const hoveredEpisodeResumeFrame =
    hoveredEpisodePlay &&
    hoveredEpisodePlay.position > 0 &&
    hoveredEpisodePlay.filePath &&
    capturedHoveredEpisodeFrame &&
    capturedHoveredEpisodeFrame.path === hoveredEpisodePlay.filePath &&
    capturedHoveredEpisodeFrame.position === hoveredEpisodePlay.position
      ? capturedHoveredEpisodeFrame.frame
      : null;

  const getEpisodeCoverUrl = useCallback((seasonNumber?: number, episodeNumber?: number): string | null => {
    if (currentMedia.type !== 'TV Series' || !seasonNumber || !episodeNumber) return null;
    const season = currentMedia.seasons?.find(s => Number(s.season_number) === Number(seasonNumber));
    const episode = season?.episodes?.find(e => Number(e.episode_number) === Number(episodeNumber));
    const rawStill = episode?.still_path;
    if (!rawStill) return null;
    const hqStill = getHighQualityBackdropUrl(rawStill) || rawStill;
    return failedBackdropSources.includes(hqStill) ? null : hqStill;
  }, [currentMedia.type, currentMedia.seasons, failedBackdropSources]);

  const activeHoverEpisodeCover = useMemo(() => {
    if (hoveredEpisodePlay && hoveredEpisodePlay.position <= 0) {
      return getEpisodeCoverUrl(hoveredEpisodePlay.season, hoveredEpisodePlay.episode);
    }
    if (
      isHoveringPlay &&
      effectiveResumeTarget &&
      !effectiveResumeTarget.hasSavedProgress &&
      effectiveResumeTarget.position <= 0 &&
      effectiveResumeTarget.season > 0 &&
      effectiveResumeTarget.episode > 0
    ) {
      return getEpisodeCoverUrl(effectiveResumeTarget.season, effectiveResumeTarget.episode);
    }
    return null;
  }, [hoveredEpisodePlay, isHoveringPlay, effectiveResumeTarget, getEpisodeCoverUrl]);

  const activeEpisodeSubtitle = useMemo(() => {
    if (currentMedia.type !== 'TV Series') return null;
    let seasonNum = 0;
    let episodeNum = 0;
    let episodeName: string | undefined;

    if (hoveredEpisodePlay && hoveredEpisodePlay.season > 0 && hoveredEpisodePlay.episode > 0) {
      seasonNum = hoveredEpisodePlay.season;
      episodeNum = hoveredEpisodePlay.episode;
      const matchedSeason = currentMedia.seasons?.find(s => Number(s.season_number) === Number(seasonNum));
      const matchedEpisode = matchedSeason?.episodes?.find(e => Number(e.episode_number) === Number(episodeNum));
      episodeName = matchedEpisode?.name;
    } else if (isHoveringPlay && effectiveResumeTarget && effectiveResumeTarget.season > 0 && effectiveResumeTarget.episode > 0) {
      seasonNum = effectiveResumeTarget.season;
      episodeNum = effectiveResumeTarget.episode;
      const matchedSeason = currentMedia.seasons?.find(s => Number(s.season_number) === Number(seasonNum));
      const matchedEpisode = matchedSeason?.episodes?.find(e => Number(e.episode_number) === Number(episodeNum));
      episodeName = effectiveResumeTarget.title || matchedEpisode?.name;
    } else {
      return null;
    }

    const padS = String(seasonNum).padStart(2, '0');
    const padE = String(episodeNum).padStart(2, '0');
    return `S${padS}E${padE}${episodeName ? ` - ${episodeName}` : ''}`;
  }, [currentMedia.type, currentMedia.seasons, hoveredEpisodePlay, isHoveringPlay, effectiveResumeTarget]);

  useEffect(() => {
    if (activeEpisodeSubtitle) {
      setDisplayedEpisodeSubtitle(activeEpisodeSubtitle);
    }
  }, [activeEpisodeSubtitle]);

  useEffect(() => {
    if (activeHoverEpisodeCover) {
      setDisplayedEpisodeCover(activeHoverEpisodeCover);
    }
  }, [activeHoverEpisodeCover]);

  useEffect(() => {
    setIsHoveringPlay(false);
    setHoveredEpisodePlay(null);
    setDisplayedEpisodeCover(null);
    setDisplayedEpisodeSubtitle(null);
    setIsInstantPreviewFade(false);
    lastPreviewHoverEndRef.current = null;
  }, [currentMedia.id]);

  const previewFrameToShow =
    activePlayerSession?.previewFrame ||
    hoveredEpisodeResumeFrame ||
    (resumeTarget && resumeTarget.position > 0 ? hoverResumeFrame : null);
  const isShowingResumePreview = Boolean(
    activePlayerSession?.previewFrame ||
    hoveredEpisodeResumeFrame ||
    (isHoveringPlay && hoverResumeFrame && resumeTarget && resumeTarget.position > 0)
  );
  const isHoveringBackdropPreview = Boolean(
    !activePlayerSession &&
    (
      Boolean(activeHoverEpisodeCover) ||
      Boolean(hoveredEpisodeResumeFrame) ||
      (isHoveringPlay && Boolean(hoverResumeFrame) && Boolean(resumeTarget && resumeTarget.position > 0))
    )
  );

  const handlePreviewHoverStart = useCallback(() => {
    const now = Date.now();
    const withinWindow =
      lastPreviewHoverEndRef.current !== null && now - lastPreviewHoverEndRef.current <= 2000;
    setIsInstantPreviewFade(withinWindow);
  }, []);

  const handlePreviewHoverEnd = useCallback(() => {
    if (isHoveringBackdropPreview) {
      lastPreviewHoverEndRef.current = Date.now();
    }
    setIsInstantPreviewFade(false);
  }, [isHoveringBackdropPreview]);

  const hoverPreviewTarget = useMemo(() => {
    if (!isHoveringBackdropPreview || currentMedia.type === 'VideoGame') return null;
    if (hoveredEpisodePlay?.filePath && hoveredEpisodePlay.position > 0) {
      return {
        filePath: hoveredEpisodePlay.filePath,
        startTime: hoveredEpisodePlay.position,
      };
    }
    if (isHoveringPlay && resumeTarget?.file?.path && resumeTarget.hasSavedProgress && resumeTarget.position > 0) {
      return {
        filePath: resumeTarget.file.path,
        startTime: resumeTarget.position,
      };
    }
    return null;
  }, [
    isHoveringBackdropPreview,
    currentMedia.type,
    hoveredEpisodePlay?.filePath,
    hoveredEpisodePlay?.position,
    isHoveringPlay,
    resumeTarget?.file?.path,
    resumeTarget?.hasSavedProgress,
    resumeTarget?.position,
  ]);

  useEffect(() => {
    setIsPreviewLoopReady(false);
    if (!hoverPreviewTarget) return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fadeDurationMs = prefersReducedMotion ? 0 : isInstantPreviewFade ? 750 : 1850;
    const timer = setTimeout(() => {
      setIsPreviewLoopReady(true);
    }, fadeDurationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [hoverPreviewTarget?.filePath, hoverPreviewTarget?.startTime, isInstantPreviewFade]);

  useEffect(() => {
    setIsPreviewVideoPlaying(false);
    if (!isPreviewLoopReady || !hoverPreviewTarget || !isTauri()) {
      setPreviewVideoUrl(null);
      return;
    }
    let isCancelled = false;
    void invoke<string>('get_video_stream_url', { filePath: hoverPreviewTarget.filePath })
      .then(url => {
        if (!isCancelled) {
          setPreviewVideoUrl(url);
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setPreviewVideoUrl(null);
        }
      });
    return () => {
      isCancelled = true;
      const video = previewVideoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [isPreviewLoopReady, hoverPreviewTarget?.filePath, hoverPreviewTarget?.startTime]);

  useEffect(() => {
    if (!hoveredEpisodePlay || hoveredEpisodePlay.position <= 0 || !hoveredEpisodePlay.filePath) {
      setCapturedHoveredEpisodeFrame(null);
      return;
    }
    const { filePath, position } = hoveredEpisodePlay;
    const cached = getCachedVideoFrame(filePath, position);
    if (cached) {
      setCapturedHoveredEpisodeFrame({ path: filePath, position, frame: cached });
      return;
    }
    let isCancelled = false;
    void captureVideoFrameAtTime(filePath, position).then(frame => {
      if (!isCancelled && frame) {
        setCapturedHoveredEpisodeFrame({ path: filePath, position, frame });
      }
    });
    return () => {
      isCancelled = true;
    };
  }, [hoveredEpisodePlay?.filePath, hoveredEpisodePlay?.position]);

  useEffect(() => {
    if (!resumeTarget || !resumeTarget.hasSavedProgress || resumeTarget.position <= 0 || !resumeTarget.file?.path) {
      setCapturedResumeFrame(null);
      return;
    }
    let isCancelled = false;
    const { file: { path }, position } = resumeTarget;
    void captureVideoFrameAtTime(path, position).then(frame => {
      if (!isCancelled && frame) {
        setCapturedResumeFrame({ path, position, frame });
      }
    });
    return () => {
      isCancelled = true;
    };
  }, [resumeTarget?.file?.path, resumeTarget?.position, resumeTarget?.hasSavedProgress]);

  const handleTriggerPlay = async (
    targetFile?: LocalFile, startFromBeginning = false, episodeTitle?: string,
    episodeContext?: { season?: number; episode?: number }
  ) => {
    const targetSeason = targetFile ? (episodeContext?.season ?? targetFile.season ?? 0) : (effectiveResumeTarget?.season ?? 0);
    const targetEpisode = targetFile ? (episodeContext?.episode ?? targetFile.episode ?? 0) : (effectiveResumeTarget?.episode ?? 0);
    const matchedSeason = currentMedia.seasons?.find(s => Number(s.season_number) === Number(targetSeason));
    const matchedEpisode = matchedSeason?.episodes?.find(e => Number(e.episode_number) === Number(targetEpisode));
    const resolvedFallbackTitle = matchedEpisode?.name;

    const savedPosition = targetFile && !startFromBeginning
      ? await getSavedPositionFor(targetSeason, targetEpisode)
      : 0;

    const target: {
      file: LocalFile;
      season: number;
      episode: number;
      position: number;
      label: string;
      hasSavedProgress: boolean;
      title?: string;
    } | null = targetFile ? {
      file: targetFile,
      season: targetSeason,
      episode: targetEpisode,
      position: startFromBeginning ? 0 : savedPosition,
      label: savedPosition > 0 ? 'Resume' : 'Play',
      hasSavedProgress: savedPosition > 0,
      title: episodeTitle || resolvedFallbackTitle
    } : (effectiveResumeTarget ? {
      ...effectiveResumeTarget,
      title: effectiveResumeTarget.title || resolvedFallbackTitle
    } : null);

    if (!target) {
      if (activeLocalFile) handlePlayFile(activeLocalFile);
      return;
    }

    if (target.file.remoteOwnerId) {
      const peer = peerAvailabilities.find(p => p.device.device_id === target.file.remoteOwnerId);
      const file = peer?.files.find(f => f.id === target.file.id);
      if (peer && file) await handleStreamRemoteFile(peer, file, target.season, target.episode, target.title,
        startFromBeginning ? 0 : target.position);
      return;
    }
    if (currentMedia.type === 'VideoGame' || playerModeSetting === 'os_default') {
      await handlePlayFile(target.file);
    } else {
      const isResumePreview = target.file.path === resumeTarget?.file.path && target.position === resumeTarget.position;
      const frame = startFromBeginning ? null :
        ((isResumePreview && hoverResumeFrame) || getCachedVideoFrame(target.file.path, target.position));
      const rawRect = (!fillVideoToScreen && frame)
        ? (backdropRef.current?.hasAttribute('data-native-backdrop-scroll')
          ? backdropOverlayRef.current?.getBoundingClientRect() || null
          : resumeBackdropImgRef.current?.getBoundingClientRect() || backdropRef.current?.getBoundingClientRect() || null)
        : null;
      const previewSourceRect = rawRect && rawRect.width > 0 && rawRect.height > 0
        ? { left: rawRect.left, top: rawRect.top, width: rawRect.width, height: rawRect.height }
        : null;
      setActivePlayerSession({
        file: target.file,
        season: target.season,
        episode: target.episode,
        position: startFromBeginning ? 0 : target.position,
        title: target.title || resolvedFallbackTitle || target.file.parsed_title || target.file.filename,
        previewFrame: frame,
        previewSourceRect,
        logoSourceRect: getLogoSourceRect(),
        subtitleSourceRect: getSubtitleSourceRect()
      });
    }
  };

  useEffect(() => {
    if (remoteCommand && remoteCommand.mediaId !== currentMedia.id) return;
    const autoPlayKey = autoPlayRemoteFile
      ? `remote:${autoPlayRemoteFile.path}`
      : autoPlayFileId || (autoPlayOnOpen ? 'resume' : null);
    if (!autoPlayKey) {
      handledAutoPlayKey.current = null;
      return;
    }
    if (handledAutoPlayKey.current === autoPlayKey) return;
    if (autoPlayRemoteFile) {
      handledAutoPlayKey.current = autoPlayKey;
      void (async () => {
        const savedPos = await getSavedPositionFor(autoPlayRemoteFile.season || 0, autoPlayRemoteFile.episode || 0);
        const startPos = autoPlayPosition ?? savedPos;
        setActivePlayerSession({
          file: autoPlayRemoteFile,
          season: autoPlayRemoteFile.season || 0,
          episode: autoPlayRemoteFile.episode || 0,
          position: startPos,
          title: autoPlayRemoteFile.parsed_title || autoPlayRemoteFile.filename,
          previewFrame: null,
          previewSourceRect: null,
          logoSourceRect: getLogoSourceRect(),
        });
        onAutoPlayHandled?.();
      })();
      return;
    }
    if (!localFiles.length) return;
    const file = autoPlayFileId ? localFiles.find(localFile => localFile.id === autoPlayFileId) : undefined;
    if (autoPlayFileId && !file) return;
    handledAutoPlayKey.current = autoPlayKey;
    if (autoPlayFileId) {
      if (file?.exists && remoteCommand) {
        setActivePlayerSession({file:{...file,playRequestId:remoteCommand.requestId},season:remoteCommand.season ?? file.season ?? 0,
          episode:remoteCommand.episode ?? file.episode ?? 0,position:autoPlayPosition ?? 0,title:file.parsed_title ?? file.filename,
          previewFrame:null,previewSourceRect:null});
      } else if (file?.exists) void handleTriggerPlay(file);
    } else {
      void handleTriggerPlay();
    }
    onAutoPlayHandled?.();
  }, [autoPlayFileId, autoPlayRemoteFile, autoPlayPosition, autoPlayOnOpen, localFiles, onAutoPlayHandled, handleTriggerPlay, getSavedPositionFor]);

  const hasAutoFocusedPlayForIdRef = useRef<string | null>(null);
  const hasPlayButton = Boolean(effectiveResumeTarget);

  useEffect(() => {
    if (isTransitioning || useAndroidHeader || !hasPlayButton) {
      setIsPlayButtonStuck(false);
      return;
    }
    const playButtonRow = playButtonRowRef.current;
    const heroEl = heroRef.current;
    if (!playButtonRow || !heroEl) return;

    let scrollContainer: HTMLElement | null = playButtonRow.parentElement;
    while (scrollContainer && scrollContainer !== document.body) {
      const overflowY = window.getComputedStyle(scrollContainer).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') break;
      scrollContainer = scrollContainer.parentElement;
    }
    if (!scrollContainer || scrollContainer === document.body) return;

    const updateStickyState = () => {
      const rowStyle = window.getComputedStyle(playButtonRow);
      const stickyTop = parseFloat(rowStyle.top) || 0;
      const marginTop = parseFloat(rowStyle.marginTop) || 0;
      const containerTop = scrollContainer!.getBoundingClientRect().top;
      const naturalTop = heroEl.getBoundingClientRect().bottom + marginTop;
      const isStuck = naturalTop <= containerTop + stickyTop + 0.5;

      setIsPlayButtonStuck(previousState => previousState === isStuck ? previousState : isStuck);
    };

    const resizeObserver = new ResizeObserver(updateStickyState);
    resizeObserver.observe(heroEl);
    resizeObserver.observe(scrollContainer);
    resizeObserver.observe(playButtonRow);
    scrollContainer.addEventListener('scroll', updateStickyState, { passive: true });
    window.addEventListener('resize', updateStickyState);
    updateStickyState();

    return () => {
      resizeObserver.disconnect();
      scrollContainer?.removeEventListener('scroll', updateStickyState);
      window.removeEventListener('resize', updateStickyState);
    };
  }, [isTransitioning, hasPlayButton, useAndroidHeader]);

  // Set up phone scrolling before paint, including during the opening animation.
  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    const page = pageRef.current;
    if (!backdrop || !page || isTvMode) return;

    let scrollContainer = page.parentElement;
    while (scrollContainer && scrollContainer !== document.body) {
      const { overflowY } = getComputedStyle(scrollContainer);
      if (overflowY === 'auto' || overflowY === 'scroll') break;
      scrollContainer = scrollContainer.parentElement;
    }
    if (!scrollContainer || scrollContainer === document.body) return;
    const scroll = scrollContainer;
    const nativeBackdropScroll = CSS.supports('animation-timeline', 'scroll(nearest block)') &&
      CSS.supports('animation-range', '0px 1px');

    const titleFadeDistance = 96;
    let phoneBackdrop = false;
    let minHeight = 0;
    let collapseEnd = 0;
    let touchStartY: number | null = null;
    let pullDistance = 0;
    let wheelTimeout: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let lastHeight = -1;
    let lastPull = -1;
    let lastProgress = -1;
    let lastCompactTitle: HTMLElement | null = null;

    const update = () => {
      frame = 0;
      const scrollTop = Math.max(0, scroll.scrollTop);

      if (phoneBackdrop) {
        if (scrollTop > 1 && pullDistance) {
          touchStartY = null;
          clearTimeout(wheelTimeout);
          pullDistance = 0;
        }
        const height = Math.max(minHeight, PHONE_BACKDROP_CONFIG.INITIAL_HEIGHT -
          scrollTop * PHONE_BACKDROP_CONFIG.SCROLL_SHRINK_RATE);
        const pull = scrollTop <= 1 ? pullDistance : 0;
        if (!nativeBackdropScroll && height !== lastHeight) {
          backdrop.style.height = `${height}px`;
          lastHeight = height;
        }
        if (pull !== lastPull) {
          const zoom = Math.min(PHONE_BACKDROP_CONFIG.MAX_PULL_ZOOM,
            1 + pull * PHONE_BACKDROP_CONFIG.PULL_ZOOM_SENSITIVITY);
          backdrop.style.setProperty('--mdv-backdrop-zoom', String(zoom));
          page.style.setProperty('--mdv-pull-offset', `${Math.min(isAndroid ? 80 : 120, pull * 0.45)}px`);
          lastPull = pull;
        }
      }

      const compactTitle = compactTitleRef.current;
      const heroTitle = heroTitleRef.current;
      const heroTitleLockup = heroTitleLockupRef.current;
      if (compactTitle && heroTitle) {
        if (compactTitle !== lastCompactTitle) {
          lastCompactTitle = compactTitle;
          lastProgress = -1;
        }
        const progress = Math.min(1, Math.max(0, 1 - (collapseEnd - scrollTop) / titleFadeDistance));
        if (progress !== lastProgress) {
          compactTitle.style.setProperty('--mdv-title-progress', String(progress));
          (heroTitleLockup || heroTitle).style.opacity = String(1 - progress);
          lastProgress = progress;
        }
      }
    };

    const queueUpdate = () => {
      if (!frame && (phoneBackdrop || compactTitleRef.current)) frame = requestAnimationFrame(update);
    };

    const measure = () => {
      phoneBackdrop = window.innerWidth < PHONE_BACKDROP_CONFIG.PHONE_BREAKPOINT;
      const width = scroll.clientWidth;
      minHeight = width / PHONE_BACKDROP_CONFIG.TARGET_ASPECT_RATIO;
      if (nativeBackdropScroll && phoneBackdrop) {
        const { INITIAL_HEIGHT, SCROLL_SHRINK_RATE } = PHONE_BACKDROP_CONFIG;
        backdrop.setAttribute('data-native-backdrop-scroll', '');
        backdrop.style.setProperty('--mdv-backdrop-end-scale', String(minHeight / INITIAL_HEIGHT));
        backdrop.style.setProperty('--mdv-backdrop-width-ratio', String(width / INITIAL_HEIGHT));
        backdrop.style.setProperty('--mdv-backdrop-travel', `${INITIAL_HEIGHT / SCROLL_SHRINK_RATE}px`);
      }
      if (!phoneBackdrop && lastPull !== -1) {
        backdrop.removeAttribute('data-native-backdrop-scroll');
        backdrop.style.removeProperty('height');
        backdrop.style.removeProperty('--mdv-backdrop-zoom');
        page.style.removeProperty('--mdv-pull-offset');
        lastHeight = lastPull = -1;
        touchStartY = null;
        pullDistance = 0;
      }
      const compactTitle = compactTitleRef.current;
      const header = compactTitle?.parentElement;
      const heroContent = heroContentRef.current;
      const heroTitle = heroTitleRef.current;
      if (header && compactTitle && heroContent && heroTitle) {
        const headerCenter = parseFloat(getComputedStyle(header).top) + compactTitle.offsetHeight / 2;
        collapseEnd = Math.max(titleFadeDistance,
          heroContent.offsetTop + heroTitle.offsetTop + heroTitle.offsetHeight / 2 - headerCenter);
      }
    };

    const handleResize = () => {
      measure();
      queueUpdate();
    };

    const beginPull = () => {
      page.removeAttribute('data-pull-releasing');
      clearTimeout(wheelTimeout);
    };

    const releasePull = () => {
      if (!pullDistance) return;
      pullDistance = 0;
      page.setAttribute('data-pull-releasing', '');
      queueUpdate();
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (!phoneBackdrop) return;
      beginPull();
      touchStartY = e.touches.length === 1 && scroll.scrollTop <= 1 ? e.touches[0].clientY : null;
      pullDistance = 0;
      queueUpdate();
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (touchStartY === null) return;
      if (e.touches.length !== 1 || scroll.scrollTop > 1) {
        touchStartY = null;
        releasePull();
        return;
      }
      pullDistance = Math.max(0, e.touches[0].clientY - touchStartY - (isAndroid ? 6 : 0));
      queueUpdate();
    };

    const handleTouchEnd = () => {
      touchStartY = null;
      releasePull();
    };

    const handleWheel = (e: WheelEvent) => {
      if (!phoneBackdrop) return;
      if (e.deltaY > 0) {
        clearTimeout(wheelTimeout);
        releasePull();
      } else if (scroll.scrollTop <= 0 && e.deltaY < 0) {
        beginPull();
        pullDistance = Math.min(250, pullDistance + Math.abs(e.deltaY) * 0.4);
        queueUpdate();
        wheelTimeout = setTimeout(releasePull, 150);
      }
    };

    const observer = new ResizeObserver(handleResize);
    observer.observe(scroll);
    const heroContent = heroContentRef.current;
    const heroTitle = heroTitleRef.current;
    const compactTitle = compactTitleRef.current;
    if (heroContent && compactTitle) observer.observe(heroContent);
    if (heroTitle && compactTitle) observer.observe(heroTitle);
    if (compactTitle) observer.observe(compactTitle);
    window.addEventListener('resize', handleResize);
    scroll.addEventListener('scroll', queueUpdate, { passive: true });
    scroll.addEventListener('touchstart', handleTouchStart, { passive: true });
    scroll.addEventListener('touchmove', handleTouchMove, { passive: true });
    scroll.addEventListener('touchend', handleTouchEnd, { passive: true });
    scroll.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    scroll.addEventListener('wheel', handleWheel, { passive: true });

    measure();
    update();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(wheelTimeout);
      backdrop.removeAttribute('data-native-backdrop-scroll');
      backdrop.style.removeProperty('--mdv-backdrop-end-scale');
      backdrop.style.removeProperty('--mdv-backdrop-width-ratio');
      backdrop.style.removeProperty('--mdv-backdrop-travel');
      backdrop.style.removeProperty('height');
      backdrop.style.removeProperty('--mdv-backdrop-zoom');
      page.style.removeProperty('--mdv-pull-offset');
      page.removeAttribute('data-pull-releasing');
      compactTitleRef.current?.style.removeProperty('--mdv-title-progress');
      (heroTitleLockupRef.current || heroTitleRef.current)?.style.removeProperty('opacity');
      window.removeEventListener('resize', handleResize);
      scroll.removeEventListener('scroll', queueUpdate);
      scroll.removeEventListener('touchstart', handleTouchStart);
      scroll.removeEventListener('touchmove', handleTouchMove);
      scroll.removeEventListener('touchend', handleTouchEnd);
      scroll.removeEventListener('touchcancel', handleTouchEnd);
      scroll.removeEventListener('wheel', handleWheel);
    };
  }, [isTvMode]);

  useEffect(() => {
    if (!isTvMode || isTransitioning || activePlayerSession) return;
    const timer = setTimeout(() => {
      if (hasPlayButton && hasAutoFocusedPlayForIdRef.current !== currentMedia.id) {
        const playBtn = pageRef.current?.querySelector<HTMLElement>('.mdv-btn-play');
        if (playBtn && focusElementSafely(playBtn, 'auto')) {
          hasAutoFocusedPlayForIdRef.current = currentMedia.id;
          return;
        }
      }
      const activeEl = document.activeElement;
      if (!activeEl || activeEl === document.body || !pageRef.current?.contains(activeEl)) {
        const target =
          pageRef.current?.querySelector<HTMLElement>('.mdv-btn-play') ||
          pageRef.current?.querySelector<HTMLElement>('.mdv-back-btn');
        focusElementSafely(target, 'auto');
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [isTvMode, isTransitioning, currentMedia.id, activePlayerSession, hasPlayButton]);

  useTvBackHandler(isTvMode && showMenu, () => {
    setShowMenu(false);
    return true;
  });
  useMobileBackHandler(!isTvMode && showMenu, () => {
    setShowMenu(false);
    return true;
  });
  useTvBackHandler(isTvMode && Boolean(previewRelatedItem), () => {
    setPreviewRelatedItem(null);
    setPreviewDetails(null);
    return true;
  });
  useTvBackHandler(isTvMode && showAddHistoryModal, () => {
    setShowAddHistoryModal(false);
    setEditingHistory(null);
    return true;
  });
  useTvBackHandler(isTvMode && Boolean(linkEpTarget), () => {
    setLinkEpTarget(null);
    return true;
  });
  useTvBackHandler(isTvMode && showFilePickerModal, () => {
    setShowFilePickerModal(false);
    setEditingLocalFile(null);
    setCustomPath('');
    return true;
  });

  const openHistoryModal = (history?: MediaHistory) => {
    setEditingHistory(history || null);
    setNewStatus(history?.status || 'Finished');
    setNewScore(history ? (history.score ?? '') : 4);
    setNewContext(history?.context || (history ? '' : 'Rewatch'));
    setNewThoughts(history?.thoughts || '');
    setNewStartedAt(history?.started_at?.slice(0, 10) || '');
    setNewCompletedAt(history
      ? (history.completed_at?.slice(0, 10) || '')
      : new Date().toISOString().slice(0, 10));
    setHistoryError('');
    setShowAddHistoryModal(true);
  };

  const handleAddHistorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setHistoryError('');
    try {
      if (editingHistory) {
        await updateHistoryEntry({
          ...editingHistory,
          status: newStatus,
          score: newScore === '' ? undefined : newScore,
          context: newContext.trim() || undefined,
          thoughts: newThoughts.trim() || undefined,
          started_at: newStartedAt || undefined,
          completed_at: newCompletedAt || undefined
        });
      } else {
        await logSessionHistory({
          status: newStatus,
          score: newScore === '' ? undefined : newScore,
          context: newContext,
          thoughts: newThoughts,
          started_at: newStartedAt || undefined,
          completed_at: newCompletedAt || undefined
        });
      }
      setShowAddHistoryModal(false);
      setEditingHistory(null);
      setNewThoughts('');
    } catch (error) {
      console.error('Failed to save history log:', error);
      setHistoryError('Could not save this log. Please try again.');
    }
  };

  const handleDeleteHistory = (history: MediaHistory) => {
    setConfirmDialog({ kind: 'delete-history', history });
  };

  const executeDeleteHistory = async (history: MediaHistory) => {
    setConfirmDialog(null);
    setHistoryError('');
    try {
      await deleteHistoryEntry(history.id);
    } catch (error) {
      console.error('Failed to delete history log:', error);
      setHistoryError('Could not delete this log. Please try again.');
    }
  };

  const handleBrowseLocalFile = async () => {
    if (!isTauri()) return;
    try {
      const [selected] = await localFileAccess.pickFiles(currentMedia.type, false);
      if (selected) {
        setCustomPath(selected);
        setFilePathError('');
        setFileMatchToReview(null);
      }
    } catch (err) {
      console.error('Failed to open native file picker:', err);
      setFilePathError('Could not open the file picker.');
    }
  };

  const closeFileEditor = () => {
    setShowFilePickerModal(false);
    setLinkEpTarget(null);
    setSelectedFileToLink('');
    setEditingLocalFile(null);
    setCustomPath('');
    setFilePathError('');
    setFileMatchToReview(null);
    setReviewFileId('');
  };

  const editFile = (file?: LocalFile) => {
    setEditingLocalFile(file ?? null);
    setCustomPath(file?.exists ? file.path : '');
    setFilePathError('');
    setFileMatchToReview(null);
    setShowFilePickerModal(true);
  };

  const saveFilePath = async () => {
    if (isSavingFilePath) return;
    setIsSavingFilePath(true);
    setFilePathError('');
    try {
      if (editingLocalFile) {
        await updateLocalFilePath(editingLocalFile, customPath);
      } else if (linkEpTarget && selectedFileToLink) {
        await linkFileToEpisode(selectedFileToLink, linkEpTarget.season, linkEpTarget.episode);
      } else {
        const result = await addCustomFilePath(customPath, linkEpTarget ?? undefined);
        const [match] = result.ambiguousMatches;
        if (match) {
          setFileMatchToReview(match);
          setReviewFileId('');
          return;
        }
      }
      closeFileEditor();
    } catch (error) {
      setFilePathError(error instanceof Error ? error.message : 'Could not save the file path.');
    } finally {
      setIsSavingFilePath(false);
    }
  };

  const resolveFilePath = async (candidateId?: string) => {
    if (!fileMatchToReview || isSavingFilePath) return;
    setIsSavingFilePath(true);
    setFilePathError('');
    try {
      await localScannerService.resolveAmbiguousMatch(fileMatchToReview, candidateId);
      window.dispatchEvent(new CustomEvent('library-scanned'));
      closeFileEditor();
    } catch (error) {
      setFilePathError(error instanceof Error ? error.message : 'Could not relink the file.');
    } finally {
      setIsSavingFilePath(false);
    }
  };

  const handleCustomPathSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (customPath.trim() && !fileMatchToReview) await saveFilePath();
  };

  const filePathFeedback = (
    <>
      {filePathError && <p role="alert" className="text-sm text-rose-500">{filePathError}</p>}
      {fileMatchToReview && (
        <div className="space-y-2">
          <p className="text-sm">Confirm which missing file to replace, or add this file separately.</p>
          <select className="mdv-input" aria-label="Missing file to replace" value={reviewFileId}
            onChange={event => setReviewFileId(event.target.value)}>
            <option value="">Choose a missing file</option>
            {fileMatchToReview.candidates.map(({ file, title }) => (
              <option key={file.id} value={file.id}>{title} · {file.path}</option>
            ))}
          </select>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="mdv-btn mdv-btn-accent mdv-btn-save"
              disabled={!reviewFileId || isSavingFilePath} onClick={() => void resolveFilePath(reviewFileId)}>
              Relink file
            </button>
            <button type="button" className="mdv-btn mdv-btn-cancel" disabled={isSavingFilePath}
              onClick={() => void resolveFilePath()}>
              Add separately
            </button>
          </div>
        </div>
      )}
    </>
  );

  const getTypeIcon = () => {
    switch (currentMedia.type) {
      case 'Film':
        return <Film className="mdv-icon-md mdv-icon-film" />;
      case 'TV Series':
        return <Tv className="mdv-icon-md mdv-icon-tv" />;
      case 'VideoGame':
        return <Gamepad2 className="mdv-icon-md mdv-icon-game" />;
    }
  };

  const artworkLogo = artwork.logo || currentMedia.logo;
  const logoUrl = artworkLogo === failedLogoUrl ? undefined : artworkLogo;
  const companionTitleCandidates = useMemo(() => {
    const list = [currentMedia.title];
    if (currentMedia.original_title && currentMedia.original_title !== currentMedia.title) {
      list.push(currentMedia.original_title);
    }
    return list;
  }, [currentMedia.title, currentMedia.original_title]);
  const companionFont = useCompanionHeadingFont({
    logoUrl,
    titleCandidates: companionTitleCandidates,
  });
  const companionHeadingProps = (text: string) => {
    if (!companionFont.isHeadingSupported(text)) return {};
    const primaryColor = companionFont.logoColor
      ? adjustCompanionHeadingColor(companionFont.logoColor, theme.tone)
      : undefined;
    return {
      'data-companion-font': 'true' as const,
      style: {
        fontFamily: `"${companionFont.fontFamily}", sans-serif`,
        ...(primaryColor ? { color: primaryColor } : {}),
      },
    };
  };

  const renderCompanionHeadingText = (text: string) => {
    if (!companionFont.isHeadingSupported(text)) {
      return <span>{text}</span>;
    }
    const displayText =
      companionFont.logoCaseStyle === 'uppercase'
        ? text.toUpperCase()
        : companionFont.logoCaseStyle === 'lowercase'
          ? text.toLowerCase()
          : text;

    if (
      companionFont.logoColorMode === 'gradient' &&
      companionFont.logoGradient &&
      companionFont.logoGradient.stops.length >= 2
    ) {
      const dir = companionFont.logoGradient.direction === 'vertical' ? '180deg' : '90deg';
      const stops = companionFont.logoGradient.stops.map((c) =>
        adjustCompanionHeadingColor(c, theme.tone),
      );
      const needsShadow = companionFont.logoGradient.stops.some((c) =>
        needsLightBackdropShadow(c, theme.tone),
      );
      return (
        <span
          style={{
            display: 'inline-block',
            backgroundImage: `linear-gradient(${dir}, ${stops.join(', ')})`,
            WebkitBackgroundClip: 'text',
            backgroundClip: 'text',
            color: 'transparent',
            WebkitTextFillColor: 'transparent',
            ...(needsShadow ? { filter: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.5))' } : {}),
          }}
        >
          {displayText}
        </span>
      );
    }

    const lightShadowStyle = { textShadow: '0 1px 2px rgba(0, 0, 0, 0.52)' };
    const colors = companionFont.logoColors;
    if (!colors || colors.length <= 1) {
      const single = companionFont.logoColor;
      return (
        <span
          style={
            single && needsLightBackdropShadow(single, theme.tone) ? lightShadowStyle : undefined
          }
        >
          {displayText}
        </span>
      );
    }

    if (companionFont.logoColorMode === 'per-word') {
      const tokens = displayText.split(/(\s+)/);
      let wordIdx = 0;
      return (
        <span>
          {tokens.map((tok, idx) => {
            if (!/[\p{L}\p{N}]/u.test(tok)) {
              return <React.Fragment key={idx}>{tok}</React.Fragment>;
            }
            const rawColor = colors[wordIdx % colors.length];
            const color = adjustCompanionHeadingColor(rawColor, theme.tone);
            const hasShadow = needsLightBackdropShadow(rawColor, theme.tone);
            wordIdx++;
            return (
              <span
                key={idx}
                style={{ color, ...(hasShadow ? lightShadowStyle : {}) }}
              >
                {tok}
              </span>
            );
          })}
        </span>
      );
    }

    let charIdx = 0;
    return (
      <span>
        {Array.from(displayText).map((ch, idx) => {
          if (!/[\p{L}\p{N}]/u.test(ch) && !companionFont.letterColors?.[ch]) {
            return <React.Fragment key={idx}>{ch}</React.Fragment>;
          }
          const rawColor = companionFont.letterColors?.[ch] ?? colors[charIdx % colors.length];
          const color = adjustCompanionHeadingColor(rawColor, theme.tone);
          const hasShadow = needsLightBackdropShadow(rawColor, theme.tone);
          charIdx++;
          return (
            <span
              key={idx}
              style={{ color, ...(hasShadow ? lightShadowStyle : {}) }}
            >
              {ch}
            </span>
          );
        })}
      </span>
    );
  };
  const remotePlayLabel = resumePeer && resumePeer.checking ? 'Checking source' : effectiveResumeTarget?.hasSavedProgress ? 'Resume Remote' : 'Play from Remote';

  return (
    <div
      ref={pageRef}
      className="mdv-page"
      data-tone={theme.tone}
      data-android-header={useAndroidHeader || undefined}
      data-android-logo={useAndroidHeader && logoUrl ? true : undefined}
      data-preview-hover={isHoveringBackdropPreview ? (isInstantPreviewFade ? 'instant' : 'true') : undefined}
      style={{
        ...theme.cssVars,
        backgroundColor: detailAccentColor || currentMedia.accent_color || '#423e3f'
      }}
    >
      {/* Pinned Backdrop */}
      <div className="mdv-backdrop">
        <div ref={backdropRef} className="mdv-backdrop-surface">
          <div className="mdv-backdrop-artwork">
            {backdropImageSource ? (
              <img
                key={backdropImageSource}
                src={backdropImageSource}
                alt={currentMedia.title}
                decoding="async"
                fetchPriority="high"
                className="mdv-backdrop-img"
                onLoad={setBackdropAspectRatio}
                onError={() => {
                  setFailedBackdropSources(failedSources =>
                    failedSources.includes(backdropImageSource)
                      ? failedSources
                      : [...failedSources, backdropImageSource]
                  );
                }}
              />
            ) : (
              <div className="mdv-backdrop-fallback" />
            )}
            {displayedEpisodeCover && (
              <img
                src={displayedEpisodeCover}
                alt="Episode cover preview"
                decoding="async"
                onLoad={setBackdropAspectRatio}
                onError={() => {
                  setFailedBackdropSources(failedSources =>
                    failedSources.includes(displayedEpisodeCover)
                      ? failedSources
                      : [...failedSources, displayedEpisodeCover]
                  );
                  setDisplayedEpisodeCover(null);
                }}
                className={`mdv-backdrop-img transition-opacity duration-300 ease-in-out ${
                  activeHoverEpisodeCover ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              />
            )}
            {previewFrameToShow && (
              <img
                ref={resumeBackdropImgRef}
                src={previewFrameToShow}
                alt="Resume frame preview"
                decoding="async"
                onLoad={setBackdropAspectRatio}
                style={!useAndroidHeader ? { height: '100vh' } : undefined}
                className={`mdv-backdrop-img !object-center transition-opacity duration-300 ease-in-out ${
                  isShowingResumePreview ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              />
            )}
            {previewVideoUrl && hoverPreviewTarget && isPreviewLoopReady && (
              <video
                ref={previewVideoRef}
                key={`${previewVideoUrl}:${hoverPreviewTarget.startTime}`}
                src={previewVideoUrl}
                muted
                playsInline
                preload="auto"
                onLoadedMetadata={e => {
                  const video = e.currentTarget;
                  const { loopStart } = getPreviewLoopBounds(video.duration, hoverPreviewTarget.startTime);
                  if (Math.abs(video.currentTime - loopStart) > 0.15) {
                    video.currentTime = loopStart;
                  } else {
                    void video.play().catch(() => {});
                  }
                }}
                onSeeked={e => {
                  const video = e.currentTarget;
                  if (video.paused) {
                    void video.play().catch(() => {});
                  }
                }}
                onPlaying={() => {
                  setIsPreviewVideoPlaying(true);
                }}
                onTimeUpdate={e => {
                  const video = e.currentTarget;
                  const { loopStart, loopEnd } = getPreviewLoopBounds(video.duration, hoverPreviewTarget.startTime);
                  if (video.currentTime >= loopEnd) {
                    video.currentTime = loopStart;
                    if (video.paused) {
                      void video.play().catch(() => {});
                    }
                  }
                }}
                onEnded={e => {
                  const video = e.currentTarget;
                  const { loopStart } = getPreviewLoopBounds(video.duration, hoverPreviewTarget.startTime);
                  video.currentTime = loopStart;
                  void video.play().catch(() => {});
                }}
                style={!useAndroidHeader ? { height: '100vh' } : undefined}
                className={`mdv-backdrop-img !object-center transition-opacity duration-300 ease-in-out ${
                  isPreviewVideoPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              />
            )}
          </div>
          <div ref={backdropOverlayRef} className="mdv-backdrop-overlay" />
        </div>
      </div>
      {!isTransitioning && accentImageSource && (
        <DominantColorExtractor
          key={artworkSource}
          imageSrc={accentImageSource}
          onColorCalculated={handleDominantColorCalculated}
        />
      )}

      {/* Pinned Header Bar Actions */}
      {(() => {
        const compactBack = isAndroid || isTvMode;
        const backButton = (
          <button
            onClick={onBack}
            onMouseDown={(e) => e.stopPropagation()}
            data-tauri-drag-region="false"
            className={`mdv-btn mdv-btn-glass mdv-back-btn cursor-pointer group flex items-center h-8 ${
              isTvMode
                ? 'w-auto !px-3 !gap-2'
                : isAndroid
                  ? 'w-8 justify-center !p-0 !gap-0'
                  : 'w-8 hover:w-36 transition-[width,margin] duration-300 ease-in-out overflow-hidden whitespace-nowrap justify-start !p-0 !gap-0'
            } hover:backdrop-blur-md`}
            title="Back to Library"
            style={!compactBack ? {
              marginLeft: backButtonMarginLeft,
              transition: 'margin-left 0.3s cubic-bezier(0.16, 1, 0.3, 1), width 0.3s ease-in-out'
            } : undefined}
          >
            <div className={`${isTvMode ? 'w-5 h-5' : 'w-8 h-8'} flex items-center justify-center shrink-0`}>
              <ArrowLeft className="w-4 h-4 text-white" />
            </div>
            {isTvMode ? (
              <span className="text-sm font-medium text-white">Back</span>
            ) : !isAndroid && (
              <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-200 delay-100 text-xs font-medium text-white pr-2.5">
                Back to Library
              </span>
            )}
          </button>
        );

        const optionsMenu = (
          <div ref={menuContainerRef} className="relative mdv-options-menu" data-tauri-drag-region="false">
            <button
              onClick={() => setShowMenu(!showMenu)}
              onMouseDown={(e) => e.stopPropagation()}
              data-tauri-drag-region="false"
              className="mdv-btn mdv-btn-glass mdv-btn-icon-glass cursor-pointer h-8 w-8 flex items-center justify-center !p-0"
              title="Media Options"
            >
              <MoreVertical className="w-4 h-4 text-white fill-current shrink-0" />
            </button>

            {showMenu && !activePlayerSession && isAndroid && typeof document !== 'undefined' && (() => {
              const modalTheme = getModalTheme(detailAccentColor);
              const sheetItemClass = modalTheme.isLight
                ? 'w-full min-h-[48px] rounded-xl px-4 py-3 text-left text-sm font-medium text-[#1f2430] hover:bg-black/5 active:bg-black/10 flex items-center gap-3 disabled:opacity-50'
                : 'w-full min-h-[48px] rounded-xl px-4 py-3 text-left text-sm font-medium text-gray-100 hover:bg-white/[0.08] active:bg-white/15 flex items-center gap-3 disabled:opacity-50';
              return createPortal(
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Media options"
                  className="fixed inset-0 z-[130] flex flex-col justify-end"
                >
                  <div
                    className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
                    style={{ opacity: menuDragOffsetY > 0 ? Math.max(0.2, 1 - menuDragOffsetY / 350) : 1 }}
                    onClick={() => setShowMenu(false)}
                  />
                  <div
                    {...menuSheetTouchProps}
                    className={`relative z-10 w-full border-t ${modalTheme.divider} rounded-t-3xl shadow-2xl overflow-hidden flex flex-col animate-in slide-in-from-bottom duration-200`}
                    style={{
                      ...modalTheme.surfaceStyle,
                      paddingBottom: 'calc(1rem + var(--sab, 0px))',
                      transform: menuDragOffsetY > 0 ? `translateY(${menuDragOffsetY}px)` : undefined,
                      transition: isDraggingMenuSheet ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Drag Handle */}
                    <div className="flex justify-center pt-2.5 pb-1 touch-none">
                      <div className={`w-10 h-1 rounded-full ${modalTheme.isLight ? 'bg-black/20' : 'bg-white/25'}`} />
                    </div>

                    <div className="px-4 pt-2 pb-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setShowMenu(false);
                          handleManualMetadataRefresh();
                        }}
                        disabled={isRefreshingMetadata}
                        className={sheetItemClass}
                      >
                        <RefreshCw className="w-5 h-5 text-[#E27D12] shrink-0" />
                        <span>{isRefreshingMetadata ? 'Re-syncing Provider...' : 'Refresh Metadata'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMenu(false);
                          setShowFixMatchModal(true);
                        }}
                        className={sheetItemClass}
                      >
                        <LinkIcon className="w-5 h-5 text-sky-400 shrink-0" />
                        <span>Fix Match / Change Metadata</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMenu(false);
                          setShowBackdropPicker(true);
                        }}
                        className={sheetItemClass}
                      >
                        <Wallpaper className="w-5 h-5 text-sky-400 shrink-0" />
                        <span>Change Background Image</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMenu(false);
                          void handleDeleteMedia();
                        }}
                        disabled={isDeletingMedia}
                        className={`w-full min-h-[48px] rounded-xl px-4 py-3 text-left text-sm font-medium text-[#ff5c38] ${
                          modalTheme.isLight ? 'hover:bg-black/5 active:bg-black/10' : 'hover:bg-[#ff3D12]/15 active:bg-[#ff3D12]/25'
                        } flex items-center gap-3 disabled:opacity-50`}
                      >
                        <Trash2 className="w-5 h-5 shrink-0" />
                        <span>{isDeletingMedia ? 'Deleting...' : 'Delete from Library'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowMenu(false)}
                        className={`mt-2 w-full min-h-[48px] rounded-xl border ${modalTheme.divider} ${modalTheme.placeholderBox} px-4 py-3 text-center text-sm font-semibold ${modalTheme.textHeading} transition-colors`}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>,
                document.body
              );
            })()}
            {showMenu && !isAndroid && (() => {
              const isLightMenu = theme.tone === 'light';
              const menuDivider = isLightMenu ? 'border-t border-black/10' : 'border-t border-white/10';
              const menuItemClass = isLightMenu
                ? 'w-full text-left px-4 py-2.5 text-xs text-[#1f2430] hover:bg-black/5 hover:text-[#14141a] flex items-center space-x-2.5 transition-all cursor-pointer'
                : 'w-full text-left px-4 py-2.5 text-xs text-gray-200 hover:bg-white/[0.08] hover:text-white hover:shadow-[inset_0_0_12px_rgba(255,255,255,0.05)] flex items-center space-x-2.5 transition-all cursor-pointer';
              return (
              <div 
                role={isTvMode ? 'dialog' : undefined}
                aria-modal={isTvMode ? 'true' : undefined}
                data-focus-zone={isTvMode ? 'modal' : undefined}
                onMouseDown={(e) => e.stopPropagation()}
                data-tauri-drag-region="false"
                onMouseLeave={!isAndroid && !isTvMode ? () => setShowMenu(false) : undefined}
                className={`absolute right-0 top-full mt-2 w-56 border ${isLightMenu ? 'border-black/12' : 'border-white/10'} rounded-xl shadow-2xl py-1 z-50 animate-fadeIn before:absolute before:-top-2 before:h-2 before:inset-x-0 after:absolute after:-bottom-4 after:h-4 after:inset-x-0`}
                style={getModalSurfaceStyle(detailAccentColor)}
              >
                <button
                  onClick={() => {
                    setShowMenu(false);
                    handleManualMetadataRefresh();
                  }}
                  disabled={isRefreshingMetadata}
                  className={`${menuItemClass} disabled:opacity-50`}
                >
                  <RefreshCw className="w-4 h-4 text-[#E27D12] shrink-0" />
                  <span>{isRefreshingMetadata ? 'Re-syncing Provider...' : 'Refresh Metadata'}</span>
                </button>

                <button
                  onClick={() => {
                    setShowMenu(false);
                    setShowFixMatchModal(true);
                  }}
                  className={`${menuItemClass} ${menuDivider}`}
                >
                  <LinkIcon className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Fix Match / Change Metadata</span>
                </button>

                <button
                  onClick={() => {
                    setShowMenu(false);
                    setShowBackdropPicker(true);
                  }}
                  className={`${menuItemClass} ${menuDivider}`}
                >
                  <Wallpaper className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Change Background Image</span>
                </button>

                <button
                  onClick={() => {
                    setShowMenu(false);
                    void handleDeleteMedia();
                  }}
                  disabled={isDeletingMedia}
                  className={`w-full text-left px-4 py-2.5 text-xs text-[#ff3D12] hover:bg-[#ff3D12]/20 hover:text-red-300 flex items-center space-x-2.5 transition-colors cursor-pointer ${menuDivider} disabled:opacity-50`}
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>{isDeletingMedia ? 'Deleting...' : 'Delete from Library'}</span>
                </button>
              </div>
              );
            })()}
          </div>
        );

        const compactTitleElement = !isTvMode ? (
          <div
            ref={compactTitleRef}
            className="mdv-compact-title"
            aria-hidden="true"
            style={!logoUrl ? { fontFamily: getGenreTitleFontFamily(currentMedia.genres) } : undefined}
          >
            {logoUrl ? (
              <img
                ref={compactLogoRef}
                src={logoUrl}
                alt=""
                onError={() => setFailedLogoUrl(logoUrl)}
                className={returningLogoMorph?.src ? 'opacity-0' : undefined}
              />
            ) : <span>{currentMedia.title}</span>}
            {displayedEpisodeSubtitle && (
              <p
                ref={compactSubtitleRef}
                className={`mdv-compact-subtitle ${activeEpisodeSubtitle ? 'opacity-100' : 'opacity-0'}`}
              >
                {displayedEpisodeSubtitle}
              </p>
            )}
          </div>
        ) : null;

        if (isAndroid || isTvMode || (typeof document !== 'undefined' && !document.getElementById('titlebar-left'))) {
          return (
            <div className="mdv-header" style={activePlayerSession ? { visibility: 'hidden' } : undefined}>
              <div
                className="mdv-header-actions"
                style={isTvMode ? {
                  left: 'var(--tv-safe-x, 40px)',
                  right: 'var(--tv-safe-x, 40px)',
                  top: 'var(--tv-safe-y, 24px)',
                } : undefined}
              >
                {backButton}
                {useAndroidHeader && compactTitleElement}
                {optionsMenu}
              </div>
            </div>
          );
        }

        return (
          <>
            {!activePlayerSession && (
              <>
                <TitleBarPortal target="left">{backButton}</TitleBarPortal>
                <TitleBarPortal target="right">{optionsMenu}</TitleBarPortal>
              </>
            )}
            <div className="mdv-header mdv-header--desktop" style={activePlayerSession ? { visibility: 'hidden' } : undefined}>
              <div className="mdv-header-actions mdv-header-actions--desktop">
                {compactTitleElement}
              </div>
            </div>
          </>
        );
      })()}

      {/* Scrollable Hero Content */}
      <div ref={heroRef} className="mdv-hero">
        <div
          ref={heroContentRef}
          className="mdv-hero-inner mdv-sidebar-aware"
          data-sidebar-aware
          style={{
            paddingLeft: isDesktopLayout ? undefined : '1rem'
          }}
        >
          <div className="mdv-title-block">
            <div className="mdv-badges">
              <span
                role="button"
                tabIndex={0}
                data-tv-focusable="true"
                className="mdv-type-badge cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                title={`Filter by type: ${currentMedia.type}`}
                onClick={e => {
                  e.stopPropagation();
                  handleTriggerSearch(getTypeFilter(currentMedia.type));
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleTriggerSearch(getTypeFilter(currentMedia.type));
                  }
                }}
              >
                {getTypeIcon()}
                <span>{currentMedia.type}</span>
              </span>

              {isAvailableLocally ? (
                <span
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  className="mdv-status-badge mdv-status-badge--ok cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                  title="Filter by local files: Available Locally"
                  onClick={e => {
                    e.stopPropagation();
                    handleTriggerSearch('local:available');
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleTriggerSearch('local:available');
                    }
                  }}
                >
                  <FolderCheck className="mdv-icon-md" />
                  <span>🖥 Available Locally</span>
                </span>
              ) : null}
              {unavailableLocalFile && (
                <button type="button"
                  className="mdv-status-badge mdv-status-badge--warn cursor-pointer hover:brightness-125"
                  title="View unavailable files"
                  onClick={() => localFilesSectionRef.current?.scrollIntoView({ block: 'start' })}>
                  <FolderX className="mdv-icon-md" />
                  <span>{localFileStatus(unavailableLocalFile) === 'missing'
                    ? 'Local file missing' : localFileStatusLabel[localFileStatus(unavailableLocalFile)]}</span>
                </button>
              )}
              {peerAvailabilities.some(peer => !peer.online) && (
                <span className="mdv-status-badge mdv-status-badge--warn"
                  title={peerAvailabilities.filter(peer => !peer.online).map(peer => peer.device.device_name).join(', ')}>
                  <Cast className="mdv-icon-md" />
                  <span>Paired device offline</span>
                </span>
              )}
              {(!isTransitioning || useAndroidHeader) && (
                <button type="button" className="mdv-pill cursor-pointer hover:brightness-125 disabled:opacity-50"
                  disabled={Boolean(scanningType) || isReviewing}
                  onClick={() => {
                    localFilesSectionRef.current?.scrollIntoView({ block: 'start' });
                    scanLocalFolder();
                  }}>
                  <FolderOpen className="mdv-icon-md" />
                  <span>Scan folder</span>
                </button>
              )}

              {currentMedia.release_year && (
                <span
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  className="mdv-pill cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                  title={`Filter by year: ${currentMedia.release_year}`}
                  onClick={e => {
                    e.stopPropagation();
                    handleTriggerSearch(`year:${currentMedia.release_year}`);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleTriggerSearch(`year:${currentMedia.release_year}`);
                    }
                  }}
                >
                  <Calendar className="mdv-icon-sm mdv-icon-accent-on-dark" />
                  <span>{currentMedia.release_year}</span>
                </span>
              )}

              {currentMedia.runtime && (
                <span
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  className="mdv-pill cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                  title={`Filter by runtime: ${currentMedia.runtime} mins`}
                  onClick={e => {
                    e.stopPropagation();
                    handleTriggerSearch(`runtime:${currentMedia.runtime}`);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleTriggerSearch(`runtime:${currentMedia.runtime}`);
                    }
                  }}
                >
                  <Clock className="mdv-icon-sm mdv-icon-accent-on-dark" />
                  <span>{currentMedia.runtime} mins</span>
                </span>
              )}

              {currentMedia.type === 'VideoGame' && gamePlaytimeStats.totalSeconds > 0 && (
                <span className="mdv-pill" title={`Total playtime (${formatPlaytimeSeconds(gamePlaytimeStats.foregroundSeconds)} foreground)`}>
                  <Clock className="mdv-icon-sm mdv-icon-accent-on-dark" />
                  <span>{formatPlaytimeSeconds(gamePlaytimeStats.totalSeconds)} played</span>
                </span>
              )}

              {currentMedia.type === 'VideoGame' && activeGameSession && (
                <span
                  className="mdv-pill border-emerald-400/50 bg-emerald-500/20 text-emerald-200"
                  title={`Active session (${activeGameSession.processName || 'Game running'})`}
                >
                  <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span>Playing · {formatLiveSessionClock(liveSessionDurationSeconds)}</span>
                </span>
              )}

              {currentMedia.language && (
                <span
                  role="button"
                  tabIndex={0}
                  data-tv-focusable="true"
                  className="mdv-pill cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                  title={`Filter by language: ${currentMedia.language.toUpperCase()}`}
                  onClick={e => {
                    e.stopPropagation();
                    handleTriggerSearch(`lang:${toLanguageCode(currentMedia.language)}`);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleTriggerSearch(`lang:${toLanguageCode(currentMedia.language)}`);
                    }
                  }}
                >
                  <Globe className="mdv-icon-sm mdv-icon-accent-on-dark" />
                  <span>{currentMedia.language.toUpperCase()}</span>
                </span>
              )}

              {currentMedia.publisher && (
                currentMedia.publisher_logo ? (
                  <span
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="inline-flex h-8 items-center justify-center rounded-full border border-white/25 bg-white/[0.08] p-0.5 backdrop-blur-md cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                    title={`Filter by publisher: ${currentMedia.publisher}`}
                    onClick={e => {
                      e.stopPropagation();
                      handleTriggerSearch(`publisher:${currentMedia.publisher!.trim().replace(/\s+/g, '-')}`);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTriggerSearch(`publisher:${currentMedia.publisher!.trim().replace(/\s+/g, '-')}`);
                      }
                    }}
                  >
                    <span className="inline-flex h-full items-center justify-center rounded-full border border-white/20 bg-black/25 px-3 py-1">
                      <img
                        src={currentMedia.publisher_logo}
                        alt={currentMedia.publisher}
                        className="h-4 max-w-[76px] w-auto object-contain"
                      />
                    </span>
                  </span>
                ) : (
                  <span
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="mdv-pill cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                    title={`Filter by publisher: ${currentMedia.publisher}`}
                    onClick={e => {
                      e.stopPropagation();
                      handleTriggerSearch(`publisher:${currentMedia.publisher!.trim().replace(/\s+/g, '-')}`);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTriggerSearch(`publisher:${currentMedia.publisher!.trim().replace(/\s+/g, '-')}`);
                      }
                    }}
                  >
                    <Building className="mdv-icon-sm mdv-icon-amber" />
                    <span>{currentMedia.publisher}</span>
                  </span>
                )
              )}

              {currentMedia.developer && (
                currentMedia.developer_logo ? (
                  <span
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="inline-flex h-8 items-center justify-center rounded-full border border-white/25 bg-white/[0.08] p-0.5 backdrop-blur-md cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                    title={`Filter by developer: ${currentMedia.developer}`}
                    onClick={e => {
                      e.stopPropagation();
                      handleTriggerSearch(`developer:${currentMedia.developer!.trim().replace(/\s+/g, '-')}`);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTriggerSearch(`developer:${currentMedia.developer!.trim().replace(/\s+/g, '-')}`);
                      }
                    }}
                  >
                    <span className="inline-flex h-full items-center justify-center rounded-full border border-white/20 bg-black/25 px-3 py-1">
                      <img
                        src={currentMedia.developer_logo}
                        alt={currentMedia.developer}
                        className="h-4 max-w-[76px] w-auto object-contain"
                      />
                    </span>
                  </span>
                ) : (
                  <span
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="mdv-pill cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                    title={`Filter by developer: ${currentMedia.developer}`}
                    onClick={e => {
                      e.stopPropagation();
                      handleTriggerSearch(`developer:${currentMedia.developer!.trim().replace(/\s+/g, '-')}`);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTriggerSearch(`developer:${currentMedia.developer!.trim().replace(/\s+/g, '-')}`);
                      }
                    }}
                  >
                    <Code className="mdv-icon-sm mdv-icon-purple" />
                    <span>{currentMedia.developer}</span>
                  </span>
                )
              )}
            </div>

            <div ref={heroTitleLockupRef} className="mdv-title-lockup">
              <h1
                ref={heroTitleRef}
                className={logoUrl ? 'py-1' : 'text-4xl sm:text-6xl font-extrabold uppercase text-white tracking-tight drop-shadow-md leading-none'}
                style={!logoUrl ? { fontFamily: getGenreTitleFontFamily(currentMedia.genres) } : undefined}
              >
                {logoUrl ? (
                  <img
                    ref={logoImgRef}
                    src={logoUrl}
                    alt={currentMedia.title}
                    className={`max-h-24 sm:max-h-35 w-auto h-auto max-w-full sm:max-w-md object-contain object-left drop-shadow-[0_10px_10px_rgba(0,0,0,0.8)] ${
                      returningLogoMorph?.src ? 'opacity-0' : ''
                    }`}
                    onError={() => setFailedLogoUrl(logoUrl)}
                  />
                ) : <span>{currentMedia.title}</span>}
              </h1>
              {displayedEpisodeSubtitle && (
                <div className={`mdv-hero-subtitle-wrap ${activeEpisodeSubtitle ? 'is-open' : ''}`}>
                  <div className="mdv-hero-subtitle-inner">
                    <p ref={heroSubtitleRef} className="mdv-hero-subtitle">
                      {displayedEpisodeSubtitle}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {currentMedia.genres && currentMedia.genres.length > 0 && (
              <div className="mdv-genres">
                {currentMedia.genres.map(g => (
                  <span
                    key={g}
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="mdv-genre cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                    title={`Filter by genre: ${g}`}
                    onClick={e => {
                      e.stopPropagation();
                      handleTriggerSearch(`genre:${g.trim().replace(/\s+/g, '-')}`);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTriggerSearch(`genre:${g.trim().replace(/\s+/g, '-')}`);
                      }
                    }}
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            <div className="mdv-feedback">
              {launchMessage && (
                <span className="mdv-message mdv-fade-in">
                  {launchMessage}
                </span>
              )}

              {refreshMessage && (
                <span className="mdv-message mdv-fade-in">
                  <CheckCircle2 className="mdv-icon-md" />
                  <span>{refreshMessage}</span>
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {hasPlayButton && (
        <div
          ref={playButtonRowRef}
          className={`mdv-play-row mdv-sidebar-aware ${isPlayButtonStuck ? 'w-full justify-center' : ''}`}
          data-sidebar-aware
          style={useAndroidHeader ? undefined : {
            paddingLeft: isDesktopLayout ? undefined : '1rem',
            paddingTop: isPlayButtonStuck? undefined  :'1.5rem'
          }}
        >
          <button
            onMouseEnter={() => {
              handlePreviewHoverStart();
              setIsHoveringPlay(true);
            }}
            onMouseLeave={() => {
              handlePreviewHoverEnd();
              setIsHoveringPlay(false);
            }}
            onClick={() => void handleTriggerPlay()}
            className="mdv-btn mdv-btn-play flex items-center space-x-2"
            title={resumePeer ? `${effectiveResumeTarget?.label} · ${resumePeer.device.device_name}` : undefined}
          >
            <Play className="mdv-icon-lg" fill="currentColor" />
            <span>{resumePeer ? remotePlayLabel : effectiveResumeTarget?.label.toUpperCase()}</span>
          </button>

          {effectiveResumeTarget?.hasSavedProgress && currentMedia.type !== 'VideoGame' && (
            <button
              onClick={() => void handleTriggerPlay(undefined, true)}
              className="pointer-events-auto px-4 py-3 rounded-2xl bg-[var(--mdv-card-bg)] hover:brightness-110 text-[var(--mdv-heading)] font-bold text-xs border border-[var(--mdv-divider)] backdrop-blur-md transition-all cursor-pointer shadow-md"
              title="Restart playback from 00:00"
            >
              {useAndroidHeader ? 'Restart' : 'Start from Beginning'}
            </button>
          )}

          {currentMedia.type !== 'VideoGame' && peerAvailabilities.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setPlayOnDeviceTarget({
                  file: resumeTarget?.file,
                  season: effectiveResumeTarget?.season,
                  episode: effectiveResumeTarget?.episode,
                  episodeTitle: effectiveResumeTarget?.title,
                  position: effectiveResumeTarget?.position,
                })
              }
              className="pointer-events-auto px-4 py-3 rounded-2xl bg-[var(--mdv-card-bg)] hover:brightness-110 text-[var(--mdv-heading)] font-bold text-xs border border-[var(--mdv-divider)] backdrop-blur-md transition-all cursor-pointer shadow-md flex items-center space-x-2"
              aria-label="Play on another device"
              title="Play on another device or choose stream source"
            >
              <Cast className="w-4 h-4" />
              <span>{useAndroidHeader ? 'Play On' : 'Play On Device'}</span>
            </button>
          )}

          {remoteToast && (
            <span role="status" className="mdv-play-toast px-3 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-200 text-xs font-semibold">
              {remoteToast}
            </span>
          )}
        </div>
      )}
      {/* Android needs the content in place for the first swipe during opening. */}
      {(!isTransitioning || useAndroidHeader) && (
      <>
      <div
        className="mdv-main mdv-sidebar-aware"
        data-sidebar-aware
        style={{ paddingLeft: isDesktopLayout ? undefined : '1rem' }}
      >
        {/* Left Column: Overview, Multi-watch Breakdown, Seasons, Cast, Journal */}
        <div className="mdv-col mdv-col--main">
          {/* Overview */}
          <section className="mdv-card">
            <h2 className="mdv-card-title" {...companionHeadingProps('Overview & Synopsis')}>
              <FileText className="mdv-icon-lg mdv-icon-accent" />
              {renderCompanionHeadingText('Overview & Synopsis')}
            </h2>
            <p className="mdv-synopsis">
              {currentMedia.description || 'No detailed synopsis recorded yet for this entry.'}
            </p>
            {currentMedia.metadata_refreshed_at && (
              <p className="mdv-meta-note">
                Metadata Last Refreshed: {new Date(currentMedia.metadata_refreshed_at).toLocaleString()} ({currentMedia.metadata_source || 'TMDB/IGDB'})
              </p>
            )}
          </section>

          {/* Multi-Watch / Multi-Play Context Explanation Callout */}
          {/* {historyList.length > 1 && (
            <section className="bg-purple-950/40 border border-purple-500/40 p-5 rounded-2xl space-y-3 shadow-md">
              <div className="flex items-center space-x-2 text-purple-300 font-bold text-sm">
                <Info className="w-5 h-5 text-purple-400 shrink-0" />
                <span>Watch / Play History Breakdown ({historyList.length} Sessions Recorded)</span>
              </div>

              <p className="text-xs text-gray-200 leading-relaxed">
                This media item has multiple interaction logs in your database (e.g. initial plays, rewatches, restarts, or re-syncs). The app normalizes these into a <strong>single canonical entry</strong> with <strong>{historyList.length} historical tracking logs</strong> preserved below.
              </p>

              <div className="flex flex-wrap gap-2 pt-1 text-xs">
                <span className="bg-purple-900/80 text-purple-200 border border-purple-400/30 px-2.5 py-1 rounded-lg font-semibold">
                  Total Watches/Plays: {state.total_watch_play_count}
                </span>
                <span className="bg-[#B3620D]/80 text-[#E27D12] border border-[#E27D12]/30 px-2.5 py-1 rounded-lg font-semibold">
                  Rewatches / Replays: {state.rewatch_count}
                </span>
                {state.abandoned_count > 0 && (
                  <span className="bg-amber-900/80 text-amber-200 border border-amber-400/30 px-2.5 py-1 rounded-lg font-semibold">
                    Abandoned Sessions: {state.abandoned_count}
                  </span>
                )}
                {state.first_watched_played && (
                  <span className="bg-[#1c2030] text-gray-300 border border-[#2d3248] px-2.5 py-1 rounded-lg font-mono">
                    First Recorded: {state.first_watched_played}
                  </span>
                )}
              </div>
            </section>
          )} */}

          {/* Cast Rail */}
          {currentMedia.cast && currentMedia.cast.length > 0 && (
            <section className="mdv-card mdv-card--roomy">
              <h2 className="mdv-card-title" {...companionHeadingProps('Top Cast Members')}>
                <User className="mdv-icon-lg mdv-icon-accent" />
                {renderCompanionHeadingText('Top Cast Members')}
              </h2>

              <HorizontalDragScroll className="mdv-cast-rail" dataFocusZone="rail">
                {currentMedia.cast.map(member => (
                  <div
                    key={member.id}
                    role="button"
                    tabIndex={0}
                    data-tv-focusable="true"
                    className="mdv-cast-member cursor-pointer select-none transition-transform hover:scale-105 focus-visible:scale-105 rounded-xl p-1"
                    title="Click to find media with this actor"
                    onClick={e => {
                      e.stopPropagation();
                      const avatarEl = e.currentTarget.querySelector('.mdv-cast-avatar');
                      const rect = (avatarEl ?? e.currentTarget).getBoundingClientRect();
                      handleTriggerSearch(`cast:${member.name.trim().replace(/\s+/g, '-')}`, {
                        key: `cast:${member.name.trim().toLocaleLowerCase()}`,
                        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
                      });
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        const avatarEl = e.currentTarget.querySelector('.mdv-cast-avatar');
                        const rect = (avatarEl ?? e.currentTarget).getBoundingClientRect();
                        handleTriggerSearch(`cast:${member.name.trim().replace(/\s+/g, '-')}`, {
                          key: `cast:${member.name.trim().toLocaleLowerCase()}`,
                          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
                        });
                      }
                    }}
                  >
                    <div className="mdv-cast-avatar select-none">
                      {member.profile_path ? (
                        <img
                          src={member.profile_path}
                          alt={member.name}
                          draggable={false}
                          className="select-none pointer-events-none"
                        />
                      ) : (
                        <div className="mdv-cast-avatar-empty select-none">
                          <User className="mdv-icon-xl" />
                        </div>
                      )}
                    </div>
                    <p className="mdv-cast-name select-none" title={member.name}>{member.name}</p>
                    {member.character && (
                      <p className="mdv-cast-role select-none" title={member.character}>{member.character}</p>
                    )}
                  </div>
                ))}
              </HorizontalDragScroll>
            </section>
          )}

          {/* TV Series Seasons & Episodes Accordion */}
          {currentMedia.type === 'TV Series' && currentMedia.seasons && currentMedia.seasons.length > 0 && (
            <section className="mdv-card mdv-card--roomy">
              <h2 className="mdv-card-title" {...companionHeadingProps(`Seasons & Episode Guide (${currentMedia.seasons.length} Seasons)`)}>
                <Layers className="mdv-icon-lg mdv-icon-accent" />
                {renderCompanionHeadingText(`Seasons & Episode Guide (${currentMedia.seasons.length} Seasons)`)}
              </h2>

              <div className="mdv-seasons">
                {currentMedia.seasons.map(season => {
                  const isExpanded = expandedSeason === season.season_number;
                  const unavailableCount = localFiles.filter(file => file.season === season.season_number && !file.exists).length;
                  return (
                    <div key={season.season_number} className="mdv-tile mdv-season">
                      <button
                        onClick={() => setExpandedSeason(isExpanded ? null : season.season_number)}
                        className="mdv-season-toggle"
                      >
                        <div className="mdv-season-info">
                          {season.poster_path && (
                            <img src={season.poster_path} alt={season.name} loading="lazy" decoding="async" className="mdv-season-poster" />
                          )}
                          <div>
                            <h3 className="mdv-season-name">{season.name}</h3>
                            <p className="mdv-season-count">
                              {season.episode_count || (season.episodes ? season.episodes.length : 0)} Episodes
                              {unavailableCount > 0 && (
                                <span className="ml-2 mdv-tag mdv-tag--warn">
                                  {unavailableCount} unavailable {unavailableCount === 1 ? 'file' : 'files'}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>

                        {isExpanded
                          ? <ChevronUp className="mdv-icon-lg mdv-icon-accent" />
                          : <ChevronDown className="mdv-icon-lg mdv-icon-accent" />}
                      </button>

                      {isExpanded && (
                        <div className="mdv-season-body">
                          {season.overview && (
                            <p className="mdv-season-overview">{season.overview}</p>
                          )}

                          {season.episodes && season.episodes.length > 0 ? (
                            <div className="mdv-episodes">
                              {season.episodes.map(ep => {
                                const epKey = `${season.season_number}_${ep.episode_number}`;
                                const epProg = episodeProgressMap.get(epKey);
                                const outroStart = episodeOutros.get(epKey);
                                const epWatched = isEpisodeWatched(historyList, season.season_number, ep.episode_number, epProg, outroStart);
                                const epResumePosition = epProg && !isPlaybackCompleted(epProg, outroStart)
                                  ? epProg.position_seconds : 0;

                                const episodeFiles = episodeFilesMap.get(epKey) ?? [];
                                const sortedFiles = episodeFiles.filter(file => file.exists);
                                const unavailableFiles = episodeFiles.filter(file => !file.exists);
                                const selectedFileId = selectedEpFiles[epKey] || (sortedFiles[0] ? sortedFiles[0].id : undefined);
                                const activeEpFile = sortedFiles.find(f => f.id === selectedFileId) || sortedFiles[0];

                                const epPct = epProg && epProg.duration_seconds > 0
                                  ? Math.min(100, Math.round((epResumePosition / epProg.duration_seconds) * 100)) : 0;
                                const epWatchedHover = epWatched
                                  ? formatEpisodeWatchedHover(
                                      getEpisodeWatchedTimestamp(historyList, season.season_number, ep.episode_number, epProg, outroStart),
                                      'Watched'
                                    )
                                  : undefined;
                                const epInProgressHover = !epWatched && epResumePosition > 0
                                  ? formatEpisodeWatchedHover(epProg?.updated_at, 'Last watched')
                                  : undefined;

                                return (
                                  <div key={ep.episode_number} className="mdv-tile mdv-tile--sm mdv-episode relative group">
                                    {ep.still_path ? (
                                      <img src={ep.still_path} alt={ep.name} loading="lazy" decoding="async" className="mdv-episode-still" />
                                    ) : (
                                      <div className="w-28 h-16 bg-[#1a1c29] rounded-lg shrink-0 flex items-center justify-center text-gray-500 border border-[#2d3145]">
                                        <Tv className="w-6 h-6 text-sky-400" />
                                      </div>
                                    )}

                                    <div className="mdv-episode-info flex-1 min-w-0">
                                      <div className="mdv-episode-head flex items-center justify-between gap-2">
                                        <div className="flex items-center space-x-2 truncate">
                                          <h4 className="mdv-episode-title font-bold text-white text-sm truncate">
                                            E{ep.episode_number}. {ep.name}
                                          </h4>

                                          {epWatched ? (
                                            <span
                                              title={epWatchedHover}
                                              className="bg-emerald-950/80 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center space-x-1 shrink-0"
                                            >
                                              <CheckCircle2 className="w-3 h-3" />
                                              <span>Watched</span>
                                            </span>
                                          ) : (
                                            <span
                                              title={epInProgressHover}
                                              className="bg-[#1e212d] text-gray-400 border border-[#2f3448] text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                                            >
                                              {epResumePosition > 0 ? 'In progress' : 'Unwatched'}
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-2 shrink-0">
                                          {ep.air_date && <span className="mdv-episode-date text-xs text-gray-400 shrink-0">{ep.air_date}</span>}
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              toggleEpisodeWatchStatus(season.season_number, ep.episode_number, epWatched);
                                            }}
                                            className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 transition-all cursor-pointer ${
                                              epWatched
                                                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-400 hover:bg-emerald-500/30'
                                                : 'bg-[#181a26]/70 border-[#2f3448] text-gray-500 hover:border-emerald-400/60 hover:text-emerald-300'
                                            }`}
                                            title={epWatched ? 'Mark as Unwatched' : 'Mark as Watched'}
                                            aria-label={epWatched ? `Mark episode ${ep.episode_number} as unwatched` : `Mark episode ${ep.episode_number} as watched`}
                                            aria-pressed={epWatched}
                                          >
                                            <Check className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      </div>

                                      {ep.overview && (
                                        <p className="mdv-episode-overview text-xs text-gray-300 line-clamp-2 mt-1">{ep.overview}</p>
                                      )}

                                      {epPct > 0 && (
                                        <div className="w-full bg-[#232736] h-1.5 rounded-full overflow-hidden my-1.5">
                                          <div className="bg-[#E27D12] h-full rounded-full" style={{ width: `${epPct}%` }} />
                                        </div>
                                      )}

                                      {unavailableFiles.length > 0 && (
                                        <ul className="mt-2 space-y-1">
                                          {unavailableFiles.map(file => (
                                            <li key={file.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                              <span className="mdv-tag mdv-tag--warn">{localFileStatusLabel[localFileStatus(file)]}</span>
                                              <span className="min-w-0 break-all text-xs text-[var(--mdv-text-muted)]" title={file.path}>{file.filename}</span>
                                              <button type="button" className="mdv-btn mdv-btn-configure"
                                                aria-label={`Locate file for ${season.name}, episode ${ep.episode_number}: ${file.filename}`}
                                                onClick={() => editFile(file)}>
                                                Locate file
                                              </button>
                                            </li>
                                          ))}
                                        </ul>
                                      )}

                                      {/* Episode Playback & File Selector Row */}
                                      {(() => {
                                        const remoteEpPeer = peerAvailabilities.find(
                                          p => p.online && Boolean(findMatchingPeerFile(p.files, season.season_number, ep.episode_number))
                                        );
                                        const remoteEpFile = remoteEpPeer
                                          ? findMatchingPeerFile(remoteEpPeer.files, season.season_number, ep.episode_number)
                                          : undefined;

                                        return (
                                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 mt-1 border-t border-[#232736]">
                                        <div className="flex items-center space-x-2">
                                          {sortedFiles.length > 0 ? (
                                            <>
                                              <button
                                                onMouseEnter={() => {
                                                  handlePreviewHoverStart();
                                                  setHoveredEpisodePlay({
                                                    season: season.season_number,
                                                    episode: ep.episode_number,
                                                    filePath: activeEpFile.path,
                                                    position: epResumePosition
                                                  });
                                                }}
                                                onMouseLeave={() => {
                                                  handlePreviewHoverEnd();
                                                  setHoveredEpisodePlay(null);
                                                }}
                                                onClick={() => 
                                                  {
                                                    // handleTriggerPlay(activeEpFile, false, ep.name)
                                                    if (currentMedia.type === 'VideoGame' || playerModeSetting === 'os_default') {
                                                      handlePlayFile(activeEpFile);
                                                    } else {
                                                      setActivePlayerSession({
                                                        file: activeEpFile,
                                                        season: season.season_number,
                                                        episode: ep.episode_number,
                                                        position: epResumePosition,
                                                        title: ep.name || "",
                                                        previewFrame: epResumePosition > 0 ? getCachedVideoFrame(activeEpFile.path, epResumePosition) : null,
                                                        logoSourceRect: getLogoSourceRect(),
                                                        subtitleSourceRect: getSubtitleSourceRect()
                                                      });
                                                    }
                                                  }
                                                }
                                                className="bg-[#E27D12] hover:bg-[#E27D12] text-white font-bold text-xs px-3 py-1 rounded-lg flex items-center space-x-1.5 shadow-sm transition-all cursor-pointer"
                                              >
                                                <Play className="w-3.5 h-3.5" fill="currentColor" />
                                                <span>{epPct > 0 ? `Resume (${epPct}%)` : 'Play Episode'}</span>
                                              </button>

                                              {sortedFiles.length > 1 ? (
                                                <select
                                                  value={activeEpFile.id}
                                                  onChange={(e) => setSelectedEpFiles({ ...selectedEpFiles, [epKey]: e.target.value })}
                                                  className="bg-[#181a26] text-gray-200 border border-[#2d3145] text-[11px] rounded px-2 py-1 cursor-pointer"
                                                >
                                                  {sortedFiles.map(f => (
                                                    <option key={f.id} value={f.id}>
                                                      {getFileQualityLabel(f)} ({f.filename})
                                                    </option>
                                                  ))}
                                                </select>
                                              ) : (
                                                <span className="text-[11px] text-emerald-400 font-semibold flex items-center space-x-1">
                                                  <FolderCheck className="w-3.5 h-3.5" />
                                                  <span>{getFileQualityLabel(activeEpFile)}</span>
                                                </span>
                                              )}
                                            </>
                                          ) : remoteEpPeer && remoteEpFile ? (
                                            <button
                                              type="button"
                                              onMouseEnter={() => {
                                                handlePreviewHoverStart();
                                                setHoveredEpisodePlay({
                                                  season: season.season_number,
                                                  episode: ep.episode_number,
                                                  position: epResumePosition
                                                });
                                              }}
                                              onMouseLeave={() => {
                                                handlePreviewHoverEnd();
                                                setHoveredEpisodePlay(null);
                                              }}
                                              onClick={() =>
                                                handleStreamRemoteFile(
                                                  remoteEpPeer,
                                                  remoteEpFile,
                                                  season.season_number,
                                                  ep.episode_number,
                                                  ep.name || '',
                                                  epResumePosition
                                                )
                                              }
                                              className="bg-[#E27D12] hover:bg-[#f08b22] text-white font-bold text-xs px-3 py-1 rounded-lg flex items-center space-x-1.5 shadow-sm transition-all cursor-pointer"
                                              title={`Stream from ${remoteEpPeer.device.device_name}`}
                                            >
                                              <Play className="w-3.5 h-3.5" fill="currentColor" />
                                              <span>Play from Remote</span>
                                            </button>
                                          ) : episodeFiles.length === 0 ? (
                                            <span className="text-[11px] text-gray-500 flex items-center space-x-1 italic">
                                              <FolderX className="w-3.5 h-3.5" />
                                              <span>No associated local video file</span>
                                            </span>
                                          ) : null}

                                          {peerAvailabilities.length > 0 && (sortedFiles.length > 0 || (remoteEpPeer && remoteEpFile)) && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setPlayOnDeviceTarget({
                                                  file: sortedFiles.length > 0 ? activeEpFile : undefined,
                                                  season: season.season_number,
                                                  episode: ep.episode_number,
                                                  episodeTitle: ep.name || undefined,
                                                  position: epResumePosition,
                                                })
                                              }
                                              className="p-1.5 rounded-lg bg-[#181a26] hover:bg-[#232736] text-gray-300 hover:text-white border border-[#2d3145] transition-colors cursor-pointer"
                                              title="Play on another device"
                                              aria-label="Play episode on another device"
                                            >
                                              <Cast className="w-3.5 h-3.5" />
                                            </button>
                                          )}
                                        </div>

                                        {/* Three-dot menu for Episode Options */}
                                        <div className="relative">
                                          <button
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setActiveEpMenu(activeEpMenu === epKey ? null : epKey);
                                            }}
                                            className="text-gray-400 hover:text-white p-1 rounded hover:bg-[#25293a] transition-colors cursor-pointer"
                                            title="Episode options"
                                          >
                                            <MoreVertical className="w-4 h-4" />
                                          </button>

                                          {activeEpMenu === epKey && (
                                            <div
                                              onClick={(e) => e.stopPropagation()}
                                              className="absolute right-0 bottom-full mb-1 w-48 bg-[#181a26] border border-[#2d3145] rounded-xl shadow-xl py-1 z-30 animate-fadeIn text-xs"
                                            >
                                              <button
                                                onClick={() => {
                                                  setActiveEpMenu(null);
                                                  setLinkEpTarget({ season: season.season_number, episode: ep.episode_number });
                                                  setFilePathError('');
                                                  setFileMatchToReview(null);
                                                }}
                                                className="w-full text-left px-3 py-2 text-gray-200 hover:bg-[#7A4509]/50 hover:text-[#E27D12] flex items-center space-x-2 transition-colors cursor-pointer"
                                              >
                                                <LinkIcon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                                <span>Link / Reassign File</span>
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                        );
                                      })()}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="mdv-empty mdv-empty--sm">No individual episode listing downloaded.</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Derived State & Session Summary */}
          <section className="mdv-card mdv-card--roomy">
            <h2 className="mdv-card-title" {...companionHeadingProps('Derived Library Statistics')}>
              <Tag className="mdv-icon-lg mdv-icon-accent" />
              {renderCompanionHeadingText('Derived Library Statistics')}
            </h2>
            <div className="mdv-stats">
              <div className="mdv-tile mdv-stat">
                <span className="mdv-stat-label">Current Status</span>
                <p className="mdv-stat-value mdv-stat-value--accent">{state.current_status}</p>
              </div>
              {currentMedia.type === 'VideoGame' ? (
                <>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">Total Playtime</span>
                    <p className="mdv-stat-value">
                      {gamePlaytimeStats.totalSeconds > 0 ? formatPlaytimeSeconds(gamePlaytimeStats.totalSeconds) : '0m'}
                    </p>
                  </div>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">
                      {activeGameSession ? 'Current Session' : 'Play Sessions'}
                    </span>
                    <p className="mdv-stat-value">
                      {activeGameSession
                        ? formatLiveSessionClock(liveSessionDurationSeconds)
                        : gamePlaytimeStats.sessionCount}
                    </p>
                  </div>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">Last Played</span>
                    <p className="mdv-stat-value">
                      {activeGameSession
                        ? 'Playing now'
                        : gamePlaytimeStats.lastPlayedIso
                          ? new Date(gamePlaytimeStats.lastPlayedIso).toLocaleDateString()
                          : state.last_watched_played || 'Never'}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">Total Sessions</span>
                    <p className="mdv-stat-value">{historyList.length}</p>
                  </div>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">Rewatch / Replays</span>
                    <p className="mdv-stat-value">{state.rewatch_count}</p>
                  </div>
                  <div className="mdv-tile mdv-stat">
                    <span className="mdv-stat-label">Last Watched/Played</span>
                    <p className="mdv-stat-value">
                      {state.last_watched_played || 'N/A'}
                    </p>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Game Playtime & Session History */}
          {currentMedia.type === 'VideoGame' && (
            <section className="mdv-card mdv-card--roomy">
              <div className="mdv-card-header">
                <h2 className="mdv-card-title" {...companionHeadingProps(`Playtime Sessions (${gamePlaytimeStats.sessionCount})`)}>
                  <Gamepad2 className="mdv-icon-lg mdv-icon-accent" />
                  {renderCompanionHeadingText(`Playtime Sessions (${gamePlaytimeStats.sessionCount})`)}
                </h2>
                <button
                  type="button"
                  onClick={() => setIsGameSessionsCollapsed(collapsed => !collapsed)}
                  aria-expanded={!isGameSessionsCollapsed}
                  aria-label={isGameSessionsCollapsed ? 'Expand playtime sessions' : 'Collapse playtime sessions'}
                  className="mdv-btn mdv-btn-glass"
                  style={{ padding: '0.375rem' }}
                >
                  {isGameSessionsCollapsed
                    ? <ChevronDown className="mdv-icon-sm" />
                    : <ChevronUp className="mdv-icon-sm" />}
                </button>
              </div>

              {!isGameSessionsCollapsed && (
                <>
                  {activeGameSession && (
                    <div className="mdv-tile mdv-history-item border border-emerald-500/40 bg-emerald-950/20 mb-3">
                      <div className="mdv-history-row">
                        <div className="mdv-history-tags">
                          <span className="mdv-chip mdv-chip--status text-emerald-300 border-emerald-400/40">
                            Playing Now
                          </span>
                          <span className="mdv-chip mdv-chip--context">
                            {activeGameSession.launchSource === 'veyview' ? 'Launched in Veyview' : 'External Launch'}
                          </span>
                          {activeGameSession.processName && (
                            <span className="mdv-chip mdv-chip--context">{activeGameSession.processName}</span>
                          )}
                        </div>
                        <div className="mdv-history-meta font-mono text-emerald-300 font-bold">
                          {formatLiveSessionClock(liveSessionDurationSeconds)}
                        </div>
                      </div>
                      <div className="mdv-source">
                        Started {new Date(activeGameSession.startedAt).toLocaleString()} · Foreground:{' '}
                        {formatPlaytimeSeconds(activeGameSession.foregroundDurationSeconds)}
                      </div>
                    </div>
                  )}

                  {gameSessions.filter(s => !activeGameSession || s.id !== activeGameSession.id).length === 0 && !activeGameSession ? (
                    <p className="mdv-empty">
                      No playtime sessions recorded yet. Launch this game from Veyview or externally to start tracking automatically.
                    </p>
                  ) : (
                    <div className="mdv-history-list">
                      {gameSessions
                        .filter(s => !activeGameSession || s.id !== activeGameSession.id)
                        .map(s => {
                          const statusLabel =
                            s.status === 'active'
                              ? 'In Progress'
                              : s.status === 'crashed'
                                ? 'Crashed'
                                : s.status === 'interrupted'
                                  ? 'Interrupted'
                                  : 'Completed';
                          return (
                            <div key={s.id} className="mdv-tile mdv-history-item">
                              <div className="mdv-history-row">
                                <div className="mdv-history-tags">
                                  <span
                                    className={`mdv-chip mdv-chip--status ${
                                      s.status === 'crashed'
                                        ? 'text-rose-300 border-rose-500/40'
                                        : s.status === 'interrupted'
                                          ? 'text-amber-300 border-amber-500/40'
                                          : ''
                                    }`}
                                  >
                                    {statusLabel}
                                  </span>
                                  <span className="mdv-chip mdv-chip--context">
                                    {s.launch_source === 'veyview' ? 'Veyview' : 'External'}
                                  </span>
                                  {s.process_name && (
                                    <span className="mdv-chip mdv-chip--context">{s.process_name}</span>
                                  )}
                                </div>

                                <div className="mdv-history-meta">
                                  <span className="font-mono font-bold">
                                    {formatPlaytimeSeconds(s.total_duration_seconds)}
                                  </span>
                                  <span>{new Date(s.started_at).toLocaleDateString()}</span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-3">
                                <div className="mdv-source">
                                  {new Date(s.started_at).toLocaleString()}
                                  {s.ended_at ? ` → ${new Date(s.ended_at).toLocaleTimeString()}` : ''}
                                  {' · '}Foreground: {formatPlaytimeSeconds(s.foreground_duration_seconds)}
                                  {s.exit_code !== undefined && s.status === 'crashed' ? ` · Exit ${s.exit_code}` : ''}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDialog({ kind: 'delete-game-session', session: s })}
                                  aria-label="Delete playtime session"
                                  title="Delete session"
                                  className="text-gray-400 hover:text-red-400 shrink-0"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* History Timeline */}
          <section className="mdv-card mdv-card--roomy">
            <div className="mdv-card-header">
              <h2 className="mdv-card-title" {...companionHeadingProps(`Interaction Journal (${historyList.length})`)}>
                <History className="mdv-icon-lg mdv-icon-accent" />
                {renderCompanionHeadingText(`Interaction Journal (${historyList.length})`)}
              </h2>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => openHistoryModal()}
                  className="mdv-btn mdv-btn-accent mdv-btn-log"
                >
                  <Plus className="mdv-icon-sm" />
                  <span>Log Session</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsHistoryCollapsed(collapsed => !collapsed)}
                  aria-expanded={!isHistoryCollapsed}
                  aria-label={isHistoryCollapsed ? 'Expand log history' : 'Collapse log history'}
                  title={isHistoryCollapsed ? 'Expand log history' : 'Collapse log history'}
                  className="mdv-btn mdv-btn-glass"
                  style={{ padding: '0.375rem' }}
                >
                  {isHistoryCollapsed
                    ? <ChevronDown className="mdv-icon-sm" />
                    : <ChevronUp className="mdv-icon-sm" />}
                </button>
              </div>
            </div>

            {!isHistoryCollapsed && (
              <>
                {historyError && <p role="alert" className="text-sm text-red-400">{historyError}</p>}

                {historyList.length === 0 ? (
                  <p className="mdv-empty">No history sessions recorded yet.</p>
                ) : (
                  <div className="mdv-history-list">
                    {historyList.map(h => (
                      <div key={h.id} className="mdv-tile mdv-history-item">
                        <div className="mdv-history-row">
                          <div className="mdv-history-tags">
                            <span className="mdv-chip mdv-chip--status">
                              {h.status}
                            </span>
                            {h.context && (
                              <span className="mdv-chip mdv-chip--context">
                                Context: {h.context}
                              </span>
                            )}
                          </div>

                          <div className="mdv-history-meta">
                            {h.score && (
                              <span className="mdv-score">
                                <Star className="mdv-icon-sm" />
                                <span>{h.score} / 5</span>
                              </span>
                            )}
                            <span>{h.completed_at || h.started_at || h.created_at.split('T')[0]}</span>
                          </div>
                        </div>

                        {h.thoughts && (
                          <p className="mdv-thoughts">
                            "{h.thoughts}"
                          </p>
                        )}

                        <div className="flex items-center justify-between gap-3">
                          <div className="mdv-source">
                            Source: {h.source} {h.original_source_record_id ? `(ID: ${h.original_source_record_id})` : ''}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openHistoryModal(h)}
                              aria-label={`Edit ${h.status} log`}
                              title="Edit log"
                              className="text-gray-400 hover:text-white"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteHistory(h)}
                              aria-label={`Delete ${h.status} log`}
                              title="Delete log"
                              className="text-gray-400 hover:text-red-400"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        {/* Right Column: Local Files & Availability */}
        <div className="mdv-col mdv-col--side">
          {/* Local Storage & Executable Files */}
          <section ref={localFilesSectionRef} className="mdv-card scroll-mt-28">
            <div className="mdv-card-header flex-wrap">
              <h2 className="mdv-card-title mdv-card-title--sm" {...companionHeadingProps('Local System Files')}>
                <FolderCheck className="mdv-icon-md mdv-icon-accent" />
                {renderCompanionHeadingText('Local System Files')}
              </h2>

              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={scanLocalFolder} disabled={Boolean(scanningType) || isReviewing}
                  className="mdv-btn mdv-btn-configure disabled:opacity-50">
                  <FolderOpen className="mdv-icon-xs" />
                  <span>Scan folder</span>
                </button>
                <button type="button" onClick={() => editFile()} className="mdv-btn mdv-btn-configure">
                  <Edit3 className="mdv-icon-xs" />
                  <span>Configure Path</span>
                </button>
              </div>
            </div>
            {!isTauri() && (
              <input hidden type="file" multiple ref={input => {
                folderInputRef.current = input;
                input?.setAttribute('webkitdirectory', '');
              }} onChange={event => {
                const files = Array.from(event.target.files ?? []);
                if (files.length) void scanWebFiles(files, currentMedia.type, folderScanTarget);
                event.target.value = '';
              }} />
            )}
            {scanningType && <p role="status" className="mdv-empty">Scanning · {scanProgressCount} files processed</p>}
            {scanError && <p role="alert" className="text-sm text-rose-500">{scanError}</p>}
            {scanResult && !scanningType && (
              <LocalScanSummary result={scanResult.result} busy={isReviewing} onReview={reviewMatch} tone={theme.tone} />
            )}

            {localFiles.length === 0 ? (
              <p className="mdv-empty mdv-empty--sm">No local file detected for this media item.</p>
            ) : (
              <details className="mdv-dropdown" open={unavailableLocalFile ? true : undefined}>
                <summary className="mdv-dropdown-trigger">
                  View Local Files ({localFiles.length})
                </summary>
                <div className="mdv-list">
                  {localFiles.map(lf => (
                    <div key={lf.id} className="mdv-tile mdv-tile--sm mdv-file">
                      <div className="mdv-file-head">
                        <p className="mdv-file-name" title={lf.path}>
                          {lf.filename}
                        </p>
                        <div className="mdv-file-head-actions">
                          {lf.exists ? (
                            <span className="mdv-tag mdv-tag--ok">Available</span>
                          ) : (
                            <span className="mdv-tag mdv-tag--warn">{localFileStatusLabel[localFileStatus(lf)]}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => editFile(lf)}
                            className={lf.exists ? 'mdv-icon-btn' : 'mdv-btn mdv-btn-configure'}
                            title={lf.exists ? 'Edit file path' : 'Locate file'}
                            aria-label={lf.exists ? `Edit ${lf.filename}` : `Locate file: ${lf.filename}`}
                          >
                            {lf.exists ? <Edit3 className="mdv-icon-xs" /> : <span>Locate file</span>}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (window.confirm(`Remove "${lf.filename}" from this library entry? The file on disk will not be deleted.`)) {
                                await deleteLocalFile(lf.id);
                              }
                            }}
                            className="mdv-icon-btn mdv-icon-btn--danger"
                            title="Delete local file entry"
                            aria-label={`Delete ${lf.filename}`}
                          >
                            <Trash2 className="mdv-icon-xs" />
                          </button>
                        </div>
                      </div>

                      {currentMedia.type === 'TV Series' && (
                        <p className="text-xs font-semibold">
                          {lf.season !== undefined && lf.episode !== undefined
                            ? `Season ${lf.season} · Episode ${lf.episode}${lf.end_episode && lf.end_episode > lf.episode ? `–${lf.end_episode}` : ''}`
                            : 'Episode not linked'}
                        </p>
                      )}
                      <p className="mdv-file-path">{lf.path}</p>

                      {lf.exists && (
                        <button
                          onClick={() => {
                            const season = currentMedia.seasons?.find(s => s.season_number === lf.season);
                            const episode = season?.episodes?.find(e => e.episode_number === lf.episode);
                            const episodeName = episode?.name || lf.parsed_title || lf.filename;
                            
                            // Get saved progress for this file/episode if available
                            const epProg = allProgress.find(p => 
                              // p.id === lf.id &&
                              p.season === Number(lf.season) &&
                              p.episode === Number(lf.episode)
                            );
                            const position = epProg?epProg?.position_seconds > 0 ? epProg.position_seconds : 0 : 0;
                            if (currentMedia.type === 'VideoGame' || playerModeSetting === 'os_default') {
                              handlePlayFile(lf);
                            } else {
                              setActivePlayerSession({
                                file: lf,
                                season: Number(lf.season),
                                episode: Number(lf.episode),
                                position: position,
                                title: episodeName || "",
                                previewFrame: position > 0 ? getCachedVideoFrame(lf.path, position) : null,
                                logoSourceRect: getLogoSourceRect(),
                                subtitleSourceRect: getSubtitleSourceRect()
                              });
                            }
                          }}
                          className="mdv-btn mdv-btn-launch"
                        >
                          <Play className="mdv-icon-sm" fill="currentColor" />
                          <span>Launch File</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                </details>
            )}
          </section>

          {/* Streaming & Provider Availability */}
          <section className="mdv-card">
            <h2 className="mdv-card-title mdv-card-title--sm" {...companionHeadingProps('Streaming & Availability')}>
              <Globe className="mdv-icon-md mdv-icon-accent" />
              {renderCompanionHeadingText('Streaming & Availability')}
            </h2>
            {availabilities.length === 0 ? (
              <div className="mdv-tile mdv-tile--sm mdv-availability mdv-availability--empty">
                Streaming availability provider ready. Configure regional options in Settings.
              </div>
            ) : (
              <div className="mdv-list">
                {availabilities.map(av => (
                  <div key={av.id} className="mdv-tile mdv-tile--sm mdv-availability">
                    <div>
                      <p className="mdv-availability-provider">{av.provider}</p>
                      <p className="mdv-availability-type">{av.availability_type} ({av.country || 'Global'})</p>
                    </div>
                    {av.url && (
                      <a
                        href={av.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mdv-link"
                      >
                        Open
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
      {/* Related Media Rail Section */}
      <div
        className="mdv-related mdv-sidebar-aware max-w-7xl mx-auto px-6 pb-12"
        data-sidebar-aware
        style={{ paddingLeft: isDesktopLayout ? undefined : '1rem' }}
      >
        <section className="mdv-card mdv-card--roomy">
          <h2 className="mdv-card-title flex items-center space-x-2" {...companionHeadingProps('Related Media, Prequels & Sequels')}>
            <Sparkles className="mdv-icon-lg mdv-icon-accent" />
            {renderCompanionHeadingText('Related Media, Prequels & Sequels')}
          </h2>

          {isLoadingRelated ? (
            <div className="flex items-center space-x-2 py-6 text-gray-400 text-xs">
              <Loader2 className="w-4 h-4 animate-spin text-[#E27D12]" />
              <span>Loading related media relationships from provider...</span>
            </div>
          ) : relatedMedia.length === 0 ? (
            <p className="mdv-empty">No direct prequels, sequels, or related series recorded for this media item.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 pt-3">
              {relatedMedia.map((item, idx) => {
                const isAdded = addedExternalIds.has(item.external_id) || addedExternalIds.has(`${item.provider}:${item.external_id}`);

                return (
                  <div
                    key={`${item.external_id}_${idx}`}
                    className="group relative bg-[#1b1d2a] border border-[#2d3145] hover:border-[#E27D12] rounded-xl overflow-hidden shadow-lg transition-all flex flex-col justify-between"
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      data-tv-focusable="true"
                      onClick={async () => {
                        if (item.external_id) {
                          const existing = await dbService.getMediaByExternalId(item.provider, item.external_id);
                          if (existing) {
                            if (onSelectMedia) {
                              onSelectMedia(existing);
                            } else {
                              updateCurrentMedia(existing);
                            }
                            return;
                          }
                        }

                        const provider = item.type === 'VideoGame' ? igdbProvider : tmdbProvider;
                        setPreviewRelatedItem(item);
                        setIsLoadingPreview(true);
                        try {
                          const details = await provider.getMediaDetails(item.external_id);
                          setPreviewDetails(details);
                        } catch {
                          setPreviewDetails(null);
                        } finally {
                          setIsLoadingPreview(false);
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.currentTarget.click();
                        }
                      }}
                      className="relative aspect-[2/3] cursor-pointer overflow-hidden bg-[#232736]"
                    >
                      {item.poster ? (
                        <img
                          src={item.poster}
                          alt={item.title}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center text-gray-400">
                          {getTypeIcon()}
                          <span className="text-[10px] mt-1 line-clamp-2">{item.title}</span>
                        </div>
                      )}

                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!isAdded) {
                            await handleAddRelatedToLibrary(item);
                          }
                        }}
                        disabled={isAdded}
                        title={isAdded ? 'Already in Library' : 'Add to Library (Planned)'}
                        className={`absolute top-2 right-2 p-1.5 rounded-lg backdrop-blur-md shadow-lg transition-all cursor-pointer z-10 ${
                          isAdded
                            ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-500/50 cursor-default'
                            : 'bg-[#E27D12]/90 hover:bg-[#E27D12] text-white border border-[#E27D12]/30 hover:scale-110'
                        }`}
                      >
                        {isAdded ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    <div className="p-2.5 space-y-1">
                      <h4 className="font-bold text-xs text-white truncate" title={item.title}>
                        {item.title}
                      </h4>
                      <div className="flex items-center justify-between text-[10px] text-gray-400">
                        <span>{item.release_year || ''}</span>
                        {isAdded && <span className="text-emerald-400 font-semibold">In Library</span>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
      {/* Tags Section */}
      {currentMedia.keywords && currentMedia.keywords.length > 0 && (
        <div
          className="mdv-related mdv-sidebar-aware max-w-7xl mx-auto px-6 pb-12"
          data-sidebar-aware
          style={{ paddingLeft: isDesktopLayout ? undefined : '1rem' }}
        >
          <section className="mdv-card mdv-card--roomy">
            <h2 className="mdv-card-title flex items-center space-x-2" {...companionHeadingProps('Tags')}>
              <Tag className="mdv-icon-lg mdv-icon-accent" />
              {renderCompanionHeadingText('Tags')}
            </h2>
            <div className="mdv-genres pt-2">
              {currentMedia.keywords.map(tag => (
                <button
                  key={tag}
                  type="button"
                  data-tv-focusable="true"
                  className="mdv-genre cursor-pointer transition-transform hover:scale-105 hover:brightness-125"
                  title={`Filter by tag: ${tag}`}
                  onClick={e => {
                    e.stopPropagation();
                    handleTriggerSearch(`tag:${tag.trim().replace(/\s+/g, '-')}`);
                  }}
                >
                  {tag}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      </>
      )}

      {/* Ephemeral Related Media Detail Preview Modal */}
      {previewRelatedItem && (
        <div
          role="dialog"
          aria-modal="true"
          data-focus-zone="modal"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-[#14161f] border border-[#2d3145] rounded-2xl w-full max-w-2xl flex flex-col max-h-[85vh] shadow-2xl overflow-hidden animate-fadeIn">
            <div className="p-5 border-b border-[#232736] flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Sparkles className="w-5 h-5 text-[#E27D12]" />
                <h3 className="text-lg font-bold text-white">Related Item Preview</h3>
              </div>
              <button
                onClick={() => {
                  setPreviewRelatedItem(null);
                  setPreviewDetails(null);
                }}
                className="text-gray-400 hover:text-white p-1 rounded-lg hover:bg-[#1f222e] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 flex-1 overflow-y-auto">
              {isLoadingPreview ? (
                <div className="flex items-center space-x-2 py-8 text-gray-400 text-xs justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-[#E27D12]" />
                  <span>Loading full entry details...</span>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row gap-5">
                  {(previewDetails?.poster || previewRelatedItem.poster) && (
                    <img
                      src={previewDetails?.poster || previewRelatedItem.poster}
                      alt={previewRelatedItem.title}
                      className="w-32 aspect-[2/3] object-cover rounded-xl border border-[#2d3145] shrink-0 shadow-lg"
                    />
                  )}

                  <div className="space-y-2 text-xs text-gray-300 flex-1">
                    <h2 className="text-xl font-black text-white">{previewDetails?.title || previewRelatedItem.title}</h2>
                    <div className="flex items-center space-x-3 text-[#E27D12] font-semibold">
                      <span>{previewDetails?.release_year || previewRelatedItem.release_year}</span>
                      <span>•</span>
                      <span>{previewRelatedItem.type}</span>
                      <span>•</span>
                      <span>{previewRelatedItem.provider}</span>
                    </div>

                    {previewDetails?.genres && previewDetails.genres.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {previewDetails.genres.map(g => (
                          <span key={g} className="bg-[#232736] text-gray-300 border border-[#2d3145] text-[10px] px-2 py-0.5 rounded-full">
                            {g}
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="text-gray-300 leading-relaxed pt-2">
                      {previewDetails?.description || previewRelatedItem.description || 'No detailed synopsis recorded.'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 border-t border-[#232736] flex items-center justify-between bg-[#11131c]">
              <span className="text-xs text-gray-400">
                {addedExternalIds.has(previewRelatedItem.external_id)
                  ? 'This entry is already in your library.'
                  : 'Browsing preview mode without persisting to database.'}
              </span>

              <div className="flex space-x-2">
                <button
                  onClick={() => {
                    setPreviewRelatedItem(null);
                    setPreviewDetails(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-[#2d3145] text-gray-300 hover:bg-[#1a1c29] text-xs font-semibold transition-colors cursor-pointer"
                >
                  Close
                </button>

                {!addedExternalIds.has(previewRelatedItem.external_id) && (
                  <button
                    onClick={async () => {
                      await handleAddRelatedToLibrary(previewRelatedItem);
                      setPreviewRelatedItem(null);
                      setPreviewDetails(null);
                    }}
                    className="px-5 py-2 rounded-xl bg-[#E27D12] hover:bg-[#E27D12] text-white text-xs font-bold transition-all shadow-md cursor-pointer flex items-center space-x-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add to Library (Planned)</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fix Match Modal */}
      {showFixMatchModal && (
        <FixMatchModal
          media={currentMedia}
          isOpen={showFixMatchModal}
          onClose={() => setShowFixMatchModal(false)}
          onMatchedUpdated={(updated) => {
            updateCurrentMedia(updated);
          }}
          onRequestMerge={(mediaA, mediaB) => {
            setMergePair({ mediaA, mediaB });
            setShowMergeModal(true);
          }}
          isCollapsed={isCollapsed}
          accentColor={detailAccentColor}
        />
      )}

      {/* Backdrop Picker Modal */}
      {showBackdropPicker && (
        <BackdropPickerModal
          media={currentMedia}
          isOpen={showBackdropPicker}
          onClose={() => setShowBackdropPicker(false)}
          onBackgroundUpdated={(updated, isApplied) => {
            if (isApplied) {
              setCustomBackdrop(updated.backdrop || null);
            }
            updateCurrentMedia(updated);
          }}
          isCollapsed={isCollapsed}
          sidebarHideEnabled={sidebarHideEnabled}
          accentColor={detailAccentColor}
          hasLocalFiles={localFiles.length > 0}
        />
      )}

      {/* Merge Duplicate Modal */}
      {showMergeModal && mergePair && (
        <MergeDuplicateModal
          mediaA={mergePair.mediaA}
          mediaB={mergePair.mediaB}
          isOpen={showMergeModal}
          onClose={() => {
            setShowMergeModal(false);
            setMergePair(null);
          }}
          onMerged={(surviving) => {
            setShowMergeModal(false);
            setMergePair(null);
            updateCurrentMedia(surviving);
          }}
        />
      )}

      {/* Log History Modal */}
      {showAddHistoryModal && (
        <div role="dialog" aria-modal="true" data-focus-zone="modal" className="mdv-modal-backdrop">
          <div className="mdv-modal" style={getModalSurfaceStyle(detailAccentColor)}>
            <h3 className="mdv-modal-title">{editingHistory ? 'Edit Interaction Log' : 'Log Interaction Session'}</h3>
            <form onSubmit={handleAddHistorySubmit} className="mdv-form">
              <div>
                <label className="mdv-label">Status</label>
                <select
                  value={newStatus}
                  onChange={e => setNewStatus(e.target.value as MediaStatus)}
                  className="mdv-input"
                >
                  <option value="Finished">Finished</option>
                  {currentMedia.type === 'TV Series' && <option value="Watched Episode">Watched Episode</option>}
                  <option value="Currently">Currently Active</option>
                  <option value="Abandoned">Abandoned / Paused</option>
                  <option value="Paused">Paused</option>
                  <option value="Planned">Planned</option>
                </select>
              </div>

              <div>
                <label className="mdv-label">Started</label>
                <input
                  type="date"
                  value={newStartedAt}
                  onChange={e => setNewStartedAt(e.target.value)}
                  className="mdv-input"
                />
              </div>

              <div>
                <label className="mdv-label">Completed / Logged</label>
                <input
                  type="date"
                  value={newCompletedAt}
                  onChange={e => setNewCompletedAt(e.target.value)}
                  className="mdv-input"
                />
              </div>

              <div>
                <label className="mdv-label">Score (1 - 5)</label>
                <input
                  type="number"
                  min="1"
                  max="5"
                  value={newScore}
                  onChange={e => setNewScore(e.target.value === '' ? '' : Number(e.target.value))}
                  className="mdv-input"
                />
              </div>

              <div>
                <label className="mdv-label">Context Tag</label>
                <input
                  type="text"
                  placeholder="e.g. 2+ Rewatch, restart, Season 1-2 rewatch"
                  value={newContext}
                  onChange={e => setNewContext(e.target.value)}
                  className="mdv-input"
                />
              </div>

              <div>
                <label className="mdv-label">Thoughts / Review</label>
                <textarea
                  rows={3}
                  placeholder="Your personal review or notes..."
                  value={newThoughts}
                  onChange={e => setNewThoughts(e.target.value)}
                  className="mdv-input"
                />
              </div>

              {historyError && <p role="alert" className="text-sm text-red-400">{historyError}</p>}

              <div className="mdv-modal-actions">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddHistoryModal(false);
                    setEditingHistory(null);
                  }}
                  className="mdv-btn mdv-btn-cancel"
                >
                  Cancel
                </button>
                <button type="submit" className="mdv-btn mdv-btn-accent mdv-btn-save">
                  {editingHistory ? 'Save Changes' : 'Save Log'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Link File to Episode Modal */}
      {linkEpTarget && (
        <div role="dialog" aria-modal="true" data-focus-zone="modal" className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#14161f] border border-[#2d3145] rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl animate-fadeIn">
            <div className="flex items-center justify-between border-b border-[#232736] pb-3">
              <h3 className="font-bold text-base text-white flex items-center space-x-2">
                <LinkIcon className="w-5 h-5 text-sky-400" />
                <span>Link Local File to Season {linkEpTarget.season} Episode {linkEpTarget.episode}</span>
              </h3>
              <button
                onClick={closeFileEditor}
                className="text-gray-400 hover:text-white p-1 rounded-lg hover:bg-[#1f222e] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-gray-300">
              Select an existing local file from your library or enter a custom file path to associate with Season {linkEpTarget.season} Episode {linkEpTarget.episode}.
            </p>

            <div className="space-y-3">
              {localFiles.length > 0 && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-gray-400">Select Existing Library File</label>
                  <select
                    value={selectedFileToLink}
                    onChange={(e) => setSelectedFileToLink(e.target.value)}
                    className="w-full bg-[#1b1d2a] border border-[#2d3145] rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="">-- Choose Local File --</option>
                    {localFiles.map(f => (
                      <option key={f.id} value={f.id}>
                        {f.filename} ({f.path})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-gray-400">Or Enter Custom File Path</label>
                <div className="mdv-input-row">
                  <input
                    type="text"
                    placeholder="C:\Media\TV\Show\S01E03.mkv"
                    value={customPath}
                    onChange={(e) => {
                      setCustomPath(e.target.value);
                      setFileMatchToReview(null);
                    }}
                    className="w-full bg-[#1b1d2a] border border-[#2d3145] rounded-xl px-3 py-2 text-xs text-white font-mono"
                  />
                  {isTauri() && (
                    <button
                      type="button"
                      onClick={handleBrowseLocalFile}
                      className="mdv-btn mdv-btn-configure shrink-0"
                  title="Browse for a local file"
                    >
                      <FolderOpen className="mdv-icon-xs" />
                      <span>Browse</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {filePathFeedback}
            <div className="flex items-center justify-end space-x-2 pt-3 border-t border-[#232736]">
              <button
                onClick={closeFileEditor}
                className="px-4 py-2 rounded-xl border border-[#2d3145] text-gray-300 hover:bg-[#1a1c29] text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>

              <button
                onClick={() => void saveFilePath()}
                disabled={isSavingFilePath || Boolean(fileMatchToReview) || (!selectedFileToLink && !customPath.trim())}
                className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-xs shadow-md transition-all cursor-pointer"
              >
                Save Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Play On Device Modal */}
      {playOnDeviceTarget !== null && (
        <PlayOnDeviceModal
          isOpen={true}
          onClose={() => setPlayOnDeviceTarget(null)}
          mediaTitle={currentMedia.title}
          episodeTag={
            playOnDeviceTarget.season && playOnDeviceTarget.episode
              ? `S${String(playOnDeviceTarget.season).padStart(2, '0')}E${String(playOnDeviceTarget.episode).padStart(2, '0')}`
              : undefined
          }
          accentColor={detailAccentColor}
          localDevice={localDeviceInfo}
          localFile={playOnDeviceTarget.file}
          peerAvailabilities={peerAvailabilities}
          isScanningPeers={isScanningPeers}
          onRefreshPeers={() => void refreshPeerAvailabilities()}
          onPlayLocal={() => {
            void handleTriggerPlay(
              playOnDeviceTarget.file,
              false,
              playOnDeviceTarget.episodeTitle,
              playOnDeviceTarget
            );
          }}
          onStreamFromPeer={(peer, remoteFile) => {
            handleStreamRemoteFile(
              peer,
              remoteFile,
              playOnDeviceTarget.season,
              playOnDeviceTarget.episode,
              playOnDeviceTarget.episodeTitle,
              playOnDeviceTarget.position
            );
          }}
          onTriggerRemotePlay={(peer, remoteFile, ownerDeviceId) =>
            handleTriggerRemotePlay(
              peer,
              remoteFile,
              playOnDeviceTarget.season,
              playOnDeviceTarget.episode,
              playOnDeviceTarget.position,
              playOnDeviceTarget.file,
              playOnDeviceTarget.episodeTitle,
              ownerDeviceId
            )
          }
          findMatchingPeerFile={(files) =>
            findMatchingPeerFile(
              files,
              playOnDeviceTarget.season,
              playOnDeviceTarget.episode
            )
          }
        />
      )}

      {/* Returning Logo Morph Transition from Video Player */}
      {returningLogoMorph && typeof document !== 'undefined' && createPortal(
        <>
          {returningLogoMorph.src && returningLogoMorph.rect && (
            <img
              src={returningLogoMorph.src}
              alt=""
              aria-hidden="true"
              className="fixed pointer-events-none z-[9999] object-contain object-left drop-shadow-[0_10px_10px_rgba(0,0,0,0.8)]"
              style={{
                left: returningLogoMorph.rect.left,
                top: returningLogoMorph.rect.top,
                width: returningLogoMorph.rect.width,
                height: returningLogoMorph.rect.height,
                transition:
                  'left 420ms cubic-bezier(0.22, 1, 0.36, 1), top 420ms cubic-bezier(0.22, 1, 0.36, 1), width 420ms cubic-bezier(0.22, 1, 0.36, 1), height 420ms cubic-bezier(0.22, 1, 0.36, 1)'
              }}
            />
          )}
          {returningLogoMorph.subtitle && (
            <div
              aria-hidden="true"
              className="fixed pointer-events-none z-[9999] whitespace-nowrap text-sm lg:text-base font-bold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]"
              style={{
                left: returningLogoMorph.subtitle.left,
                top: returningLogoMorph.subtitle.top,
                transformOrigin: 'top left',
                opacity: returningLogoMorph.subtitle.active && returningLogoMorph.subtitle.fadeOut ? 0 : 0.9,
                transform: returningLogoMorph.subtitle.active
                  ? `translate3d(0px, 0px, 0) scale(${returningLogoMorph.subtitle.scale})`
                  : `translate3d(${returningLogoMorph.subtitle.dx}px, ${returningLogoMorph.subtitle.dy}px, 0) scale(1)`,
                transition:
                  'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease-out'
              }}
            >
              {returningLogoMorph.subtitle.text}
            </div>
          )}
        </>,
        document.body
      )}

      {/* Video Player Modal Overlay */}
      {activePlayerSession && (
        <VideoPlayerModal
          media={currentMedia}
          activeFile={activePlayerSession.file}
          seasonNumber={activePlayerSession.season}
          episodeNumber={activePlayerSession.episode}
          episodeTitle={activePlayerSession.title}
          initialPosition={activePlayerSession.position}
          previewFrame={activePlayerSession.previewFrame}
          previewSourceRect={activePlayerSession.previewSourceRect}
          logoUrl={logoUrl}
          logoSourceRect={activePlayerSession.logoSourceRect}
          subtitleSourceRect={activePlayerSession.subtitleSourceRect}
          onRecoverStream={async (file,position) => {
            if (!file.remoteOwnerId) return false;
            const prepared = await syncEngine.preparePeerFile(file.remoteOwnerId,currentMedia.id,file.id);
            setActivePlayerSession(previous => previous?.file.path === file.path ? {...previous,
              position,file:{...file,path:prepared.streamUrl!,remote_subtitles:prepared.subtitles}} : previous);
            return true;
          }}
          allLocalFiles={allPlayableFiles}
          initialFillToScreen={fillVideoToScreen}
          onClose={(exitLogoRect, exitSubtitle) => {
            setActivePlayerSession(null);
            const targetRect = exitLogoRect && getLogoSourceRect();
            const hoveredSubRect = exitSubtitle ? getSubtitleSourceRect() : null;
            const subTargetLeft = hoveredSubRect
              ? hoveredSubRect.left
              : targetRect
                ? targetRect.left
                : exitSubtitle?.rect.left ?? 0;
            const subTargetTop = hoveredSubRect
              ? hoveredSubRect.top
              : targetRect
                ? targetRect.top + targetRect.height + 6
                : exitSubtitle?.rect.top ?? 0;
            const subTargetScale = hoveredSubRect && exitSubtitle && exitSubtitle.rect.height > 0
              ? hoveredSubRect.height / exitSubtitle.rect.height
              : 1;

            if ((exitLogoRect && logoUrl && targetRect) || exitSubtitle) {
              if (returningLogoTimerRef.current) {
                clearTimeout(returningLogoTimerRef.current);
              }
              setReturningLogoMorph({
                src: exitLogoRect && logoUrl && targetRect ? logoUrl : undefined,
                rect: exitLogoRect && logoUrl && targetRect ? exitLogoRect : undefined,
                subtitle: exitSubtitle ? {
                  text: exitSubtitle.text,
                  left: subTargetLeft,
                  top: subTargetTop,
                  dx: exitSubtitle.rect.left - subTargetLeft,
                  dy: exitSubtitle.rect.top - subTargetTop,
                  scale: 1,
                  active: false,
                  fadeOut: !hoveredSubRect
                } : null
              });
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  setReturningLogoMorph(prev => prev ? {
                    ...prev,
                    rect: targetRect && prev.rect ? targetRect : prev.rect,
                    subtitle: prev.subtitle ? {
                      ...prev.subtitle,
                      active: true,
                      scale: subTargetScale
                    } : null
                  } : null);
                });
              });
              returningLogoTimerRef.current = setTimeout(() => {
                returningLogoTimerRef.current = null;
                setReturningLogoMorph(null);
              }, 440);
            }
            loadSettings();
            void Promise.all([refreshLocalFiles(), refreshHistoryAndState()])
              .catch(error => console.error('Failed to refresh media details after playback:', error));
          }}
          onPlaybackCompleted={refreshHistoryAndState}
          onEpisodeChange={(nextFile, s, ep, title, position) => {
            const seasonNum = s || nextFile.season || 1;
            const epNum = ep || nextFile.episode || 1;
            const matchedSeason = currentMedia.seasons?.find(sm => Number(sm.season_number) === Number(seasonNum));
            const matchedEpisode = matchedSeason?.episodes?.find(em => Number(em.episode_number) === Number(epNum));
            if (nextFile.remoteOwnerId) {
              const peer = peerAvailabilities.find(p => p.device.device_id === nextFile.remoteOwnerId);
              const file = peer?.files.find(f => f.id === nextFile.id);
              if (peer && file) void handleStreamRemoteFile(peer, file, seasonNum, epNum, title, position);
              return;
            }
            const resolvedEpTitle = title || matchedEpisode?.name || nextFile.parsed_title || nextFile.filename;
            setActivePlayerSession({
              file: nextFile,
              season: seasonNum,
              episode: epNum,
              position: position || 0,
              title: resolvedEpTitle,
              previewFrame: position && position > 0 ? getCachedVideoFrame(nextFile.path, position) : null
            });
            refreshLocalFiles();
          }}
        />
      )}

      {/* File / Executable Selector Modal */}
      {showFilePickerModal && (
        <div role="dialog" aria-modal="true" data-focus-zone="modal" className="mdv-modal-backdrop">
          <div className="mdv-modal" style={getModalSurfaceStyle(detailAccentColor)}>
            <h3 className="mdv-modal-title">
              {editingLocalFile ? (editingLocalFile.exists ? 'Edit Local File Path' : 'Locate file') : 'Add local file'}
            </h3>
            <form onSubmit={handleCustomPathSubmit} className="mdv-form">
              <div>
                <label className="mdv-label">
                  Local File Path / Shortcut (.exe, .lnk, .mkv)
                </label>
                <div className="mdv-input-row">
                  <input
                    type="text"
                    required
                    placeholder={currentMedia.type === 'VideoGame' ? 'D:\\Games\\Game.lnk or .exe' : 'D:\\Movies\\Film.mkv'}
                    value={customPath}
                    onChange={e => {
                      setCustomPath(e.target.value);
                      setFileMatchToReview(null);
                    }}
                    className="mdv-input mdv-input--mono"
                  />
                  {isTauri() && (
                    <button
                      type="button"
                      onClick={handleBrowseLocalFile}
                      className="mdv-btn mdv-btn-configure shrink-0"
                      title="Browse for a local file"
                    >
                      <FolderOpen className="mdv-icon-xs" />
                      <span>Browse</span>
                    </button>
                  )}
                </div>
              </div>

              {filePathFeedback}
              <div className="mdv-modal-actions">
                <button
                  type="button"
                  onClick={closeFileEditor}
                  className="mdv-btn mdv-btn-cancel"
                >
                  Cancel
                </button>
                <button type="submit" disabled={isSavingFilePath || Boolean(fileMatchToReview)}
                  className="mdv-btn mdv-btn-accent mdv-btn-save">
                  {editingLocalFile && !editingLocalFile.exists ? 'Relink file' : 'Save File Path'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ConfirmModal
        isOpen={confirmDialog !== null}
        title={
          confirmDialog?.kind === 'delete-media'
            ? 'Delete Media Entry'
            : confirmDialog?.kind === 'delete-history'
              ? 'Delete History Log'
              : confirmDialog?.kind === 'delete-game-session'
                ? 'Delete Playtime Session'
                : 'Action Failed'
        }
        message={
          confirmDialog?.kind === 'delete-media'
            ? `Delete "${currentMedia.title}" and all related library records? Local files on disk will not be deleted.`
            : confirmDialog?.kind === 'delete-history'
              ? 'Delete this history log? This cannot be undone.'
              : confirmDialog?.kind === 'delete-game-session'
                ? 'Delete this recorded playtime session? This cannot be undone.'
                : confirmDialog?.message || ''
        }
        confirmLabel={
          confirmDialog?.kind === 'error'
            ? 'OK'
            : 'Delete'
        }
        destructive={
          confirmDialog?.kind === 'delete-media'
          || confirmDialog?.kind === 'delete-history'
          || confirmDialog?.kind === 'delete-game-session'
        }
        alertOnly={confirmDialog?.kind === 'error'}
        onConfirm={() => {
          if (confirmDialog?.kind === 'delete-media') {
            void executeDeleteMedia();
          } else if (confirmDialog?.kind === 'delete-history') {
            void executeDeleteHistory(confirmDialog.history);
          } else if (confirmDialog?.kind === 'delete-game-session') {
            void deleteGameSessionEntry(confirmDialog.session.id).finally(() => setConfirmDialog(null));
          } else {
            setConfirmDialog(null);
          }
        }}
        onCancel={() => setConfirmDialog(null)}
      />
    </div>
  );
};
