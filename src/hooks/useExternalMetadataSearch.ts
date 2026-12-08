import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MetadataSearchResult } from '../providers/interfaces';
import { addMetadataResultToLibrary, searchMediaMetadata } from '../services/MediaSearchService';
import {
  getMatchScore,
  matchesMediaTextFilter,
  ParsedMediaTextFilter,
  parseMediaTextFilter,
} from '../services/MediaTextFilter';
import { Media, MediaType } from '../types/media';

export interface ExternalSearchEntry {
  kind: 'external';
  candidate: MetadataSearchResult;
  score: number;
}

export interface UseExternalMetadataSearchOptions {
  enabled: boolean;
  query: string;
  parsedQuery: ParsedMediaTextFilter;
  isLoadingLibrary: boolean;
  localResultCount: number;
  media: Media[];
  autoFallback?: boolean;
}

export function useExternalMetadataSearch({
  enabled,
  query,
  parsedQuery,
  isLoadingLibrary,
  localResultCount,
  media,
  autoFallback = true,
}: UseExternalMetadataSearchOptions) {
  const [externalResults, setExternalResults] = useState<MetadataSearchResult[]>([]);
  const [isSearchingApi, setIsSearchingApi] = useState(false);
  const [externalError, setExternalError] = useState('');

  const requestIdRef = useRef(0);
  const searchedQueriesRef = useRef(new Set<string>());
  const resultsCacheRef = useRef(new Map<string, MetadataSearchResult[]>());

  useEffect(() => {
    if (!enabled) {
      requestIdRef.current += 1;
      searchedQueriesRef.current.clear();
      resultsCacheRef.current.clear();
      setExternalResults([]);
      setIsSearchingApi(false);
      setExternalError('');
    }
  }, [enabled]);

  useEffect(() => {
    requestIdRef.current += 1;
    const key = parsedQuery.query.trim().toLocaleLowerCase();
    setExternalResults(resultsCacheRef.current.get(key) || []);
    setExternalError('');
    setIsSearchingApi(false);
  }, [parsedQuery.query]);

  const runExternalSearch = useCallback(
    async (searchQuery?: string) => {
      const normalizedQuery = parseMediaTextFilter(searchQuery ?? query).query.trim();
      const queryKey = normalizedQuery.toLocaleLowerCase();
      if (!queryKey) return;

      if (searchedQueriesRef.current.has(queryKey)) {
        const cached = resultsCacheRef.current.get(queryKey);
        if (cached) {
          setExternalResults(cached);
        }
        return;
      }

      searchedQueriesRef.current.add(queryKey);
      const currentRequest = ++requestIdRef.current;
      setIsSearchingApi(true);
      setExternalError('');

      try {
        const types: MediaType[] = ['Film', 'TV Series', 'VideoGame'];
        const providerResults = await Promise.all(
          types.map(type => searchMediaMetadata(normalizedQuery, type))
        );
        const candidates = providerResults
          .flat()
          .map(candidate => ({
            candidate,
            score: getMatchScore(candidate.title, queryKey),
          }))
          .sort((a, b) => a.score - b.score)
          .slice(0, 20)
          .map(result => result.candidate);

        resultsCacheRef.current.set(queryKey, candidates);
        if (requestIdRef.current === currentRequest) {
          setExternalResults(candidates);
        }
      } catch (error) {
        console.error('Failed to search metadata providers:', error);
        if (requestIdRef.current === currentRequest) {
          setExternalError('External search failed. Check your provider settings.');
        }
      } finally {
        if (requestIdRef.current === currentRequest) {
          setIsSearchingApi(false);
        }
      }
    },
    [query]
  );

  useEffect(() => {
    if (!autoFallback) return;
    const normalizedQuery = parsedQuery.query.trim();
    if (!enabled || !normalizedQuery || isLoadingLibrary || localResultCount > 0) return;

    const timer = window.setTimeout(() => {
      void runExternalSearch(normalizedQuery);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [autoFallback, enabled, isLoadingLibrary, localResultCount, parsedQuery.query, runExternalSearch]);

  const externalEntries = useMemo<ExternalSearchEntry[]>(() => {
    const queryKey = parsedQuery.query.trim().toLocaleLowerCase();
    return externalResults
      .filter(candidate => matchesMediaTextFilter(candidate, parsedQuery.filters))
      .filter(
        candidate =>
          !media.some(
            item =>
              (candidate.external_id &&
                item.external_ids?.some(ext => ext.external_id === candidate.external_id)) ||
              (item.type === candidate.type &&
                item.title.localeCompare(candidate.title, undefined, { sensitivity: 'base' }) === 0)
          )
      )
      .map(candidate => ({
        kind: 'external' as const,
        candidate,
        score: getMatchScore(candidate.title, queryKey),
      }));
  }, [externalResults, media, parsedQuery.filters, parsedQuery.query]);

  const addExternalResult = useCallback(async (candidate: MetadataSearchResult): Promise<Media> => {
    return addMetadataResultToLibrary(candidate);
  }, []);

  return {
    externalEntries,
    isSearchingApi,
    externalError,
    runExternalSearch,
    addExternalResult,
  };
}
