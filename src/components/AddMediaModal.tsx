import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Media, MediaType } from '../types/media';
import { MetadataSearchOptions, MetadataSearchResult } from '../providers/interfaces';
import { searchMediaMetadata, getMetadataSearchKey, getMetadataSearchOptions, addMetadataResultToLibrary } from '../services/MediaSearchService';
import { dbService } from '../services/DatabaseService';
import { MetadataSearchFilters } from './MetadataSearchFilters';
import { Search, Loader2, X, Plus, CheckCircle2, Film, Tv, Gamepad2, KeyRound, FilePlus, FolderSearch } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { useLibraryScanner } from '../hooks/useLibraryScanner';
import { LocalScanSummary } from './LocalScanSummary';
import { mediaFileExtensions } from '../services/LocalFileAccess';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { HighlightedFilterInput } from './HighlightedFilterInput';
import { matchesMediaTextFilter, parseMediaTextFilter } from '../services/MediaTextFilter';
import { getModalSurfaceStyle } from '../helper/mediaDetailTheme';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { useTvMode } from '../tv/TvModeContext';
import { focusElementSafely, popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';

interface AddMediaModalProps {
  type: MediaType;
  isOpen: boolean;
  onClose: () => void;
  onMediaAdded?: (media: Media) => void;
  onOpenIntegrations?: () => void;
  isCollapsed?: boolean;
}

export const AddMediaModal: React.FC<AddMediaModalProps> = ({
  type,
  isOpen,
  onClose,
  onMediaAdded,
  onOpenIntegrations,
  isCollapsed
}) => {
  const { isTvMode } = useTvMode();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const { scanningType, scanProgressCount, scanResult, scanError, pickAndScan, scanWebFiles,
    reviewMatch, isReviewing } = useLibraryScanner();
  const [hasRequiredApiKeys, setHasRequiredApiKeys] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [results, setResults] = useState<Record<MediaType, MetadataSearchResult[]>>({} as Record<MediaType, MetadataSearchResult[]>);
  const [isSearching, setIsSearching] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [debouncedQuery, setDebouncedQuery] = useState(searchQuery);
  const [lastSearchedKey, setLastSearchedKey] = useState('');
  const [searchOptions, setSearchOptions] = useState<MetadataSearchOptions>({});
  const parsedQuery = useMemo(() => parseMediaTextFilter(searchQuery), [searchQuery]);
  const matchingResults = useMemo(
    () => (results[type] || []).filter(candidate => matchesMediaTextFilter(candidate, parsedQuery.filters)),
    [parsedQuery.filters, results, type]
  );
  // const [mediaType, setMediaType] = useState(type);

  const { pagePadding } = useSidebarPadding(isCollapsed);
  useTvBackHandler(isOpen, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    pushFocusSnapshot();
    let isMounted = true;
    const refreshKeys = () => dbService.getSettings().then(settings => {
      if (!isMounted) return;
      const configured = type === 'VideoGame'
        ? Boolean((settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim()) || settings.rawg_api_key?.trim())
        : Boolean(settings.tmdb_api_key?.trim());
      setHasRequiredApiKeys(configured);
    }).catch(() => {});
    void refreshKeys();
    window.addEventListener('veyview:credentials',refreshKeys);
    if (isTvMode) {
      requestAnimationFrame(() => focusElementSafely(closeBtnRef.current, 'auto'));
    }
    return () => {
      window.removeEventListener('veyview:credentials',refreshKeys);
      isMounted = false;
      requestAnimationFrame(() => popFocusSnapshot());
    };
  }, [isOpen, isTvMode, type]);
  const handleSearch = async (searchQuery: string, options: MetadataSearchOptions = searchOptions) => {
    const parsed = parseMediaTextFilter(searchQuery);
    const requestOptions = getMetadataSearchOptions(searchQuery, options);
    if (!parsed.query.trim() && !requestOptions.cast) {
      setResults(prev => ({ ...prev, [type]: [] }));
      return;
    }

    setLastSearchedKey(getMetadataSearchKey(searchQuery, requestOptions));
    setIsSearching(true);

    try {
      const searchResults = await searchMediaMetadata(parsed.query, type, requestOptions);
      setResults(prev => ({ ...prev, [type]: searchResults }));
    } catch (err) {
      console.error('Failed to search external provider:', err);
    } finally {
      setIsSearching(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const requestOptions = getMetadataSearchOptions(searchQuery, searchOptions);
    if (getMetadataSearchKey(searchQuery, requestOptions) !== lastSearchedKey) {
      handleSearch(searchQuery, searchOptions);
    }
  };


  useEffect(() => {
    if (isOpen) {
      window.history.pushState({ isModalOpen: true }, '');
    }
  }, [isOpen]);

  useEffect(() => {
    if (parsedQuery.query.trim() && (!results[type] || results[type].length === 0)) {
      handleSearch(searchQuery, searchOptions);
    }
  }, [type])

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
      setDebouncedQuery(searchQuery);
    }, 800);

    return () => {
      clearTimeout(handler);
    };
  }, [searchQuery]);

  useEffect(() => {
    const parsedDebounced = parseMediaTextFilter(debouncedQuery);
    const requestOptions = getMetadataSearchOptions(debouncedQuery, searchOptions);
    if ((!parsedDebounced.query.trim() && !requestOptions.cast) || debouncedQuery.trim() !== searchQuery.trim()) return;
    if (getMetadataSearchKey(debouncedQuery, requestOptions) === lastSearchedKey) return;

    const handler = setTimeout(() => {
      handleSearch(debouncedQuery, searchOptions);
    }, 400);
    return () => clearTimeout(handler);
  }, [debouncedQuery, searchQuery, searchOptions.releaseYear, searchOptions.language]);

  if (!isOpen) return null;



  const handleImportMedia = async (candidate: MetadataSearchResult) => {
    setImportingId(candidate.external_id);

    try {
      const newMedia = await addMetadataResultToLibrary(candidate);

      setAddedIds(prev => new Set(prev).add(candidate.external_id));

      if (onMediaAdded) {
        onMediaAdded(newMedia);
      }
    } catch (err) {
      console.error('Failed to import media:', err);
    } finally {
      setImportingId(null);
    }
  };

  const getTypeIcon = () => {
    switch (type) {
      case 'Film':
        return <Film className="w-5 h-5 text-[#E27D12]" />;
      case 'TV Series':
        return <Tv className="w-5 h-5 text-sky-400" />;
      case 'VideoGame':
        return <Gamepad2 className="w-5 h-5 text-purple-400" />;
    }
  };

  const getProviderLabel = () => {
    return type === 'VideoGame' ? 'IGDB / RAWG' : 'TMDB';
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-focus-zone="modal"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      style={{ paddingLeft: pagePadding }}>
      <div
        className="border border-white/10 rounded-2xl w-full max-w-3xl flex flex-col max-h-[85vh] shadow-2xl overflow-hidden animate-fadeIn"
        style={getModalSurfaceStyle()}
      >
        {/* Modal Header */}
        <div className="p-6 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            {getTypeIcon()}
            <div>
              <h2 className="text-xl font-bold text-white">Add New {type === 'VideoGame' ? 'Game' : type === 'Film' ? 'Movie' : 'TV Show'}</h2>
              <p className="text-xs text-gray-400">Add local media or search {getProviderLabel()}</p>
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-gray-400 hover:text-white p-1 rounded-lg hover:bg-[#1f222e] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-4 flex-1 overflow-y-auto">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={scanningType !== null || isReviewing}
              onClick={() => isTauri() ? void pickAndScan('files', type) : filesInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-50"
            >
              <FilePlus className="h-4 w-4" />
              Add files
            </button>
            <button
              type="button"
              disabled={scanningType !== null || isReviewing}
              onClick={() => isTauri() ? void pickAndScan('folder', type) : folderInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-50"
            >
              <FolderSearch className="h-4 w-4" />
              Scan folder
            </button>
            {!isTauri() && (
              <>
                <input hidden ref={filesInputRef} type="file" multiple
                  accept={mediaFileExtensions(type).map(extension => `.${extension}`).join(',')}
                  onChange={event => {
                    const files = Array.from(event.target.files ?? []);
                    if (files.length) void scanWebFiles(files, type);
                    event.target.value = '';
                  }}
                />
                <input hidden ref={input => {
                  folderInputRef.current = input;
                  input?.setAttribute('webkitdirectory', '');
                }} type="file" multiple onChange={event => {
                  const files = Array.from(event.target.files ?? []);
                  if (files.length) void scanWebFiles(files, type);
                  event.target.value = '';
                }} />
              </>
            )}
          </div>
          {scanningType && <p role="status" className="text-xs text-gray-300">Scanning · {scanProgressCount} files processed</p>}
          {scanError && <p role="alert" className="text-xs text-rose-300">{scanError}</p>}
          {scanResult && !scanningType && (
            <LocalScanSummary result={scanResult.result} busy={isReviewing} onReview={reviewMatch} />
          )}
          {/* Search Form */}
          <form onSubmit={handleSubmit} className="flex space-x-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/45" />
              <HighlightedFilterInput
                placeholder={`Search ${type === 'VideoGame' ? 'games' : type === 'Film' ? 'movies' : 'TV series'}...`}
                value={searchQuery}
                onChange={setSearchQuery}
                wrapperClassName="w-full rounded-xl bg-white/5"
                inputClassName="w-full border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-white/40 focus:outline-none focus:border-[#E27D12]"
                highlightClassName="pl-10 pr-4"
                highlightStyle={{ fontFamily: 'inherit', fontSize: '0.875rem', lineHeight: '1.25rem', letterSpacing: 'normal' }}
                ariaLabel={`Search ${type}`}
                autoFocus
                scope="external"
              />
            </div>

            <button
              type="submit"
              disabled={isSearching || !searchQuery.trim()}
              className="bg-[#E27D12] hover:bg-[#E27D12] disabled:opacity-50 text-white font-semibold text-xs px-5 py-2.5 rounded-xl transition-all flex items-center space-x-2 cursor-pointer shrink-0"
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Searching...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  <span>Search</span>
                </>
              )}
            </button>
          </form>

          <MetadataSearchFilters type={type} options={searchOptions} onChange={setSearchOptions} />

          {/* Results Grid */}
          {matchingResults.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              {matchingResults.map((res, idx) => {
                const isAdded = addedIds.has(res.external_id);
                const isImporting = importingId === res.external_id;

                return (
                  <div
                    key={`${res.external_id}_${idx}`}
                    className="bg-white/5 border border-white/10 hover:border-[#E27D12]/50 rounded-xl p-3 flex space-x-3 transition-all"
                  >
                    {res.poster ? (
                      <img
                        src={res.poster}
                        alt={res.title}
                        className="w-16 aspect-[2/3] object-cover rounded-lg shrink-0 border border-white/10"
                      />
                    ) : (
                      <div className="w-16 aspect-[2/3] bg-white/10 rounded-lg shrink-0 flex items-center justify-center border border-white/10">
                        {getTypeIcon()}
                      </div>
                    )}

                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <h4 className="font-bold text-sm text-white truncate" title={res.title}>
                            {res.title}
                          </h4>
                          {res.release_year && (
                            <span className="text-xs text-gray-400 shrink-0">({res.release_year})</span>
                          )}
                        </div>

                        <span className="inline-block bg-[#E27D12]/80 text-[#E27D12]-300 border border-[#E27D12]/30 text-[10px] font-bold px-1.5 py-0.2 rounded">
                          {res.provider}
                        </span>

                        {res.description && (
                          <p className="text-xs text-gray-400 line-clamp-2 leading-tight">
                            {res.description}
                          </p>
                        )}
                      </div>

                      <button
                        onClick={() => handleImportMedia(res)}
                        disabled={isAdded || isImporting}
                        className={`w-full text-xs font-bold py-1.5 px-3 rounded-lg flex items-center justify-center space-x-1.5 transition-all mt-2 cursor-pointer ${
                          isAdded
                            ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-500/40'
                            : 'bg-[#E27D12] hover:bg-[#E27D12] text-white shadow-md'
                        }`}
                      >
                        {isImporting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Importing...</span>
                          </>
                        ) : isAdded ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                            <span>In Library</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add to Library</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : !hasRequiredApiKeys ? (
            <div className="p-8 text-center text-white/75 bg-amber-500/10 rounded-xl border border-amber-500/30 space-y-3">
              <div className="mx-auto w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300">
                <KeyRound className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-white">
                  {getProviderLabel()} API key{type === 'VideoGame' ? 's are' : ' is'} not configured
                </p>
                <p className="text-xs text-white/60 max-w-md mx-auto">
                  {type === 'VideoGame'
                    ? 'Add your IGDB (Twitch Client ID & Secret) or RAWG API key in Settings → Integrations to search and import games.'
                    : 'Add your TMDB API key in Settings → Integrations to search and import movies and TV shows.'}
                </p>
              </div>
              {onOpenIntegrations && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenIntegrations();
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#E27D12] hover:bg-[#f08b22] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Open Integrations Settings</span>
                </button>
              )}
            </div>
          ) : searchQuery && !isSearching && (!results[type] || results[type].length === 0 || matchingResults.length === 0) ? (
            <div className="p-8 text-center text-white/60 bg-white/5 rounded-xl border border-white/10">
              <p className="text-sm font-medium">No results found for "{searchQuery}". Try a different search term.</p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
