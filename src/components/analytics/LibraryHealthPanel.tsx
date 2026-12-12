import React from 'react';
import {
  AlertTriangle,
  Database,
  FileVideo,
  HardDrive,
  PlayCircle,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Media } from '../../types/media';
import {
  CategoryBreakdownRow,
  formatBytesCompact,
  LibraryHealthMetrics,
} from '../../services/AnalyticsService';
import { AnalyticsCard, HorizontalBarList, KpiStatCard, MediaTypeIcon } from './AnalyticsCharts';

interface LibraryHealthPanelProps {
  health: LibraryHealthMetrics;
  sourceBreakdown: CategoryBreakdownRow[];
  onSelectMedia: (media: Media) => void;
  onSelectGroup?: (title: string, mediaIds: string[]) => void;
}

function formatDurationSeconds(sec: number): string {
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export const LibraryHealthPanel: React.FC<LibraryHealthPanelProps> = ({
  health,
  sourceBreakdown,
  onSelectMedia,
  onSelectGroup,
}) => {
  const maxTypeBytes = Math.max(1, ...health.byFileType.map(r => r.bytes));

  return (
    <div className="space-y-6">
      {/* Storage & Health KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <KpiStatCard
          label="Local Footprint"
          value={formatBytesCompact(health.totalBytes)}
          sublabel={`${health.totalLocalFiles} indexed local files`}
          icon={<HardDrive className="w-4 h-4" />}
          accentHex="#38bdf8"
        />
        <KpiStatCard
          label="Local Coverage"
          value={`${health.localBackedPct}%`}
          sublabel={`${health.localBackedMediaCount} titles backed locally`}
          icon={<FileVideo className="w-4 h-4" />}
          accentHex="#10b981"
        />
        <KpiStatCard
          label="Unmatched Files"
          value={health.unmatchedFiles}
          sublabel={`${health.matchedFiles} matched to catalog`}
          icon={<AlertTriangle className="w-4 h-4" />}
          accentHex={health.unmatchedFiles > 0 ? '#f59e0b' : '#10b981'}
        />
        <KpiStatCard
          label="Active Checkpoints"
          value={health.inProgressCheckpoints.length}
          sublabel={`${health.staleCurrentlyItems.length} stale (>60d) active`}
          icon={<PlayCircle className="w-4 h-4" />}
          accentHex="#E27D12"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Storage by Media Category & Availability */}
        <AnalyticsCard
          title="Local Storage Breakdown"
          subtitle="Disk footprint by media file category, format, and availability"
          icon={<HardDrive className="w-4 h-4 text-sky-400" />}
        >
          {health.totalLocalFiles === 0 ? (
            <p className="text-xs text-gray-400 py-8 text-center">
              No local media files indexed yet. Scan your folders in Settings to inspect storage metrics.
            </p>
          ) : (
            <div className="space-y-5">
              <div className="space-y-2.5">
                {health.byFileType.map(row => {
                  const pct = Math.max(5, Math.round((row.bytes / maxTypeBytes) * 100));
                  return (
                    <div key={row.key} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-gray-200">
                          {row.label}{' '}
                          <span className="text-gray-500 font-normal">({row.fileCount} files)</span>
                        </span>
                        <span className="font-mono font-bold text-white">
                          {formatBytesCompact(row.bytes)}
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-[#1b1f2e] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-sky-400"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-3 border-t border-[#1c1f2e]">
                {health.byAvailability.map(av => {
                  const badgeColor =
                    av.status === 'available'
                      ? 'text-emerald-400'
                      : av.status === 'missing'
                        ? 'text-rose-400'
                        : 'text-amber-400';
                  return (
                    <div
                      key={av.status}
                      className="rounded-xl bg-[#0d0f16] border border-[#1f2433] p-2.5 text-center"
                    >
                      <div className={`text-sm font-extrabold ${badgeColor}`}>{av.fileCount}</div>
                      <div className="text-[10px] text-gray-400 uppercase tracking-wider">{av.label}</div>
                      <div className="text-[10px] font-mono text-gray-500 mt-0.5">
                        {formatBytesCompact(av.bytes)}
                      </div>
                    </div>
                  );
                })}
              </div>

              {health.topExtensions.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {health.topExtensions.map(ext => (
                    <span
                      key={ext.key}
                      className="px-2.5 py-1 rounded-lg bg-[#161a27] border border-[#252a3d] text-[11px] font-mono text-gray-300"
                    >
                      {ext.label} · {ext.fileCount} ({formatBytesCompact(ext.bytes)})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </AnalyticsCard>

        {/* Metadata Completeness */}
        <AnalyticsCard
          title="Metadata Completeness"
          subtitle="Click any incomplete category to inspect titles missing that field"
          icon={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
        >
          {health.metadataCompleteness.every(item => item.totalCount === 0) ? (
            <p className="text-xs text-gray-400 py-8 text-center">No catalog items available.</p>
          ) : (
            <div className="space-y-3">
              {health.metadataCompleteness.map(item => {
                const missingCount = item.missingMediaIds.length;
                return (
                  <button
                    key={item.label}
                    type="button"
                    data-tv-focusable="true"
                    disabled={missingCount === 0}
                    onClick={() =>
                      onSelectGroup?.(`Missing ${item.label}`, item.missingMediaIds)
                    }
                    className="w-full text-left space-y-1 group disabled:cursor-default cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-200 font-medium group-hover:text-[#E27D12] transition-colors">
                        {item.label}
                      </span>
                      <span className="font-mono text-[11px] text-gray-300">
                        {item.presentCount}/{item.totalCount}{' '}
                        <strong className={item.pct === 100 ? 'text-emerald-400' : 'text-amber-300'}>
                          ({item.pct}%)
                        </strong>
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#1b1f2e] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          item.pct >= 90 ? 'bg-emerald-400' : item.pct >= 60 ? 'bg-amber-400' : 'bg-rose-400'
                        }`}
                        style={{ width: `${item.pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </AnalyticsCard>

        {/* In-Progress Playback Checkpoints */}
        <AnalyticsCard
          title="Active Playback Checkpoints"
          subtitle="In-progress movies and episodes saved by the video player"
          icon={<PlayCircle className="w-4 h-4 text-[#E27D12]" />}
        >
          {health.inProgressCheckpoints.length === 0 ? (
            <p className="text-xs text-gray-400 py-6 text-center">
              No unfinished playback checkpoints currently saved.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
              {health.inProgressCheckpoints.slice(0, 12).map(cp => (
                <button
                  key={cp.progress.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onSelectMedia(cp.media)}
                  className="w-full text-left p-2.5 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-[#E27D12]/50 space-y-1.5 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <MediaTypeIcon type={cp.media.type} className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-semibold text-white truncate">{cp.media.title}</span>
                      {(cp.progress.season || 0) > 0 && (
                        <span className="text-[10px] font-mono text-sky-300 shrink-0">
                          S{String(cp.progress.season).padStart(2, '0')}E
                          {String(cp.progress.episode).padStart(2, '0')}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-gray-300 shrink-0">
                      {cp.pctComplete}% · {formatDurationSeconds(cp.remainingSeconds)} left
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#1b1f2e] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#E27D12]"
                      style={{ width: `${cp.pctComplete}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </AnalyticsCard>

        {/* Stale Currently Radar */}
        <AnalyticsCard
          title="Stale 'Currently' Radar"
          subtitle="Active titles untouched for 60+ days — candidates to resume, pause, or drop"
          icon={<AlertTriangle className="w-4 h-4 text-amber-400" />}
        >
          {health.staleCurrentlyItems.length === 0 ? (
            <p className="text-xs text-gray-400 py-6 text-center">
              All active titles have recent activity within the last 60 days.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {health.staleCurrentlyItems.slice(0, 12).map(item => (
                <button
                  key={item.media.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onSelectMedia(item.media)}
                  className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-amber-400/50 text-left cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MediaTypeIcon type={item.media.type} className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{item.media.title}</p>
                      <p className="text-[10px] font-mono text-gray-400">
                        Last activity: {item.lastActivityDayKey}
                      </p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-mono font-bold shrink-0">
                    {item.daysStale}d idle
                  </span>
                </button>
              ))}
            </div>
          )}
        </AnalyticsCard>

        {/* History Source Provenance */}
        <HorizontalBarList
          title="Session Source Provenance"
          subtitle="Where your watch and play logs originated (Notion, Manual, Player, Import)"
          icon={<Database className="w-4 h-4 text-purple-400" />}
          rows={sourceBreakdown}
          onSelectRow={onSelectGroup}
        />

        {/* Top Engaged Titles */}
        <AnalyticsCard
          title="Most Opened & Searched Titles"
          subtitle="Recorded locally from detail opens and search interactions"
          icon={<Search className="w-4 h-4 text-sky-400" />}
        >
          {health.topEngagedMedia.length === 0 ? (
            <p className="text-xs text-gray-400 py-6 text-center">
              Open media details or use Omni-Search (Ctrl+K) to populate local engagement stats.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {health.topEngagedMedia.map(entry => (
                <button
                  key={entry.media.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onSelectMedia(entry.media)}
                  className="w-full flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0e1018] hover:bg-[#171b28] border border-[#202435] hover:border-sky-400/50 text-left cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MediaTypeIcon type={entry.media.type} className="w-4 h-4 shrink-0" />
                    <span className="text-xs font-semibold text-white truncate">
                      {entry.media.title}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono shrink-0">
                    <span className="text-sky-300">{entry.openCount} opens</span>
                    <span className="text-gray-500">·</span>
                    <span className="text-purple-300">{entry.searchHitCount} hits</span>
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
