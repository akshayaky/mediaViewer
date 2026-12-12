import React, { useMemo, useState } from 'react';
import { Calendar, Clock, Flame, Hourglass, Star, Zap } from 'lucide-react';
import { Media } from '../../types/media';
import {
  addDaysToDayKey,
  dayKeyFromLocalDate,
  DensityMetrics,
  enumerateDayKeys,
  parseAnalyticsDate,
} from '../../services/AnalyticsService';
import { AnalyticsCard, KpiStatCard, MediaTypeIcon } from './AnalyticsCharts';

interface WatchDensityHeatmapProps {
  density: DensityMetrics;
  availableYears: number[];
  generatedAtDayKey: string;
  onSelectMedia: (media: Media) => void;
  onSelectGroup?: (title: string, mediaIds: string[]) => void;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getIntensityStyle(count: number, maxCount: number): { bg: string; border: string } {
  if (count <= 0) {
    return { bg: '#161925', border: '#222638' };
  }
  const ratio = count / Math.max(4, maxCount);
  if (count === 1 || ratio <= 0.22) {
    return { bg: 'rgba(226, 125, 18, 0.28)', border: 'rgba(226, 125, 18, 0.45)' };
  }
  if (ratio <= 0.48) {
    return { bg: 'rgba(226, 125, 18, 0.52)', border: 'rgba(226, 125, 18, 0.65)' };
  }
  if (ratio <= 0.75) {
    return { bg: 'rgba(226, 125, 18, 0.78)', border: 'rgba(245, 158, 11, 0.8)' };
  }
  return { bg: '#f59e0b', border: '#fcd34d' };
}

export const WatchDensityHeatmap: React.FC<WatchDensityHeatmapProps> = ({
  density,
  availableYears,
  generatedAtDayKey,
  onSelectMedia,
  onSelectGroup,
}) => {
  const [heatmapScope, setHeatmapScope] = useState<'rolling' | number>('rolling');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(
    density.streaks.peakDay?.dayKey || null
  );

  const { weeks, monthLabels, totalEventsInScope, activeDaysInScope } = useMemo(() => {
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
    let eventsSum = 0;
    let activeDays = 0;

    for (let i = 0; i < allDays.length; i += 7) {
      const slice = allDays.slice(i, i + 7);
      const weekIndex = builtWeeks.length;
      const days = slice.map(dayKey => {
        const inRange = dayKey >= rangeStartKey && dayKey <= rangeEndKey;
        if (inRange) {
          const cell = density.dailyMap[dayKey];
          if (cell && cell.count > 0) {
            eventsSum += cell.count;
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
      totalEventsInScope: eventsSum,
      activeDaysInScope: activeDays,
    };
  }, [density.dailyMap, generatedAtDayKey, heatmapScope]);

  const activeDayCell = selectedDayKey ? density.dailyMap[selectedDayKey] : undefined;
  const maxWeekday = Math.max(1, ...density.dayOfWeek.map(d => d.count));
  const maxMonth = Math.max(1, ...density.monthOfYear.map(m => m.count));
  const maxHour = Math.max(1, ...density.hourOfDay.map(h => h.count));
  const maxTimeToFinish = Math.max(1, ...density.timeToFinishBuckets.map(b => b.count));

  return (
    <div className="space-y-6">
      {/* Streak & Density KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <KpiStatCard
          label="Longest Streak"
          value={`${density.streaks.longestStreakDays}d`}
          sublabel={
            density.streaks.longestStreakStart
              ? `${density.streaks.longestStreakStart} → ${density.streaks.longestStreakEnd}`
              : 'No active streak yet'
          }
          icon={<Flame className="w-4 h-4" />}
          accentHex="#f59e0b"
        />
        <KpiStatCard
          label="Current Streak"
          value={`${density.streaks.currentStreakDays}d`}
          sublabel={`${density.streaks.totalActiveDays} active days total`}
          icon={<Zap className="w-4 h-4" />}
          accentHex="#E27D12"
        />
        <KpiStatCard
          label="Weekly Pace"
          value={density.streaks.avgEventsPerActiveWeek}
          sublabel={`logs / active week (${density.streaks.activeWeeksCount} wks)`}
          icon={<Calendar className="w-4 h-4" />}
          accentHex="#38bdf8"
        />
        <KpiStatCard
          label="Peak Activity Day"
          value={density.streaks.peakDay ? `${density.streaks.peakDay.count}` : '0'}
          sublabel={
            density.streaks.peakDay
              ? `logs on ${density.streaks.peakDay.dayKey}`
              : 'No peak recorded'
          }
          icon={<Hourglass className="w-4 h-4" />}
          accentHex="#a855f7"
          onClick={
            density.streaks.peakDay
              ? () => setSelectedDayKey(density.streaks.peakDay!.dayKey)
              : undefined
          }
        />
      </div>

      {/* Daily Activity Heatmap */}
      <AnalyticsCard
        title="Daily Watch & Play Density Heatmap"
        subtitle={`${totalEventsInScope} activity logs across ${activeDaysInScope} active days (${
          heatmapScope === 'rolling' ? 'Trailing 365 days' : heatmapScope
        })`}
        icon={<Flame className="w-4 h-4 text-[#E27D12]" />}
        headerAction={
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setHeatmapScope('rolling')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                heatmapScope === 'rolling'
                  ? 'bg-[#E27D12]/20 text-[#E27D12] border-[#E27D12]/40'
                  : 'bg-[#181b27] text-gray-400 border-[#282d40] hover:text-white'
              }`}
            >
              Last 12M
            </button>
            {availableYears.slice(0, 5).map(year => (
              <button
                key={year}
                type="button"
                data-tv-focusable="true"
                onClick={() => setHeatmapScope(year)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                  heatmapScope === year
                    ? 'bg-[#E27D12]/20 text-[#E27D12] border-[#E27D12]/40'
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
              {/* Month Header Track */}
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

              {/* 7-Row Weekday Matrix */}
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
                        const cell = density.dailyMap[dayKey];
                        const count = cell?.count || 0;
                        const { bg, border } = getIntensityStyle(count, density.maxDailyCount);
                        const isSelected = selectedDayKey === dayKey;
                        return (
                          <button
                            key={dayKey}
                            type="button"
                            data-tv-focusable="true"
                            onClick={() => setSelectedDayKey(dayKey)}
                            title={`${dayKey}: ${count} log${count === 1 ? '' : 's'}`}
                            aria-label={`${dayKey}: ${count} log${count === 1 ? '' : 's'}`}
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

          {/* Intensity Scale Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
            <span>Click any square to inspect titles watched or played that day.</span>
            <div className="flex items-center gap-1.5">
              <span>Less</span>
              {[0, 1, Math.max(2, Math.round(density.maxDailyCount * 0.35)), Math.max(3, Math.round(density.maxDailyCount * 0.65)), Math.max(4, density.maxDailyCount)].map((sample, idx) => {
                const { bg, border } = getIntensityStyle(sample, density.maxDailyCount);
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

          {/* Selected Day Drilldown Box */}
          {selectedDayKey && (
            <div className="bg-[#0d0f16] border border-[#232736] rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#E27D12]">
                    {selectedDayKey}
                  </h4>
                  <p className="text-xs text-gray-400">
                    {activeDayCell
                      ? `${activeDayCell.count} recorded session${activeDayCell.count === 1 ? '' : 's'} across ${activeDayCell.mediaIds.length} title${activeDayCell.mediaIds.length === 1 ? '' : 's'}`
                      : 'No sessions recorded on this date.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedDayKey(null)}
                  className="text-xs text-gray-400 hover:text-white px-2 py-1 rounded-md hover:bg-white/5 cursor-pointer"
                >
                  Clear
                </button>
              </div>

              {activeDayCell && activeDayCell.events.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {activeDayCell.events.map(ev => (
                    <button
                      key={ev.historyId}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => onSelectMedia(ev.media)}
                      className="flex items-center gap-3 p-2.5 rounded-xl bg-[#151824] hover:bg-[#1c2030] border border-[#252a3c] hover:border-[#E27D12]/50 text-left transition-all cursor-pointer group"
                    >
                      <div className="w-10 h-14 rounded-lg bg-[#1e2230] overflow-hidden shrink-0 border border-white/10 flex items-center justify-center">
                        {ev.media.poster ? (
                          <img src={ev.media.poster} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <MediaTypeIcon type={ev.media.type} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-xs font-bold text-white group-hover:text-[#E27D12] truncate">
                          {ev.media.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="px-1.5 py-0.5 rounded bg-white/5 text-gray-300 font-semibold">
                            {ev.status}
                          </span>
                          {ev.context && (
                            <span className="text-purple-300 truncate max-w-[110px]">{ev.context}</span>
                          )}
                          {ev.score !== undefined && (
                            <span className="inline-flex items-center gap-0.5 text-amber-400 font-bold">
                              <Star className="w-2.5 h-2.5 fill-amber-400" />
                              {ev.score}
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

      {/* Cadence Grid: Day of Week + Month Seasonality + Time to Finish + Hour of Day */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <AnalyticsCard
          title="Day-of-Week Rhythm"
          subtitle="Which weekdays concentrate your watching and gaming activity"
        >
          <div className="grid grid-cols-7 gap-2 items-end h-36 pt-3">
            {density.dayOfWeek.map(d => {
              const hPct = d.count > 0 ? Math.max(8, Math.round((d.count / maxWeekday) * 100)) : 0;
              return (
                <div key={d.label} className="h-full flex flex-col items-center justify-end gap-1.5">
                  <span className="text-[11px] font-mono text-gray-300 font-bold">{d.count}</span>
                  <div className="w-full max-w-[36px] flex-1 flex items-end">
                    <div
                      className="w-full rounded-t-lg bg-gradient-to-t from-[#E27D12]/70 to-amber-400"
                      style={{ height: `${hPct}%` }}
                      title={`${d.label}: ${d.count} logs across ${d.activeDays} active days`}
                    />
                  </div>
                  <span className="text-[11px] font-mono text-gray-400">{d.label}</span>
                </div>
              );
            })}
          </div>
        </AnalyticsCard>

        <AnalyticsCard
          title="Seasonal Month-of-Year Cadence"
          subtitle="Cumulative watch & play volume across calendar months"
        >
          <div className="grid grid-cols-12 gap-1.5 items-end h-36 pt-3">
            {density.monthOfYear.map(m => {
              const hPct = m.count > 0 ? Math.max(8, Math.round((m.count / maxMonth) * 100)) : 0;
              return (
                <div key={m.label} className="h-full flex flex-col items-center justify-end gap-1.5">
                  <span className="text-[10px] font-mono text-gray-300 font-semibold">
                    {m.count > 0 ? m.count : ''}
                  </span>
                  <div className="w-full flex-1 flex items-end">
                    <div
                      className="w-full rounded-t-md bg-gradient-to-t from-sky-600/80 to-sky-400"
                      style={{ height: `${hPct}%` }}
                      title={`${m.label}: ${m.count} logs`}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-gray-400">{m.label.slice(0, 1)}</span>
                </div>
              );
            })}
          </div>
        </AnalyticsCard>

        <AnalyticsCard
          title="Time-to-Finish Distribution"
          subtitle={
            density.medianDaysToFinish !== null
              ? `Median ${density.medianDaysToFinish} days from start to completion`
              : 'Requires sessions with both start and completion dates'
          }
          icon={<Hourglass className="w-4 h-4 text-emerald-400" />}
        >
          {density.timeToFinishBuckets.every(b => b.count === 0) ? (
            <p className="text-xs text-gray-400 py-8 text-center">
              Log both Started and Completed dates (or import Notion date ranges) to track completion pace.
            </p>
          ) : (
            <div className="space-y-3">
              {density.timeToFinishBuckets.map(bucket => {
                const pct = bucket.count > 0 ? Math.max(5, Math.round((bucket.count / maxTimeToFinish) * 100)) : 0;
                return (
                  <button
                    key={bucket.label}
                    type="button"
                    data-tv-focusable="true"
                    disabled={bucket.count === 0}
                    onClick={() => onSelectGroup?.(`Completed in ${bucket.label}`, bucket.mediaIds)}
                    className="w-full text-left space-y-1 group disabled:cursor-default cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-200 group-hover:text-emerald-300 font-medium">{bucket.label}</span>
                      <span className="font-mono font-bold text-white">{bucket.count}</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-[#1b1f2e] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-400/90 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
              {Object.keys(density.medianDaysByType).length > 0 && (
                <div className="pt-2 border-t border-[#1c1f2e] flex flex-wrap gap-3 text-[11px] text-gray-400">
                  {Object.entries(density.medianDaysByType).map(([type, days]) => (
                    <span key={type}>
                      {type} median: <strong className="text-gray-200">{days}d</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </AnalyticsCard>

        <AnalyticsCard
          title="Hour-of-Day Watch Profile"
          subtitle={
            density.timestampedEventCount > 0
              ? `Based on ${density.timestampedEventCount} timestamped sessions (${density.dateOnlyEventCount} date-only logs excluded)`
              : `All ${density.dateOnlyEventCount} recorded sessions are date-only (no clock time)`
          }
          icon={<Clock className="w-4 h-4 text-purple-400" />}
        >
          {density.timestampedEventCount === 0 ? (
            <p className="text-xs text-gray-400 py-8 text-center">
              Timestamped sessions from the in-app player or manual logging will populate hourly peaks here.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-24 gap-1 items-end h-32 pt-3" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
                {density.hourOfDay.map(h => {
                  const pct = h.count > 0 ? Math.max(8, Math.round((h.count / maxHour) * 100)) : 0;
                  return (
                    <div key={h.hour} className="h-full flex flex-col items-center justify-end gap-1" title={`${h.label}: ${h.count} logs`}>
                      <div className="w-full flex-1 flex items-end">
                        <div
                          className="w-full rounded-t bg-gradient-to-t from-purple-600/80 to-purple-400"
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-gray-500">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>
          )}
        </AnalyticsCard>
      </div>
    </div>
  );
};

export { dayKeyFromLocalDate };
