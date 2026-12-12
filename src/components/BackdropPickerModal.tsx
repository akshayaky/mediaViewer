import React, { useState, useEffect, useRef } from 'react';
import { Media } from '../types/media';
import { tmdbProvider } from '../providers/TMDBProvider';
import { igdbProvider } from '../providers/IGDBProvider';
import { artworkCacheProvider } from '../providers/ArtworkCacheProvider';
import { Image as ImageIcon, X, Loader2, CheckCircle2, FolderOpen } from 'lucide-react';
import { dbService } from '../services/DatabaseService';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { searchMediaMetadata } from '../services/MediaSearchService';
import { getModalTheme } from '../helper/mediaDetailTheme';
import { pickCustomBackdropImage } from '../helper/customBackdrop';
import { useTvMode } from '../tv/TvModeContext';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';

interface BackdropPickerModalProps {
  media: Media;
  isOpen: boolean;
  onClose: () => void;
  onBackgroundUpdated: (updatedMedia: Media, isApplied?: boolean) => void;
  isCollapsed: boolean;
  sidebarHideEnabled?: boolean;
  accentColor?: string;
  hasLocalFiles?: boolean;
}

type QualityLevel = 'veryHigh'| 'high' | 'med' | 'low';

const QUALITY_MAP = {
  "veryHigh": 2160,
  "high": 1080,//['3840x2160', '2560x1440', '1920x1080'],
  "med": 720,//['1280x720', '1024x768'],
  "low": 0//['854x480', '640x360']
};

export const BackdropPickerModal: React.FC<BackdropPickerModalProps> = ({
  media,
  isOpen,
  onClose,
  onBackgroundUpdated,
  isCollapsed,
  sidebarHideEnabled = typeof document !== 'undefined' ? document.body.classList.contains('sidebar-hide-enabled') : false,
  accentColor,
  hasLocalFiles = false,
}) => {
  const { isTvMode } = useTvMode();
  const [backdrops, setBackdrops] = useState<{ url: string; thumbnailUrl: string; width: number; height: number }[]>([]);
  const [customLocalBackdrops, setCustomLocalBackdrops] = useState<{ url: string; thumbnailUrl: string; width: number; height: number }[]>([]);
  const [resolvedExternalIds, setResolvedExternalIds] = useState(media.external_ids || []);
  const [selectedBackdrop, setSelectedBackdrop] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isPickingLocal, setIsPickingLocal] = useState(false);
  const [localPickError, setLocalPickError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [quality, setQuality] = useState<QualityLevel>('veryHigh'); // default to high

  useTvBackHandler(isOpen, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    pushFocusSnapshot();
    return () => {
      requestAnimationFrame(() => popFocusSnapshot());
    };
  }, [isOpen]);
  const { isDesktop, pagePadding} = useSidebarPadding(isCollapsed, sidebarHideEnabled);
  const bottomPaddingForMobile = `5rem`;

  const initialBackdropRef = useRef<string | null>(media.backdrop || null);
  

  const qualityCounts = React.useMemo(() => {
    const counts = { veryHigh: 0, high: 0, med: 0, low: 0 };

    backdrops.forEach((backdrop) => {
      const height = Number(backdrop.height);
      if (height >= QUALITY_MAP.veryHigh) counts.veryHigh++;
      else if (height >= QUALITY_MAP.high) counts.high++;
      else if (height >= QUALITY_MAP.med) counts.med++;
      else counts.low++;
    });

    return counts;
  }, [backdrops]);

  React.useEffect(() => {
    // If the current quality has no items, or if it's the first load,
    // automatically find the highest tier that actually has backdrops
    if (qualityCounts[quality] === 0 || !quality) {
      if (qualityCounts.veryHigh > 0) setQuality('veryHigh');
      else if (qualityCounts.high > 0) setQuality('high');
      else if (qualityCounts.med > 0) setQuality('med');
      else if (qualityCounts.low > 0) setQuality('low');
    }
  }, [qualityCounts, quality]);

  useEffect(() => {
    if (media.backdrop) {
      setSelectedBackdrop(media.backdrop);
    }
  }, [media.backdrop]);

  useEffect(() => {
    setResolvedExternalIds(media.external_ids || []);
  }, [media.external_ids, media.id]);

  useEffect(() => {
    if (isOpen) {
      window.history.pushState({ isModalOpen: true }, '');
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleCloseSheets = (e: CustomEvent) => {
      onClose();
      e.preventDefault();
    };
    window.addEventListener('close-mobile-sheets' as any, handleCloseSheets);
    return () => {
      window.removeEventListener('close-mobile-sheets' as any, handleCloseSheets);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const findAndLinkProviderMatch = async (
      providerName: 'TMDB' | 'IGDB'
    ): Promise<string | undefined> => {
      try {
        const candidates = await searchMediaMetadata(media.title, media.type);
        const normalizedTitle = media.title.trim().toLocaleLowerCase();
        const providerMatches = Array.from(new Map(
          candidates
            .filter(candidate => candidate.provider === providerName)
            .map(candidate => [candidate.external_id, candidate])
        ).values());
        const match = providerMatches.find(candidate =>
          [candidate.title, candidate.original_title]
            .some(title => title?.trim().toLocaleLowerCase() === normalizedTitle)
        ) || providerMatches[0];
        if (!match) return undefined;

        const existingMedia = await dbService.getMediaByExternalId(providerName, match.external_id);
        if (!existingMedia || existingMedia.id === media.id) {
          const externalId = {
            id: `ext_${providerName.toLowerCase()}_${media.id}`,
            media_id: media.id,
            provider: providerName,
            external_id: match.external_id
          };
          await dbService.saveExternalId(externalId);
          setResolvedExternalIds(current => (
            current.some(ext => ext.provider === providerName && ext.external_id === match.external_id)
              ? current
              : [...current, externalId]
          ));
        }
        return match.external_id;
      } catch (err) {
        console.error(`Failed to find ${providerName} match for backdrop picker:`, err);
        return undefined;
      }
    };

    const fetchBackdrops = async () => {
      setIsLoading(true);
      try {
        const storedExternalIds = await dbService.getExternalIdsForMedia(media.id);
        const externalIds = [...storedExternalIds, ...(media.external_ids || [])];
        let tmdbExtId = externalIds.find(ext => ext.provider === 'TMDB')?.external_id;
        let igdbExtId = externalIds.find(ext => ext.provider === 'IGDB')?.external_id;

        if (!tmdbExtId && media.type !== 'VideoGame') {
          tmdbExtId = await findAndLinkProviderMatch('TMDB');
        }
        if (!igdbExtId && media.type === 'VideoGame') {
          igdbExtId = await findAndLinkProviderMatch('IGDB');
        }

        const [tmdbResults, igdbResults] = await Promise.all([
          tmdbExtId ? tmdbProvider.getBackdrops(tmdbExtId) : Promise.resolve([]),
          igdbExtId ? igdbProvider.getBackdrops(igdbExtId) : Promise.resolve([])
        ]);
        const results = [...tmdbResults, ...igdbResults];
        setBackdrops(results);
      } catch (err) {
        console.error('Failed to fetch backdrops for picker:', err);
      } finally {
        setIsLoading(false);
      }
    };

    fetchBackdrops();
  }, [isOpen, media.external_ids, media.id, media.title, media.type]);

  const handleApply = async (overrideUrl?: string, shouldClose: boolean = false) => {
    const finalUrl = overrideUrl || selectedBackdrop;
    if (!finalUrl) return;
    console.warn(overrideUrl);
    setIsSaving(true);
    try {
      const now = new Date().toISOString();
      const updatedMedia: Media = {
        ...media,
        external_ids: resolvedExternalIds,
        backdrop: finalUrl,
        updated_at: now,
      };

      // Update cache only when applying or restoring a valid backdrop
      if (shouldClose || overrideUrl === initialBackdropRef.current) {
        artworkCacheProvider.setCachedArtwork(
          media.id,
          { backdrop: finalUrl }
        );
      }

      onBackgroundUpdated(updatedMedia, shouldClose);
      if (shouldClose) {
        await dbService.updateMediaArtwork(media.id, {poster: media.poster, backdrop: finalUrl,logo: media.logo});
        window.dispatchEvent(new CustomEvent('library-scanned'));
        onClose();
      }
    } catch (err) {
      console.error('Failed to apply selected backdrop:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handlePickCustomBackdrop = async () => {
    setLocalPickError('');
    setIsPickingLocal(true);
    try {
      const picked = await pickCustomBackdropImage();
      if (!picked) return;

      const customItem = {
        url: picked.dataUrl,
        thumbnailUrl: picked.dataUrl,
        width: picked.width,
        height: picked.height,
      };
      setCustomLocalBackdrops((prev) => [
        customItem,
        ...prev.filter((item) => item.url !== picked.dataUrl),
      ]);
      setSelectedBackdrop(picked.dataUrl);
      await handleApply(picked.dataUrl, false);
    } catch (err) {
      console.error('Failed to pick custom backdrop:', err);
      setLocalPickError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not load the selected image file.'
      );
    } finally {
      setIsPickingLocal(false);
    }
  };

  if (!isOpen) return null;

  const modalTheme = getModalTheme(accentColor);

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-focus-zone="modal"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      style={{ 
        paddingLeft: pagePadding,
        paddingBottom: isDesktop? undefined: bottomPaddingForMobile
        }}>
      <div
        className={`border ${modalTheme.divider} rounded-2xl w-full max-w-4xl flex flex-col max-h-[90vh] shadow-2xl overflow-hidden animate-fadeIn`}
        style={modalTheme.surfaceStyle}
      >
        <div className={`p-5 border-b ${modalTheme.divider} flex items-center justify-between`}>
          <div className="flex items-center space-x-3">
            <ImageIcon className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className={`text-lg font-bold ${modalTheme.textHeading}`}>Select Background</h2>
              <p className={`text-xs ${modalTheme.textMuted}`}>Choose from available backdrops for {media.title}</p>
            </div>
          </div>
          <button onClick={() =>{
            if(selectedBackdrop)
              handleApply(undefined,true);
            else
              onClose();
            }
          }
             className={`${modalTheme.closeBtn} p-1 rounded-lg transition-colors cursor-pointer`}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <button
            type="button"
            onClick={() => { void handlePickCustomBackdrop(); }}
            disabled={isPickingLocal || isSaving}
            className={`inline-flex items-center space-x-2 rounded-xl border ${modalTheme.divider} ${modalTheme.input} hover:border-sky-500/60 font-semibold transition-all cursor-pointer disabled:opacity-50 ${
              isTvMode ? 'px-5 py-2.5 text-sm' : 'px-3.5 py-2 text-xs'
            }`}
          >
            {isPickingLocal ? (
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
            ) : (
              <FolderOpen className="w-4 h-4 text-sky-400" />
            )}
            <span>{isPickingLocal ? 'Loading Image...' : 'Browse Local Image'}</span>
          </button>

          {/* 2. Add the Quality Dropdown UI */}
          {!isLoading && backdrops.length > 0 && (
            <div className="flex items-center space-x-2 ml-auto">
              <label htmlFor="quality-select" className={`text-sm ${modalTheme.textMuted}`}>
                Quality:
              </label>
              <select
                id="quality-select"
                value={quality}
                onChange={(e) => setQuality(e.target.value as QualityLevel)}
                className={`${modalTheme.input} border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:border-sky-500 cursor-pointer`}
              >
                { qualityCounts.veryHigh > 0 && (
                <option value="veryHigh" className="bg-[#14161f] text-white">Highest ({qualityCounts.veryHigh})</option>)}
                { qualityCounts.high > 0 && (
                <option value="high" className="bg-[#14161f] text-white">High({qualityCounts.high})</option>)}
                { qualityCounts.med> 0 && (
                <option value="med" className="bg-[#14161f] text-white">Medium({qualityCounts.med})</option>)}
                { qualityCounts.low > 0 && (
                <option value="low" className="bg-[#14161f] text-white">Low({qualityCounts.low})</option>)}
              </select>
            </div>
          )}
        </div>

        {localPickError && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
            {localPickError}
          </div>
        )}

        {isLoading && customLocalBackdrops.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 space-y-4">
            <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
            <p className={`${modalTheme.textMuted} text-sm`}>Fetching official backdrops...</p>
          </div>
        ) : backdrops.length === 0 && customLocalBackdrops.length === 0 ? (
          <div className="text-center py-16 space-y-4">
            <ImageIcon className={`w-12 h-12 ${modalTheme.textFaint} mx-auto`} />
            <p className={modalTheme.textMuted}>
              {hasLocalFiles
                ? 'No online backdrops found for this local title. Choose an image from your device.'
                : 'No additional backdrops found for this title.'}
            </p>
            <button
              type="button"
              onClick={() => { void handlePickCustomBackdrop(); }}
              disabled={isPickingLocal || isSaving}
              className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold transition-all shadow-md cursor-pointer"
            >
              {isPickingLocal ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderOpen className="w-4 h-4" />}
              <span>{isPickingLocal ? 'Loading Image...' : 'Choose Local Image'}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {customLocalBackdrops.map((backdrop, idx) => (
              <button
                type="button"
                key={`custom-${idx}`}
                onClick={() => {
                  setSelectedBackdrop(backdrop.url);
                  handleApply(backdrop.url, false);
                }}
                className={`group relative aspect-video rounded-xl overflow-hidden cursor-pointer transition-all border-4 text-left ${
                  selectedBackdrop === backdrop.url ? 'border-sky-500 scale-95 shadow-lg' : 'border-transparent hover:border-gray-600'
                }`}
              >
                <img
                  src={backdrop.thumbnailUrl}
                  alt="Custom local backdrop"
                  className="w-full h-full object-cover"
                />
                <span className="absolute bottom-2 left-2 rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white">
                  Custom
                </span>
                {selectedBackdrop === backdrop.url && (
                  <div className="absolute top-2 right-2 bg-sky-500 text-white rounded-full p-1 shadow-md">
                    <CheckCircle2 className="w-3 h-3" />
                  </div>
                )}
              </button>
            ))}
            {backdrops
            .filter((backdrop) => 
              {
                const height = Number(backdrop.height)
                if (quality === 'veryHigh') {
                  return height >= QUALITY_MAP.veryHigh;
                }
                if (quality === 'high') {
                  return height >= QUALITY_MAP.high && height < QUALITY_MAP.veryHigh;
                }
                if (quality === 'med') {
                  return height >= QUALITY_MAP.med && height < QUALITY_MAP.high;
                }
                if (quality === 'low') {
                  return height < QUALITY_MAP.med;
                }
                return false;

            })

            .map((backdrop, idx) => (
              <button
                type="button"
                key={idx}
                onClick={() => {
                  setSelectedBackdrop(backdrop.url);
                  handleApply(backdrop.url, false);
                }}
                className={`group relative aspect-video rounded-xl overflow-hidden cursor-pointer transition-all border-4 text-left ${
                  selectedBackdrop === backdrop.url ? 'border-sky-500 scale-95 shadow-lg' : 'border-transparent hover:border-gray-600'
                }`}
              >
                <img
                  src={backdrop.thumbnailUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                {selectedBackdrop === backdrop.url && (
                  <div className="absolute top-2 right-2 bg-sky-500 text-white rounded-full p-1 shadow-md">
                    <CheckCircle2 className="w-3 h-3" />
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

        <div className={`p-4 flex items-center justify-end space-x-3 ${modalTheme.footer}`}>
          <button onClick={() => {
              if (initialBackdropRef.current) {
                handleApply(initialBackdropRef.current, false);
              } else {
                onBackgroundUpdated({ ...media, backdrop: undefined }, false);
              }
              onClose();
            }
          } className={`px-4 py-2 rounded-xl border ${modalTheme.cancelBtn} text-xs font-semibold transition-colors cursor-pointer`}>
            Cancel
          </button>
          <button
            onClick={() => handleApply(undefined, true)}
            disabled={!selectedBackdrop || isSaving}
            className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold transition-all shadow-md cursor-pointer flex items-center space-x-1.5"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>Apply Background</span>
          </button>
        </div>
      </div>
    </div>
  );
};
