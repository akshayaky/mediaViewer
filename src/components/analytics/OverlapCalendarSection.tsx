import React, { useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  GanttChartSquare,
  Layers,
  Sparkles,
  Star,
} from 'lucide-react';
import { Media } from '../../types/media';
import {
  diffDaysBetweenDayKeys,
  enumerateDayKeys,
  OverlapInterval,
  OverlapMetrics,
  packCalendarWeeks,
  parseAnalyticsDate,
  toDayKey,
} from '../../services/AnalyticsService';
import { AnalyticsCard, KpiStatCard, MEDIA_TYPE_COLORS, MediaTypeIcon } from './AnalyticsCharts';

interface OverlapCalendarSectionProps {
  overlap: OverlapMetrics;
  mediaById: Record<string, Media>;
  generatedAtDayKey: string;
  rollUpTvEpisodes: boolean;
  includePausedInOverlap: boolean;
  onToggleRollUpTvEpisodes: (next: boolean) => void;
  onToggleIncludePaused: (next: boolean) => void;
  onSelectMedia: (media: Media) => void;
}

const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_VISIBLE_LANES = 4;

export const OverlapCalendarSection: React.FC<OverlapCalendarSectionProps> = ({
  overlap,
  mediaById,
  generatedAtDayKey,
  rollUpTvEpisodes,
  includePausedInOverlap,
  onToggleRollUpTvEpisodes,
  onToggleIncludePaused,
  onSelectMedia,
}) => {
  const initialAnchor = useMemo(() => {
    const fallback = parseAnalyticsDate(generatedAtDayKey);
    const latest = overlap.intervals[0]?.endDayKey
      ? parseAnalyticsDate(overlap.intervals[0].endDayKey)
      : fallback;
    const p = latest || fallback;
    return { year: p?.year || 2026, month: p?.month || 1 };
  }, [generatedAtDayKey, overlap.intervals]);

  const [viewMode, setViewMode] = useState<'calendar' | 'swimlane'>('calendar');
  const [swimlaneSpan, setSwimlaneSpan] = useState<'month' | 'quarter' | 'year'>('quarter');
  const [viewYear, setViewYear] = useState<number>(initialAnchor.year);
  const [viewMonth, setViewMonth] = useState<number>(initialAnchor.month);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(
    overlap.peakConcurrency.dayKeys[0] || overlap.intervals[0]?.endDayKey || null
  );

  const shiftMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth - 1 + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth() + 1);
  };

  const jumpToDayKey = (dayKey: string) => {
    const p = parseAnalyticsDate(dayKey);
    if (!p) return;
    setViewYear(p.year);
    setViewMonth(p.month);
    setSelectedDayKey(dayKey);
  };

  // Calendar weeks for Month Calendar mode
  const calendarWeeks = useMemo(
    () => packCalendarWeeks(viewYear, viewMonth, overlap.intervals),
    [viewYear, viewMonth, overlap.intervals]
  );

  // Visible date range for Concurrency Strip & Swimlane Timeline
  const visibleRange = useMemo(() => {
    if (viewMode === 'calendar' || swimlaneSpan === 'month') {
      const start = toDayKey(viewYear, viewMonth, 1);
      const lastDay = new Date(viewYear, viewMonth, 0).getDate();
      const end = toDayKey(viewYear, viewMonth, lastDay);
      return { start, end, days: enumerateDayKeys(start, end) };
    }
    if (swimlaneSpan === 'quarter') {
      const startDate = new Date(viewYear, viewMonth - 2, 1);
      const endDate = new Date(viewYear, viewMonth + 1, 0);
      const start = toDayKey(startDate.getFullYear(), startDate.getMonth() + 1, 1);
      const end = toDayKey(endDate.getFullYear(), endDate.getMonth() + 1, endDate.getDate());
      return { start, end, days: enumerateDayKeys(start, end, 120) };
    }
    const start = `${viewYear}-01-01`;
    const end = `${viewYear}-12-31`;
    return { start, end, days: enumerateDayKeys(start, end, 370) };
  }, [swimlaneSpan, viewMode, viewMonth, viewYear]);

  // Intervals intersecting visible range (for Swimlane Timeline)
  const visibleIntervals = useMemo(() => {
    return overlap.intervals
      .filter(iv => iv.endDayKey >= visibleRange.start && iv.startDayKey <= visibleRange.end)
      .sort((a, b) => a.startDayKey.localeCompare(b.startDayKey) || b.endDayKey.localeCompare(a.endDayKey));
  }, [overlap.intervals, visibleRange.end, visibleRange.start]);

  // Concurrency chart points across visible days
  const concurrencySeries = useMemo(() => {
    return visibleRange.days.map(dayKey => ({
      dayKey,
      count: overlap.concurrencyByDay[dayKey] || 0,
    }));
  }, [overlap.concurrencyByDay, visibleRange.days]);

  const maxVisibleConcurrency = Math.max(
    1,
    ...concurrencySeries.map(pt => pt.count)
  );

  // Selected day breakdown
  const selectedDayDetails = useMemo(() => {
    if (!selectedDayKey) return { activeIntervals: [] as OverlapInterval[], mediaIds: [] as string[] };
    const activeIntervals = overlap.intervals.filter(
      iv => iv.startDayKey <= selectedDayKey && iv.endDayKey >= selectedDayKey
    );
    const mediaIds = overlap.activeMediaByDay[selectedDayKey] || [];
    return { activeIntervals, mediaIds };
  }, [overlap.activeMediaByDay, overlap.intervals, selectedDayKey]);

  const getIntervalBarStyle = (iv: OverlapInterval) => {
    const typeColor = MEDIA_TYPE_COLORS[iv.media.type];
    if (iv.status === 'Abandoned') {
      return {
        bg: 'rgba(244, 63, 94, 0.22)',
        border: 'rgba(244, 63, 94, 0.7)',
        text: 'text-rose-200',
        dot: '#f43f5e',
      };
    }
    if (iv.status === 'Paused') {
      return {
        bg: 'rgba(245, 158, 11, 0.18)',
        border: 'rgba(245, 158, 11, 0.55)',
        text: 'text-amber-200',
        dot: '#f59e0b',
      };
    }
    return {
      bg: `${typeColor.hex}2b`,
      border: `${typeColor.hex}aa`,
      text: 'text-white',
      dot: typeColor.hex,
    };
  };

  return (
    <div className="space-y-6">
      {/* Concurrency Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <KpiStatCard
          label="Peak Simultaneous"
          value={overlap.peakConcurrency.count}
          sublabel={
            overlap.peakConcurrency.dayKeys[0]
              ? `titles active on ${overlap.peakConcurrency.dayKeys[0]}`
              : 'No overlap recorded'
          }
          icon={<Layers className="w-4 h-4" />}
          accentHex="#E27D12"
          onClick={
            overlap.peakConcurrency.dayKeys[0]
              ? () => jumpToDayKey(overlap.peakConcurrency.dayKeys[0])
              : undefined
          }
        />
        <KpiStatCard
          label="Avg Concurrent"
          value={overlap.avgConcurrentActive}
          sublabel="active titles per active day"
          icon={<Sparkles className="w-4 h-4" />}
          accentHex="#38bdf8"
        />
        <KpiStatCard
          label="Overlap Days"
          value={overlap.overlapDaysCount}
          sublabel="days with 2+ concurrent media"
          icon={<CalendarDays className="w-4 h-4" />}
          accentHex="#10b981"
        />
        <KpiStatCard
          label="Cross-Medium Days"
          value={overlap.crossTypeOverlapDays}
          sublabel="days mixing Film / TV / Games"
          icon={<GanttChartSquare className="w-4 h-4" />}
          accentHex="#a855f7"
        />
      </div>

      {/* Main Overlap Calendar & Timeline Card */}
      <AnalyticsCard
        title="Overlapping Media Calendar & Timeline"
        subtitle="Visualize concurrent movies, TV shows, and games across days and weeks"
        icon={<CalendarDays className="w-4 h-4 text-[#E27D12]" />}
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switcher */}
            <div className="inline-flex rounded-lg bg-[#0c0e15] p-0.5 border border-[#232738]">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setViewMode('calendar')}
                className={`px-3 py-1 text-xs rounded-md transition-colors cursor-pointer ${
                  viewMode === 'calendar'
                    ? 'bg-[#E27D12]/20 text-[#E27D12] font-semibold'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Month Grid
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setViewMode('swimlane')}
                className={`px-3 py-1 text-xs rounded-md transition-colors cursor-pointer ${
                  viewMode === 'swimlane'
                    ? 'bg-[#E27D12]/20 text-[#E27D12] font-semibold'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Swimlane Timeline
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Toolbar Row: Navigation + Toggles */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1c1f2e]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-tv-focusable="true"
                aria-label="Previous month"
                onClick={() => shiftMonth(-1)}
                className="p-1.5 rounded-lg bg-[#181b28] hover:bg-[#22273a] border border-[#282e42] text-gray-200 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="min-w-[140px] text-center text-sm font-bold text-white">
                {viewMode === 'swimlane' && swimlaneSpan === 'year'
                  ? String(viewYear)
                  : `${MONTH_LONG[viewMonth - 1]} ${viewYear}`}
              </span>
              <button
                type="button"
                data-tv-focusable="true"
                aria-label="Next month"
                onClick={() => shiftMonth(1)}
                className="p-1.5 rounded-lg bg-[#181b28] hover:bg-[#22273a] border border-[#282e42] text-gray-200 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => jumpToDayKey(generatedAtDayKey)}
                className="px-2.5 py-1 rounded-lg bg-[#181b28] hover:bg-[#22273a] border border-[#282e42] text-xs font-medium text-gray-200 cursor-pointer"
              >
                Today
              </button>

              {overlap.peakConcurrency.dayKeys[0] && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => jumpToDayKey(overlap.peakConcurrency.dayKeys[0])}
                  className="px-2.5 py-1 rounded-lg bg-[#E27D12]/15 hover:bg-[#E27D12]/25 border border-[#E27D12]/40 text-xs font-semibold text-[#E27D12] cursor-pointer"
                >
                  Peak ({overlap.peakConcurrency.count}x)
                </button>
              )}

              {viewMode === 'swimlane' && (
                <div className="inline-flex rounded-lg bg-[#0c0e15] p-0.5 border border-[#232738] ml-1">
                  {(['month', 'quarter', 'year'] as const).map(span => (
                    <button
                      key={span}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => setSwimlaneSpan(span)}
                      className={`px-2 py-0.5 text-[11px] rounded capitalize cursor-pointer ${
                        swimlaneSpan === span
                          ? 'bg-sky-500/20 text-sky-300 font-semibold'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {span}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-2 text-gray-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rollUpTvEpisodes}
                  onChange={e => onToggleRollUpTvEpisodes(e.target.checked)}
                  className="accent-[#E27D12] rounded"
                />
                <span>Roll up TV episodes</span>
              </label>
              <label className="inline-flex items-center gap-2 text-gray-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includePausedInOverlap}
                  onChange={e => onToggleIncludePaused(e.target.checked)}
                  className="accent-[#E27D12] rounded"
                />
                <span>Span paused items</span>
              </label>
            </div>
          </div>

          {/* Synced Daily Concurrency Area Sparkline */}
          <div className="bg-[#0d0f16] border border-[#1d2130] rounded-xl p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-gray-300">
                Daily Concurrent Titles ({visibleRange.start} → {visibleRange.end})
              </span>
              <span className="font-mono text-gray-400">
                Window Peak: <strong className="text-[#E27D12]">{Math.max(0, ...concurrencySeries.map(c => c.count))}</strong>
              </span>
            </div>
            {concurrencySeries.length > 1 && (
              <svg
                viewBox="0 0 700 54"
                preserveAspectRatio="none"
                className="w-full h-12 select-none"
                role="img"
                aria-label="Daily concurrency curve"
              >
                {(() => {
                  const pts = concurrencySeries.map((pt, idx) => {
                    const x = (idx / Math.max(1, concurrencySeries.length - 1)) * 700;
                    const y = 48 - (pt.count / maxVisibleConcurrency) * 42;
                    return { x, y, ...pt };
                  });
                  const linePts = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
                  const areaPts = `0,50 ${linePts} 700,50`;
                  return (
                    <>
                      <polygon points={areaPts} fill="rgba(226, 125, 18, 0.16)" />
                      <polyline
                        fill="none"
                        stroke="#E27D12"
                        strokeWidth="2"
                        strokeLinejoin="round"
                        points={linePts}
                      />
                      {pts.map(p => (
                        <rect
                          key={p.dayKey}
                          x={Math.max(0, p.x - 700 / (pts.length * 2))}
                          y={0}
                          width={700 / Math.max(1, pts.length)}
                          height={54}
                          fill="transparent"
                          className="cursor-pointer"
                          onClick={() => setSelectedDayKey(p.dayKey)}
                        >
                          <title>{`${p.dayKey}: ${p.count} active`}</title>
                        </rect>
                      ))}
                    </>
                  );
                })()}
              </svg>
            )}
          </div>

          {/* MODE A: MONTH SPAN CALENDAR */}
          {viewMode === 'calendar' ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-mono uppercase tracking-wider text-gray-400 pb-1">
                {WEEKDAY_HEADERS.map(day => (
                  <div key={day}>{day}</div>
                ))}
              </div>

              <div className="space-y-1.5">
                {calendarWeeks.map(week => {
                  const visibleSegments = week.segments.filter(s => s.lane < MAX_VISIBLE_LANES);
                  const hiddenCount = Math.max(0, week.segments.length - visibleSegments.length);
                  const visibleLaneRows = Math.min(MAX_VISIBLE_LANES, week.laneCount);

                  return (
                    <div
                      key={week.weekStartDayKey}
                      className="rounded-xl border border-[#202435] bg-[#0e1018] overflow-hidden"
                    >
                      {/* Day Header Strip */}
                      <div className="grid grid-cols-7 divide-x divide-[#1c2030]">
                        {week.days.map(dayKey => {
                          const parsed = parseAnalyticsDate(dayKey);
                          const isCurrentMonth = parsed?.month === viewMonth;
                          const isToday = dayKey === generatedAtDayKey;
                          const isSelected = dayKey === selectedDayKey;
                          const concurrency = overlap.concurrencyByDay[dayKey] || 0;

                          return (
                            <button
                              key={dayKey}
                              type="button"
                              data-tv-focusable="true"
                              onClick={() => setSelectedDayKey(dayKey)}
                              className={`px-1.5 py-1.5 flex items-center justify-between text-left transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#E27D12]/20'
                                  : concurrency >= 3
                                    ? 'bg-[#E27D12]/[0.09] hover:bg-[#E27D12]/15'
                                    : concurrency === 2
                                      ? 'bg-sky-500/[0.06] hover:bg-sky-500/10'
                                      : 'hover:bg-white/[0.03]'
                              }`}
                            >
                              <span
                                className={`text-xs font-mono ${
                                  isToday
                                    ? 'px-1.5 py-0.5 rounded-full bg-[#E27D12] text-white font-bold'
                                    : isCurrentMonth
                                      ? 'text-gray-200 font-semibold'
                                      : 'text-gray-600'
                                }`}
                              >
                                {parsed?.day}
                              </span>
                              {concurrency >= 2 && (
                                <span
                                  className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded-full ${
                                    concurrency >= 4
                                      ? 'bg-[#E27D12]/30 text-amber-200'
                                      : 'bg-sky-500/20 text-sky-300'
                                  }`}
                                >
                                  {concurrency}x
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Multi-Day & Single-Day Packed Span Lanes */}
                      {visibleLaneRows > 0 && (
                        <div className="px-1 pb-1.5 pt-0.5 space-y-1">
                          {Array.from({ length: visibleLaneRows }, (_, laneIdx) => {
                            const laneSegs = visibleSegments.filter(s => s.lane === laneIdx);
                            return (
                              <div key={laneIdx} className="grid grid-cols-7 gap-1 min-h-[22px]">
                                {laneSegs.map(seg => {
                                  const st = getIntervalBarStyle(seg.interval);
                                  return (
                                    <button
                                      key={`${seg.interval.id}_${seg.startCol}`}
                                      type="button"
                                      data-tv-focusable="true"
                                      onClick={() => onSelectMedia(seg.interval.media)}
                                      style={{
                                        gridColumn: `${seg.startCol + 1} / span ${seg.spanCols}`,
                                        backgroundColor: st.bg,
                                        borderColor: st.border,
                                      }}
                                      title={`${seg.interval.media.title} (${seg.interval.status}: ${seg.interval.startDayKey}${
                                        seg.interval.isSingleDay
                                          ? ''
                                          : ` → ${seg.interval.isOngoing ? 'Ongoing' : seg.interval.endDayKey}`
                                      })`}
                                      className={`h-[22px] px-2 text-[11px] font-medium flex items-center gap-1.5 border truncate cursor-pointer transition-brightness hover:brightness-125 ${
                                        seg.continuesBefore ? 'rounded-l-none border-l-0' : 'rounded-l-md'
                                      } ${
                                        seg.continuesAfter || seg.interval.isOngoing
                                          ? 'rounded-r-none border-r-dashed'
                                          : 'rounded-r-md'
                                      } ${st.text}`}
                                    >
                                      <span
                                        className="w-1.5 h-1.5 rounded-full shrink-0"
                                        style={{ backgroundColor: st.dot }}
                                      />
                                      <span className="truncate">{seg.interval.media.title}</span>
                                      {seg.interval.episodeCount && seg.interval.episodeCount > 1 && (
                                        <span className="text-[9px] font-mono opacity-80 shrink-0">
                                          ({seg.interval.episodeCount}ep)
                                        </span>
                                      )}
                                      {seg.interval.isOngoing && (
                                        <span className="text-[9px] font-mono uppercase tracking-wider text-sky-300 shrink-0">
                                          Active
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })}
                          {hiddenCount > 0 && (
                            <div className="text-[10px] text-gray-400 font-mono px-1 pt-0.5">
                              +{hiddenCount} more session{hiddenCount === 1 ? '' : 's'} this week — click a day header to inspect all
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* MODE B: SWIMLANE GANTT TIMELINE */
            <div className="border border-[#202435] rounded-xl bg-[#0e1018] overflow-hidden">
              {visibleIntervals.length === 0 ? (
                <p className="text-xs text-gray-400 py-10 text-center">
                  No media watch or play sessions intersect {visibleRange.start} → {visibleRange.end}.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <div className="min-w-[760px]">
                    {/* Swimlane Timeline Axis Header */}
                    <div className="flex border-b border-[#1c2030] bg-[#131622] text-[10px] font-mono text-gray-400">
                      <div className="w-52 shrink-0 px-3 py-2 font-bold text-gray-300 border-r border-[#1c2030]">
                        Title ({visibleIntervals.length})
                      </div>
                      <div className="flex-1 relative h-8 flex items-center justify-between px-2">
                        <span>{visibleRange.start}</span>
                        <span>
                          {visibleRange.days[Math.floor(visibleRange.days.length / 2)] || ''}
                        </span>
                        <span>{visibleRange.end}</span>
                      </div>
                    </div>

                    {/* Swimlane Rows */}
                    <div className="divide-y divide-[#171a27] max-h-[440px] overflow-y-auto">
                      {visibleIntervals.slice(0, 60).map(iv => {
                        const totalSpanDays = Math.max(1, visibleRange.days.length);
                        const clippedStart = iv.startDayKey < visibleRange.start ? visibleRange.start : iv.startDayKey;
                        const clippedEnd = iv.endDayKey > visibleRange.end ? visibleRange.end : iv.endDayKey;
                        const offsetDays = Math.max(0, diffDaysBetweenDayKeys(visibleRange.start, clippedStart));
                        const barDays = Math.max(1, diffDaysBetweenDayKeys(clippedStart, clippedEnd) + 1);
                        const leftPct = (offsetDays / totalSpanDays) * 100;
                        const widthPct = Math.max(1.4, (barDays / totalSpanDays) * 100);
                        const st = getIntervalBarStyle(iv);

                        return (
                          <div
                            key={iv.id}
                            className="flex items-center hover:bg-white/[0.02] transition-colors"
                          >
                            <button
                              type="button"
                              data-tv-focusable="true"
                              onClick={() => onSelectMedia(iv.media)}
                              className="w-52 shrink-0 px-3 py-2 border-r border-[#1c2030] flex items-center gap-2 text-left cursor-pointer group"
                            >
                              <MediaTypeIcon type={iv.media.type} className="w-3.5 h-3.5 shrink-0" />
                              <span className="text-xs font-medium text-gray-200 group-hover:text-[#E27D12] truncate">
                                {iv.media.title}
                              </span>
                            </button>
                            <div className="flex-1 relative h-9 flex items-center px-1">
                              <button
                                type="button"
                                onClick={() => onSelectMedia(iv.media)}
                                title={`${iv.media.title} (${iv.startDayKey} → ${iv.isOngoing ? 'Ongoing' : iv.endDayKey})`}
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${Math.min(100 - leftPct, widthPct)}%`,
                                  backgroundColor: st.bg,
                                  borderColor: st.border,
                                }}
                                className={`absolute h-5 rounded-md border px-2 text-[10px] font-semibold flex items-center gap-1 truncate cursor-pointer hover:brightness-125 ${st.text}`}
                              >
                                <span className="truncate">
                                  {iv.isSingleDay
                                    ? iv.status
                                    : `${barDays}d${iv.isOngoing ? ' (Active)' : ''}`}
                                </span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-gray-400">
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#E27D12]" />Film</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-sky-400" />TV Series</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-purple-500" />Video Game</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-rose-500" />Abandoned</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-400" />Paused</span>
          </div>

          {/* Selected Day Overlap Drilldown Panel */}
          {selectedDayKey && (
            <div className="bg-[#0d0f16] border border-[#232736] rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#E27D12]">
                    Overlap Snapshot · {selectedDayKey}
                  </h4>
                  <p className="text-xs text-gray-400">
                    {selectedDayDetails.mediaIds.length > 0
                      ? `${selectedDayDetails.mediaIds.length} active or logged title${selectedDayDetails.mediaIds.length === 1 ? '' : 's'} on this day`
                      : 'No overlapping or logged media on this date.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedDayKey(null)}
                  className="text-xs text-gray-400 hover:text-white px-2 py-1 rounded hover:bg-white/5 cursor-pointer"
                >
                  Close
                </button>
              </div>

              {selectedDayDetails.activeIntervals.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {selectedDayDetails.activeIntervals.map(iv => (
                    <button
                      key={iv.id}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => onSelectMedia(iv.media)}
                      className="flex items-center gap-3 p-2.5 rounded-xl bg-[#151824] hover:bg-[#1c2030] border border-[#252a3c] hover:border-[#E27D12]/50 text-left transition-all cursor-pointer group"
                    >
                      <div className="w-10 h-14 rounded-lg bg-[#1e2230] overflow-hidden shrink-0 border border-white/10 flex items-center justify-center">
                        {iv.media.poster ? (
                          <img src={iv.media.poster} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <MediaTypeIcon type={iv.media.type} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-xs font-bold text-white group-hover:text-[#E27D12] truncate">
                          {iv.media.title}
                        </p>
                        <p className="text-[10px] font-mono text-gray-400 truncate">
                          {iv.isSingleDay
                            ? iv.startDayKey
                            : `${iv.startDayKey} → ${iv.isOngoing ? 'Ongoing' : iv.endDayKey}`}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="px-1.5 py-0.5 rounded bg-white/5 text-gray-200 font-semibold">
                            {iv.status}
                          </span>
                          {iv.context && (
                            <span className="text-purple-300 truncate max-w-[110px]">{iv.context}</span>
                          )}
                          {iv.score !== undefined && (
                            <span className="inline-flex items-center gap-0.5 text-amber-400 font-bold">
                              <Star className="w-2.5 h-2.5 fill-amber-400" />
                              {iv.score}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </AnalyticsCard>

      {/* Top Overlapping Pairs & Peak Concurrency */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <AnalyticsCard
          title="Most Frequently Overlapped Pairs"
          subtitle="Titles most often watched or played during the same calendar window"
        >
          {overlap.topOverlappingPairs.length === 0 ? (
            <p className="text-xs text-gray-400 py-6 text-center">
              No overlapping multi-day sessions found for the current filters.
            </p>
          ) : (
            <div className="space-y-2.5">
              {overlap.topOverlappingPairs.map(pair => (
                <div
                  key={`${pair.mediaA.id}_${pair.mediaB.id}`}
                  className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0e1018] border border-[#202435]"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onSelectMedia(pair.mediaA)}
                      className="text-xs font-semibold text-white hover:text-[#E27D12] truncate cursor-pointer"
                    >
                      {pair.mediaA.title}
                    </button>
                    <span className="text-[10px] text-gray-500 font-mono shrink-0">×</span>
                    <button
                      type="button"
                      onClick={() => onSelectMedia(pair.mediaB)}
                      className="text-xs font-semibold text-white hover:text-[#E27D12] truncate cursor-pointer"
                    >
                      {pair.mediaB.title}
                    </button>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-[#E27D12]/15 border border-[#E27D12]/30 text-[#E27D12] text-[11px] font-mono font-bold shrink-0">
                    {pair.overlapDays}d
                  </span>
                </div>
              ))}
            </div>
          )}
        </AnalyticsCard>

        <AnalyticsCard
          title="Peak Concurrency Lineup"
          subtitle={
            overlap.peakConcurrency.dayKeys[0]
              ? `${overlap.peakConcurrency.count} titles overlapping on ${overlap.peakConcurrency.dayKeys[0]}`
              : 'No concurrent activity peak recorded'
          }
        >
          {overlap.peakConcurrency.mediaIds.length === 0 ? (
            <p className="text-xs text-gray-400 py-6 text-center">
              Start or log overlapping titles to surface your busiest concurrency lineup.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {overlap.peakConcurrency.mediaIds
                .map(id => mediaById[id])
                .filter((m): m is Media => Boolean(m))
                .map(media => (
                  <button
                    key={media.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => onSelectMedia(media)}
                    className="flex items-center gap-2.5 p-2 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-[#E27D12]/50 text-left cursor-pointer"
                  >
                    <MediaTypeIcon type={media.type} className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{media.title}</p>
                      <p className="text-[10px] text-gray-400">{media.type}</p>
                    </div>
                  </button>
                ))}
            </div>
          )}
        </AnalyticsCard>
      </div>
    </div>
  );
};
