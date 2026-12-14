import React, { useState, useEffect, useMemo } from 'react';
import { Media } from '../types/media';
import { MetadataSearchOptions, MetadataSearchResult } from '../providers/interfaces';
import { tmdbProvider } from '../providers/TMDBProvider';
import { igdbProvider } from '../providers/IGDBProvider';
import { searchMediaMetadata, getMetadataSearchKey, getMetadataSearchOptions } from '../services/MediaSearchService';
import { dbService } from '../services/DatabaseService';
import { skipSegmentCache } from '../services/skip/SkipSegmentCache';
import { artworkCacheProvider } from '../providers/ArtworkCacheProvider';
import { Search, Loader2, X, RefreshCw, CheckCircle2, Film, Tv, Gamepad2 } from 'lucide-react';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { MetadataSearchFilters } from './MetadataSearchFilters';
import { HighlightedFilterInput } from './HighlightedFilterInput';
import { matchesMediaTextFilter, parseMediaTextFilter } from '../services/MediaTextFilter';
import { getModalTheme } from '../helper/mediaDetailTheme';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';


interface FixMatchModalProps {
  media: Media;
  isOpen: boolean;
  onClose: () => void;
  onMatchedUpdated: (updatedMedia: Media) => void;
  onRequestMerge?: (mediaA: Media, mediaB: Media) => void;
  isCollapsed: boolean;
  accentColor?: string;
}

export const FixMatchModal: React.FC<FixMatchModalProps> = ({
  media,
  isOpen,
  onClose,
  onMatchedUpdated,
  onRequestMerge,
  isCollapsed,
  accentColor
}) => {
  const [query, setQuery] = useState(media.title);
  const [searchOptions, setSearchOptions] = useState<MetadataSearchOptions>({});
  const [results, setResults] = useState<MetadataSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedResult, setSelectedResult] = useState<MetadataSearchResult | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [previewDetails, setPreviewDetails] = useState<Partial<Media> | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState(query);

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
  const [lastSearchedKey, setLastSearchedKey] = useState('');
  const bottomPaddingForMobile = `5rem`;
  const [sidebarHideEnabled, setSidebarHideEnabled] = useState(false);
  const { isDesktop, pagePadding} = useSidebarPadding(isCollapsed, sidebarHideEnabled);
  const parsedQuery = useMemo(() => parseMediaTextFilter(query), [query]);
  const matchingResults = useMemo(
    () => results.filter(candidate => matchesMediaTextFilter(candidate, parsedQuery.filters)),
    [parsedQuery.filters, results]
  );
  

  useEffect(() => {
      dbService.getSettings().then(s => {
        setSidebarHideEnabled(s.sidebar_hide_enabled !== false);
      });
    }, []);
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
      const handler = setTimeout(() => {
        setDebouncedQuery(query);
      }, 800);
  
      return () => {
        clearTimeout(handler);
      };
    }, [query]);
  
    useEffect(() => {
      const parsedDebounced = parseMediaTextFilter(debouncedQuery);
      const requestOptions = getMetadataSearchOptions(debouncedQuery, searchOptions);
      if ((!parsedDebounced.query.trim() && !requestOptions.cast) || debouncedQuery.trim() !== query.trim()) return;
      if (getMetadataSearchKey(debouncedQuery, requestOptions) === lastSearchedKey) return;

      const handler = setTimeout(() => handleSearch(debouncedQuery, searchOptions), 400);
      return () => clearTimeout(handler);
    }, [debouncedQuery, query, searchOptions.releaseYear, searchOptions.language]);

  if (!isOpen) return null;

  const handleSearch = async (searchQuery: string, options: MetadataSearchOptions = searchOptions) => {
      const parsed = parseMediaTextFilter(searchQuery);
      const requestOptions = getMetadataSearchOptions(searchQuery, options);
      if (!parsed.query.trim() && !requestOptions.cast) {
        setResults([]);
        return;
      }

      setLastSearchedKey(getMetadataSearchKey(searchQuery, requestOptions));
      setIsSearching(true);
      setResults([]);
      setSelectedResult(null);
      setPreviewDetails(null);

      try {
        const searchResults = await searchMediaMetadata(parsed.query, media.type, requestOptions);
        setResults(searchResults);
      } catch (err) {
        console.error('Failed to search external provider for match correction:', err);
      } finally {
        setIsSearching(false);
      }
    };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const requestOptions = getMetadataSearchOptions(query, searchOptions);
    if (getMetadataSearchKey(query, requestOptions) !== lastSearchedKey) {
      handleSearch(query, searchOptions);
    }
  };

  const handleSelectCandidate = async (candidate: MetadataSearchResult) => {
    setSelectedResult(candidate);
    setIsPreviewing(true);

    try {
      let details: Partial<Media> = {};
      if (candidate.type === 'VideoGame') {
        details = await igdbProvider.getMediaDetails(candidate.external_id);
      } else {
        details = await tmdbProvider.getMediaDetails(candidate.external_id);
      }
      setPreviewDetails(details);
    } catch (err) {
      console.error('Failed to preview candidate details:', err);
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleConfirmReassignment = async () => {
    if (!selectedResult) return;

    setIsSaving(true);
    try {
      // 1. Check if external_id is already linked to ANOTHER entity in local library
      const existingLinkedMedia = await dbService.getMediaByExternalId(
        selectedResult.provider,
        selectedResult.external_id
      );

      if (existingLinkedMedia && existingLinkedMedia.id !== media.id) {
        setIsSaving(false);
        onClose();
        if (onRequestMerge) {
          onRequestMerge(media, existingLinkedMedia);
        }
        return;
      }

      // 2. Otherwise update current entity's metadata association
      const details = previewDetails || {};
      const now = new Date().toISOString();

      const updatedMedia: Media = {
        ...media,
        title: details.title || selectedResult.title,
        original_title: details.original_title || selectedResult.original_title,
        release_year: details.release_year || selectedResult.release_year,
        language: details.language || media.language,
        description: details.description || selectedResult.description,
        genres: details.genres || media.genres || [],
        keywords: details.keywords || media.keywords,
        runtime: details.runtime || media.runtime,
        poster: details.poster || selectedResult.poster || media.poster,
        backdrop: details.backdrop || selectedResult.backdrop || media.backdrop,
        logo: details.logo || media.logo,
        publisher: details.publisher || media.publisher,
        developer: details.developer || media.developer,
        cast: details.cast || media.cast,
        seasons: details.seasons || media.seasons,
        metadata_source: details.metadata_source || selectedResult.provider,
        metadata_refreshed_at: now,
        updated_at: now,
        manually_matched: true,
        external_ids: [
          {
            id: `ext_${Date.now()}`,
            media_id: media.id,
            provider: selectedResult.provider,
            external_id: selectedResult.external_id
          }
        ]
      };

      await dbService.saveMedia(updatedMedia);
      await dbService.deleteSkipSegmentsForMedia(media.id);
      skipSegmentCache.preloadSkipSegments(updatedMedia);

      if (updatedMedia.poster || updatedMedia.backdrop || updatedMedia.logo) {
        artworkCacheProvider.setCachedArtwork(
          media.id,
          {
            poster: updatedMedia.poster,
            backdrop: updatedMedia.backdrop,
            logo: updatedMedia.logo
          },
          'metadata_provider'
        );
      }

      window.dispatchEvent(new CustomEvent('library-scanned'));
      onMatchedUpdated(updatedMedia);
      onClose();
    } catch (err) {
      console.error('Failed to confirm match reassignment:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const getTypeIcon = () => {
    switch (media.type) {
      case 'Film':
        return <Film className="w-5 h-5 text-[#E27D12]" />;
      case 'TV Series':
        return <Tv className="w-5 h-5 text-sky-400" />;
      default:
        return <Gamepad2 className="w-5 h-5 text-purple-400" />;
    }
  };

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
        }}
      >
      <div
        className={`border ${modalTheme.divider} rounded-2xl w-full max-w-3xl flex flex-col max-h-[85vh] shadow-2xl overflow-hidden animate-fadeIn`}
        style={modalTheme.surfaceStyle}
      >
        {/* Header */}
        <div className={`p-5 border-b ${modalTheme.divider} flex items-center justify-between`}>
          <div className="flex items-center space-x-3">
            {getTypeIcon()}
            <div>
              <h2 className={`text-lg font-bold ${modalTheme.textHeading}`}>Fix Match / Reassign Metadata</h2>
              <p className={`text-xs ${modalTheme.textMuted}`}>Correct metadata association for "{media.title}"</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className={`${modalTheme.closeBtn} p-1 rounded-lg transition-colors cursor-pointer`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 flex-1 overflow-y-auto">
          {/* Search bar */}
          <form onSubmit={handleSubmit} className="flex space-x-2">
            <div className="relative flex-1">
              <Search className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none ${modalTheme.textFaint}`} />
              <HighlightedFilterInput
                placeholder={`Search correct ${media.type === 'VideoGame' ? 'game' : media.type === 'Film' ? 'movie' : 'TV series'}...`}
                value={query}
                onChange={setQuery}
                wrapperClassName={`w-full rounded-xl ${modalTheme.isLight ? 'bg-black/[0.04]' : 'bg-black/25'}`}
                inputClassName={`w-full border ${modalTheme.isLight ? 'border-black/12 text-[#14141a] placeholder-[#14141a]/45' : 'border-white/12 text-white placeholder-white/40'} rounded-xl pl-10 pr-4 py-2.5 text-sm focus:outline-none focus:border-[#E27D12]`}
                highlightClassName="pl-10 pr-4"
                highlightStyle={{ fontFamily: 'inherit', fontSize: '0.875rem', lineHeight: '1.25rem', letterSpacing: 'normal' }}
                ariaLabel={`Search ${media.type}`}
                autoFocus
                scope="external"
                tone={modalTheme.isLight ? 'light' : 'dark'}
              />
            </div>

            <button
              type="submit"
              disabled={isSearching || !query.trim()}
              className="bg-[#E27D12] hover:bg-[#E27D12] disabled:opacity-50 text-white font-semibold text-xs px-5 py-2.5 rounded-xl transition-all flex items-center space-x-2 cursor-pointer shrink-0"
            >
              {(
                <>
                  <Search className="w-4 h-4" />
                  <span>Search</span>
                </>
              )}
            </button>
          </form>

          <MetadataSearchFilters type={media.type} options={searchOptions} onChange={setSearchOptions} accentColor={accentColor} />

          {/* Results list */}
          {(matchingResults.length > 0 || isSearching) && (
            <div className="space-y-2">
              <h4 className={`text-xs font-bold ${modalTheme.textMuted} uppercase tracking-wider`}>Search Candidates</h4>
              <div className="grid grid-cols-1 gap-2 max-h-100 overflow-y-auto pr-1">
                {isSearching && matchingResults.length === 0 ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className={`p-3 rounded-xl border ${modalTheme.surface} flex items-center space-x-3 animate-pulse`}>
                        <div className={`w-10 aspect-[2/3] ${modalTheme.placeholderBox} rounded shrink-0`} />
                        <div className="flex-1 space-y-2">
                          <div className={`h-3 ${modalTheme.placeholderBox} rounded w-1/2`} />
                          <div className={`h-2 ${modalTheme.placeholderBox} rounded w-1/3`} />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  matchingResults.map((res, idx) => {
                    const isSelected = selectedResult?.external_id === res.external_id;

                    return (
                      <div
                        key={`${res.external_id}_${idx}`}
                        onClick={() => handleSelectCandidate(res)}
                        className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
                          isSelected
                            ? (modalTheme.isLight ? 'bg-[#E27D12]/20 border-[#E27D12]' : 'bg-[#7A4509]/40 border-[#E27D12]')
                            : `${modalTheme.surface} ${modalTheme.surfaceHover}`
                        }`}
                      >
                        <div className="flex items-center space-x-3 min-w-0">
                          {res.poster ? (
                            <img src={res.poster} alt={res.title} className={`w-10 aspect-[2/3] object-cover rounded border ${modalTheme.divider} shrink-0`} />
                          ) : (
                            <div className={`w-10 aspect-[2/3] ${modalTheme.placeholderBox} rounded shrink-0 flex items-center justify-center`}>
                              {getTypeIcon()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <h5 className={`font-bold text-xs ${modalTheme.textHeading} truncate`}>{res.title}</h5>
                            <p className={`text-[11px] ${modalTheme.textMuted}`}>{res.release_year ? `Year: ${res.release_year}` : ''} • {res.provider}</p>
                          </div>
                        </div>

                        <div className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                          isSelected ? 'bg-[#E27D12] border-[#E27D12] text-white' : modalTheme.divider
                        }`}>
                          {isSelected && <CheckCircle2 className="w-3.5 h-3.5" />}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Preview selected candidate */}
          {selectedResult && (
            <div className={`${modalTheme.surface} border p-4 rounded-xl space-y-3`}>
              <h4 className="text-xs font-bold text-[#E27D12] uppercase tracking-wider flex items-center space-x-2">
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Selected Candidate Metadata Preview</span>
              </h4>

              {isPreviewing ? (
                <div className={`flex items-center space-x-2 text-xs ${modalTheme.textMuted} py-4`}>
                  <Loader2 className="w-4 h-4 animate-spin text-[#E27D12]" />
                  <span>Loading full metadata preview...</span>
                </div>
              ) : (
                <div className="flex space-x-4">
                  {(previewDetails?.poster || selectedResult.poster) && (
                    <img
                      src={previewDetails?.poster || selectedResult.poster}
                      alt={selectedResult.title}
                      className={`w-20 aspect-[2/3] object-cover rounded-lg border ${modalTheme.divider} shrink-0`}
                    />
                  )}

                  <div className={`space-y-1 text-xs ${modalTheme.textBody} flex-1`}>
                    <h3 className={`font-bold ${modalTheme.textHeading} text-base`}>{previewDetails?.title || selectedResult.title}</h3>
                    {(previewDetails?.release_year || selectedResult.release_year) && (
                      <p className="text-[#E27D12]">Release Year: {previewDetails?.release_year || selectedResult.release_year}</p>
                    )}
                    {previewDetails?.genres && previewDetails.genres.length > 0 && (
                      <p className={modalTheme.textMuted}>Genres: {previewDetails.genres.join(', ')}</p>
                    )}
                    <p className={`${modalTheme.textMuted} line-clamp-2 mt-1 italic`}>
                      {previewDetails?.description || selectedResult.description || 'No summary available.'}
                    </p>
                    <p className={`text-[10px] ${modalTheme.textFaint} pt-1`}>
                      External ID: {selectedResult.provider} ({selectedResult.external_id})
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className={`p-4 flex items-center justify-end space-x-3 ${modalTheme.footer}`}>
          <button
            onClick={onClose}
            className={`px-4 py-2 rounded-xl border ${modalTheme.cancelBtn} text-xs font-semibold transition-colors cursor-pointer`}
          >
            Cancel
          </button>
          <button
            onClick={handleConfirmReassignment}
            disabled={!selectedResult || isSaving}
            className="px-5 py-2 rounded-xl bg-[#E27D12] hover:bg-[#E27D12] disabled:opacity-50 text-white text-xs font-bold transition-all shadow-md cursor-pointer flex items-center space-x-1.5"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Saving Association...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirm & Reassign Match</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
