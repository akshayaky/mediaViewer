import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Eye,
  Flame,
  Gamepad2,
  History,
  PieChart,
  Play,
  Timer,
  Trophy,
  Zap,
} from 'lucide-react';
import { Media } from '../../types/media';
import {
  addDaysToDayKey,
  enumerateDayKeys,
  GamingAnalyticsReport,
  parseAnalyticsDate,
} from '../../services/AnalyticsService';
import { formatPlaytimeSeconds } from '../../services/GameTrackingService';
import { AnalyticsCard, KpiStatCard } from './AnalyticsCharts';

type PlaytimeGranularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

interface GamingAnalyticsSectionProps {
  gaming: GamingAnalyticsReport;
  generatedAtDayKey: string;
  selectedGameId: string;
  onSelectGameFilter: (gameId: string) => void;
  onSelectMedia: (media: Media) => void;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getGamingHeatmapStyle(seconds: number, maxSeconds: number): { bg: string; border: string } {
  if (seconds <= 0) {
    return { bg: '#161925', border: '#222638' };
  }
  const ratio = seconds / Math.max(3600, maxSeconds);
  if (ratio <= 0.22) {
    return { bg: 'rgba(168, 85, 247, 0.28)', border: 'rgba(168, 85, 247, 0.48)' };
  }
  if (ratio <= 0.48) {
    return { bg: 'rgba(168, 85, 247, 0.52)', border: 'rgba(168, 85, 247, 0.7)' };
  }
  if (ratio <= 0.75) {
    return { bg: 'rgba(168, 85, 247, 0.78)', border: 'rgba(192, 132, 252, 0.85)' };
  }
  return { bg: '#c084fc', border: '#e9d5ff' };
}

export const GamingAnalyticsSection: React.FC<GamingAnalyticsSectionProps> = ({
  gaming,
  generatedAtDayKey,
  selectedGameId,
  onSelectGameFilter,
  onSelectMedia,
}) => {
  const [granularity, setGranularity] = useState<PlaytimeGranularity>('daily');
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);
  const [heatmapScope, setHeatmapScope] = useState<'rolling' | number>('rolling');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(
    gaming.heatmap.peakDay?.dayKey || null
  );

  const activeBuckets = gaming.bucketsByGranularity[granularity];
  const maxBucketSeconds = Math.max(60, ...activeBuckets.map(b => b.totalSeconds));
  const activeBucket =
    hoveredBucketIdx !== null && activeBuckets[hoveredBucketIdx]
      ? activeBuckets[hoveredBucketIdx]
      : activeBuckets[activeBuckets.length - 1];

  const { weeks, monthLabels, totalSecondsInScope, activeDaysInScope } = useMemo(() => {
    let rangeStartKey: string;
    let rangeEndKey: string;

    if (heatmapScope === 'rolling') {
      rangeEndKey = generatedAtDayKey;
      rangeStartKey = addDaysToDayKey(generatedAtDayKey, -364);
    } else {
      rangeStartKey = `${heatmapScope}-01-01`;
      rangeEndKey = `${heatmapScope}-12-31`;
    }

    const startParsed = parseAnalyticsDate(rangeStartKey);
    const endParsed = parseAnalyticsDate(rangeEndKey);
    const gridStartKey = startParsed
      ? addDaysToDayKey(rangeStartKey, -startParsed.dayOfWeek)
      : rangeStartKey;
    const gridEndKey = endParsed
      ? addDaysToDayKey(rangeEndKey, 6 - endParsed.dayOfWeek)
      : rangeEndKey;

    const allDays = enumerateDayKeys(gridStartKey, gridEndKey, 400);
    const builtWeeks: Array<{ weekKey: string; days: Array<{ dayKey: string; inRange: boolean }> }> = [];
    const labels: Array<{ weekIndex: number; label: string }> = [];
    let lastMonth = -1;
    let secSum = 0;
    let activeDays = 0;

    for (let i = 0; i < allDays.length; i += 7) {
      const slice = allDays.slice(i, i + 7);
      const weekIndex = builtWeeks.length;
      const days = slice.map(dayKey => {
        const inRange = dayKey >= rangeStartKey && dayKey <= rangeEndKey;
        if (inRange) {
          const cell = gaming.heatmap.dailyMap[dayKey];
          if (cell && cell.totalSeconds > 0) {
            secSum += cell.totalSeconds;
            activeDays++;
          }
        }
        return { dayKey, inRange };
      });

      const firstInRange = days.find(d => d.inRange);
      if (firstInRange) {
        const parsed = parseAnalyticsDate(firstInRange.dayKey);
        if (parsed && parsed.month !== lastMonth && (parsed.day <= 10 || labels.length === 0)) {
          labels.push({ weekIndex, label: MONTH_SHORT[parsed.month - 1] });
          lastMonth = parsed.month;
        }
      }
      builtWeeks.push({ weekKey: slice[0], days });
    }

    return {
      weeks: builtWeeks,
      monthLabels: labels,
      totalSecondsInScope: secSum,
      activeDaysInScope: activeDays,
    };
  }, [gaming.heatmap.dailyMap, generatedAtDayKey, heatmapScope]);

  const selectedDayCell = selectedDayKey ? gaming.heatmap.dailyMap[selectedDayKey] : undefined;
  const maxGameSeconds = Math.max(1, ...gaming.mostPlayedGames.map(g => g.totalSeconds));

  const chartWidth = Math.max(640, activeBuckets.length * 42);
  const chartHeight = 230;
  const padTop = 18;
  const padBottom = 34;
  const padLeft = 48;
  const padRight = 16;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const stepX = activeBuckets.length > 0 ? plotW / activeBuckets.length : plotW;
  const barW = Math.min(28, Math.max(8, stepX * 0.6));

  return (
    <div className="space-y-6">
      {/* Top Gaming KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
        <KpiStatCard
          label="Total Gaming Time"
          value={formatPlaytimeSeconds(gaming.totalRunningSeconds)}
          sublabel={`${formatPlaytimeSeconds(gaming.totalForegroundSeconds)} active focus (${gaming.foregroundPct}%)`}
          icon={<Gamepad2 className="w-4 h-4" />}
          accentHex="#a855f7"
          sparkline={gaming.bucketsByGranularity.daily.slice(-14).map(b => b.totalSeconds)}
        />
        <KpiStatCard
          label="Gaming Sessions"
          value={gaming.totalSessions}
          sublabel={`${gaming.uniqueGamesPlayed} game${gaming.uniqueGamesPlayed === 1 ? '' : 's'} · ${gaming.heatmap.activeDaysCount} active days`}
          icon={<Activity className="w-4 h-4" />}
          accentHex="#38bdf8"
        />
        <KpiStatCard
          label="Average Session"
          value={formatPlaytimeSeconds(gaming.averageSessionSeconds)}
          sublabel={`${gaming.veyviewLaunchedCount} Veyview · ${gaming.externalLaunchedCount} external`}
          icon={<Timer className="w-4 h-4" />}
          accentHex="#E27D12"
        />
        <KpiStatCard
          label="Longest Session"
          value={
            gaming.longestSession
              ? formatPlaytimeSeconds(gaming.longestSession.durationSeconds)
              : '0m'
          }
          sublabel={gaming.longestSession ? gaming.longestSession.media.title : 'No sessions yet'}
          icon={<Trophy className="w-4 h-4" />}
          accentHex="#f59e0b"
          onClick={
            gaming.longestSession
              ? () => onSelectMedia(gaming.longestSession!.media)
              : undefined
          }
        />
        <KpiStatCard
          label="Foreground Focus"
          value={`${gaming.foregroundPct}%`}
          sublabel={`${formatPlaytimeSeconds(gaming.totalBackgroundSeconds)} background/idle`}
          icon={<Eye className="w-4 h-4" />}
          accentHex="#10b981"
        />
      </div>

      {/* Playtime Over Time (Daily / Weekly / Monthly / Yearly) */}
      <AnalyticsCard
        title="Playtime Over Time"
        subtitle="Total running time vs. active foreground time across your selected window"
        icon={<BarChart3 className="w-4 h-4 text-purple-400" />}
        headerAction={
          <div className="inline-flex rounded-lg bg-[#0c0e15] p-0.5 border border-[#232738]">
            {(['daily', 'weekly', 'monthly', 'yearly'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                data-tv-focusable="true"
                onClick={() => {
                  setGranularity(mode);
                  setHoveredBucketIdx(null);
                }}
                className={`px-2.5 py-1 text-xs rounded-md capitalize transition-colors cursor-pointer ${
                  granularity === mode
                    ? 'bg-purple-500/20 text-purple-300 font-semibold border border-purple-500/40'
                    : 'text-gray-400 hover:text-white border border-transparent'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        }
      >
        {activeBuckets.length === 0 ? (
          <p className="text-sm text-gray-400 py-8 text-center">
            No gaming sessions match the active date range or game filter.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3 text-xs">
              <div className="flex flex-wrap items-center gap-4 text-gray-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-purple-500/50 border border-purple-400/60" />
                  Total Running Time
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400" />
                  Foreground Time
                </span>
              </div>

              {activeBucket && (
                <div className="flex flex-wrap items-center gap-3 bg-[#181b28] border border-[#262b3d] rounded-lg px-3 py-1 text-[11px]">
                  <span className="font-bold text-white">{activeBucket.label}</span>
                  <span className="text-purple-300">
                    {formatPlaytimeSeconds(activeBucket.totalSeconds)} total
                  </span>
                  <span className="text-emerald-400">
                    {formatPlaytimeSeconds(activeBucket.foregroundSeconds)} foreground
                  </span>
                  <span className="text-gray-400">
                    {activeBucket.sessionCount} session{activeBucket.sessionCount === 1 ? '' : 's'}
                  </span>
                </div>
              )}
            </div>

            <div className="overflow-x-auto pb-1">
              <svg
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                className="w-full min-w-[600px] h-56 select-none"
                role="img"
                aria-label="Playtime over time chart"
              >
                {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                  const y = padTop + plotH - ratio * plotH;
                  const val = ratio * maxBucketSeconds;
                  return (
                    <g key={idx}>
                      <line
                        x1={padLeft}
                        y1={y}
                        x2={chartWidth - padRight}
                        y2={y}
                        stroke="#212536"
                        strokeDasharray={ratio === 0 ? undefined : '3 3'}
                      />
                      <text
                        x={padLeft - 6}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-gray-500 text-[10px] font-mono"
                      >
                        {formatPlaytimeSeconds(val)}
                      </text>
                    </g>
                  );
                })}

                {activeBuckets.map((b, i) => {
                  const cx = padLeft + i * stepX + stepX / 2;
                  const x = cx - barW / 2;
                  const totalH = (b.totalSeconds / maxBucketSeconds) * plotH;
                  const fgH = Math.min(totalH, (b.foregroundSeconds / maxBucketSeconds) * plotH);
                  const yTotal = padTop + plotH - totalH;
                  const yFg = padTop + plotH - fgH;
                  const isHovered = hoveredBucketIdx === i;
                  const showLabel =
                    activeBuckets.length <= 14 ||
                    i % Math.ceil(activeBuckets.length / 12) === 0 ||
                    i === activeBuckets.length - 1;

                  return (
                    <g
                      key={b.key}
                      tabIndex={0}
                      onMouseEnter={() => setHoveredBucketIdx(i)}
                      onFocus={() => setHoveredBucketIdx(i)}
                      onMouseLeave={() => setHoveredBucketIdx(null)}
                    >
                      <rect
                        x={padLeft + i * stepX}
                        y={padTop}
                        width={stepX}
                        height={plotH}
                        fill={isHovered ? 'rgba(255,255,255,0.04)' : 'transparent'}
                      />
                      {totalH > 0 && (
                        <rect
                          x={x}
                          y={yTotal}
                          width={barW}
                          height={totalH}
                          rx={3}
                          fill="rgba(168, 85, 247, 0.45)"
                          stroke="rgba(192, 132, 252, 0.65)"
                          strokeWidth="1"
                        />
                      )}
                      {fgH > 0 && (
                        <rect
                          x={x}
                          y={yFg}
                          width={barW}
                          height={fgH}
                          rx={3}
                          fill="#34d399"
                          opacity={0.92}
                        />
                      )}
                      {showLabel && (
                        <text
                          x={cx}
                          y={chartHeight - 10}
                          textAnchor="middle"
                          className={`text-[10px] font-mono ${isHovered ? 'fill-white font-bold' : 'fill-gray-400'}`}
                        >
                          {b.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </>
        )}
      </AnalyticsCard>

      {/* Most Played Games & Playtime Distribution + Foreground Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <AnalyticsCard
          title="Most Played Games"
          subtitle="Ranked by total running time · Click to open details or filter"
          icon={<Trophy className="w-4 h-4 text-amber-400" />}
        >
          {gaming.mostPlayedGames.length === 0 ? (
            <p className="text-xs text-gray-400 py-8 text-center">
              No recorded playtime in this filter window.
            </p>
          ) : (
            <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
              {gaming.mostPlayedGames.map((row, idx) => {
                const widthPct = Math.max(4, Math.round((row.totalSeconds / maxGameSeconds) * 100));
                const fgWithinBarPct = row.totalSeconds > 0 ? (row.foregroundSeconds / row.totalSeconds) * 100 : 0;
                const isFocusedGame = selectedGameId === row.media.id;

                return (
                  <div
                    key={row.media.id}
                    className={`rounded-xl p-2.5 border transition-colors ${
                      isFocusedGame
                        ? 'bg-purple-500/10 border-purple-500/40'
                        : 'bg-[#0e1018] border-[#202435] hover:border-purple-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                      <button
                        type="button"
                        data-tv-focusable="true"
                        onClick={() => onSelectMedia(row.media)}
                        className="flex items-center gap-2 min-w-0 text-left hover:text-[#E27D12] cursor-pointer"
                      >
                        <span className="text-[11px] font-mono text-gray-500 w-5 shrink-0">
                          #{idx + 1}
                        </span>
                        <span className="font-semibold text-white truncate">{row.media.title}</span>
                      </button>

                      <div className="flex items-center gap-2 shrink-0 text-[11px]">
                        <span className="text-gray-400 font-mono">
                          {row.sessionCount} sess · {row.foregroundPct}% fg
                        </span>
                        <span className="font-mono font-bold text-purple-300">
                          {formatPlaytimeSeconds(row.totalSeconds)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onSelectGameFilter(isFocusedGame ? 'all' : row.media.id)
                          }
                          className="px-1.5 py-0.5 rounded bg-[#181c2a] hover:bg-purple-500/20 text-[10px] text-gray-300 hover:text-purple-200 border border-[#282d42] cursor-pointer"
                          title={isFocusedGame ? 'Clear game filter' : `Filter analytics to ${row.media.title}`}
                        >
                          {isFocusedGame ? 'All' : 'Filter'}
                        </button>
                      </div>
                    </div>

                    <div className="h-2.5 w-full rounded-full bg-[#1b1f2e] overflow-hidden">
                      <div
                        className="h-full flex rounded-full overflow-hidden"
                        style={{ width: `${widthPct}%` }}
                      >
                        <div
                          className="h-full bg-emerald-400"
                          style={{ width: `${fgWithinBarPct}%` }}
                          title={`Foreground: ${formatPlaytimeSeconds(row.foregroundSeconds)}`}
                        />
                        <div
                          className="h-full flex-1 bg-purple-500/70"
                          title={`Background/Idle: ${formatPlaytimeSeconds(row.backgroundSeconds)}`}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </AnalyticsCard>

        <div className="space-y-6">
          {/* Playtime Distribution by Game */}
          <AnalyticsCard
            title="Playtime Distribution by Game"
            subtitle="Share of total running time across your library"
            icon={<PieChart className="w-4 h-4 text-[#E27D12]" />}
          >
            {gaming.distributionSlices.length === 0 ? (
              <p className="text-xs text-gray-400 py-6 text-center">
                Play games to see playtime share distribution.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="h-5 w-full rounded-full bg-[#1b1f2e] overflow-hidden flex">
                  {gaming.distributionSlices.map(slice => (
                    <div
                      key={slice.id}
                      style={{
                        width: `${Math.max(1, slice.sharePct)}%`,
                        backgroundColor: slice.color,
                      }}
                      title={`${slice.label}: ${formatPlaytimeSeconds(slice.totalSeconds)} (${slice.sharePct}%)`}
                    />
                  ))}
                </div>
                <div className="space-y-2">
                  {gaming.distributionSlices.map(slice => (
                    <div
                      key={slice.id}
                      className="flex items-center justify-between gap-2 text-xs px-2 py-1 rounded-lg bg-[#0e1018] border border-[#1d2130]"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 text-gray-200 font-medium">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: slice.color }}
                        />
                        <span className="truncate">{slice.label}</span>
                      </span>
                      <span className="font-mono text-gray-300 shrink-0">
                        <strong className="text-white">{slice.sharePct}%</strong> ·{' '}
                        {formatPlaytimeSeconds(slice.totalSeconds)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </AnalyticsCard>

          {/* Foreground vs Total Running Time */}
          <AnalyticsCard
            title="Foreground vs. Total Running Time"
            subtitle="Active window focus compared against total background/running duration"
            icon={<Eye className="w-4 h-4 text-emerald-400" />}
          >
            <div className="space-y-4">
              <div className="h-4 w-full rounded-full bg-purple-500/35 overflow-hidden flex border border-[#24283b]">
                <div
                  className="h-full bg-emerald-400 transition-all"
                  style={{ width: `${gaming.foregroundPct}%` }}
                  title={`Active Foreground: ${formatPlaytimeSeconds(gaming.totalForegroundSeconds)}`}
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl bg-[#0e1018] border border-[#202435] p-3">
                  <div className="text-base font-extrabold text-purple-300">
                    {formatPlaytimeSeconds(gaming.totalRunningSeconds)}
                  </div>
                  <div className="text-[10px] uppercase tracking-wider text-gray-400 mt-0.5">
                    Total Running
                  </div>
                </div>
                <div className="rounded-xl bg-[#0e1018] border border-[#202435] p-3">
                  <div className="text-base font-extrabold text-emerald-400">
                    {formatPlaytimeSeconds(gaming.totalForegroundSeconds)}
                  </div>
                  <div className="text-[10px] uppercase tracking-wider text-gray-400 mt-0.5">
                    Foreground ({gaming.foregroundPct}%)
                  </div>
                </div>
                <div className="rounded-xl bg-[#0e1018] border border-[#202435] p-3">
                  <div className="text-base font-extrabold text-gray-300">
                    {formatPlaytimeSeconds(gaming.totalBackgroundSeconds)}
                  </div>
                  <div className="text-[10px] uppercase tracking-wider text-gray-400 mt-0.5">
                    Alt-Tab / Idle
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400 border-t border-[#1c1f2e] pt-3">
                <span>
                  Normal exits: <strong className="text-emerald-400">{gaming.completedSessions}</strong>
                </span>
                <span>
                  Crashed: <strong className="text-rose-400">{gaming.crashedSessions}</strong>
                </span>
                <span>
                  Interrupted: <strong className="text-amber-400">{gaming.interruptedSessions}</strong>
                </span>
                {gaming.activeSessions > 0 && (
                  <span>
                    Active now: <strong className="text-sky-400">{gaming.activeSessions}</strong>
                  </span>
                )}
              </div>
            </div>
          </AnalyticsCard>
        </div>
      </div>

      {/* Gaming Activity Heatmap */}
      <AnalyticsCard
        title="Gaming Activity Heatmap"
        subtitle={`${formatPlaytimeSeconds(totalSecondsInScope)} across ${activeDaysInScope} active gaming days (${
          heatmapScope === 'rolling' ? 'Trailing 365 days' : heatmapScope
        })`}
        icon={<Flame className="w-4 h-4 text-purple-400" />}
        headerAction={
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#181b27] border border-[#282d40] text-[11px] text-gray-300">
              <Zap className="w-3 h-3 text-purple-400" />
              Streak: <strong className="text-white">{gaming.heatmap.currentStreakDays}d</strong> (Best{' '}
              {gaming.heatmap.longestStreakDays}d)
            </span>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setHeatmapScope('rolling')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                heatmapScope === 'rolling'
                  ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                  : 'bg-[#181b27] text-gray-400 border-[#282d40] hover:text-white'
              }`}
            >
              Last 12M
            </button>
            {gaming.availableYears.slice(0, 5).map(year => (
              <button
                key={year}
                type="button"
                data-tv-focusable="true"
                onClick={() => setHeatmapScope(year)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                  heatmapScope === year
                    ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                    : 'bg-[#181b27] text-gray-400 border-[#282d40] hover:text-white'
                }`}
              >
                {year}
              </button>
            ))}
          </div>
        }
      >
        <div className="space-y-4">
          <div className="overflow-x-auto pb-2">
            <div className="inline-block min-w-full">
              <div className="flex items-center mb-1.5 pl-8">
                <div
                  className="grid gap-[3px] flex-1"
                  style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(11px, 1fr))` }}
                >
                  {weeks.map((week, idx) => {
                    const labelObj = monthLabels.find(l => l.weekIndex === idx);
                    return (
                      <div key={week.weekKey} className="text-[10px] font-mono text-gray-400 whitespace-nowrap overflow-visible">
                        {labelObj?.label || ''}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-start gap-2">
                <div className="grid grid-rows-7 gap-[3px] text-[10px] font-mono text-gray-500 w-6 shrink-0 pt-[1px]">
                  <span className="h-[13px] leading-[13px]">Mon</span>
                  <span className="h-[13px] leading-[13px]" />
                  <span className="h-[13px] leading-[13px]">Wed</span>
                  <span className="h-[13px] leading-[13px]" />
                  <span className="h-[13px] leading-[13px]">Fri</span>
                  <span className="h-[13px] leading-[13px]" />
                  <span className="h-[13px] leading-[13px]">Sun</span>
                </div>

                <div
                  className="grid gap-[3px] flex-1"
                  style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(11px, 1fr))` }}
                >
                  {weeks.map(week => (
                    <div key={week.weekKey} className="grid grid-rows-7 gap-[3px]">
                      {week.days.map(({ dayKey, inRange }) => {
                        if (!inRange) {
                          return <div key={dayKey} className="h-[13px] rounded-[3px] opacity-0 pointer-events-none" />;
                        }
                        const cell = gaming.heatmap.dailyMap[dayKey];
                        const secs = cell?.totalSeconds || 0;
                        const { bg, border } = getGamingHeatmapStyle(secs, gaming.heatmap.maxDailySeconds);
                        const isSelected = selectedDayKey === dayKey;
                        return (
                          <button
                            key={dayKey}
                            type="button"
                            data-tv-focusable="true"
                            onClick={() => setSelectedDayKey(dayKey)}
                            title={`${dayKey}: ${formatPlaytimeSeconds(secs)} (${cell?.sessionCount || 0} sessions)`}
                            aria-label={`${dayKey}: ${formatPlaytimeSeconds(secs)}`}
                            className={`h-[13px] w-full rounded-[3px] border transition-transform hover:scale-125 cursor-pointer ${
                              isSelected ? 'ring-2 ring-white scale-110 z-10' : ''
                            }`}
                            style={{ backgroundColor: bg, borderColor: border }}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
            <span>Click any square to inspect gaming sessions recorded on that day.</span>
            <div className="flex items-center gap-1.5">
              <span>Less</span>
              {[
                0,
                900,
                Math.max(1800, Math.round(gaming.heatmap.maxDailySeconds * 0.4)),
                Math.max(3600, Math.round(gaming.heatmap.maxDailySeconds * 0.7)),
                Math.max(7200, gaming.heatmap.maxDailySeconds),
              ].map((sample, idx) => {
                const { bg, border } = getGamingHeatmapStyle(sample, gaming.heatmap.maxDailySeconds);
                return (
                  <span
                    key={idx}
                    className="w-3 h-3 rounded-[3px] border inline-block"
                    style={{ backgroundColor: bg, borderColor: border }}
                  />
                );
              })}
              <span>More</span>
            </div>
          </div>

          {selectedDayKey && (
            <div className="bg-[#0d0f16] border border-[#232736] rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-purple-300">
                  {selectedDayKey}
                </h4>
                <span className="text-xs font-mono text-gray-300">
                  {selectedDayCell
                    ? `${formatPlaytimeSeconds(selectedDayCell.totalSeconds)} across ${selectedDayCell.sessionCount} session${selectedDayCell.sessionCount === 1 ? '' : 's'}`
                    : 'No sessions recorded'}
                </span>
              </div>
              {selectedDayCell && selectedDayCell.sessions.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {selectedDayCell.sessions.map(({ session, media }) => (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => onSelectMedia(media)}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#141722] hover:bg-[#1b2030] border border-[#24293d] text-left cursor-pointer text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-white truncate">{media.title}</p>
                        <p className="text-[10px] text-gray-400">
                          {new Date(session.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {' · '}
                          {session.launch_source === 'veyview' ? 'Veyview' : 'External'}
                        </p>
                      </div>
                      <span className="font-mono font-bold text-purple-300 shrink-0">
                        {formatPlaytimeSeconds(session.total_duration_seconds)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </AnalyticsCard>

      {/* Recent Gaming Sessions */}
      <AnalyticsCard
        title="Recent Gaming Sessions"
        subtitle="Individual session logs matching the active date range and game filter"
        icon={<History className="w-4 h-4 text-sky-400" />}
      >
        {gaming.recentSessions.length === 0 ? (
          <p className="text-xs text-gray-400 py-8 text-center">
            No gaming sessions recorded yet.
          </p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
            {gaming.recentSessions.map(({ session, media }) => (
              <button
                key={session.id}
                type="button"
                data-tv-focusable="true"
                onClick={() => onSelectMedia(media)}
                className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-purple-500/50 text-left cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-lg bg-purple-500/15 border border-purple-500/30 flex items-center justify-center shrink-0">
                    {session.status === 'active' ? (
                      <Play className="w-3.5 h-3.5 text-emerald-400 fill-emerald-400" />
                    ) : (
                      <Gamepad2 className="w-4 h-4 text-purple-400" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-white truncate">{media.title}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-semibold border ${
                          session.status === 'crashed'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : session.status === 'interrupted'
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : session.status === 'active'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-white/5 text-gray-300 border-white/10'
                        }`}
                      >
                        {session.status}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#181c2a] text-gray-400">
                        {session.launch_source === 'veyview' ? 'Veyview' : 'External'}
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {new Date(session.started_at).toLocaleString()}
                      {session.process_name ? ` · ${session.process_name}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0 text-xs font-mono">
                  <span className="text-emerald-400 flex items-center gap-1" title="Foreground duration">
                    <Clock className="w-3 h-3" />
                    {formatPlaytimeSeconds(session.foreground_duration_seconds)} fg
                  </span>
                  <span className="text-purple-300 font-bold" title="Total running duration">
                    {formatPlaytimeSeconds(session.total_duration_seconds)} total
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </AnalyticsCard>
    </div>
  );
};
