import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Building, Film, Gamepad2, Globe, Loader2, Maximize2, RotateCcw, Search, Tv, X } from 'lucide-react';
import { Media, MediaType } from '../types/media';
import { dbService } from '../services/DatabaseService';
import { localLauncherService } from '../services/LocalLauncherService';
import { parseMediaTextFilter, resolveCompanyLogo } from '../services/MediaTextFilter';
export type { SingleFilterGhostCompletion } from '../services/MediaTextFilter';
export { computeSingleFilterGhostCompletion } from '../services/MediaTextFilter';
import { LibrarySearchResult, useLibrarySearch } from '../hooks/useLibrarySearch';
import { ExternalSearchEntry, useExternalMetadataSearch } from '../hooks/useExternalMetadataSearch';
import { HighlightedFilterInput } from './HighlightedFilterInput';
import { getModalSurfaceStyle } from '../helper/mediaDetailTheme';
import { useMobileBackHandler } from '../helper/mobileBackStack';
import { useTvMode } from '../tv/TvModeContext';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { focusElementSafely, moveFocus } from '../tv/spatialNavigation';

type SearchResult = LibrarySearchResult | ExternalSearchEntry;

interface FloatingFilterVisual {
  key: string;
  kind: 'cast' | 'publisher' | 'developer';
  label: string;
  imageUrl: string;
  sourceTokenValue: string;
  initialTopPct: number;
  initialLeftPct: number;
  initialRotate: number;
}

interface BubblePhysicsState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotate: number;
  width: number;
  height: number;
  isDragging: boolean;
  bypassModalCollisionUntilExit?: boolean;
}

export interface FloatingBubbleOriginRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FloatingBubbleOrigin {
  key: string;
  rect: FloatingBubbleOriginRect;
}

export function computeInitialBubblePosition(params: {
  item: Pick<FloatingFilterVisual, 'key' | 'initialLeftPct' | 'initialTopPct' | 'initialRotate'>;
  bubbleWidth: number;
  bubbleHeight: number;
  avatarHeight?: number;
  viewportWidth: number;
  viewportHeight: number;
  origin?: FloatingBubbleOrigin | null;
}): { x: number; y: number; rotate: number; fromOrigin: boolean } {
  const { item, bubbleWidth, bubbleHeight, avatarHeight, viewportWidth, viewportHeight, origin } = params;
  const margin = 8;
  const maxX = Math.max(margin, viewportWidth - bubbleWidth - margin);
  const maxY = Math.max(margin, viewportHeight - bubbleHeight - margin);

  if (origin && origin.key === item.key) {
    const originCenterX = origin.rect.left + origin.rect.width / 2;
    const originCenterY = origin.rect.top + origin.rect.height / 2;
    const targetAvatarHeight = avatarHeight ?? bubbleHeight;
    const rawX = originCenterX - bubbleWidth / 2;
    const rawY = originCenterY - targetAvatarHeight / 2;
    return {
      x: Math.min(Math.max(margin, rawX), maxX),
      y: Math.min(Math.max(margin, rawY), maxY),
      rotate: 0,
      fromOrigin: true
    };
  }

  return {
    x: Math.min(Math.max(margin, (item.initialLeftPct / 100) * viewportWidth), maxX),
    y: Math.min(Math.max(margin, (item.initialTopPct / 100) * viewportHeight), maxY),
    rotate: item.initialRotate,
    fromOrigin: false
  };
}

const PERIMETER_SLOTS: Array<{ top: number; left: number }> = [
  { top: 14, left: 8 },
  { top: 16, left: 84 },
  { top: 42, left: 6 },
  { top: 40, left: 86 },
  { top: 68, left: 10 },
  { top: 66, left: 82 },
  { top: 82, left: 26 },
  { top: 82, left: 66 },
  { top: 6, left: 26 },
  { top: 6, left: 68 }
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normalizeFilterToken(value: string): string {
  return value.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

interface UniversalSearchOverlayProps {
  isOpen: boolean;
  initialQuery?: string;
  initialBubbleOrigin?: FloatingBubbleOrigin | null;
  onClose: () => void;
  onOpenMedia: (media: Media, options?: { autoPlayFileId?: string; play?: boolean }) => void;
  onExpandToFullScreen?: (query: string) => void;
}

function getTypeIcon(type: MediaType) {
  if (type === 'Film') return <Film className="h-4 w-4" />;
  if (type === 'TV Series') return <Tv className="h-4 w-4" />;
  return <Gamepad2 className="h-4 w-4" />;
}

function renderHighlightedTitle(title: string, rawQuery: string): React.ReactNode {
  const query = rawQuery.trim();
  if (!query) return title;

  const lowerTitle = title.toLocaleLowerCase();
  const lowerQuery = query.toLocaleLowerCase();
  const fullMatchIndex = lowerTitle.indexOf(lowerQuery);
  if (fullMatchIndex !== -1) {
    return (
      <>
        {title.slice(0, fullMatchIndex)}
        <mark className="rounded bg-[#E27D12]/25 px-0.5 text-white">
          {title.slice(fullMatchIndex, fullMatchIndex + query.length)}
        </mark>
        {title.slice(fullMatchIndex + query.length)}
      </>
    );
  }

  const tokens = Array.from(new Set(query.split(/\s+/).filter(Boolean))).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return title;

  const escapedTokens = tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escapedTokens.join('|')})`, 'gi');
  const parts = title.split(regex);
  if (parts.length === 1) return title;

  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded bg-[#E27D12]/25 px-0.5 text-white">
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        )
      )}
    </>
  );
}

export const UniversalSearchOverlay: React.FC<UniversalSearchOverlayProps> = ({
  isOpen,
  initialQuery = '',
  initialBubbleOrigin = null,
  onClose,
  onOpenMedia,
  onExpandToFullScreen,
}) => {
  const { isTvMode } = useTvMode();
  const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  useTvBackHandler(isOpen, () => {
    onClose();
    return true;
  });
  useMobileBackHandler(isOpen && !isTvMode, () => {
    onClose();
    return true;
  });
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [actionError, setActionError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLElement>(null);
  const resultsContainerRef = useRef<HTMLDivElement>(null);
  const resultRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const bubbleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const bubblePhysicsRef = useRef<Map<string, BubblePhysicsState>>(new Map());
  const dragStateRef = useRef<{
    key: string;
    pointerId: number;
    offsetX: number;
    offsetY: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const suppressedClickKeyRef = useRef<string | null>(null);
  const shouldScrollActiveRef = useRef(false);
  const consumedOriginKeyRef = useRef<string | null>(null);

  const {
    media,
    companyLogos,
    isLoading: isLoadingLibrary,
    errorMessage: loadErrorMessage,
    parsedQuery,
    ghostCompletion,
    combinedResults: localResults,
    compactSuggestions,
  } = useLibrarySearch({ enabled: isOpen, query });

  const {
    externalEntries,
    isSearchingApi,
    externalError,
    runExternalSearch,
    addExternalResult,
  } = useExternalMetadataSearch({
    enabled: isOpen,
    query,
    parsedQuery,
    isLoadingLibrary,
    localResultCount: localResults.length,
    media,
    autoFallback: true,
  });

  const results: SearchResult[] = useMemo(
    () => [...localResults, ...externalEntries],
    [localResults, externalEntries]
  );

  const errorMessage = actionError || loadErrorMessage || externalError;

  const handleAcceptGhost = useCallback(() => {
    if (!ghostCompletion) return;
    setQuery(prev => {
      if (!ghostCompletion) return prev;
      return `${prev.slice(0, ghostCompletion.tokenStartIndex)}${ghostCompletion.completedToken} `;
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [ghostCompletion]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery(initialQuery);
    setActionError('');
    setActiveIndex(0);
    if (isTvMode) {
      requestAnimationFrame(() => focusElementSafely(inputRef.current, 'auto'));
    } else {
      inputRef.current?.focus();
    }
  }, [initialQuery, isOpen, isTvMode]);

  useEffect(() => {
    setActionError('');
    setActiveIndex(0);
  }, [isOpen, query]);

  const floatingFilterVisuals = useMemo<FloatingFilterVisual[]>(() => {
    if (!parsedQuery.filters.length) return [];

    const collected: Array<{
      key: string;
      kind: 'cast' | 'publisher' | 'developer';
      label: string;
      imageUrl: string;
      sourceTokenValue: string;
    }> = [];
    const seenKeys = new Set<string>();

    const allCast = media.flatMap(item => item.cast || []);
    const companyLogoEntries = new Map<string, { name: string; url: string }>();
    for (const [name, url] of Object.entries(companyLogos)) {
      if (url) companyLogoEntries.set(normalizeFilterToken(name), { name, url });
    }
    for (const item of media) {
      if (item.publisher && item.publisher_logo) {
        companyLogoEntries.set(normalizeFilterToken(item.publisher), { name: item.publisher, url: item.publisher_logo });
      }
      if (item.developer && item.developer_logo) {
        companyLogoEntries.set(normalizeFilterToken(item.developer), { name: item.developer, url: item.developer_logo });
      }
    }

    for (const filter of parsedQuery.filters) {
      if (filter.kind === 'cast') {
        const needle = normalizeFilterToken(filter.cast);
        if (!needle) continue;
        const exactMatches = allCast.filter(c => c.profile_path && normalizeFilterToken(c.name) === needle);
        const partialMatches = allCast.filter(
          c => c.profile_path && normalizeFilterToken(c.name) !== needle && normalizeFilterToken(c.name).includes(needle)
        );
        for (const matchedCast of [...exactMatches, ...partialMatches]) {
          if (!matchedCast.profile_path) continue;
          const key = `cast:${matchedCast.name.toLocaleLowerCase()}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            collected.push({
              key,
              kind: 'cast',
              label: matchedCast.name,
              imageUrl: matchedCast.profile_path,
              sourceTokenValue: filter.cast
            });
          }
          if (collected.length >= PERIMETER_SLOTS.length) break;
        }
      } else if (filter.kind === 'publisher' || filter.kind === 'developer') {
        const rawValue = filter.kind === 'publisher' ? filter.publisher : filter.developer;
        const needle = normalizeFilterToken(rawValue);
        if (!needle) continue;
        const exactMatch = companyLogoEntries.get(needle);
        const matches: Array<{ name: string; url: string }> = exactMatch ? [exactMatch] : [];
        for (const [normName, entry] of companyLogoEntries.entries()) {
          if (normName !== needle && normName.includes(needle)) {
            matches.push(entry);
          }
        }
        for (const matched of matches) {
          const key = `${filter.kind}:${matched.name.toLocaleLowerCase()}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            collected.push({
              key,
              kind: filter.kind,
              label: matched.name,
              imageUrl: matched.url,
              sourceTokenValue: rawValue
            });
          }
          if (collected.length >= PERIMETER_SLOTS.length) break;
        }
      }
      if (collected.length >= PERIMETER_SLOTS.length) break;
    }

    const usedSlots = new Set<number>();
    return collected.slice(0, PERIMETER_SLOTS.length).map(item => {
      const h = hashString(item.key);
      let slotIdx = h % PERIMETER_SLOTS.length;
      while (usedSlots.has(slotIdx)) {
        slotIdx = (slotIdx + 1) % PERIMETER_SLOTS.length;
      }
      usedSlots.add(slotIdx);

      const base = PERIMETER_SLOTS[slotIdx];
      const jitterX = ((h >>> 4) % 5) - 2; // -2% to +2%
      const jitterY = ((h >>> 8) % 5) - 2; // -2% to +2%
      const rotate = ((h >>> 12) % 13) - 6; // -6deg to +6deg

      return {
        ...item,
        initialTopPct: Math.min(86, Math.max(4, base.top + jitterY)),
        initialLeftPct: Math.min(88, Math.max(4, base.left + jitterX)),
        initialRotate: rotate
      };
    });
  }, [parsedQuery.filters, media, companyLogos]);

  const isShowingSuggestions =
    !parsedQuery.query.trim() && !parsedQuery.filters.length && compactSuggestions.length > 0;
  const navigableCount = isShowingSuggestions ? compactSuggestions.length : results.length;

  useEffect(() => {
    setActiveIndex(index => Math.min(index, Math.max(0, navigableCount - 1)));
    resultRefs.current.length = navigableCount;
  }, [navigableCount]);

  useEffect(() => {
    if (!isOpen || !shouldScrollActiveRef.current) return;
    shouldScrollActiveRef.current = false;
    if (activeIndex === 0 && resultsContainerRef.current) {
      resultsContainerRef.current.scrollTop = 0;
      return;
    }
    const activeEl = resultRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, isOpen]);

  const executeResult = async (result: SearchResult, openDetails = false) => {
    try {
      setActionError('');
      if (openDetails) {
        const media = result.kind === 'external' ? undefined : result.media;
        if (media) {
          void dbService.recordMediaEngagement(media.id, 'search_hit');
          onOpenMedia(media);
          onClose();
        }
        return;
      }
      if (result.kind === 'media') {
        void dbService.recordMediaEngagement(result.media.id, 'search_hit');
        onOpenMedia(result.media, { play: true });
        onClose();
        return;
      }
      if (result.kind === 'file') {
        if (result.media) {
          void dbService.recordMediaEngagement(result.media.id, 'search_hit');
          onOpenMedia(result.media, { autoPlayFileId: result.file.id });
        } else {
          if (!result.file.exists) {
            setActionError('This local file is unavailable.');
            return;
          }
          const launchResult = await localLauncherService.launchFile(result.file);
          if (!launchResult.success) throw new Error(launchResult.message);
        }
        onClose();
        return;
      }

      const addedMedia = await addExternalResult(result.candidate);
      void dbService.recordMediaEngagement(addedMedia.id, 'search_hit');
      onOpenMedia(addedMedia);
      onClose();
    } catch (error) {
      console.error('Failed to execute universal search result:', error);
      setActionError(error instanceof Error ? error.message : 'Could not open this result.');
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!isAndroid && event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault();
      void runExternalSearch(query);
    } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'k') {
      if (onExpandToFullScreen) {
        event.preventDefault();
        event.stopPropagation();
        onExpandToFullScreen(query);
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      shouldScrollActiveRef.current = true;
      setActiveIndex(index => navigableCount ? (index + 1) % navigableCount : 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      shouldScrollActiveRef.current = true;
      setActiveIndex(index => navigableCount ? (index - 1 + navigableCount) % navigableCount : 0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (isShowingSuggestions) {
        const selectedSuggestion = compactSuggestions[activeIndex];
        if (selectedSuggestion) {
          void dbService.recordMediaEngagement(selectedSuggestion.id, 'search_hit');
          onOpenMedia(selectedSuggestion, event.shiftKey ? undefined : { play: true });
          onClose();
        }
        return;
      }
      const selected = results[activeIndex];
      if (selected) void executeResult(selected, event.shiftKey);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const handleSelectFloatingVisual = useCallback((item: FloatingFilterVisual) => {
    const completedToken = `${item.kind}:${item.label.trim().replace(/\s+/g, '-')}`;
    const targetNorm = normalizeFilterToken(item.label);
    const escapedSource = item.sourceTokenValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tokenRegex = new RegExp(`(^|\\s)${item.kind}:(?:"${escapedSource}"|${escapedSource})(?=\\s|$)`, 'i');
    setQuery(prev => {
      const existingFilters = parseMediaTextFilter(prev).filters;
      const alreadyExists = existingFilters.some(f => {
        if (f.kind !== item.kind) return false;
        const val = f.kind === 'cast' ? f.cast : f.kind === 'publisher' ? f.publisher : f.developer;
        return normalizeFilterToken(val) === targetNorm;
      });
      if (alreadyExists) {
        return prev;
      }
      if (tokenRegex.test(prev)) {
        const replaced = prev.replace(tokenRegex, `$1${completedToken}`);
        return replaced.endsWith(' ') ? replaced : `${replaced} `;
      }
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${completedToken} ` : `${completedToken} `;
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!isOpen) {
      consumedOriginKeyRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    consumedOriginKeyRef.current = null;
  }, [initialBubbleOrigin]);

  useLayoutEffect(() => {
    if (!isOpen || floatingFilterVisuals.length === 0) {
      bubblePhysicsRef.current.clear();
      dragStateRef.current = null;
      return;
    }

    const activeKeys = new Set(floatingFilterVisuals.map(v => v.key));
    for (const existingKey of bubblePhysicsRef.current.keys()) {
      if (!activeKeys.has(existingKey)) {
        bubblePhysicsRef.current.delete(existingKey);
      }
    }

    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const initialModalRect = modalRef.current?.getBoundingClientRect();

    for (const item of floatingFilterVisuals) {
      if (!bubblePhysicsRef.current.has(item.key)) {
        const h = hashString(item.key);
        const angle = ((h % 360) * Math.PI) / 180;
        const speed = 38 + (h % 26); // 38..63 px/s gentle ambient float
        const el = bubbleRefs.current.get(item.key);
        const width = el?.offsetWidth || 100;
        const height = el?.offsetHeight || 96;
        const avatarEl = el?.firstElementChild?.firstElementChild as HTMLElement | null;
        const avatarHeight = avatarEl?.offsetHeight || (width >= 80 ? 80 : 64);

        const eligibleOrigin =
          initialBubbleOrigin &&
          initialBubbleOrigin.key === item.key &&
          consumedOriginKeyRef.current !== initialBubbleOrigin.key
            ? initialBubbleOrigin
            : null;

        const { x, y, rotate, fromOrigin } = computeInitialBubblePosition({
          item,
          bubbleWidth: width,
          bubbleHeight: height,
          avatarHeight,
          viewportWidth: vw,
          viewportHeight: vh,
          origin: eligibleOrigin
        });

        let vx = Math.cos(angle) * speed;
        let vy = Math.sin(angle) * speed;
        let bypassModalCollisionUntilExit = false;

        if (fromOrigin && eligibleOrigin) {
          consumedOriginKeyRef.current = eligibleOrigin.key;
          if (initialModalRect && initialModalRect.width > 0 && initialModalRect.height > 0) {
            const modalPad = 8;
            const mLeft = initialModalRect.left - modalPad;
            const mRight = initialModalRect.right + modalPad;
            const mTop = initialModalRect.top - modalPad;
            const mBottom = initialModalRect.bottom + modalPad;
            const overlapLeft = x + width - mLeft;
            const overlapRight = mRight - x;
            const overlapTop = y + height - mTop;
            const overlapBottom = mBottom - y;

            if (overlapLeft > 0 && overlapRight > 0 && overlapTop > 0 && overlapBottom > 0) {
              // Glide smoothly out from the clicked position instead of snapping on frame 1
              bypassModalCollisionUntilExit = true;
              const minOverlap = Math.min(overlapLeft, overlapRight, overlapTop, overlapBottom);
              const exitSpeed = 220;
              if (minOverlap === overlapLeft) {
                vx = -exitSpeed;
                vy = Math.sin(angle) * 35;
              } else if (minOverlap === overlapRight) {
                vx = exitSpeed;
                vy = Math.sin(angle) * 35;
              } else if (minOverlap === overlapTop) {
                vx = Math.cos(angle) * 35;
                vy = -exitSpeed;
              } else {
                vx = Math.cos(angle) * 35;
                vy = exitSpeed;
              }
            }
          }
        }

        bubblePhysicsRef.current.set(item.key, {
          x,
          y,
          vx,
          vy,
          rotate,
          width,
          height,
          isDragging: false,
          bypassModalCollisionUntilExit
        });

        if (el) {
          el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rotate}deg)`;
        }
      }
    }

    let rafId = 0;
    let lastTimestamp = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      const curVw = window.innerWidth;
      const curVh = window.innerHeight;
      const modalRect = modalRef.current?.getBoundingClientRect();
      const margin = 8;
      const modalPad = 8;

      for (const [key, state] of bubblePhysicsRef.current.entries()) {
        const el = bubbleRefs.current.get(key);
        if (!el) continue;

        if (state.width === 0 || state.height === 0) {
          state.width = el.offsetWidth || 100;
          state.height = el.offsetHeight || 96;
        }

        if (!state.isDragging) {
          state.x += state.vx * dt;
          state.y += state.vy * dt;

          // Mild damping after a fast throw, while keeping gentle ambient drift
          const speed = Math.hypot(state.vx, state.vy);
          if (speed > 85) {
            const damp = Math.pow(0.22, dt);
            state.vx *= damp;
            state.vy *= damp;
          } else if (speed > 0 && speed < 32) {
            const boost = 32 / speed;
            state.vx *= 1 + (boost - 1) * dt * 2;
            state.vy *= 1 + (boost - 1) * dt * 2;
          }

          // Viewport edges & corners collision
          const maxX = Math.max(margin, curVw - state.width - margin);
          const maxY = Math.max(margin, curVh - state.height - margin);

          if (state.x <= margin) {
            state.x = margin;
            state.vx = Math.abs(state.vx) * 0.9;
          } else if (state.x >= maxX) {
            state.x = maxX;
            state.vx = -Math.abs(state.vx) * 0.9;
          }

          if (state.y <= margin) {
            state.y = margin;
            state.vy = Math.abs(state.vy) * 0.9;
          } else if (state.y >= maxY) {
            state.y = maxY;
            state.vy = -Math.abs(state.vy) * 0.9;
          }

          // Search modal collision
          if (modalRect && modalRect.width > 0 && modalRect.height > 0) {
            const mLeft = modalRect.left - modalPad;
            const mRight = modalRect.right + modalPad;
            const mTop = modalRect.top - modalPad;
            const mBottom = modalRect.bottom + modalPad;

            const overlapLeft = state.x + state.width - mLeft;
            const overlapRight = mRight - state.x;
            const overlapTop = state.y + state.height - mTop;
            const overlapBottom = mBottom - state.y;

            if (overlapLeft > 0 && overlapRight > 0 && overlapTop > 0 && overlapBottom > 0) {
              if (!state.bypassModalCollisionUntilExit) {
                const minOverlap = Math.min(overlapLeft, overlapRight, overlapTop, overlapBottom);
                const minBounce = 45;

                if (minOverlap === overlapLeft) {
                  state.x = mLeft - state.width;
                  state.vx = -Math.max(minBounce, Math.abs(state.vx) * 0.9);
                } else if (minOverlap === overlapRight) {
                  state.x = mRight;
                  state.vx = Math.max(minBounce, Math.abs(state.vx) * 0.9);
                } else if (minOverlap === overlapTop) {
                  state.y = mTop - state.height;
                  state.vy = -Math.max(minBounce, Math.abs(state.vy) * 0.9);
                } else {
                  state.y = mBottom;
                  state.vy = Math.max(minBounce, Math.abs(state.vy) * 0.9);
                }
              }
            } else if (state.bypassModalCollisionUntilExit) {
              state.bypassModalCollisionUntilExit = false;
            }
          }
        }

        el.style.transform = `translate3d(${state.x.toFixed(1)}px, ${state.y.toFixed(1)}px, 0) rotate(${state.rotate}deg)`;
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isOpen, floatingFilterVisuals, initialBubbleOrigin]);

  const handleBubblePointerDown = useCallback((item: FloatingFilterVisual, event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const state = bubblePhysicsRef.current.get(item.key);
    if (!state) return;

    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    state.isDragging = true;
    suppressedClickKeyRef.current = null;

    dragStateRef.current = {
      key: item.key,
      pointerId: event.pointerId,
      offsetX: event.clientX - state.x,
      offsetY: event.clientY - state.y,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      lastTime: performance.now(),
      vx: 0,
      vy: 0,
      moved: false
    };
  }, []);

  const handleBubblePointerMove = useCallback((item: FloatingFilterVisual, event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.key !== item.key || drag.pointerId !== event.pointerId) return;
    const state = bubblePhysicsRef.current.get(item.key);
    if (!state) return;

    const travel = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (travel > 4) {
      drag.moved = true;
    }

    const now = performance.now();
    const dt = Math.max(0.004, (now - drag.lastTime) / 1000);
    drag.vx = ((event.clientX - drag.lastX) / dt) * 0.6;
    drag.vy = ((event.clientY - drag.lastY) / dt) * 0.6;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    drag.lastTime = now;

    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - state.width - margin);
    const maxY = Math.max(margin, window.innerHeight - state.height - margin);
    state.x = Math.min(maxX, Math.max(margin, event.clientX - drag.offsetX));
    state.y = Math.min(maxY, Math.max(margin, event.clientY - drag.offsetY));
  }, []);

  const handleBubblePointerUp = useCallback((item: FloatingFilterVisual, event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.key !== item.key || drag.pointerId !== event.pointerId) return;
    const state = bubblePhysicsRef.current.get(item.key);
    if (state) {
      state.isDragging = false;
      if (drag.moved) {
        const maxThrow = 550;
        state.vx = Math.max(-maxThrow, Math.min(maxThrow, drag.vx));
        state.vy = Math.max(-maxThrow, Math.min(maxThrow, drag.vy));
        suppressedClickKeyRef.current = item.key;
      }
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStateRef.current = null;
  }, []);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {!isTvMode && floatingFilterVisuals.map(item => (
        <button
          key={item.key}
          ref={el => {
            if (el) {
              bubbleRefs.current.set(item.key, el);
            } else {
              bubbleRefs.current.delete(item.key);
            }
          }}
          type="button"
          style={{
            top: 0,
            left: 0,
            willChange: 'transform',
            touchAction: 'none'
          }}
          title={`Select or drag ${item.kind}: ${item.label}`}
          onPointerDown={event => handleBubblePointerDown(item, event)}
          onPointerMove={event => handleBubblePointerMove(item, event)}
          onPointerUp={event => handleBubblePointerUp(item, event)}
          onPointerCancel={event => handleBubblePointerUp(item, event)}
          onClick={event => {
            event.stopPropagation();
            if (suppressedClickKeyRef.current === item.key) {
              suppressedClickKeyRef.current = null;
              return;
            }
            handleSelectFloatingVisual(item);
          }}
          className="fixed z-0 hidden sm:flex flex-col items-center gap-1.5 select-none animate-fadeIn opacity-90 cursor-grab active:cursor-grabbing hover:opacity-100 focus:outline-none"
        >
          <div className="flex flex-col items-center gap-1.5 transition-transform duration-150 hover:scale-110">
            {item.kind === 'cast' ? (
              <div className="h-16 w-16 md:h-20 md:w-20 overflow-hidden rounded-full border border-white/25 bg-white/10 p-0.5 shadow-2xl backdrop-blur-md">
                <img
                  src={item.imageUrl}
                  alt={item.label}
                  draggable={false}
                  className="h-full w-full rounded-full object-cover"
                />
              </div>
            ) : (
              <div className="rounded-2xl border border-white/25 bg-white/10 px-3.5 py-2 shadow-2xl backdrop-blur-md">
                <img
                  src={item.imageUrl}
                  alt={item.label}
                  draggable={false}
                  className="h-7 max-w-[110px] w-auto object-contain"
                />
              </div>
            )}
            <span className="max-w-[130px] truncate rounded-full border border-white/10 bg-black/55 px-2.5 py-0.5 text-[10px] font-medium text-white/80 backdrop-blur-sm">
              {item.label}
            </span>
          </div>
        </button>
      ))}
      <section
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        data-focus-zone="modal"
        aria-label="Universal search"
        onKeyDown={e => {
          if (isTvMode) {
            const active = document.activeElement;
            const isBoxFocusedInput = active instanceof HTMLElement && active.hasAttribute('data-tv-box-focus');
            const isEditingInput = active instanceof HTMLInputElement && !isBoxFocusedInput;

            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              if (isEditingInput) return;
              e.preventDefault();
              moveFocus(e.key === 'ArrowLeft' ? 'left' : 'right', modalRef.current ?? undefined);
              return;
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              moveFocus(e.key === 'ArrowUp' ? 'up' : 'down', modalRef.current ?? undefined);
              return;
            }
            const isResultButton = active instanceof HTMLButtonElement && resultRefs.current.includes(active);
            if (e.key === 'Enter' && (active instanceof HTMLButtonElement || isBoxFocusedInput) &&
              !(e.shiftKey && isResultButton)) {
              return;
            }
          }
          handleKeyDown(e);
        }}
        className="relative w-full max-w-2xl overflow-visible rounded-2xl border border-white/10 shadow-2xl shadow-black/60"
        style={getModalSurfaceStyle()}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-5 rounded-t-2xl">
          <Search className="h-5 w-5 shrink-0 text-white/45" />
          <HighlightedFilterInput
            ref={inputRef}
            value={query}
            onChange={setQuery}
            placeholder="Search your library (type / for filters)..."
            aria-label="Search your library"
            autoFocus={!isTvMode}
            wrapperClassName="flex-1"
            inputClassName="h-16 w-full bg-transparent text-lg outline-none placeholder:text-white/35"
            highlightClassName="text-lg"
            highlightStyle={{ fontFamily: 'inherit', fontSize: '1.125rem', lineHeight: '1.75rem', letterSpacing: 'normal' }}
            scope="library"
            ghostSuffix={ghostCompletion?.remainingText}
            onAcceptGhost={handleAcceptGhost}
          />
          {(isLoadingLibrary || isSearchingApi) && <Loader2 className="h-4 w-4 animate-spin text-white/45" />}
          {(parsedQuery.query.trim().length > 0 || isAndroid || isTvMode) && (
            <button
              type="button"
              onClick={() => void runExternalSearch(query)}
              aria-label="Search online"
              title="Search online (Ctrl+Enter)"
              disabled={!parsedQuery.query.trim() || isSearchingApi}
              className="rounded-lg p-2 text-white/45 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
            >
              <Globe className="h-4 w-4" />
            </button>
          )}
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              title="Clear search"
              className="rounded-lg p-2 text-white/45 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          {onExpandToFullScreen && (
            <button
              type="button"
              onClick={() => onExpandToFullScreen(query)}
              aria-label="Expand to full-screen search"
              title="Expand to full-screen search (Ctrl+Shift+K)"
              className="rounded-lg p-2 text-white/45 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          )}
          <button onClick={onClose} aria-label="Close search" className="rounded-lg p-2 text-white/45 hover:bg-white/10 hover:text-white cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        {isTvMode && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-2.5">
            {[
              { label: 'Movies', token: 'type:movie ' },
              { label: 'TV Shows', token: 'type:show ' },
              { label: 'Games', token: 'type:game ' },
              { label: 'Available Locally', token: 'local:available ' },
            ].map(chip => (
              <button
                key={chip.label}
                type="button"
                onClick={() => setQuery(prev => (prev.includes(chip.token.trim()) ? prev : `${prev ? `${prev.trim()} ` : ''}${chip.token}`))}
                className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-gray-200 hover:border-[#E27D12]/60 hover:bg-[#E27D12]/15 hover:text-white cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}
        <div ref={resultsContainerRef} className="max-h-[60vh] overflow-y-auto p-2">
          {errorMessage && <p role="alert" className="px-4 py-3 text-sm text-rose-300">{errorMessage}</p>}
          {(!query.trim() || (!parsedQuery.query.trim() && !parsedQuery.filters.length)) && (
            compactSuggestions.length > 0 ? (
              <div className="space-y-1">
                <div className="px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                  Suggested from Your Library
                </div>
                {compactSuggestions.map((item, index) => (
                  <button
                    key={`suggest-${item.id}`}
                    ref={el => {
                      resultRefs.current[index] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onFocus={() => setActiveIndex(index)}
                    onClick={() => {
                      void dbService.recordMediaEngagement(item.id, 'search_hit');
                      onOpenMedia(item, { play: true });
                      onClose();
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left transition-colors cursor-pointer ${
                      activeIndex === index ? 'bg-white/10 text-white' : 'text-white/80 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-11 w-8 rounded-md object-cover"
                      />
                    ) : (
                      <span className="flex h-11 w-8 items-center justify-center rounded-md bg-white/5 text-white/55">
                        {getTypeIcon(item.type)}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{item.title}</span>
                      <span className="block truncate text-xs text-white/45">
                        {item.type}
                        {item.release_year ? ` · ${item.release_year}` : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-4 py-6 text-sm text-white/45">Search titles or type / for filters (type:movie, genre:Action, year:2024)...</p>
            )
          )}
          {Boolean(parsedQuery.query.trim() || parsedQuery.filters.length) && !isLoadingLibrary && !isSearchingApi && !results.length && !errorMessage && (
            <p className="px-4 py-6 text-sm text-white/45">No matches found in your library or online.</p>
          )}
          {(() => {
            const hasPublisherFilter = parsedQuery.filters.some(f => f.kind === 'publisher');
            let lastPublisherHeader: string | undefined;
            return results.map((result, index) => {
            const title = result.kind === 'media'
              ? result.media.title
              : result.kind === 'file'
                ? (result.file.parsed_title || result.file.filename)
                : result.candidate.title;
            const type = result.kind === 'media'
              ? result.media.type
              : result.kind === 'file'
                ? result.media?.type || (result.file.file_type === 'game_executable' ? 'VideoGame' : result.file.file_type === 'tv_episode' ? 'TV Series' : 'Film')
                : result.candidate.type;
            const unavailable = result.kind === 'file'
              ? !result.file.exists
              : result.kind === 'media' && result.media.type === 'VideoGame' && !result.file;
            const subtitle = result.kind === 'media'
              ? `${result.media.type}${result.media.release_year ? ` · ${result.media.release_year}` : ''}`
              : result.kind === 'file'
                ? `${result.media ? `${result.media.title} · ` : ''}${result.file.filename}`
                : `${result.candidate.type}${result.candidate.release_year ? ` · ${result.candidate.release_year}` : ''} · Add to library`;
            const resultKey = result.kind === 'media'
              ? `media-${result.media.id}`
              : result.kind === 'file'
                ? `file-${result.file.id}`
                : `external-${result.candidate.provider}-${result.candidate.external_id}`;

            const publisherHeaderName = result.kind === 'media'
              ? (result.matchedPublisher || (hasPublisherFilter ? result.media.publisher : undefined))
              : undefined;
            const showPublisherHeader = Boolean(publisherHeaderName && publisherHeaderName !== lastPublisherHeader);
            if (publisherHeaderName) {
              lastPublisherHeader = publisherHeaderName;
            }
            const publisherLogoUrl = showPublisherHeader && result.kind === 'media'
              ? resolveCompanyLogo(publisherHeaderName, companyLogos, result.media.publisher_logo)
              : undefined;

            return (
              <React.Fragment key={resultKey}>
                {showPublisherHeader && publisherHeaderName && (
                  <div className="flex items-center gap-2.5 px-4 pt-3 pb-1.5 text-xs font-semibold text-white/80">
                    {publisherLogoUrl ? (
                      <span className="inline-flex h-7 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 backdrop-blur-md">
                        <img
                          src={publisherLogoUrl}
                          alt={publisherHeaderName}
                          className="h-4 max-w-[88px] w-auto object-contain"
                        />
                      </span>
                    ) : (
                      <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/10 bg-white/5 text-[#E27D12]">
                        <Building className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <span>{publisherHeaderName}</span>
                  </div>
                )}
                <button
                  ref={el => {
                    resultRefs.current[index] = el;
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => void executeResult(result)}
                  className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors ${
                    activeIndex === index ? 'bg-white/10 text-white' : 'text-white/80 hover:bg-white/5'
                  }`}
                >
                  {(result.kind === 'media' ? result.media.poster : result.kind === 'file' ? result.media?.poster : result.candidate.poster)
                    ? <img
                        src={result.kind === 'media' ? result.media.poster : result.kind === 'file' ? result.media?.poster : result.candidate.poster}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-12 w-9 rounded-md object-cover"
                      />
                    : <span className="flex h-12 w-9 items-center justify-center rounded-md bg-white/5 text-white/55">{getTypeIcon(type)}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {renderHighlightedTitle(title, parsedQuery.query)}
                    </span>
                    <span className="block truncate text-xs text-white/45">
                      {subtitle}
                      {result.kind === 'media' && result.matchedKeyword && (
                        <span className="ml-1.5 text-[11px] text-[#E27D12]/80">
                          · Keyword: {result.matchedKeyword}
                        </span>
                      )}
                      {result.kind === 'external' && result.score === -1 && (
                        <span className="ml-1.5 text-[11px] text-white/35">
                          · Related match
                        </span>
                      )}
                    </span>
                  </span>
                  {unavailable && <span className="rounded-full bg-rose-400/10 px-2 py-1 text-[10px] font-semibold text-rose-300">Unavailable</span>}
                  {result.kind === 'external' && <span className="text-xs text-sky-300">Add</span>}
                  {result.kind === 'file' && result.file.exists && <span className="text-xs text-emerald-300">Available</span>}
                </button>
              </React.Fragment>
            );
            });
          })()}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 px-5 py-3 text-[11px] text-white/35 rounded-b-2xl">
          {isTvMode ? (
            <>
              <span>D-Pad Navigate</span><span>OK Open</span><span>Back Close</span>
            </>
          ) : !isAndroid && (
            <>
              <span>↑↓ Navigate</span><span>↵ Play/Open</span><span>Shift+↵ Details</span><span>Ctrl+↵ Search online</span><span>Ctrl+Shift+K Expand</span><span>Esc Close</span>
            </>
          )}
          <span className="ml-auto">Local results first · API fallback</span>
        </div>
      </section>
    </div>
  );
};
