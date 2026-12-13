import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Film, Gamepad2, KeyRound, Tv } from 'lucide-react';
import { HeroShowcase } from '../components/HeroShowcase';
import { MediaRail } from '../components/MediaRail';
import { AddMediaModal } from '../components/AddMediaModal';
import { Media, MediaCardOrientation, MediaHistory, MediaState, MediaType, SelectMediaOptions } from '../types/media';
import { dbService } from '../services/DatabaseService';
import { animateAccentTransition, getAccentRgb, parseColor } from '../helper/mediaDetailTheme';
import { useDominantColor } from '../helper/useDominantColour';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { useTvMode } from '../tv/TvModeContext';
import { focusElementSafely, getActiveModalRoot } from '../tv/spatialNavigation';

interface HeroCandidate {
  media: Media;
  priority: number;
  activityTime: number;
}

function getFranchiseKey(title: string): string {
  const primaryTitle = title.split(/[:|–—]/, 1)[0];
  return primaryTitle
    .toLowerCase()
    .replace(/\b(part|volume|vol|season|episode)\s+(i{1,3}|iv|v|\d+)\b/g, '')
    .replace(/\s+\d+$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getHeroCandidates(
  mediaList: Media[],
  history: MediaHistory[],
  states: MediaState[]
): Media[] {
  const now = Date.now();
  const recentAddWindow = 90 * 24 * 60 * 60 * 1000;
  const recentActivityWindow = 30 * 24 * 60 * 60 * 1000;
  const historyByMediaId = new Map<string, MediaHistory[]>();
  history.forEach(entry => {
    const entries = historyByMediaId.get(entry.media_id) || [];
    entries.push(entry);
    historyByMediaId.set(entry.media_id, entries);
  });
  const stateByMediaId = new Map(states.map(state => [state.media_id, state]));
  const candidates: HeroCandidate[] = [];

  for (const media of mediaList) {
    const backdrop = media.backdrop?.trim();
    if (!backdrop || backdrop.length < 8 || backdrop === media.poster?.trim()) continue;

    const entries = historyByMediaId.get(media.id) || [];
    const latestEntry = entries.reduce<MediaHistory | undefined>((latest, entry) => {
      if (!latest) return entry;
      const entryTime = new Date(entry.completed_at || entry.started_at || entry.created_at).getTime();
      const latestTime = new Date(latest.completed_at || latest.started_at || latest.created_at).getTime();
      return entryTime > latestTime ? entry : latest;
    }, undefined);
    const ratedHighly = entries.some(entry => (entry.score || 0) >= 4);

    const latestActivityTime = latestEntry
      ? new Date(latestEntry.completed_at || latestEntry.started_at || latestEntry.created_at).getTime()
      : 0;
    const isRecentlyAdded = now - new Date(media.created_at).getTime() <= recentAddWindow;
    const isRecentlyPlayed = now - latestActivityTime <= recentActivityWindow;
    let priority = 5;
    if (stateByMediaId.get(media.id)?.currently_watching_playing) {
      priority = 0;
    } else if (latestEntry && isRecentlyPlayed &&
      ['Currently', 'Watched Episode', 'Finished'].includes(latestEntry.status)) {
      priority = 1;
    } else if (isRecentlyAdded) {
      priority = 2;
    }

    if (latestEntry?.status === 'Finished') priority = Math.min(priority, 3);
    if (ratedHighly) priority = Math.min(priority, 4);

    candidates.push({
      media,
      priority,
      activityTime: latestActivityTime || new Date(media.created_at).getTime() || 0
    });
  }

  candidates.sort((a, b) =>
    a.priority - b.priority ||
    b.activityTime - a.activityTime ||
    a.media.id.localeCompare(b.media.id)
  );

  const selected: HeroCandidate[] = [];
  const franchises = new Set<string>();
  const typeCounts = new Map<Media['type'], number>();
  for (const candidate of candidates) {
    const franchise = getFranchiseKey(candidate.media.title);
    const typeCount = typeCounts.get(candidate.media.type) || 0;
    if (franchises.has(franchise) || typeCount >= 2) continue;

    selected.push(candidate);
    franchises.add(franchise);
    typeCounts.set(candidate.media.type, typeCount + 1);
    if (selected.length === 6) break;
  }

  return selected.map(candidate => candidate.media);
}

interface HomeViewProps {
  onSelectMedia: (
    media: Media,
    clickedCardRect?: DOMRect,
    options?: SelectMediaOptions
  ) => void;
  onPlayMedia: (
    media: Media,
    clickedCardRect?: DOMRect,
    options?: {
      type?: 'container' | 'circle';
      clickPoint?: { x: number; y: number };
      titleRect?: DOMRect;
    }
  ) => void;
  onAccentColorChange: (color?: string) => void;
  onOpenIntegrations?: () => void;
  isCollapsed?: boolean;
  isDetailsOpen?: boolean;
}

export const HomeView: React.FC<HomeViewProps> = ({
   onSelectMedia,
   onPlayMedia,
   onAccentColorChange,
   onOpenIntegrations,
   isCollapsed,
   isDetailsOpen
  }) => {
  const { isTvMode } = useTvMode();
  const { pagePadding } = useSidebarPadding(isCollapsed);
  const [heroData, setHeroData] = useState<{
    media: Media[];
    history: MediaHistory[];
    states: MediaState[];
    hasMedia: boolean;
    loaded: boolean;
    loadError: boolean;
  }>({ media: [], history: [], states: [], hasMedia: false, loaded: false, loadError: false });
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [apiKeyStatus, setApiKeyStatus] = useState<{ loaded: boolean; hasTmdb: boolean; hasGameKeys: boolean }>({
    loaded: false,
    hasTmdb: false,
    hasGameKeys: false,
  });
  const [addModalType, setAddModalType] = useState<MediaType | null>(null);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [cardOrientationByType, setCardOrientationByType] = useState<Partial<Record<Media['type'], MediaCardOrientation>>>({});

  useEffect(() => {
    const handleLibraryUpdate = () => setLibraryRevision(revision => revision + 1);
    window.addEventListener('library-scanned', handleLibraryUpdate);
    window.addEventListener('veyview:media-progress-updated', handleLibraryUpdate);
    return () => {
      window.removeEventListener('library-scanned', handleLibraryUpdate);
      window.removeEventListener('veyview:media-progress-updated', handleLibraryUpdate);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    dbService.getSettings().then(settings => {
      if (!isMounted) return;
      setCardOrientationByType(settings.ui_preferences?.card_orientation_by_type || {});
      setApiKeyStatus({
        loaded: true,
        hasTmdb: Boolean(settings.tmdb_api_key?.trim()),
        hasGameKeys: Boolean(
          (settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim()) ||
          settings.rawg_api_key?.trim()
        ),
      });
    }).catch(error => console.error('Failed to load home card preferences:', error));
    return () => { isMounted = false; };
  }, [libraryRevision]);

  useEffect(() => {
    if (heroData.loaded) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 150);
    return () => window.clearTimeout(timer);
  }, [heroData.loaded]);

  useEffect(() => {
    let isMounted = true;
    setHeroData(current => ({ ...current, loaded: false, loadError: false }));
    dbService.getHomeHeroData()
      .then(data => {
        if (!isMounted) return;
        setHeroData({
          media: data.entries.map(entry => entry.media),
          history: data.entries.flatMap(entry => entry.history),
          states: data.entries.map(entry => entry.state),
          hasMedia: data.hasMedia,
          loaded: true,
          loadError: false
        });
      })
      .catch(error => {
        console.error('Failed to load home hero data:', error);
        if (isMounted) setHeroData(current => ({ ...current, loaded: true, loadError: true }));
      });
    return () => { isMounted = false; };
  }, [libraryRevision]);

  const heroItems = useMemo(
    () => getHeroCandidates(heroData.media, heroData.history, heroData.states),
    [heroData.media, heroData.history, heroData.states]
  );
  const loadContinue = useCallback((offset: number, limit: number) =>
    dbService.getHomeRailPage('continue', limit, offset), []);
  const loadRecent = useCallback((offset: number, limit: number) =>
    dbService.getHomeRailPage('recent', limit, offset), []);
  const loadRewatch = useCallback((offset: number, limit: number) =>
    dbService.getHomeRailPage('rewatch', limit, offset), []);
  const loadLocal = useCallback((offset: number, limit: number) =>
    dbService.getHomeRailPage('local', limit, offset), []);
  const loadAbandoned = useCallback((offset: number, limit: number) =>
    dbService.getHomeRailPage('abandoned', limit, offset), []);
  const [activeHeroId, setActiveHeroId] = useState<string>();
  const hasInitializedHeroAccent = useRef(false);
  const activeHero = heroItems.find(media => media.id === activeHeroId) || heroItems[0];
  const activeHeroIndex = Math.max(0, heroItems.findIndex(media => media.id === activeHero?.id));
  const previousHero = heroItems.length > 1
    ? heroItems[(activeHeroIndex - 1 + heroItems.length) % heroItems.length]
    : undefined;
  const nextHero = heroItems.length > 1
    ? heroItems[(activeHeroIndex + 1) % heroItems.length]
    : undefined;
  const dominantColor = useDominantColor(activeHero?.backdrop);
  const previousDominantColor = useDominantColor(previousHero?.backdrop);
  const nextDominantColor = useDominantColor(nextHero?.backdrop);
  const heroAccentColor = activeHero?.accent_color || (
    dominantColor ? `rgb(${dominantColor.join(', ')})` : '#E27D12'
  );
  const handleActiveHeroChange = useCallback((media: Media) => {
    setActiveHeroId(current => current === media.id ? current : media.id);
  }, []);
  const handleHeroSwipeAccentChange = useCallback((target: Media | null, progress: number) => {
    const root = document.documentElement;
    if (!target) {
      root.style.setProperty('--hero-accent', heroAccentColor);
      root.style.setProperty('--hero-accent-rgb', getAccentRgb(heroAccentColor));
      root.style.setProperty('--hero-accent-light', `color-mix(in srgb, ${heroAccentColor}, white 20%)`);
      onAccentColorChange(heroAccentColor);
      return;
    }

    const targetRgb = target.id === previousHero?.id
      ? previousDominantColor
      : target.id === nextHero?.id
        ? nextDominantColor
        : null;
    const targetColor = target.accent_color || (
      targetRgb ? `rgb(${targetRgb.join(', ')})` : heroAccentColor
    );
    const from = parseColor(heroAccentColor);
    const to = parseColor(targetColor);
    if (!from || !to) return;

    const color = `rgb(${from.map((channel, index) =>
      Math.round(channel + (to[index] - channel) * progress)
    ).join(', ')})`;
    root.style.setProperty('--hero-accent', color);
    root.style.setProperty('--hero-accent-rgb', getAccentRgb(color));
    root.style.setProperty('--hero-accent-light', `color-mix(in srgb, ${color}, white 20%)`);
    onAccentColorChange(color);
  }, [heroAccentColor, nextDominantColor, nextHero?.id, onAccentColorChange, previousDominantColor, previousHero?.id]);

  useEffect(() => {
    if (!activeHero) {
      onAccentColorChange(undefined);
      return;
    }
    if (!activeHero.accent_color && !dominantColor) return;

    const root = document.documentElement;
    if (!hasInitializedHeroAccent.current) {
      hasInitializedHeroAccent.current = true;
      root.style.setProperty('--hero-accent', heroAccentColor);
      root.style.setProperty('--hero-accent-rgb', getAccentRgb(heroAccentColor));
      root.style.setProperty('--hero-accent-light', `color-mix(in srgb, ${heroAccentColor}, white 20%)`);
      onAccentColorChange(heroAccentColor);
      return;
    }

    return animateAccentTransition(heroAccentColor, onAccentColorChange);
  }, [activeHero, dominantColor, heroAccentColor, onAccentColorChange]);

  const hasAutoFocusedHeroRef = useRef(false);
  useEffect(() => {
    if (!isTvMode || isDetailsOpen || hasAutoFocusedHeroRef.current) return;
    if (!activeHero && !(heroData.loaded && !heroData.hasMedia)) return;
    if (getActiveModalRoot()) return;
    const activeEl = document.activeElement;
    if (!activeEl || activeEl === document.body) {
      hasAutoFocusedHeroRef.current = true;
      requestAnimationFrame(() => {
        const heroBtn = document.querySelector<HTMLElement>('[data-focus-zone="hero"] [data-tv-autofocus="true"]');
        focusElementSafely(heroBtn, 'auto');
      });
    }
  }, [activeHero, heroData.hasMedia, heroData.loaded, isDetailsOpen, isTvMode]);

  if (!heroData.loaded && showSkeleton) {
    return (
      <div
        className="min-h-full space-y-8 px-4 sm:px-8 py-6"
        style={{
          paddingLeft: pagePadding,
          paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : undefined,
        }}
        aria-busy="true"
        aria-label="Loading home library"
      >
        <div className="h-[42vh] min-h-[300px] max-h-[500px] w-full rounded-2xl bg-white/[0.05] animate-pulse" />
        {[0, 1].map(row => (
          <div key={row} className="space-y-3">
            <div className="h-5 w-48 rounded-md bg-white/[0.07] animate-pulse" />
            <div className="flex gap-4 overflow-hidden">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="shrink-0 w-[160px] sm:w-[190px] aspect-[2/3] rounded-xl bg-white/[0.05] animate-pulse"
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (heroData.loaded && !heroData.hasMedia && !heroData.loadError) {
    const hasAnyKeys = apiKeyStatus.hasTmdb || apiKeyStatus.hasGameKeys;
    let assignedAutofocus = false;
    const nextAutofocus = () => {
      if (assignedAutofocus) return undefined;
      assignedAutofocus = true;
      return 'true';
    };

    return (
      <div
        className="min-h-full flex items-center justify-center p-6 sm:p-10"
        style={{
          paddingLeft: pagePadding,
          paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : undefined,
        }}
      >
        <div
          data-focus-zone="hero"
          className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#141722]/85 p-8 text-center shadow-2xl space-y-6"
        >
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-white">Your library is empty</h2>
            <p className="text-sm text-gray-400">
              {hasAnyKeys
                ? 'Start building your collection by adding a movie, TV show, or game.'
                : 'Connect your metadata API keys in Settings → Integrations to search and add movies, TV shows, or games.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            {apiKeyStatus.hasTmdb && (
              <>
                <button
                  type="button"
                  data-tv-autofocus={nextAutofocus()}
                  onClick={() => setAddModalType('Film')}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E27D12] hover:bg-[#f08b22] px-5 py-3 text-sm font-semibold text-white shadow-lg transition-colors cursor-pointer"
                >
                  <Film className="w-4 h-4" />
                  <span>Add Movie</span>
                </button>
                <button
                  type="button"
                  data-tv-autofocus={nextAutofocus()}
                  onClick={() => setAddModalType('TV Series')}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#1e2231] hover:bg-[#272c3f] border border-white/15 px-5 py-3 text-sm font-semibold text-white shadow-lg transition-colors cursor-pointer"
                >
                  <Tv className="w-4 h-4 text-sky-400" />
                  <span>Add TV Show</span>
                </button>
              </>
            )}

            {apiKeyStatus.hasGameKeys && (
              <button
                type="button"
                data-tv-autofocus={nextAutofocus()}
                onClick={() => setAddModalType('VideoGame')}
                className="inline-flex items-center gap-2 rounded-xl bg-[#1e2231] hover:bg-[#272c3f] border border-white/15 px-5 py-3 text-sm font-semibold text-white shadow-lg transition-colors cursor-pointer"
              >
                <Gamepad2 className="w-4 h-4 text-purple-400" />
                <span>Add Game</span>
              </button>
            )}

            {(!hasAnyKeys || !apiKeyStatus.hasTmdb || !apiKeyStatus.hasGameKeys) && onOpenIntegrations && (
              <button
                type="button"
                data-tv-autofocus={nextAutofocus()}
                onClick={onOpenIntegrations}
                className={`inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold transition-colors cursor-pointer ${
                  hasAnyKeys
                    ? 'bg-white/5 hover:bg-white/10 border border-white/15 text-gray-200'
                    : 'bg-[#E27D12] hover:bg-[#f08b22] text-white shadow-lg'
                }`}
              >
                <KeyRound className="w-4 h-4" />
                <span>Setup API Keys</span>
              </button>
            )}
          </div>
        </div>

        {addModalType && (
          <AddMediaModal
            type={addModalType}
            isOpen={addModalType !== null}
            onClose={() => setAddModalType(null)}
            onMediaAdded={() => setLibraryRevision(r => r + 1)}
            onOpenIntegrations={onOpenIntegrations}
            isCollapsed={isCollapsed}
          />
        )}
      </div>
    );
  }

  return (
    <div
      className="min-h-full space-y-6 mx-auto overflow-x-clip"
    style={{
      backgroundImage: 'radial-gradient(ellipse 85% 48% at 50% 0%, rgba(var(--hero-accent-rgb), 0.11), transparent 78%)'
    }}>
      <div className="relative z-10 space-y-6">
      {heroData.loadError && (
        <p role="alert" className="px-4 pt-4 text-sm text-gray-400">
          Featured media could not be loaded.
        </p>
      )}
      {/* Featured Hero Banner */}
      {activeHero && (
        <HeroShowcase
          media={activeHero}
          mediaItems={heroItems}
          onActiveMediaChange={handleActiveHeroChange}
          onSwipeAccentChange={handleHeroSwipeAccentChange}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          contentPaddingLeft={pagePadding}
          isDetailsOpen={isDetailsOpen}
        />
      )}

      {/* Media Rails */}
      <div
        className="space-y-6 px-4 sm:px-8 pb-24 md:pb-8 transition-all duration-300"
        style={{
          paddingLeft: pagePadding,
          paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : undefined,
          paddingBottom: isTvMode ? 'calc(2rem + var(--tv-safe-y, 24px))' : undefined
        }}
      >
        <MediaRail
          key="continue"
          revision={libraryRevision}
          title="Continue Watching / Playing"
          subtitle="Pick up where you left off"
          loadPage={loadContinue}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          forceLandscape
        />

        <MediaRail
          key="recent"
          revision={libraryRevision}
          title="Recently Completed"
          subtitle="Your latest logged watches and plays"
          loadPage={loadRecent}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          cardOrientation="portrait"
          cardOrientationByType={cardOrientationByType}
        />

        <MediaRail
          key="rewatch"
          revision={libraryRevision}
          title="Rewatch Candidates"
          subtitle="Personal favorites revisited multiple times"
          loadPage={loadRewatch}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          cardOrientation="portrait"
          cardOrientationByType={cardOrientationByType}
        />

        <MediaRail
          key="local"
          revision={libraryRevision}
          title="Local Library Files"
          subtitle="Detected media files on local system"
          loadPage={loadLocal}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          cardOrientation="portrait"
          cardOrientationByType={cardOrientationByType}
        />

        <MediaRail
          key="abandoned"
          revision={libraryRevision}
          title="Paused & Abandoned"
          subtitle="Sessions currently on hold"
          loadPage={loadAbandoned}
          onSelectMedia={onSelectMedia}
          onPlayMedia={onPlayMedia}
          cardOrientation="portrait"
          cardOrientationByType={cardOrientationByType}
        />
      </div>
      </div>
    </div>
  );
};
