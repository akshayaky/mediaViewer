import React, { useMemo, useState } from 'react';
import { Film, Gamepad2, Star, Tv } from 'lucide-react';
import { Media, MediaType } from '../../types/media';
import {
  CategoryBreakdownRow,
  formatMinutesCompact,
  RatingBucket,
  TypeBreakdownRow,
  VelocityBucket,
} from '../../services/AnalyticsService';

export const MEDIA_TYPE_COLORS: Record<MediaType, { hex: string; text: string; bg: string; border: string }> = {
  Film: {
    hex: '#E27D12',
    text: 'text-[#E27D12]',
    bg: 'bg-[#E27D12]/15',
    border: 'border-[#E27D12]/40',
  },
  'TV Series': {
    hex: '#38bdf8',
    text: 'text-sky-400',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/40',
  },
  VideoGame: {
    hex: '#a855f7',
    text: 'text-purple-400',
    bg: 'bg-purple-500/15',
    border: 'border-purple-500/40',
  },
};

export function MediaTypeIcon({ type, className = 'w-4 h-4' }: { type: MediaType; className?: string }) {
  if (type === 'Film') return <Film className={`${className} text-[#E27D12]`} />;
  if (type === 'TV Series') return <Tv className={`${className} text-sky-400`} />;
  return <Gamepad2 className={`${className} text-purple-400`} />;
}

interface AnalyticsCardProps {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export const AnalyticsCard: React.FC<AnalyticsCardProps> = ({
  title,
  subtitle,
  icon,
  headerAction,
  children,
  className = '',
}) => (
  <section
    className={`bg-[#12141d] rounded-2xl border border-[#212433] shadow-lg shadow-black/20 overflow-hidden ${className}`}
  >
    <div className="px-5 py-4 border-b border-[#1c1f2e] bg-[#141722]/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="space-y-0.5 min-w-0">
        <h2 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
          {icon}
          <span className="truncate">{title}</span>
        </h2>
        {subtitle && <p className="text-xs text-gray-400 leading-relaxed">{subtitle}</p>}
      </div>
      {headerAction && <div className="shrink-0 flex flex-wrap items-center gap-2">{headerAction}</div>}
    </div>
    <div className="p-5">{children}</div>
  </section>
);

interface KpiStatCardProps {
  label: string;
  value: string | number;
  sublabel?: string;
  icon: React.ReactNode;
  accentHex?: string;
  sparkline?: number[];
  onClick?: () => void;
}

export const KpiStatCard: React.FC<KpiStatCardProps> = ({
  label,
  value,
  sublabel,
  icon,
  accentHex = '#E27D12',
  sparkline,
  onClick,
}) => {
  const sparkPath = useMemo(() => {
    if (!sparkline || sparkline.length < 2) return null;
    const max = Math.max(1, ...sparkline);
    const width = 90;
    const height = 26;
    const points = sparkline.map((v, idx) => {
      const x = (idx / (sparkline.length - 1)) * width;
      const y = height - (v / max) * (height - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return points.join(' ');
  }, [sparkline]);

  const Tag = onClick ? 'button' : 'div';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      data-tv-focusable={onClick ? 'true' : undefined}
      onClick={onClick}
      className={`text-left bg-[#12141d] border border-[#212433] rounded-2xl p-4 flex flex-col justify-between gap-2.5 shadow-md shadow-black/20 transition-all ${
        onClick
          ? 'hover:border-[#E27D12]/50 hover:bg-[#171a26] cursor-pointer active:scale-[0.99]'
          : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 truncate">
          {label}
        </span>
        <span
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border border-white/10"
          style={{ backgroundColor: `${accentHex}1f`, color: accentHex }}
        >
          {icon}
        </span>
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="text-2xl font-extrabold text-white tracking-tight leading-none">{value}</div>
          {sublabel && <p className="text-[11px] text-gray-400 mt-1.5 truncate">{sublabel}</p>}
        </div>
        {sparkPath && (
          <svg
            width="90"
            height="26"
            viewBox="0 0 90 26"
            className="shrink-0 opacity-85"
            aria-hidden="true"
          >
            <polyline
              fill="none"
              stroke={accentHex}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={sparkPath}
            />
          </svg>
        )}
      </div>
    </Tag>
  );
};

interface StackedVelocityChartProps {
  trends: VelocityBucket[];
  onInspectBucket?: (title: string, mediaIds: string[]) => void;
}

export const StackedVelocityChart: React.FC<StackedVelocityChartProps> = ({
  trends,
  onInspectBucket,
}) => {
  const [granularity, setGranularity] = useState<'monthly' | 'yearly'>(
    trends.length > 36 ? 'yearly' : 'monthly'
  );
  const [showCumulative, setShowCumulative] = useState(true);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const buckets = useMemo(() => {
    if (granularity === 'monthly') return trends;
    const byYear = new Map<string, VelocityBucket>();
    for (const t of trends) {
      const year = t.bucketKey.slice(0, 4);
      const existing = byYear.get(year);
      if (!existing) {
        byYear.set(year, {
          ...t,
          bucketKey: year,
          label: year,
          mediaIds: [...t.mediaIds],
        });
      } else {
        existing.addedCount += t.addedCount;
        existing.finishedCount += t.finishedCount;
        existing.episodeCount += t.episodeCount;
        existing.abandonedCount += t.abandonedCount;
        existing.startedCount += t.startedCount;
        existing.cumulativeLibrarySize = Math.max(
          existing.cumulativeLibrarySize,
          t.cumulativeLibrarySize
        );
        existing.mediaIds = Array.from(new Set([...existing.mediaIds, ...t.mediaIds]));
      }
    }
    return Array.from(byYear.values());
  }, [granularity, trends]);

  if (buckets.length === 0) {
    return (
      <AnalyticsCard
        title="Added vs. Completed vs. Abandoned Velocity"
        subtitle="Timeline of titles added, finished, and abandoned across your library"
      >
        <p className="text-sm text-gray-400 py-8 text-center">
          No dated additions or history sessions match the active filters.
        </p>
      </AnalyticsCard>
    );
  }

  const maxStack = Math.max(
    1,
    ...buckets.map(b => b.addedCount + b.finishedCount + b.abandonedCount)
  );
  const maxCumulative = Math.max(1, ...buckets.map(b => b.cumulativeLibrarySize));

  const chartWidth = Math.max(640, buckets.length * 36);
  const chartHeight = 230;
  const padTop = 18;
  const padBottom = 34;
  const padLeft = 36;
  const padRight = showCumulative ? 44 : 16;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const stepX = plotW / buckets.length;
  const barW = Math.min(26, Math.max(8, stepX * 0.62));

  const cumulativePoints = buckets
    .map((b, i) => {
      const x = padLeft + i * stepX + stepX / 2;
      const y = padTop + plotH - (b.cumulativeLibrarySize / maxCumulative) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const activeBucket = hoveredIdx !== null ? buckets[hoveredIdx] : buckets[buckets.length - 1];

  return (
    <AnalyticsCard
      title="Added vs. Completed vs. Abandoned Velocity"
      subtitle="Compare catalog intake against completions and drops over time"
      headerAction={
        <>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setShowCumulative(prev => !prev)}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              showCumulative
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                : 'bg-[#181b27] text-gray-400 border-[#282d40] hover:text-white'
            }`}
          >
            Cumulative Line
          </button>
          <div className="inline-flex rounded-lg bg-[#0c0e15] p-0.5 border border-[#232738]">
            {(['monthly', 'yearly'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                data-tv-focusable="true"
                onClick={() => {
                  setGranularity(mode);
                  setHoveredIdx(null);
                }}
                className={`px-2.5 py-1 text-xs rounded-md capitalize transition-colors cursor-pointer ${
                  granularity === mode
                    ? 'bg-[#E27D12]/20 text-[#E27D12] font-semibold'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </>
      }
    >
      {/* Legend + Active Readout */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3 text-xs">
        <div className="flex flex-wrap items-center gap-4 text-gray-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#38bdf8]" /> Added
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400" /> Finished
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> Abandoned
          </span>
          {showCumulative && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#E27D12] rounded-full" /> Cumulative Library
            </span>
          )}
        </div>

        {activeBucket && (
          <div className="flex flex-wrap items-center gap-3 bg-[#181b28] border border-[#262b3d] rounded-lg px-3 py-1 text-[11px]">
            <span className="font-bold text-white">{activeBucket.label}</span>
            <span className="text-sky-300">+{activeBucket.addedCount} added</span>
            <span className="text-emerald-400">{activeBucket.finishedCount} finished</span>
            {activeBucket.episodeCount > 0 && (
              <span className="text-sky-200">{activeBucket.episodeCount} eps</span>
            )}
            <span className="text-rose-400">{activeBucket.abandonedCount} abandoned</span>
            {showCumulative && (
              <span className="text-[#E27D12] font-semibold">
                {activeBucket.cumulativeLibrarySize} total
              </span>
            )}
          </div>
        )}
      </div>

      {/* Scrollable SVG Plot */}
      <div className="overflow-x-auto pb-1">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="w-full min-w-[600px] h-56 select-none"
          role="img"
          aria-label="Added vs Finished vs Abandoned timeline chart"
        >
          {/* Horizontal grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
            const y = padTop + plotH - ratio * plotH;
            const val = Math.round(ratio * maxStack);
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
                  {val}
                </text>
              </g>
            );
          })}

          {/* Stacked Bars */}
          {buckets.map((b, i) => {
            const cx = padLeft + i * stepX + stepX / 2;
            const x = cx - barW / 2;
            const addedH = (b.addedCount / maxStack) * plotH;
            const finH = (b.finishedCount / maxStack) * plotH;
            const abanH = (b.abandonedCount / maxStack) * plotH;
            const yAdded = padTop + plotH - addedH;
            const yFin = yAdded - finH;
            const yAban = yFin - abanH;
            const isHovered = hoveredIdx === i;
            const showLabel = buckets.length <= 14 || i % Math.ceil(buckets.length / 12) === 0 || i === buckets.length - 1;

            return (
              <g
                key={b.bucketKey}
                className="cursor-pointer"
                tabIndex={0}
                role="button"
                aria-label={`${b.label}: ${b.addedCount} added, ${b.finishedCount} finished, ${b.abandonedCount} abandoned`}
                onMouseEnter={() => setHoveredIdx(i)}
                onFocus={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => onInspectBucket?.(`Activity in ${b.label}`, b.mediaIds)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onInspectBucket?.(`Activity in ${b.label}`, b.mediaIds);
                  }
                }}
              >
                <rect
                  x={padLeft + i * stepX}
                  y={padTop}
                  width={stepX}
                  height={plotH}
                  fill={isHovered ? 'rgba(255,255,255,0.04)' : 'transparent'}
                />
                {addedH > 0 && (
                  <rect x={x} y={yAdded} width={barW} height={addedH} rx={2} fill="#38bdf8" opacity={0.88} />
                )}
                {finH > 0 && (
                  <rect x={x} y={yFin} width={barW} height={finH} rx={2} fill="#34d399" opacity={0.92} />
                )}
                {abanH > 0 && (
                  <rect x={x} y={yAban} width={barW} height={abanH} rx={2} fill="#f43f5e" opacity={0.92} />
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

          {/* Cumulative Line Overlay */}
          {showCumulative && buckets.length > 1 && (
            <g className="pointer-events-none">
              <polyline
                fill="none"
                stroke="#E27D12"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={cumulativePoints}
              />
              {buckets.map((b, i) => {
                const cx = padLeft + i * stepX + stepX / 2;
                const cy = padTop + plotH - (b.cumulativeLibrarySize / maxCumulative) * plotH;
                if (hoveredIdx !== i && buckets.length > 18) return null;
                return (
                  <circle
                    key={`pt_${b.bucketKey}`}
                    cx={cx}
                    cy={cy}
                    r={hoveredIdx === i ? 4.5 : 2.5}
                    fill="#E27D12"
                    stroke="#12141d"
                    strokeWidth="1.5"
                  />
                );
              })}
              <text
                x={chartWidth - padRight + 6}
                y={padTop + 6}
                className="fill-[#E27D12] text-[10px] font-mono"
              >
                {maxCumulative}
              </text>
            </g>
          )}
        </svg>
      </div>
    </AnalyticsCard>
  );
};

interface HorizontalBarListProps {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  rows: CategoryBreakdownRow[];
  emptyMessage?: string;
  barColor?: string;
  showStackedOutcome?: boolean;
  onSelectRow?: (title: string, mediaIds: string[]) => void;
}

export const HorizontalBarList: React.FC<HorizontalBarListProps> = ({
  title,
  subtitle,
  icon,
  rows,
  emptyMessage = 'No data available for this breakdown.',
  barColor = '#E27D12',
  showStackedOutcome = true,
  onSelectRow,
}) => {
  const maxTotal = Math.max(1, ...rows.map(r => r.total));

  return (
    <AnalyticsCard title={title} subtitle={subtitle} icon={icon}>
      {rows.length === 0 ? (
        <p className="text-xs text-gray-400 py-6 text-center">{emptyMessage}</p>
      ) : (
        <div className="space-y-3">
          {rows.map(row => {
            const pctTotal = Math.max(4, Math.round((row.total / maxTotal) * 100));
            const watchedPct = row.total > 0 ? (row.watched / row.total) * 100 : 0;
            const abandonedPct = row.total > 0 ? (row.abandoned / row.total) * 100 : 0;
            const currentlyPct = row.total > 0 ? (row.currently / row.total) * 100 : 0;

            return (
              <button
                key={row.name}
                type="button"
                data-tv-focusable="true"
                onClick={() => onSelectRow?.(`${title}: ${row.name}`, row.mediaIds)}
                className="w-full text-left group space-y-1.5 rounded-xl p-2 -mx-2 hover:bg-white/[0.03] transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-gray-100 group-hover:text-[#E27D12] transition-colors truncate">
                    {row.name}
                  </span>
                  <div className="flex items-center gap-2.5 shrink-0 text-[11px] text-gray-400">
                    {row.avgScore !== null && (
                      <span className="inline-flex items-center gap-0.5 text-amber-400 font-semibold">
                        <Star className="w-3 h-3 fill-amber-400" />
                        {row.avgScore}
                      </span>
                    )}
                    {row.abandoned > 0 && (
                      <span className="text-rose-400/90 font-mono">
                        {row.abandoned} drop{row.abandoned === 1 ? '' : 's'}
                      </span>
                    )}
                    <span className="font-mono font-bold text-white">{row.total}</span>
                  </div>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[#1b1f2e] overflow-hidden">
                  {showStackedOutcome ? (
                    <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${pctTotal}%` }}>
                      {watchedPct > 0 && (
                        <div className="h-full bg-emerald-400" style={{ width: `${watchedPct}%` }} title={`Watched: ${row.watched}`} />
                      )}
                      {currentlyPct > 0 && (
                        <div className="h-full bg-sky-400" style={{ width: `${currentlyPct}%` }} title={`Currently: ${row.currently}`} />
                      )}
                      {abandonedPct > 0 && (
                        <div className="h-full bg-rose-500" style={{ width: `${abandonedPct}%` }} title={`Abandoned: ${row.abandoned}`} />
                      )}
                      <div className="h-full flex-1 bg-slate-500/50" />
                    </div>
                  ) : (
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${pctTotal}%`, backgroundColor: barColor }}
                    />
                  )}
                </div>
              </button>
            );
          })}
          {showStackedOutcome && (
            <div className="pt-2 border-t border-[#1c1f2e] flex flex-wrap gap-3 text-[10px] text-gray-400">
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-400" />Watched</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-400" />Currently</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" />Abandoned</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-slate-500/60" />Planned / Paused</span>
            </div>
          )}
        </div>
      )}
    </AnalyticsCard>
  );
};

interface RatingHistogramChartProps {
  buckets: RatingBucket[];
  avgScore: number | null;
  onSelectBucket?: (title: string, mediaIds: string[]) => void;
}

export const RatingHistogramChart: React.FC<RatingHistogramChartProps> = ({
  buckets,
  avgScore,
  onSelectBucket,
}) => {
  const maxCount = Math.max(1, ...buckets.map(b => b.count));
  const totalRated = buckets.reduce((acc, b) => acc + b.count, 0);

  return (
    <AnalyticsCard
      title="Score Distribution"
      subtitle={
        totalRated > 0
          ? `${totalRated} scored sessions · Mean ${avgScore ?? '—'} / 5`
          : 'No rated sessions yet'
      }
      icon={<Star className="w-4 h-4 text-amber-400 fill-amber-400" />}
    >
      {totalRated === 0 ? (
        <p className="text-xs text-gray-400 py-8 text-center">
          Log ratings (1–5) on your media sessions to inspect score distribution.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-2 items-end h-40 pt-4" style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}>
            {buckets.map(b => {
              const totalPct = b.count > 0 ? Math.max(8, Math.round((b.count / maxCount) * 100)) : 0;
              const filmPct = b.count > 0 ? (b.byType.Film / b.count) * 100 : 0;
              const tvPct = b.count > 0 ? (b.byType['TV Series'] / b.count) * 100 : 0;
              const gamePct = b.count > 0 ? (b.byType.VideoGame / b.count) * 100 : 0;

              return (
                <button
                  key={b.ratingLabel}
                  type="button"
                  data-tv-focusable="true"
                  disabled={b.count === 0}
                  onClick={() => onSelectBucket?.(`Rated ${b.ratingLabel}`, b.mediaIds)}
                  className="h-full flex flex-col items-center justify-end gap-1.5 group disabled:cursor-default cursor-pointer"
                >
                  <span className="text-[11px] font-mono font-bold text-gray-300 group-hover:text-white">
                    {b.count > 0 ? b.count : ''}
                  </span>
                  <div className="w-full max-w-[38px] flex-1 flex items-end">
                    <div
                      className="w-full rounded-t-lg overflow-hidden flex flex-col-reverse bg-[#1b1f2e] transition-transform group-hover:scale-[1.03]"
                      style={{ height: `${totalPct}%` }}
                    >
                      {filmPct > 0 && <div style={{ height: `${filmPct}%`, backgroundColor: MEDIA_TYPE_COLORS.Film.hex }} />}
                      {tvPct > 0 && <div style={{ height: `${tvPct}%`, backgroundColor: MEDIA_TYPE_COLORS['TV Series'].hex }} />}
                      {gamePct > 0 && <div style={{ height: `${gamePct}%`, backgroundColor: MEDIA_TYPE_COLORS.VideoGame.hex }} />}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-gray-400">{b.ratingLabel}</span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-4 text-[11px] text-gray-400 border-t border-[#1c1f2e] pt-3">
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-[#E27D12]" />Films</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-sky-400" />TV Series</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-purple-500" />Video Games</span>
          </div>
        </div>
      )}
    </AnalyticsCard>
  );
};

interface TypeBreakdownCardsProps {
  rows: TypeBreakdownRow[];
  onSelectTypeGroup?: (title: string, mediaIds: string[]) => void;
}

export const TypeBreakdownCards: React.FC<TypeBreakdownCardsProps> = ({ rows, onSelectTypeGroup }) => (
  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
    {rows.map(row => {
      const style = MEDIA_TYPE_COLORS[row.type];
      return (
        <div
          key={row.type}
          className="bg-[#12141d] border border-[#212433] rounded-2xl p-5 space-y-4 shadow-lg shadow-black/20"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className={`w-9 h-9 rounded-xl flex items-center justify-center border ${style.bg} ${style.border}`}>
                <MediaTypeIcon type={row.type} className="w-5 h-5" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-white">{row.type}</h3>
                <p className="text-[11px] text-gray-400">
                  {row.total} in catalog · +{row.added} added
                </p>
              </div>
            </div>
            {row.avgScore !== null && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-bold">
                <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                {row.avgScore}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 text-center bg-[#0d0f16] border border-[#1c1f2e] rounded-xl p-2.5">
            <div>
              <div className="text-base font-extrabold text-emerald-400">{row.watched}</div>
              <div className="text-[10px] text-gray-400 uppercase tracking-wider">Watched</div>
            </div>
            <div>
              <div className="text-base font-extrabold text-sky-400">{row.currently}</div>
              <div className="text-[10px] text-gray-400 uppercase tracking-wider">Active</div>
            </div>
            <div>
              <div className="text-base font-extrabold text-rose-400">{row.abandoned}</div>
              <div className="text-[10px] text-gray-400 uppercase tracking-wider">Dropped</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
            <span>
              Completion:{' '}
              <strong className="text-white">
                {row.completionRatePct !== null ? `${row.completionRatePct}%` : '—'}
              </strong>
            </span>
            <span>
              {row.type === 'VideoGame'
                ? row.estimatedMinutes > 0
                  ? `${formatMinutesCompact(row.estimatedMinutes)} played · ${row.rewatches} replays`
                  : `${row.rewatches} replays`
                : row.type === 'TV Series'
                  ? `${row.episodeCount} ep logs · ${formatMinutesCompact(row.estimatedMinutes)}`
                  : `${formatMinutesCompact(row.estimatedMinutes)} watched`}
            </span>
          </div>

          {row.total > 0 && onSelectTypeGroup && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => onSelectTypeGroup(`${row.type} Catalog`, row.mediaIds)}
              className="w-full py-1.5 rounded-lg bg-[#191d2b] hover:bg-[#22273a] border border-[#292f45] text-xs font-semibold text-gray-200 transition-colors cursor-pointer"
            >
              Inspect {row.total} {row.type === 'TV Series' ? 'Shows' : `${row.type}s`}
            </button>
          )}
        </div>
      );
    })}
  </div>
);

export type { Media };
