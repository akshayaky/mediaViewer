import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Bookmark,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Flame,
  Gamepad2,
  Globe,
  HardDrive,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Star,
  Tag,
  TrendingDown,
  Users,
  X,
} from 'lucide-react';
import { Media, MediaStatus, MediaType } from '../types/media';
import { useAnalyticsData } from '../hooks/useAnalyticsData';
import {
  AnalyticsTimeframe,
  DEFAULT_ANALYTICS_FILTERS,
  formatMinutesCompact,
} from '../services/AnalyticsService';
import { useSidebarPadding } from '../hooks/useSidebarPadding';
import { useTvMode } from '../tv/TvModeContext';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { useMobileBackHandler } from '../helper/mobileBackStack';
import {
  AnalyticsCard,
  HorizontalBarList,
  KpiStatCard,
  MediaTypeIcon,
  RatingHistogramChart,
  StackedVelocityChart,
  TypeBreakdownCards,
} from '../components/analytics/AnalyticsCharts';
import { WatchDensityHeatmap } from '../components/analytics/WatchDensityHeatmap';
import { OverlapCalendarSection } from '../components/analytics/OverlapCalendarSection';
import { LibraryHealthPanel } from '../components/analytics/LibraryHealthPanel';
import { GamingAnalyticsSection } from '../components/analytics/GamingAnalyticsSection';

type AnalyticsSubTab = 'overview' | 'gaming' | 'content' | 'density' | 'calendar' | 'library';

interface AnalyticsViewProps {
  onSelectMedia: (media: Media) => void;
  isCollapsed?: boolean;
}

const SUB_TABS: Array<{ id: AnalyticsSubTab; label: string; icon: React.ElementType }> = [
  { id: 'overview', label: 'Overview', icon: BarChart3 },
  { id: 'gaming', label: 'Gaming', icon: Gamepad2 },
  { id: 'content', label: 'Content & Taste', icon: Sparkles },
  { id: 'density', label: 'Watch Density', icon: Flame },
  { id: 'calendar', label: 'Overlap Calendar', icon: CalendarDays },
  { id: 'library', label: 'Library & Files', icon: HardDrive },
];

const STATUS_OPTIONS: Array<'All' | MediaStatus> = [
  'All',
  'Finished',
  'Currently',
  'Planned',
  'Paused',
  'Abandoned',
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({ onSelectMedia, isCollapsed }) => {
  const { isTvMode } = useTvMode();
  const { isDesktop, pagePadding } = useSidebarPadding(isCollapsed);
  const { report, filters, updateFilter, resetFilters, isLoading, error, refresh } = useAnalyticsData();
  const [activeSubTab, setActiveSubTab] = useState<AnalyticsSubTab>('overview');
  const [drilldown, setDrilldown] = useState<{ title: string; mediaIds: string[] } | null>(null);

  useTvBackHandler(isTvMode && Boolean(drilldown), () => {
    setDrilldown(null);
    return true;
  });

  useMobileBackHandler(!isTvMode && Boolean(drilldown), () => {
    setDrilldown(null);
    return true;
  });

  const isDefaultFilters =
    filters.timeframe === DEFAULT_ANALYTICS_FILTERS.timeframe &&
    !filters.customDateStart &&
    !filters.customDateEnd &&
    (filters.gameId ?? 'all') === 'all' &&
    filters.mediaType === DEFAULT_ANALYTICS_FILTERS.mediaType &&
    filters.status === DEFAULT_ANALYTICS_FILTERS.status &&
    filters.includeRewatches === DEFAULT_ANALYTICS_FILTERS.includeRewatches;

  const drilldownItems = useMemo(() => {
    if (!drilldown || !report) return [];
    return drilldown.mediaIds
      .map(id => report.mediaById[id])
      .filter((m): m is Media => Boolean(m));
  }, [drilldown, report]);

  const openDrilldown = (title: string, mediaIds: string[]) => {
    if (mediaIds.length === 0) return;
    setDrilldown({ title, mediaIds });
  };

  if (isLoading && !report) {
    return (
      <div
        data-focus-zone="analytics"
        className="p-6 md:p-10 flex items-center justify-center min-h-[60vh]"
        style={{ paddingLeft: pagePadding }}
      >
        <div className="flex flex-col items-center gap-3 text-gray-400">
          <div className="w-10 h-10 border-4 border-[#E27D12] border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-semibold uppercase tracking-wider text-[#E27D12]">
            Computing Library Analytics...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-focus-zone="analytics"
      className="p-4 sm:p-6 md:p-8 pb-24 md:pb-8 space-y-6 max-w-[1440px] w-full mx-auto transition-all duration-300"
      style={{
        paddingLeft: pagePadding,
        paddingRight: isTvMode ? 'var(--tv-safe-x, 40px)' : undefined,
        paddingTop: isTvMode
          ? 'var(--tv-safe-y, 24px)'
          : isDesktop
            ? ''
            : 'calc(env(safe-area-inset-top, 0px) + 12px)',
        paddingBottom: isTvMode ? 'calc(2rem + var(--tv-safe-y, 24px))' : undefined,
      }}
    >
      {/* Header */}
      <header className="border-b border-[#1f222e] pb-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-[11px] font-mono uppercase tracking-wider text-[#E27D12] font-bold mb-1">
            <span>INSIGHTS & TELEMETRY</span>
            <span className="text-gray-600">/</span>
            <span className="text-gray-400">
              {report
                ? `${report.kpis.totalLibraryTitles} TITLES · ${report.kpis.totalSessionsInWindow} SESSIONS`
                : 'READY'}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight flex items-center gap-3">
            <BarChart3 className="w-7 h-7 text-[#E27D12]" />
            <span>Library Analytics</span>
          </h1>
          <p className="text-xs sm:text-sm text-gray-400 mt-1 max-w-2xl">
            Watch and play patterns, abandonment rates, daily activity density, overlapping media calendars, and storage health.
          </p>
        </div>

        <button
          type="button"
          data-tv-focusable="true"
          onClick={() => void refresh()}
          className="self-start lg:self-auto inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#141722] hover:bg-[#1c2030] border border-[#262b3d] text-xs font-semibold text-gray-200 transition-colors cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5 text-[#E27D12]" />
          <span>Refresh Data</span>
        </button>
      </header>

      {error && (
        <div role="alert" className="p-4 rounded-xl bg-rose-950/60 border border-rose-500/40 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Sticky Filter Bar & Sub-Tab Strip */}
      <div className="sticky top-0 z-20 -mx-2 px-2 py-2.5 bg-[#0c0d10]/90 backdrop-blur-xl border-b border-[#1c1f2e] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Sub-Tabs */}
          <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide rounded-xl bg-[#12141d] p-1 border border-[#232736] max-w-full">
            {SUB_TABS.map(tab => {
              const Icon = tab.icon;
              const isActive = activeSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setActiveSubTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#1e2231] text-[#E27D12] border border-[#E27D12]/40 shadow-sm'
                      : 'text-gray-400 hover:text-gray-200 border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Global Filters */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Timeframe */}
            <select
              aria-label="Timeframe filter"
              value={filters.timeframe}
              onChange={e => updateFilter('timeframe', e.target.value as AnalyticsTimeframe)}
              className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#E27D12]"
            >
              <option value="all">All Time</option>
              <option value="this_year">This Year</option>
              <option value="last_12m">Last 12 Months</option>
              <option value="last_90d">Last 90 Days</option>
              <option value="last_30d">Last 30 Days</option>
              <option value="custom">Custom Range</option>
              {report?.availableYears.map(year => (
                <option key={year} value={`year:${year}`}>
                  Year {year}
                </option>
              ))}
            </select>

            {filters.timeframe === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  aria-label="Start date"
                  value={filters.customDateStart || ''}
                  onChange={e => updateFilter('customDateStart', e.target.value)}
                  className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2 py-1 focus:outline-none focus:border-[#E27D12]"
                />
                <span className="text-xs text-gray-500">to</span>
                <input
                  type="date"
                  aria-label="End date"
                  value={filters.customDateEnd || ''}
                  onChange={e => updateFilter('customDateEnd', e.target.value)}
                  className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2 py-1 focus:outline-none focus:border-[#E27D12]"
                />
              </div>
            )}

            {(activeSubTab === 'gaming' || filters.mediaType === 'VideoGame') && report && (
              <select
                aria-label="Game filter"
                value={filters.gameId || 'all'}
                onChange={e => updateFilter('gameId', e.target.value)}
                className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-purple-400 max-w-[200px]"
              >
                <option value="all">All Games</option>
                {report.gaming.availableGames.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            )}

            {/* Media Type */}
            <select
              aria-label="Media type filter"
              value={filters.mediaType}
              onChange={e => updateFilter('mediaType', e.target.value as 'All' | MediaType)}
              className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#E27D12]"
            >
              <option value="All">All Types</option>
              <option value="Film">Films</option>
              <option value="TV Series">TV Series</option>
              <option value="VideoGame">Video Games</option>
            </select>

            {/* Status */}
            <select
              aria-label="Status filter"
              value={filters.status}
              onChange={e => updateFilter('status', e.target.value as 'All' | MediaStatus)}
              className="bg-[#12141d] border border-[#232736] text-gray-200 text-xs font-medium rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#E27D12]"
            >
              {STATUS_OPTIONS.map(st => (
                <option key={st} value={st}>
                  {st === 'All' ? 'All Statuses' : st}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#12141d] border border-[#232736] text-xs text-gray-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={filters.includeRewatches}
                onChange={e => updateFilter('includeRewatches', e.target.checked)}
                className="accent-[#E27D12]"
              />
              <span>Rewatches</span>
            </label>

            {!isDefaultFilters && (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#E27D12]/15 hover:bg-[#E27D12]/25 border border-[#E27D12]/40 text-xs font-semibold text-[#E27D12] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Empty Library State */}
      {report && report.kpis.totalLibraryTitles === 0 ? (
        <div className="p-12 text-center bg-[#12141d] border border-[#212433] rounded-2xl space-y-2">
          <BarChart3 className="w-10 h-10 text-gray-500 mx-auto" />
          <h2 className="text-lg font-bold text-white">Your Library Is Empty</h2>
          <p className="text-xs text-gray-400 max-w-md mx-auto">
            Add movies, TV shows, or games—or import your Notion history or scan local folders in Settings—to unlock detailed analytics and overlap calendars.
          </p>
        </div>
      ) : report ? (
        <>
          {/* 1. OVERVIEW TAB */}
          {activeSubTab === 'overview' && (
            <div className="space-y-6">
              {/* Top KPI Grid */}
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
                <KpiStatCard
                  label="Catalog Titles"
                  value={report.kpis.filteredCatalogTitles}
                  sublabel={`+${report.kpis.addedInWindow} added in window`}
                  icon={<Layers className="w-4 h-4" />}
                  accentHex="#38bdf8"
                  sparkline={report.trends.slice(-12).map(t => t.addedCount)}
                />
                <KpiStatCard
                  label="Completed"
                  value={report.kpis.finishedCount}
                  sublabel={
                    report.kpis.completionRatePct !== null
                      ? `${report.kpis.uniqueFinishedTitles} unique · ${report.kpis.completionRatePct}% rate`
                      : `${report.kpis.uniqueFinishedTitles} unique titles`
                  }
                  icon={<CheckCircle2 className="w-4 h-4" />}
                  accentHex="#10b981"
                  sparkline={report.trends.slice(-12).map(t => t.finishedCount)}
                />
                <KpiStatCard
                  label="Active Now"
                  value={report.kpis.currentlyActiveCount}
                  sublabel={`${report.kpis.pausedCount} paused · ${report.kpis.plannedCount} planned`}
                  icon={<Activity className="w-4 h-4" />}
                  accentHex="#E27D12"
                />
                <KpiStatCard
                  label="Abandoned"
                  value={report.kpis.abandonedCount}
                  sublabel={
                    report.kpis.abandonmentRatePct !== null
                      ? `${report.kpis.abandonmentRatePct}% drop rate`
                      : 'No drops in window'
                  }
                  icon={<TrendingDown className="w-4 h-4" />}
                  accentHex="#f43f5e"
                  sparkline={report.trends.slice(-12).map(t => t.abandonedCount)}
                />
                <KpiStatCard
                  label="Watch Time"
                  value={formatMinutesCompact(report.kpis.estimatedWatchMinutes)}
                  sublabel={`Runtime known for ${report.kpis.runtimeCoveragePct}%`}
                  icon={<Clock className="w-4 h-4" />}
                  accentHex="#a855f7"
                />
                <KpiStatCard
                  label="Mean Score"
                  value={report.kpis.avgScore !== null ? `${report.kpis.avgScore}★` : '—'}
                  sublabel={`${report.kpis.ratedCount} scored · ${report.kpis.rewatchCount} rewatches`}
                  icon={<Star className="w-4 h-4" />}
                  accentHex="#f59e0b"
                />
              </div>

              {/* Velocity Chart */}
              <StackedVelocityChart trends={report.trends} onInspectBucket={openDrilldown} />

              {/* Per-Type Cards */}
              <TypeBreakdownCards
                rows={report.breakdowns.byType}
                onSelectTypeGroup={openDrilldown}
              />

              {/* Status Funnel + Recent Milestones */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <AnalyticsCard
                  title="Catalog Lifecycle Status Mix"
                  subtitle="Current derived status distribution across matching library titles"
                  icon={<Bookmark className="w-4 h-4 text-[#E27D12]" />}
                >
                  {(() => {
                    const statusEntries: Array<{ status: MediaStatus; count: number; color: string }> = [
                      {
                        status: 'Finished',
                        count: Object.entries(report.derivedStatusByMediaId).filter(
                          ([id, st]) =>
                            st === 'Finished' &&
                            (filters.mediaType === 'All' || report.mediaById[id]?.type === filters.mediaType)
                        ).length,
                        color: '#10b981',
                      },
                      { status: 'Currently', count: report.kpis.currentlyActiveCount, color: '#38bdf8' },
                      { status: 'Planned', count: report.kpis.plannedCount, color: '#64748b' },
                      { status: 'Paused', count: report.kpis.pausedCount, color: '#f59e0b' },
                      {
                        status: 'Abandoned',
                        count: Object.entries(report.derivedStatusByMediaId).filter(
                          ([id, st]) =>
                            st === 'Abandoned' &&
                            (filters.mediaType === 'All' || report.mediaById[id]?.type === filters.mediaType)
                        ).length,
                        color: '#f43f5e',
                      },
                    ];
                    const total = Math.max(
                      1,
                      statusEntries.reduce((acc, s) => acc + s.count, 0)
                    );

                    return (
                      <div className="space-y-4">
                        <div className="h-5 w-full rounded-full bg-[#1b1f2e] overflow-hidden flex">
                          {statusEntries.map(s =>
                            s.count > 0 ? (
                              <div
                                key={s.status}
                                style={{
                                  width: `${(s.count / total) * 100}%`,
                                  backgroundColor: s.color,
                                }}
                                title={`${s.status}: ${s.count}`}
                              />
                            ) : null
                          )}
                        </div>
                        <div className="space-y-2.5">
                          {statusEntries.map(s => {
                            const pct = Math.round((s.count / total) * 100);
                            const matchingIds = Object.entries(report.derivedStatusByMediaId)
                              .filter(
                                ([id, st]) =>
                                  st === s.status &&
                                  (filters.mediaType === 'All' || report.mediaById[id]?.type === filters.mediaType)
                              )
                              .map(([id]) => id);
                            return (
                              <button
                                key={s.status}
                                type="button"
                                data-tv-focusable="true"
                                disabled={s.count === 0}
                                onClick={() => openDrilldown(`Status: ${s.status}`, matchingIds)}
                                className="w-full flex items-center justify-between text-xs p-2 rounded-lg hover:bg-white/[0.03] disabled:cursor-default cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-2 text-gray-200 font-medium">
                                  <span
                                    className="w-2.5 h-2.5 rounded-full"
                                    style={{ backgroundColor: s.color }}
                                  />
                                  {s.status}
                                </span>
                                <span className="font-mono text-gray-300">
                                  <strong className="text-white">{s.count}</strong> ({pct}%)
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </AnalyticsCard>

                <AnalyticsCard
                  title="Recent Activity Milestones"
                  subtitle="Latest completions, starts, rewatches, and drops"
                  icon={<Award className="w-4 h-4 text-amber-400" />}
                >
                  {report.breakdowns.recentMilestones.length === 0 ? (
                    <p className="text-xs text-gray-400 py-8 text-center">
                      No completions or status milestones recorded in this filter window.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {report.breakdowns.recentMilestones.map(ms => (
                        <button
                          key={ms.id}
                          type="button"
                          data-tv-focusable="true"
                          onClick={() => onSelectMedia(ms.media)}
                          className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-[#E27D12]/50 text-left cursor-pointer transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <MediaTypeIcon type={ms.media.type} className="w-4 h-4 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-white truncate">
                                {ms.media.title}
                              </p>
                              <p className="text-[10px] text-gray-400 truncate">
                                {ms.label}
                                {ms.context ? ` · ${ms.context}` : ''}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
                            {ms.score !== undefined && (
                              <span className="text-amber-400 font-bold">{ms.score}★</span>
                            )}
                            <span className="text-gray-400">{ms.dateKey}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </AnalyticsCard>
              </div>
            </div>
          )}

          {/* 2. GAMING TAB */}
          {activeSubTab === 'gaming' && (
            <GamingAnalyticsSection
              gaming={report.gaming}
              generatedAtDayKey={report.generatedAtDayKey}
              selectedGameId={filters.gameId || 'all'}
              onSelectGameFilter={gameId => updateFilter('gameId', gameId)}
              onSelectMedia={onSelectMedia}
            />
          )}

          {/* 3. CONTENT & TASTE TAB */}
          {activeSubTab === 'content' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <HorizontalBarList
                  title="Top Genres (Watched vs. Added vs. Abandoned)"
                  subtitle="Click any genre to inspect matching titles"
                  icon={<Tag className="w-4 h-4 text-[#E27D12]" />}
                  rows={report.breakdowns.byGenre}
                  onSelectRow={openDrilldown}
                />
                <RatingHistogramChart
                  buckets={report.breakdowns.ratingHistogram}
                  avgScore={report.kpis.avgScore}
                  onSelectBucket={openDrilldown}
                />
                <HorizontalBarList
                  title="Release Era / Decades"
                  subtitle="Taste balance across classic vs. modern release decades"
                  icon={<CalendarDays className="w-4 h-4 text-sky-400" />}
                  rows={report.breakdowns.byDecade}
                  onSelectRow={openDrilldown}
                />
                <HorizontalBarList
                  title="Languages"
                  subtitle="Original language distribution across your library"
                  icon={<Globe className="w-4 h-4 text-emerald-400" />}
                  rows={report.breakdowns.byLanguage}
                  onSelectRow={openDrilldown}
                />
                <HorizontalBarList
                  title="Top Cast Members"
                  subtitle="Most frequent actors across your films and TV series"
                  icon={<Users className="w-4 h-4 text-purple-400" />}
                  rows={report.breakdowns.byCast}
                  onSelectRow={openDrilldown}
                />
                <HorizontalBarList
                  title="Top Keywords & Themes"
                  subtitle="Recurring narrative themes from TMDB / IGDB metadata"
                  icon={<Sparkles className="w-4 h-4 text-amber-400" />}
                  rows={report.breakdowns.byKeyword}
                  onSelectRow={openDrilldown}
                />
                <HorizontalBarList
                  title="Top Publishers & Networks"
                  subtitle="Studios, networks, and game publishers"
                  icon={<Building2 className="w-4 h-4 text-[#E27D12]" />}
                  rows={report.breakdowns.byPublisher}
                  onSelectRow={openDrilldown}
                />
                <HorizontalBarList
                  title="Top Developers & Context Tags"
                  subtitle="Game developers (plus session context tags below)"
                  icon={<Gamepad2 className="w-4 h-4 text-purple-400" />}
                  rows={
                    report.breakdowns.byDeveloper.length > 0
                      ? report.breakdowns.byDeveloper
                      : report.breakdowns.byContext
                  }
                  onSelectRow={openDrilldown}
                />
              </div>

              {/* Rewatch & Abandonment Deep-Dive */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <AnalyticsCard
                  title="Rewatch & Replay Leaders"
                  subtitle={
                    report.breakdowns.rewatchScoreDelta.comparableTitles > 0
                      ? `Avg 1st watch: ${report.breakdowns.rewatchScoreDelta.avgFirstScore}★ vs. Rewatch: ${report.breakdowns.rewatchScoreDelta.avgRewatchScore}★`
                      : 'Titles you return to most often'
                  }
                  icon={<RefreshCw className="w-4 h-4 text-sky-400" />}
                >
                  {report.breakdowns.rewatchLeaders.length === 0 ? (
                    <p className="text-xs text-gray-400 py-6 text-center">
                      No rewatches or replays logged yet.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {report.breakdowns.rewatchLeaders.map(leader => (
                        <button
                          key={leader.media.id}
                          type="button"
                          data-tv-focusable="true"
                          onClick={() => onSelectMedia(leader.media)}
                          className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-sky-400/50 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <MediaTypeIcon type={leader.media.type} className="w-4 h-4 shrink-0" />
                            <span className="text-xs font-semibold text-white truncate">
                              {leader.media.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
                            {leader.firstScore !== undefined && leader.latestRewatchScore !== undefined && (
                              <span className="text-amber-300">
                                {leader.firstScore}→{leader.latestRewatchScore}★
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/30 text-sky-300 font-bold">
                              {leader.totalFinishes}x
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </AnalyticsCard>

                <AnalyticsCard
                  title="Abandonment Autopsy & Comebacks"
                  subtitle={
                    report.breakdowns.abandonedScoreAvg !== null
                      ? `Mean score on dropped titles: ${report.breakdowns.abandonedScoreAvg}★`
                      : 'Titles dropped or later resumed and completed'
                  }
                  icon={<TrendingDown className="w-4 h-4 text-rose-400" />}
                >
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-3 text-center">
                      <div className="rounded-xl bg-[#0e1018] border border-[#202435] p-3">
                        <div className="text-xl font-extrabold text-rose-400">
                          {report.kpis.abandonedCount}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-gray-400">
                          Abandoned Logs
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#0e1018] border border-[#202435] p-3">
                        <div className="text-xl font-extrabold text-emerald-400">
                          {report.breakdowns.abandonedComebacks.length}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-gray-400">
                          Later Finished
                        </div>
                      </div>
                    </div>

                    {report.breakdowns.abandonedComebacks.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                          Comeback Titles
                        </p>
                        {report.breakdowns.abandonedComebacks.map(cb => (
                          <button
                            key={cb.media.id}
                            type="button"
                            data-tv-focusable="true"
                            onClick={() => onSelectMedia(cb.media)}
                            className="w-full flex items-center justify-between gap-2 p-2 rounded-lg bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] text-left cursor-pointer text-xs"
                          >
                            <span className="font-semibold text-white truncate">{cb.media.title}</span>
                            <span className="font-mono text-[10px] text-emerald-300 shrink-0">
                              {cb.abandonedAt || '?'} → {cb.finishedAt || 'Finished'}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-400 text-center py-2">
                        No abandoned titles have been resumed to completion yet.
                      </p>
                    )}
                  </div>
                </AnalyticsCard>
              </div>
            </div>
          )}

          {/* 3. WATCH DENSITY TAB */}
          {activeSubTab === 'density' && (
            <WatchDensityHeatmap
              density={report.density}
              availableYears={report.availableYears}
              generatedAtDayKey={report.generatedAtDayKey}
              onSelectMedia={onSelectMedia}
              onSelectGroup={openDrilldown}
            />
          )}

          {/* 4. OVERLAP CALENDAR TAB */}
          {activeSubTab === 'calendar' && (
            <OverlapCalendarSection
              overlap={report.overlap}
              mediaById={report.mediaById}
              generatedAtDayKey={report.generatedAtDayKey}
              rollUpTvEpisodes={filters.rollUpTvEpisodes}
              includePausedInOverlap={filters.includePausedInOverlap}
              onToggleRollUpTvEpisodes={val => updateFilter('rollUpTvEpisodes', val)}
              onToggleIncludePaused={val => updateFilter('includePausedInOverlap', val)}
              onSelectMedia={onSelectMedia}
            />
          )}

          {/* 5. LIBRARY & FILES TAB */}
          {activeSubTab === 'library' && (
            <LibraryHealthPanel
              health={report.libraryHealth}
              sourceBreakdown={report.breakdowns.bySource}
              onSelectMedia={onSelectMedia}
              onSelectGroup={openDrilldown}
            />
          )}
        </>
      ) : null}

      {/* Drilldown Modal for Clicking Bars / Categories */}
      {drilldown && (
        <div
          role="dialog"
          aria-modal="true"
          data-focus-zone="modal"
          aria-label={drilldown.title}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setDrilldown(null)}
        >
          <div
            className="bg-[#12141d] border border-[#2a2f45] rounded-2xl w-full max-w-2xl max-h-[82vh] flex flex-col shadow-2xl overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#212536] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-white truncate">{drilldown.title}</h3>
                <p className="text-xs text-gray-400">
                  {drilldownItems.length} matching title{drilldownItems.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                aria-label="Close drilldown"
                onClick={() => setDrilldown(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {drilldownItems.map(media => {
                const st = report?.derivedStatusByMediaId[media.id] || 'Planned';
                return (
                  <button
                    key={media.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      setDrilldown(null);
                      onSelectMedia(media);
                    }}
                    className="flex items-center gap-3 p-2.5 rounded-xl bg-[#161925] hover:bg-[#1e2334] border border-[#24293c] hover:border-[#E27D12]/50 text-left transition-all cursor-pointer group"
                  >
                    <div className="w-11 h-16 rounded-lg bg-[#1e2230] overflow-hidden shrink-0 border border-white/10 flex items-center justify-center">
                      {media.poster ? (
                        <img src={media.poster} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <MediaTypeIcon type={media.type} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-xs font-bold text-white group-hover:text-[#E27D12] truncate">
                        {media.title}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-gray-400">
                        <span>{media.type}</span>
                        {media.release_year && <span>· {media.release_year}</span>}
                        <span className="px-1.5 py-0.2 rounded bg-white/5 text-gray-200 font-semibold">
                          {st}
                        </span>
                      </div>
                      {media.genres.length > 0 && (
                        <p className="text-[10px] text-gray-500 truncate">
                          {media.genres.slice(0, 3).join(', ')}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
