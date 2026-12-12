import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnalyticsDataset, dbService } from '../services/DatabaseService';
import {
  AnalyticsFilterState,
  AnalyticsReport,
  buildAnalyticsReport,
  DEFAULT_ANALYTICS_FILTERS,
} from '../services/AnalyticsService';

export interface UseAnalyticsDataResult {
  dataset: AnalyticsDataset | null;
  report: AnalyticsReport | null;
  filters: AnalyticsFilterState;
  setFilters: React.Dispatch<React.SetStateAction<AnalyticsFilterState>>;
  updateFilter: <K extends keyof AnalyticsFilterState>(key: K, value: AnalyticsFilterState[K]) => void;
  resetFilters: () => void;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * Loads raw library tables from SQLite, refreshes on library updates,
 * and memoizes the computed AnalyticsReport against the active filters.
 */
export function useAnalyticsData(): UseAnalyticsDataResult {
  const [dataset, setDataset] = useState<AnalyticsDataset | null>(null);
  const [filters, setFilters] = useState<AnalyticsFilterState>(DEFAULT_ANALYTICS_FILTERS);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    try {
      const next = await dbService.getAnalyticsDataset();
      if (requestIdRef.current !== reqId) return;
      setDataset(next);
      setError(null);
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      console.error('Failed to load analytics dataset:', err);
      setError('Could not load library analytics data.');
    } finally {
      if (requestIdRef.current === reqId) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const handleRefresh = () => {
      void refresh();
    };
    window.addEventListener('library-scanned', handleRefresh);
    window.addEventListener('focus', handleRefresh);
    window.addEventListener('veyview:group-updated', handleRefresh);
    window.addEventListener('veyview:game-sessions-updated', handleRefresh);
    return () => {
      ++requestIdRef.current;
      window.removeEventListener('library-scanned', handleRefresh);
      window.removeEventListener('focus', handleRefresh);
      window.removeEventListener('veyview:group-updated', handleRefresh);
      window.removeEventListener('veyview:game-sessions-updated', handleRefresh);
    };
  }, [refresh]);

  const updateFilter = useCallback(
    <K extends keyof AnalyticsFilterState>(key: K, value: AnalyticsFilterState[K]) => {
      setFilters(prev => (prev[key] === value ? prev : { ...prev, [key]: value }));
    },
    []
  );

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_ANALYTICS_FILTERS);
  }, []);

  const report = useMemo(() => {
    if (!dataset) return null;
    return buildAnalyticsReport(dataset, filters);
  }, [dataset, filters]);

  return {
    dataset,
    report,
    filters,
    setFilters,
    updateFilter,
    resetFilters,
    isLoading,
    error,
    refresh,
  };
}
