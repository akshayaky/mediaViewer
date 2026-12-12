import {
  GameSession,
  LocalFile,
  LocalFileStatus,
  Media,
  MediaHistory,
  MediaStatus,
  MediaType,
  PlaybackProgress,
} from '../types/media';
import type { AnalyticsDataset } from './DatabaseService';
import { parseEpisodeFromHistoryContext } from '../helper/episodeProgress';

export type AnalyticsTimeframe =
  | 'all'
  | 'last_30d'
  | 'last_90d'
  | 'last_12m'
  | 'this_year'
  | 'custom'
  | `year:${number}`;

export interface AnalyticsFilterState {
  timeframe: AnalyticsTimeframe;
  customDateStart?: string;
  customDateEnd?: string;
  gameId?: string;
  mediaType: 'All' | MediaType;
  status: 'All' | MediaStatus;
  includeRewatches: boolean;
  rollUpTvEpisodes: boolean;
  includePausedInOverlap: boolean;
}

export const DEFAULT_ANALYTICS_FILTERS: AnalyticsFilterState = {
  timeframe: 'all',
  customDateStart: '',
  customDateEnd: '',
  gameId: 'all',
  mediaType: 'All',
  status: 'All',
  includeRewatches: true,
  rollUpTvEpisodes: true,
  includePausedInOverlap: false,
};

export interface ParsedAnalyticsDate {
  dayKey: string;
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  dayOfWeek: number; // 0 (Mon) - 6 (Sun)
  localMidnightMs: number;
  timestampMs: number;
  hasExplicitTime: boolean;
  hour?: number;
}

export interface AnalyticsKpis {
  totalLibraryTitles: number;
  filteredCatalogTitles: number;
  addedInWindow: number;
  finishedCount: number;
  uniqueFinishedTitles: number;
  currentlyActiveCount: number;
  pausedCount: number;
  plannedCount: number;
  abandonedCount: number;
  rewatchCount: number;
  episodeLogsCount: number;
  totalSessionsInWindow: number;
  completionRatePct: number | null;
  abandonmentRatePct: number | null;
  rewatchRatePct: number | null;
  avgScore: number | null;
  ratedCount: number;
  estimatedWatchMinutes: number;
  runtimeCoveragePct: number;
  totalLocalBytes: number;
}

export interface VelocityBucket {
  bucketKey: string;
  label: string;
  addedCount: number;
  finishedCount: number;
  episodeCount: number;
  abandonedCount: number;
  startedCount: number;
  cumulativeLibrarySize: number;
  avgScore: number | null;
  mediaIds: string[];
}

export interface CategoryBreakdownRow {
  name: string;
  total: number;
  watched: number;
  added: number;
  abandoned: number;
  currently: number;
  abandonedRatePct: number;
  avgScore: number | null;
  estimatedMinutes: number;
  mediaIds: string[];
}

export interface TypeBreakdownRow extends CategoryBreakdownRow {
  type: MediaType;
  paused: number;
  planned: number;
  rewatches: number;
  episodeCount: number;
  completionRatePct: number | null;
}

export interface RatingBucket {
  ratingLabel: string;
  ratingValue: number;
  count: number;
  byType: Record<MediaType, number>;
  mediaIds: string[];
}

export interface TimeToFinishBucket {
  label: string;
  count: number;
  mediaIds: string[];
}

export interface RewatchLeaderRow {
  media: Media;
  rewatchCount: number;
  totalFinishes: number;
  firstScore?: number;
  latestRewatchScore?: number;
}

export interface AbandonmentComebackRow {
  media: Media;
  abandonedAt?: string;
  finishedAt?: string;
}

export interface StaleCurrentlyRow {
  media: Media;
  startedAt?: string;
  lastActivityDayKey: string;
  daysStale: number;
}

export interface HeatmapEventSummary {
  historyId: string;
  media: Media;
  status: MediaStatus;
  context?: string;
  score?: number;
  kind: 'finished' | 'episode' | 'started' | 'abandoned' | 'paused' | 'planned';
}

export interface DailyHeatmapCell {
  dayKey: string;
  count: number;
  finishedCount: number;
  episodeCount: number;
  startedCount: number;
  abandonedCount: number;
  mediaIds: string[];
  events: HeatmapEventSummary[];
}

export interface DensityMetrics {
  dailyMap: Record<string, DailyHeatmapCell>;
  maxDailyCount: number;
  dayOfWeek: Array<{ label: string; index: number; count: number; activeDays: number }>;
  hourOfDay: Array<{ hour: number; label: string; count: number }>;
  timestampedEventCount: number;
  dateOnlyEventCount: number;
  monthOfYear: Array<{ month: number; label: string; count: number }>;
  streaks: {
    currentStreakDays: number;
    longestStreakDays: number;
    longestStreakStart?: string;
    longestStreakEnd?: string;
    totalActiveDays: number;
    activeWeeksCount: number;
    avgEventsPerActiveWeek: number;
    peakDay?: { dayKey: string; count: number };
    peakMonth?: { bucketKey: string; label: string; count: number };
  };
  timeToFinishBuckets: TimeToFinishBucket[];
  medianDaysToFinish: number | null;
  medianDaysByType: Partial<Record<MediaType, number>>;
}

export interface OverlapInterval {
  id: string;
  media: Media;
  historyId: string;
  status: MediaStatus;
  startDayKey: string;
  endDayKey: string;
  isSingleDay: boolean;
  isOngoing: boolean;
  isPausedSpan?: boolean;
  episodeCount?: number;
  context?: string;
  score?: number;
}

export interface OverlapPairSummary {
  mediaA: Media;
  mediaB: Media;
  overlapDays: number;
}

export interface OverlapMetrics {
  intervals: OverlapInterval[];
  concurrencyByDay: Record<string, number>;
  activeMediaByDay: Record<string, string[]>;
  peakConcurrency: {
    count: number;
    dayKeys: string[];
    mediaIds: string[];
  };
  avgConcurrentActive: number;
  overlapDaysCount: number;
  crossTypeOverlapDays: number;
  topOverlappingPairs: OverlapPairSummary[];
}

export interface CheckpointRow {
  progress: PlaybackProgress;
  media: Media;
  pctComplete: number;
  remainingSeconds: number;
}

export interface StorageBreakdownRow {
  key: string;
  label: string;
  fileCount: number;
  bytes: number;
}

export interface MetadataCompletenessItem {
  label: string;
  presentCount: number;
  totalCount: number;
  pct: number;
  missingMediaIds: string[];
}

export interface EngagedMediaRow {
  media: Media;
  openCount: number;
  searchHitCount: number;
  totalEngagement: number;
  lastActiveAt?: string;
}

export interface LibraryHealthMetrics {
  totalLocalFiles: number;
  matchedFiles: number;
  unmatchedFiles: number;
  totalBytes: number;
  localBackedMediaCount: number;
  localBackedPct: number;
  byFileType: StorageBreakdownRow[];
  byAvailability: Array<{ status: LocalFileStatus; label: string; fileCount: number; bytes: number }>;
  topExtensions: StorageBreakdownRow[];
  inProgressCheckpoints: CheckpointRow[];
  staleCurrentlyItems: StaleCurrentlyRow[];
  metadataCompleteness: MetadataCompletenessItem[];
  topEngagedMedia: EngagedMediaRow[];
}

export interface MilestoneItem {
  id: string;
  dateKey: string;
  media: Media;
  status: MediaStatus;
  score?: number;
  context?: string;
  label: string;
}

export interface GamingTimeBucket {
  key: string;
  label: string;
  totalSeconds: number;
  foregroundSeconds: number;
  sessionCount: number;
  mediaIds: string[];
}

export interface GamePlaytimeLeaderRow {
  media: Media;
  totalSeconds: number;
  foregroundSeconds: number;
  backgroundSeconds: number;
  foregroundPct: number;
  sessionCount: number;
  averageSessionSeconds: number;
  longestSessionSeconds: number;
  lastPlayedAt?: string;
  sharePct: number;
}

export interface GamingDistributionSlice {
  id: string;
  label: string;
  totalSeconds: number;
  sharePct: number;
  color: string;
  mediaId?: string;
}

export interface GamingHeatmapCell {
  dayKey: string;
  totalSeconds: number;
  foregroundSeconds: number;
  sessionCount: number;
  mediaIds: string[];
  sessions: Array<{ session: GameSession; media: Media }>;
}

export interface GamingAnalyticsReport {
  totalRunningSeconds: number;
  totalForegroundSeconds: number;
  totalBackgroundSeconds: number;
  foregroundPct: number;
  totalSessions: number;
  completedSessions: number;
  crashedSessions: number;
  interruptedSessions: number;
  activeSessions: number;
  veyviewLaunchedCount: number;
  externalLaunchedCount: number;
  averageSessionSeconds: number;
  longestSession: {
    session: GameSession;
    media: Media;
    durationSeconds: number;
  } | null;
  uniqueGamesPlayed: number;
  availableGames: Media[];
  availableYears: number[];
  bucketsByGranularity: {
    daily: GamingTimeBucket[];
    weekly: GamingTimeBucket[];
    monthly: GamingTimeBucket[];
    yearly: GamingTimeBucket[];
  };
  mostPlayedGames: GamePlaytimeLeaderRow[];
  distributionSlices: GamingDistributionSlice[];
  heatmap: {
    dailyMap: Record<string, GamingHeatmapCell>;
    maxDailySeconds: number;
    activeDaysCount: number;
    currentStreakDays: number;
    longestStreakDays: number;
    longestStreakStart?: string;
    longestStreakEnd?: string;
    peakDay?: { dayKey: string; totalSeconds: number; sessionCount: number };
  };
  recentSessions: Array<{ session: GameSession; media: Media }>;
}

export interface AnalyticsReport {
  generatedAtDayKey: string;
  availableYears: number[];
  mediaById: Record<string, Media>;
  derivedStatusByMediaId: Record<string, MediaStatus>;
  kpis: AnalyticsKpis;
  trends: VelocityBucket[];
  breakdowns: {
    byType: TypeBreakdownRow[];
    byGenre: CategoryBreakdownRow[];
    byKeyword: CategoryBreakdownRow[];
    byLanguage: CategoryBreakdownRow[];
    byDecade: CategoryBreakdownRow[];
    byPublisher: CategoryBreakdownRow[];
    byDeveloper: CategoryBreakdownRow[];
    byCast: CategoryBreakdownRow[];
    bySource: CategoryBreakdownRow[];
    byContext: CategoryBreakdownRow[];
    ratingHistogram: RatingBucket[];
    rewatchLeaders: RewatchLeaderRow[];
    rewatchScoreDelta: {
      comparableTitles: number;
      avgFirstScore: number | null;
      avgRewatchScore: number | null;
    };
    abandonedScoreAvg: number | null;
    abandonedComebacks: AbandonmentComebackRow[];
    recentMilestones: MilestoneItem[];
  };
  density: DensityMetrics;
  overlap: OverlapMetrics;
  libraryHealth: LibraryHealthMetrics;
  gaming: GamingAnalyticsReport;
}

const MS_PER_DAY = 86_400_000;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MEDIA_TYPES: MediaType[] = ['Film', 'TV Series', 'VideoGame'];

export function toDayKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function dayKeyFromLocalDate(date: Date): string {
  return toDayKey(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/**
 * Parses YYYY-MM-DD, ISO timestamps, or human-readable Notion dates (e.g. "September 26, 2026")
 * into local calendar coordinates without UTC off-by-one shifts on date-only strings.
 */
export function parseAnalyticsDate(raw?: string): ParsedAnalyticsDate | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Date-only ISO prefix: YYYY-MM-DD
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const localDate = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
      !Number.isFinite(localDate.getTime()) ||
      localDate.getFullYear() !== year ||
      localDate.getMonth() !== month - 1 ||
      localDate.getDate() !== day
    ) {
      return null;
    }
    return {
      dayKey: toDayKey(year, month, day),
      year,
      month,
      day,
      dayOfWeek: (localDate.getDay() + 6) % 7,
      localMidnightMs: localDate.getTime(),
      timestampMs: localDate.getTime(),
      hasExplicitTime: false,
    };
  }

  // ISO datetime with explicit time component
  const isoDateTimeMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (isoDateTimeMatch) {
    const parsed = new Date(trimmed);
    if (Number.isFinite(parsed.getTime())) {
      const year = parsed.getFullYear();
      const month = parsed.getMonth() + 1;
      const day = parsed.getDate();
      const midnight = new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
      const hasMidnightPlaceholder =
        isoDateTimeMatch[4] === '00' &&
        isoDateTimeMatch[5] === '00' &&
        (isoDateTimeMatch[6] ?? '00') === '00' &&
        !trimmed.endsWith('Z') &&
        !/[+-]\d{2}:?\d{2}$/.test(trimmed);
      return {
        dayKey: toDayKey(year, month, day),
        year,
        month,
        day,
        dayOfWeek: (parsed.getDay() + 6) % 7,
        localMidnightMs: midnight,
        timestampMs: parsed.getTime(),
        hasExplicitTime: !hasMidnightPlaceholder,
        hour: !hasMidnightPlaceholder ? parsed.getHours() : undefined,
      };
    }
  }

  // Human-readable dates from Notion CSV / API (e.g. "September 26, 2026")
  const fallback = new Date(trimmed);
  if (!Number.isFinite(fallback.getTime())) return null;
  const year = fallback.getFullYear();
  const month = fallback.getMonth() + 1;
  const day = fallback.getDate();
  const localDate = new Date(year, month - 1, day, 0, 0, 0, 0);
  const hasClockToken = /\b\d{1,2}:\d{2}\b/.test(trimmed);
  return {
    dayKey: toDayKey(year, month, day),
    year,
    month,
    day,
    dayOfWeek: (localDate.getDay() + 6) % 7,
    localMidnightMs: localDate.getTime(),
    timestampMs: hasClockToken ? fallback.getTime() : localDate.getTime(),
    hasExplicitTime: hasClockToken,
    hour: hasClockToken ? fallback.getHours() : undefined,
  };
}

export function addDaysToDayKey(dayKey: string, deltaDays: number): string {
  const parsed = parseAnalyticsDate(dayKey);
  if (!parsed) return dayKey;
  const d = new Date(parsed.year, parsed.month - 1, parsed.day + deltaDays, 0, 0, 0, 0);
  return dayKeyFromLocalDate(d);
}

export function diffDaysBetweenDayKeys(startKey: string, endKey: string): number {
  const a = parseAnalyticsDate(startKey);
  const b = parseAnalyticsDate(endKey);
  if (!a || !b) return 0;
  return Math.round((b.localMidnightMs - a.localMidnightMs) / MS_PER_DAY);
}

export function enumerateDayKeys(startKey: string, endKey: string, maxDays = 1460): string[] {
  const a = parseAnalyticsDate(startKey);
  const b = parseAnalyticsDate(endKey);
  if (!a || !b || b.localMidnightMs < a.localMidnightMs) return [];
  const total = Math.min(maxDays, Math.round((b.localMidnightMs - a.localMidnightMs) / MS_PER_DAY) + 1);
  const result: string[] = [];
  for (let i = 0; i < total; i++) {
    const d = new Date(a.year, a.month - 1, a.day + i, 0, 0, 0, 0);
    result.push(dayKeyFromLocalDate(d));
  }
  return result;
}

function getTimeframeBounds(
  timeframe: AnalyticsTimeframe,
  nowDate: Date,
  customDateStart?: string,
  customDateEnd?: string
): { startDayKey?: string; endDayKey?: string } {
  const todayKey = dayKeyFromLocalDate(nowDate);
  if (timeframe === 'all') return {};
  if (timeframe === 'custom') {
    const start = customDateStart && /^\d{4}-\d{2}-\d{2}$/.test(customDateStart) ? customDateStart : undefined;
    const end = customDateEnd && /^\d{4}-\d{2}-\d{2}$/.test(customDateEnd) ? customDateEnd : undefined;
    if (start && end && start > end) {
      return { startDayKey: end, endDayKey: start };
    }
    return { startDayKey: start, endDayKey: end };
  }
  if (timeframe === 'last_30d') {
    return { startDayKey: addDaysToDayKey(todayKey, -29), endDayKey: todayKey };
  }
  if (timeframe === 'last_90d') {
    return { startDayKey: addDaysToDayKey(todayKey, -89), endDayKey: todayKey };
  }
  if (timeframe === 'last_12m') {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - 11, 1);
    return { startDayKey: dayKeyFromLocalDate(d), endDayKey: todayKey };
  }
  if (timeframe === 'this_year') {
    const y = nowDate.getFullYear();
    return { startDayKey: `${y}-01-01`, endDayKey: `${y}-12-31` };
  }
  if (timeframe.startsWith('year:')) {
    const year = Number(timeframe.slice(5));
    if (Number.isFinite(year) && year > 1900) {
      return { startDayKey: `${year}-01-01`, endDayKey: `${year}-12-31` };
    }
  }
  return {};
}

function isDayKeyInBounds(dayKey: string, startDayKey?: string, endDayKey?: string): boolean {
  if (startDayKey && dayKey < startDayKey) return false;
  if (endDayKey && dayKey > endDayKey) return false;
  return true;
}

function getPrimaryHistoryDate(h: MediaHistory): ParsedAnalyticsDate | null {
  return (
    parseAnalyticsDate(h.completed_at) ||
    parseAnalyticsDate(h.started_at) ||
    parseAnalyticsDate(h.created_at)
  );
}

function isRewatchEntry(h: MediaHistory, finishedRankForMedia: number): boolean {
  if (h.status !== 'Finished') return false;
  if (finishedRankForMedia > 1) return true;
  return Boolean(h.context && h.context.toLowerCase().includes('rewatch'));
}

function deriveCurrentStatus(histories: MediaHistory[]): MediaStatus {
  if (histories.length === 0) return 'Planned';
  const sorted = [...histories].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  return sorted[sorted.length - 1].status;
}

function getEstimatedTvEpisodeCount(media: Media): number {
  if (!media.seasons || media.seasons.length === 0) return 0;
  let total = 0;
  for (const s of media.seasons) {
    if (s.season_number === 0) continue;
    total += s.episodes?.length ?? s.episode_count ?? 0;
  }
  return total;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1))
    : Number(sorted[mid].toFixed(1));
}

function computeAvgScore(scores: number[]): number | null {
  if (scores.length === 0) return null;
  const sum = scores.reduce((acc, v) => acc + v, 0);
  return Number((sum / scores.length).toFixed(2));
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx++;
  }
  return `${val >= 10 || unitIdx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[unitIdx]}`;
}

export function formatMinutesCompact(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '0h';
  const hours = Math.floor(totalMinutes / 60);
  const mins = Math.round(totalMinutes % 60);
  if (hours === 0) return `${mins}m`;
  if (hours >= 100) return `${hours.toLocaleString()}h`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export interface PackedCalendarSegment {
  interval: OverlapInterval;
  lane: number;
  startCol: number; // 0-6
  spanCols: number; // 1-7
  continuesBefore: boolean;
  continuesAfter: boolean;
}

export interface PackedCalendarWeek {
  weekStartDayKey: string;
  weekEndDayKey: string;
  days: string[]; // 7 dayKeys
  segments: PackedCalendarSegment[];
  laneCount: number;
}

/**
 * Packs multi-day overlap intervals into non-overlapping horizontal lanes per 7-day calendar week.
 */
export function packCalendarWeeks(
  monthYear: number,
  monthOneBased: number,
  intervals: OverlapInterval[]
): PackedCalendarWeek[] {
  const firstOfMonth = new Date(monthYear, monthOneBased - 1, 1, 0, 0, 0, 0);
  const lastOfMonth = new Date(monthYear, monthOneBased, 0, 0, 0, 0, 0);
  const firstMondayOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(monthYear, monthOneBased - 1, 1 - firstMondayOffset, 0, 0, 0, 0);
  const lastSundayOffset = 6 - ((lastOfMonth.getDay() + 6) % 7);
  const gridEnd = new Date(monthYear, monthOneBased - 1, lastOfMonth.getDate() + lastSundayOffset, 0, 0, 0, 0);

  const allDays = enumerateDayKeys(dayKeyFromLocalDate(gridStart), dayKeyFromLocalDate(gridEnd));
  const weeks: PackedCalendarWeek[] = [];

  for (let i = 0; i < allDays.length; i += 7) {
    const days = allDays.slice(i, i + 7);
    if (days.length < 7) break;
    const weekStart = days[0];
    const weekEnd = days[6];

    const weekIntervals = intervals
      .filter(iv => iv.endDayKey >= weekStart && iv.startDayKey <= weekEnd)
      .sort((a, b) => {
        const aClip = a.startDayKey < weekStart ? weekStart : a.startDayKey;
        const bClip = b.startDayKey < weekStart ? weekStart : b.startDayKey;
        if (aClip !== bClip) return aClip.localeCompare(bClip);
        const aMulti = a.isSingleDay ? 1 : 0;
        const bMulti = b.isSingleDay ? 1 : 0;
        if (aMulti !== bMulti) return aMulti - bMulti;
        return b.endDayKey.localeCompare(a.endDayKey) || a.media.title.localeCompare(b.media.title);
      });

    const laneEndCol: number[] = [];
    const segments: PackedCalendarSegment[] = [];

    for (const iv of weekIntervals) {
      const clippedStart = iv.startDayKey < weekStart ? weekStart : iv.startDayKey;
      const clippedEnd = iv.endDayKey > weekEnd ? weekEnd : iv.endDayKey;
      const startCol = Math.max(0, Math.min(6, diffDaysBetweenDayKeys(weekStart, clippedStart)));
      const endCol = Math.max(startCol, Math.min(6, diffDaysBetweenDayKeys(weekStart, clippedEnd)));

      let assignedLane = laneEndCol.findIndex(lastCol => lastCol < startCol);
      if (assignedLane === -1) {
        assignedLane = laneEndCol.length;
        laneEndCol.push(endCol);
      } else {
        laneEndCol[assignedLane] = endCol;
      }

      segments.push({
        interval: iv,
        lane: assignedLane,
        startCol,
        spanCols: endCol - startCol + 1,
        continuesBefore: iv.startDayKey < weekStart,
        continuesAfter: iv.endDayKey > weekEnd,
      });
    }

    weeks.push({
      weekStartDayKey: weekStart,
      weekEndDayKey: weekEnd,
      days,
      segments,
      laneCount: laneEndCol.length,
    });
  }

  return weeks;
}

/**
 * Main pure computation entrypoint for the Analytics & Visualization page.
 */
export function buildAnalyticsReport(
  dataset: AnalyticsDataset,
  filters: AnalyticsFilterState = DEFAULT_ANALYTICS_FILTERS,
  nowDate: Date = new Date()
): AnalyticsReport {
  const todayKey = dayKeyFromLocalDate(nowDate);
  const { startDayKey, endDayKey } = getTimeframeBounds(
    filters.timeframe,
    nowDate,
    filters.customDateStart,
    filters.customDateEnd
  );

  const mediaById: Record<string, Media> = {};
  for (const m of dataset.media) {
    mediaById[m.id] = m;
  }

  // Group all history by media_id sorted chronologically
  const historyByMedia = new Map<string, MediaHistory[]>();
  for (const h of dataset.history) {
    if (!mediaById[h.media_id]) continue;
    const list = historyByMedia.get(h.media_id) || [];
    list.push(h);
    historyByMedia.set(h.media_id, list);
  }
  for (const [id, list] of historyByMedia.entries()) {
    list.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    historyByMedia.set(id, list);
  }

  // Collect available years from full dataset
  const yearsSet = new Set<number>();
  for (const m of dataset.media) {
    const d = parseAnalyticsDate(m.created_at);
    if (d) yearsSet.add(d.year);
  }
  for (const h of dataset.history) {
    for (const candidate of [h.started_at, h.completed_at, h.created_at]) {
      const d = parseAnalyticsDate(candidate);
      if (d) yearsSet.add(d.year);
    }
  }
  // Derive current status per media
  const derivedStatusByMediaId: Record<string, MediaStatus> = {};
  for (const m of dataset.media) {
    derivedStatusByMediaId[m.id] = deriveCurrentStatus(historyByMedia.get(m.id) || []);
  }

  const gaming = buildGamingAnalyticsReport(dataset, filters, mediaById, nowDate, derivedStatusByMediaId);
  for (const year of gaming.availableYears) yearsSet.add(year);
  const availableYears = Array.from(yearsSet).sort((a, b) => b - a);

  // Filter catalog items by Type and Status
  const matchingMedia = dataset.media.filter(m => {
    if (filters.mediaType !== 'All' && m.type !== filters.mediaType) return false;
    if (filters.status !== 'All' && derivedStatusByMediaId[m.id] !== filters.status) return false;
    return true;
  });
  const matchingMediaIds = new Set(matchingMedia.map(m => m.id));

  // Tag rewatch rank per media across all history
  const rewatchHistoryIds = new Set<string>();
  const finishedCountsByMedia = new Map<string, number>();
  for (const [mediaId, list] of historyByMedia.entries()) {
    let rank = 0;
    for (const h of list) {
      if (h.status === 'Finished') {
        rank++;
        if (isRewatchEntry(h, rank)) {
          rewatchHistoryIds.add(h.id);
        }
      }
    }
    finishedCountsByMedia.set(mediaId, rank);
  }

  // Filter history entries by catalog match, rewatch toggle, status, and timeframe
  const matchingHistory: MediaHistory[] = [];
  for (const h of dataset.history) {
    if (!matchingMediaIds.has(h.media_id)) continue;
    if (!filters.includeRewatches && rewatchHistoryIds.has(h.id)) continue;
    if (filters.status !== 'All' && h.status !== filters.status && derivedStatusByMediaId[h.media_id] !== filters.status) {
      continue;
    }
    const primaryDate = getPrimaryHistoryDate(h);
    if (!primaryDate) continue;
    if (!isDayKeyInBounds(primaryDate.dayKey, startDayKey, endDayKey)) continue;
    matchingHistory.push(h);
  }

  // Added media within timeframe
  const addedInWindowMedia = matchingMedia.filter(m => {
    const created = parseAnalyticsDate(m.created_at);
    return created ? isDayKeyInBounds(created.dayKey, startDayKey, endDayKey) : false;
  });

  // ------------------------------------------
  // 1. KPIs & Watch Time Estimates
  // ------------------------------------------
  let finishedCount = 0;
  let episodeLogsCount = 0;
  let abandonedCount = 0;
  let rewatchCount = 0;
  const uniqueFinishedSet = new Set<string>();
  const scores: number[] = [];
  const abandonedScores: number[] = [];

  for (const h of matchingHistory) {
    if (h.status === 'Finished') {
      finishedCount++;
      uniqueFinishedSet.add(h.media_id);
      if (rewatchHistoryIds.has(h.id)) rewatchCount++;
    } else if (h.status === 'Watched Episode') {
      episodeLogsCount++;
    } else if (h.status === 'Abandoned') {
      abandonedCount++;
      if (typeof h.score === 'number' && Number.isFinite(h.score)) {
        abandonedScores.push(h.score);
      }
    }
    if (typeof h.score === 'number' && Number.isFinite(h.score)) {
      scores.push(h.score);
    }
  }

  let currentlyActiveCount = 0;
  let pausedCount = 0;
  let plannedCount = 0;
  for (const m of matchingMedia) {
    const st = derivedStatusByMediaId[m.id];
    if (st === 'Currently') currentlyActiveCount++;
    else if (st === 'Paused') pausedCount++;
    else if (st === 'Planned') plannedCount++;
  }

  // Watch time calculation across finished films & watched/finished TV
  const episodeCompletedProgressByMedia = new Map<string, number>();
  for (const p of dataset.playbackProgress) {
    if (!matchingMediaIds.has(p.media_id)) continue;
    if (p.is_completed && (p.season || 0) > 0 && (p.episode || 0) > 0) {
      episodeCompletedProgressByMedia.set(
        p.media_id,
        (episodeCompletedProgressByMedia.get(p.media_id) || 0) + 1
      );
    }
  }

  let estimatedWatchMinutes = 0;
  let runtimeKnownItems = 0;
  let runtimeEligibleItems = 0;
  const estimatedMinutesByMediaId = new Map<string, number>();

  const finishedCountInWindowByMedia = new Map<string, number>();
  const epCountInWindowByMedia = new Map<string, number>();
  for (const h of matchingHistory) {
    if (h.status === 'Finished') {
      finishedCountInWindowByMedia.set(h.media_id, (finishedCountInWindowByMedia.get(h.media_id) || 0) + 1);
    } else if (h.status === 'Watched Episode') {
      epCountInWindowByMedia.set(h.media_id, (epCountInWindowByMedia.get(h.media_id) || 0) + 1);
    }
  }

  for (const m of matchingMedia) {
    const finRuns = finishedCountInWindowByMedia.get(m.id) || 0;
    const epLogs = epCountInWindowByMedia.get(m.id) || 0;
    if (m.type === 'Film' && finRuns > 0) {
      runtimeEligibleItems++;
      if (m.runtime && m.runtime > 0) {
        runtimeKnownItems++;
        const mins = m.runtime * finRuns;
        estimatedWatchMinutes += mins;
        estimatedMinutesByMediaId.set(m.id, mins);
      }
    } else if (m.type === 'TV Series' && (finRuns > 0 || epLogs > 0)) {
      runtimeEligibleItems++;
      const totalShowEps = getEstimatedTvEpisodeCount(m);
      const watchedEpisodes =
        finRuns > 0 && totalShowEps > 0
          ? Math.max(epLogs, totalShowEps * finRuns)
          : Math.max(epLogs, episodeCompletedProgressByMedia.get(m.id) || 0);
      if (m.runtime && m.runtime > 0 && watchedEpisodes > 0) {
        runtimeKnownItems++;
        const mins = m.runtime * watchedEpisodes;
        estimatedWatchMinutes += mins;
        estimatedMinutesByMediaId.set(m.id, mins);
      }
    }
  }

  const runtimeCoveragePct =
    runtimeEligibleItems > 0 ? Math.round((runtimeKnownItems / runtimeEligibleItems) * 100) : 100;

  const resolvedTotal = finishedCount + abandonedCount;
  const completionRatePct = resolvedTotal > 0 ? Math.round((finishedCount / resolvedTotal) * 100) : null;
  const abandonmentRatePct = resolvedTotal > 0 ? Math.round((abandonedCount / resolvedTotal) * 100) : null;
  const rewatchRatePct = finishedCount > 0 ? Math.round((rewatchCount / finishedCount) * 100) : null;

  const matchingLocalFiles = dataset.localFiles.filter(
    f => !f.media_id || matchingMediaIds.has(f.media_id)
  );
  const totalLocalBytes = matchingLocalFiles.reduce((acc, f) => acc + (f.size || 0), 0);

  // ------------------------------------------
  // 2. Monthly Trends (Added vs Finished vs Abandoned)
  // ------------------------------------------
  const bucketMap = new Map<
    string,
    {
      addedCount: number;
      finishedCount: number;
      episodeCount: number;
      abandonedCount: number;
      startedCount: number;
      scores: number[];
      mediaIds: Set<string>;
    }
  >();

  const ensureBucket = (key: string) => {
    let entry = bucketMap.get(key);
    if (!entry) {
      entry = {
        addedCount: 0,
        finishedCount: 0,
        episodeCount: 0,
        abandonedCount: 0,
        startedCount: 0,
        scores: [],
        mediaIds: new Set(),
      };
      bucketMap.set(key, entry);
    }
    return entry;
  };

  for (const m of addedInWindowMedia) {
    const d = parseAnalyticsDate(m.created_at);
    if (!d) continue;
    const key = `${d.year}-${String(d.month).padStart(2, '0')}`;
    const bucket = ensureBucket(key);
    bucket.addedCount++;
    bucket.mediaIds.add(m.id);
  }

  for (const h of matchingHistory) {
    const d = getPrimaryHistoryDate(h);
    if (!d) continue;
    const key = `${d.year}-${String(d.month).padStart(2, '0')}`;
    const bucket = ensureBucket(key);
    bucket.mediaIds.add(h.media_id);
    if (h.status === 'Finished') bucket.finishedCount++;
    else if (h.status === 'Watched Episode') bucket.episodeCount++;
    else if (h.status === 'Abandoned') bucket.abandonedCount++;
    else if (h.status === 'Currently') bucket.startedCount++;

    if (h.started_at && h.completed_at && h.status === 'Finished') {
      const sDate = parseAnalyticsDate(h.started_at);
      if (sDate && isDayKeyInBounds(sDate.dayKey, startDayKey, endDayKey)) {
        const sKey = `${sDate.year}-${String(sDate.month).padStart(2, '0')}`;
        ensureBucket(sKey).startedCount++;
      }
    }
    if (typeof h.score === 'number' && Number.isFinite(h.score)) {
      bucket.scores.push(h.score);
    }
  }

  const sortedBucketKeys = Array.from(bucketMap.keys()).sort();
  let runningTotal = 0;
  // Seed cumulative total prior to timeframe start if bounded
  if (startDayKey) {
    for (const m of matchingMedia) {
      const created = parseAnalyticsDate(m.created_at);
      if (created && created.dayKey < startDayKey) runningTotal++;
    }
  }

  const trends: VelocityBucket[] = sortedBucketKeys.map(key => {
    const entry = bucketMap.get(key)!;
    runningTotal += entry.addedCount;
    const [yStr, mStr] = key.split('-');
    const monthLabel = `${MONTH_NAMES[Math.max(0, Number(mStr) - 1)]} ${yStr.slice(-2)}`;
    return {
      bucketKey: key,
      label: monthLabel,
      addedCount: entry.addedCount,
      finishedCount: entry.finishedCount,
      episodeCount: entry.episodeCount,
      abandonedCount: entry.abandonedCount,
      startedCount: entry.startedCount,
      cumulativeLibrarySize: runningTotal,
      avgScore: computeAvgScore(entry.scores),
      mediaIds: Array.from(entry.mediaIds),
    };
  });

  // ------------------------------------------
  // 3. Content & Taste Breakdowns
  // ------------------------------------------
  type MutableCategory = {
    totalIds: Set<string>;
    watchedIds: Set<string>;
    addedIds: Set<string>;
    abandonedIds: Set<string>;
    currentlyIds: Set<string>;
    scores: number[];
    estimatedMinutes: number;
  };

  const buildCategoryAggregator = () => {
    const map = new Map<string, MutableCategory>();
    const addMediaToKey = (key: string, m: Media) => {
      let row = map.get(key);
      if (!row) {
        row = {
          totalIds: new Set(),
          watchedIds: new Set(),
          addedIds: new Set(),
          abandonedIds: new Set(),
          currentlyIds: new Set(),
          scores: [],
          estimatedMinutes: 0,
        };
        map.set(key, row);
      }
      if (!row.totalIds.has(m.id)) {
        row.totalIds.add(m.id);
        row.estimatedMinutes += estimatedMinutesByMediaId.get(m.id) || 0;
      }
      const st = derivedStatusByMediaId[m.id];
      if (st === 'Currently') row.currentlyIds.add(m.id);
      if (st === 'Abandoned') row.abandonedIds.add(m.id);
      if (addedInWindowMedia.some(added => added.id === m.id)) row.addedIds.add(m.id);
      if (uniqueFinishedSet.has(m.id) || epCountInWindowByMedia.has(m.id)) row.watchedIds.add(m.id);
    };
    const addScoreToKey = (key: string, score: number) => {
      const row = map.get(key);
      if (row) row.scores.push(score);
    };
    const finalize = (limit?: number): CategoryBreakdownRow[] => {
      const list: CategoryBreakdownRow[] = Array.from(map.entries()).map(([name, row]) => {
        const total = row.totalIds.size;
        const abandoned = row.abandonedIds.size;
        const watched = row.watchedIds.size;
        const denom = watched + abandoned;
        return {
          name,
          total,
          watched,
          added: row.addedIds.size,
          abandoned,
          currently: row.currentlyIds.size,
          abandonedRatePct: denom > 0 ? Math.round((abandoned / denom) * 100) : 0,
          avgScore: computeAvgScore(row.scores),
          estimatedMinutes: row.estimatedMinutes,
          mediaIds: Array.from(row.totalIds),
        };
      });
      list.sort((a, b) => b.total - a.total || b.watched - a.watched || a.name.localeCompare(b.name));
      return limit ? list.slice(0, limit) : list;
    };
    return { addMediaToKey, addScoreToKey, finalize };
  };

  const addedIdSet = new Set(addedInWindowMedia.map(m => m.id));
  const latestScoreByMedia = new Map<string, number>();
  for (const h of matchingHistory) {
    if (typeof h.score === 'number' && Number.isFinite(h.score)) {
      latestScoreByMedia.set(h.media_id, h.score);
    }
  }

  const genreAgg = buildCategoryAggregator();
  const keywordAgg = buildCategoryAggregator();
  const langAgg = buildCategoryAggregator();
  const decadeAgg = buildCategoryAggregator();
  const pubAgg = buildCategoryAggregator();
  const devAgg = buildCategoryAggregator();
  const castAgg = buildCategoryAggregator();

  for (const m of matchingMedia) {
    const score = latestScoreByMedia.get(m.id);
    const genres = m.genres?.length ? m.genres : ['Uncategorized'];
    for (const g of genres) {
      const clean = g.trim();
      if (!clean) continue;
      genreAgg.addMediaToKey(clean, m);
      if (score !== undefined) genreAgg.addScoreToKey(clean, score);
    }

    for (const kw of (m.keywords || []).slice(0, 10)) {
      const clean = kw.trim();
      if (!clean) continue;
      keywordAgg.addMediaToKey(clean, m);
      if (score !== undefined) keywordAgg.addScoreToKey(clean, score);
    }

    const lang = m.language?.trim() || 'Unknown';
    langAgg.addMediaToKey(lang, m);
    if (score !== undefined) langAgg.addScoreToKey(lang, score);

    const decade = m.release_year ? `${Math.floor(m.release_year / 10) * 10}s` : 'Unknown';
    decadeAgg.addMediaToKey(decade, m);
    if (score !== undefined) decadeAgg.addScoreToKey(decade, score);

    if (m.publisher?.trim()) {
      pubAgg.addMediaToKey(m.publisher.trim(), m);
      if (score !== undefined) pubAgg.addScoreToKey(m.publisher.trim(), score);
    }

    if (m.developer?.trim()) {
      devAgg.addMediaToKey(m.developer.trim(), m);
      if (score !== undefined) devAgg.addScoreToKey(m.developer.trim(), score);
    }

    for (const member of (m.cast || []).slice(0, 8)) {
      if (!member.name?.trim()) continue;
      castAgg.addMediaToKey(member.name.trim(), m);
      if (score !== undefined) castAgg.addScoreToKey(member.name.trim(), score);
    }
  }

  // Source & Context breakdowns (history-level)
  const sourceAgg = buildCategoryAggregator();
  const contextAgg = buildCategoryAggregator();
  for (const h of matchingHistory) {
    const m = mediaById[h.media_id];
    if (!m) continue;
    const src = h.source?.trim() || 'Unknown';
    sourceAgg.addMediaToKey(src, m);
    if (typeof h.score === 'number') sourceAgg.addScoreToKey(src, h.score);

    if (h.context?.trim()) {
      const normalizedCtx = parseEpisodeFromHistoryContext(h.context) ? 'TV Episode Log' : h.context.trim();
      contextAgg.addMediaToKey(normalizedCtx, m);
      if (typeof h.score === 'number') contextAgg.addScoreToKey(normalizedCtx, h.score);
    }
  }

  // Media Type breakdown
  const byType: TypeBreakdownRow[] = MEDIA_TYPES.map(type => {
    const items = matchingMedia.filter(m => m.type === type);
    const typeIds = new Set(items.map(m => m.id));
    const typeHistory = matchingHistory.filter(h => typeIds.has(h.media_id));
    let watched = 0;
    let abandoned = 0;
    let currently = 0;
    let paused = 0;
    let planned = 0;
    let added = 0;
    let rewatches = 0;
    let epCount = 0;
    let mins = 0;
    const typeScores: number[] = [];

    for (const m of items) {
      const st = derivedStatusByMediaId[m.id];
      if (st === 'Currently') currently++;
      else if (st === 'Paused') paused++;
      else if (st === 'Planned') planned++;
      else if (st === 'Abandoned') abandoned++;
      if (uniqueFinishedSet.has(m.id)) watched++;
      if (addedIdSet.has(m.id)) added++;
      mins += estimatedMinutesByMediaId.get(m.id) || 0;
    }

    for (const h of typeHistory) {
      if (rewatchHistoryIds.has(h.id)) rewatches++;
      if (h.status === 'Watched Episode') epCount++;
      if (typeof h.score === 'number' && Number.isFinite(h.score)) typeScores.push(h.score);
    }

    const finEvents = typeHistory.filter(h => h.status === 'Finished').length;
    const abanEvents = typeHistory.filter(h => h.status === 'Abandoned').length;
    const resolved = finEvents + abanEvents;

    if (type === 'VideoGame') {
      mins = Math.round(gaming.totalRunningSeconds / 60);
    }

    return {
      type,
      name: type,
      total: items.length,
      watched,
      added,
      abandoned,
      currently,
      paused,
      planned,
      rewatches,
      episodeCount: epCount,
      abandonedRatePct: resolved > 0 ? Math.round((abanEvents / resolved) * 100) : 0,
      completionRatePct: resolved > 0 ? Math.round((finEvents / resolved) * 100) : null,
      avgScore: computeAvgScore(typeScores),
      estimatedMinutes: mins,
      mediaIds: items.map(m => m.id),
    };
  });

  // Rating histogram (1.0 - 5.0 in 0.5 steps if half-stars exist, otherwise 1-5)
  const hasHalfStars = matchingHistory.some(
    h => typeof h.score === 'number' && Math.abs(h.score % 1) > 0.01
  );
  const ratingValues = hasHalfStars
    ? [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]
    : [1, 2, 3, 4, 5];

  const ratingBucketsMap = new Map<
    number,
    { count: number; byType: Record<MediaType, number>; mediaIds: Set<string> }
  >();
  for (const val of ratingValues) {
    ratingBucketsMap.set(val, {
      count: 0,
      byType: { Film: 0, 'TV Series': 0, VideoGame: 0 },
      mediaIds: new Set(),
    });
  }

  for (const h of matchingHistory) {
    if (typeof h.score !== 'number' || !Number.isFinite(h.score)) continue;
    const m = mediaById[h.media_id];
    if (!m) continue;
    const snapped = hasHalfStars
      ? Math.min(5, Math.max(1, Math.round(h.score * 2) / 2))
      : Math.min(5, Math.max(1, Math.round(h.score)));
    const bucket = ratingBucketsMap.get(snapped);
    if (bucket) {
      bucket.count++;
      bucket.byType[m.type]++;
      bucket.mediaIds.add(m.id);
    }
  }

  const ratingHistogram: RatingBucket[] = ratingValues.map(val => {
    const b = ratingBucketsMap.get(val)!;
    return {
      ratingLabel: `${val}★`,
      ratingValue: val,
      count: b.count,
      byType: b.byType,
      mediaIds: Array.from(b.mediaIds),
    };
  });

  // Rewatch leaders & score delta
  const rewatchLeaders: RewatchLeaderRow[] = [];
  const firstScores: number[] = [];
  const rewatchScores: number[] = [];

  for (const m of matchingMedia) {
    const list = (historyByMedia.get(m.id) || []).filter(h => h.status === 'Finished');
    const rewatches = list.filter(h => rewatchHistoryIds.has(h.id));
    if (rewatches.length > 0) {
      const firstScore = list[0]?.score;
      const latestRewatchScore = [...rewatches].reverse().find(r => typeof r.score === 'number')?.score;
      if (typeof firstScore === 'number' && typeof latestRewatchScore === 'number') {
        firstScores.push(firstScore);
        rewatchScores.push(latestRewatchScore);
      }
      rewatchLeaders.push({
        media: m,
        rewatchCount: rewatches.length,
        totalFinishes: list.length,
        firstScore,
        latestRewatchScore,
      });
    }
  }
  rewatchLeaders.sort((a, b) => b.rewatchCount - a.rewatchCount || b.totalFinishes - a.totalFinishes);

  // Abandoned then finished comebacks
  const abandonedComebacks: AbandonmentComebackRow[] = [];
  for (const m of matchingMedia) {
    const list = historyByMedia.get(m.id) || [];
    const firstAbandoned = list.find(h => h.status === 'Abandoned');
    if (!firstAbandoned) continue;
    const abandonedTime = new Date(firstAbandoned.created_at).getTime();
    const laterFinish = list.find(
      h => h.status === 'Finished' && new Date(h.created_at).getTime() > abandonedTime
    );
    if (laterFinish) {
      abandonedComebacks.push({
        media: m,
        abandonedAt: getPrimaryHistoryDate(firstAbandoned)?.dayKey,
        finishedAt: getPrimaryHistoryDate(laterFinish)?.dayKey,
      });
    }
  }

  // Recent milestones
  const recentMilestones: MilestoneItem[] = matchingHistory
    .filter(h => h.status === 'Finished' || h.status === 'Abandoned' || h.status === 'Currently')
    .map((h): MilestoneItem | null => {
      const d = getPrimaryHistoryDate(h);
      const m = mediaById[h.media_id];
      if (!d || !m) return null;
      return {
        id: h.id,
        dateKey: d.dayKey,
        media: m,
        status: h.status,
        score: h.score,
        context: h.context,
        label:
          h.status === 'Finished'
            ? rewatchHistoryIds.has(h.id)
              ? 'Rewatched'
              : 'Completed'
            : h.status === 'Abandoned'
              ? 'Abandoned'
              : 'Started',
      };
    })
    .filter((item): item is MilestoneItem => item !== null)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
    .slice(0, 15);

  // ------------------------------------------
  // 4. Watch Density, Heatmap, Streaks & Cadence
  // ------------------------------------------
  const dailyMap: Record<string, DailyHeatmapCell> = {};
  const dayOfWeekAgg = WEEKDAY_NAMES.map((label, index) => ({
    label,
    index,
    count: 0,
    activeDaySet: new Set<string>(),
  }));
  const hourOfDay = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count: 0,
  }));
  const monthOfYear = MONTH_NAMES.map((label, idx) => ({
    month: idx + 1,
    label,
    count: 0,
  }));

  let timestampedEventCount = 0;
  let dateOnlyEventCount = 0;
  const finishDurationsByType: Record<MediaType, number[]> = {
    Film: [],
    'TV Series': [],
    VideoGame: [],
  };
  const allFinishDurations: number[] = [];

  const durationBucketDefs: Array<{ label: string; min: number; max: number; mediaIds: Set<string> }> = [
    { label: 'Same Day', min: 0, max: 0, mediaIds: new Set() },
    { label: '2–3 Days', min: 1, max: 2, mediaIds: new Set() },
    { label: '4–7 Days', min: 3, max: 6, mediaIds: new Set() },
    { label: '1–4 Weeks', min: 7, max: 29, mediaIds: new Set() },
    { label: '1+ Month', min: 30, max: Infinity, mediaIds: new Set() },
  ];

  for (const h of matchingHistory) {
    const media = mediaById[h.media_id];
    const d = getPrimaryHistoryDate(h);
    if (!media || !d) continue;

    // Density counts active engagement events (Finished, Watched Episode, Currently start, Abandoned)
    const kind: HeatmapEventSummary['kind'] =
      h.status === 'Finished'
        ? 'finished'
        : h.status === 'Watched Episode'
          ? 'episode'
          : h.status === 'Abandoned'
            ? 'abandoned'
            : h.status === 'Currently'
              ? 'started'
              : h.status === 'Paused'
                ? 'paused'
                : 'planned';

    if (h.status !== 'Planned') {
      let cell = dailyMap[d.dayKey];
      if (!cell) {
        cell = {
          dayKey: d.dayKey,
          count: 0,
          finishedCount: 0,
          episodeCount: 0,
          startedCount: 0,
          abandonedCount: 0,
          mediaIds: [],
          events: [],
        };
        dailyMap[d.dayKey] = cell;
      }
      cell.count++;
      if (kind === 'finished') cell.finishedCount++;
      else if (kind === 'episode') cell.episodeCount++;
      else if (kind === 'started') cell.startedCount++;
      else if (kind === 'abandoned') cell.abandonedCount++;
      if (!cell.mediaIds.includes(media.id)) cell.mediaIds.push(media.id);
      cell.events.push({
        historyId: h.id,
        media,
        status: h.status,
        context: h.context,
        score: h.score,
        kind,
      });

      dayOfWeekAgg[d.dayOfWeek].count++;
      dayOfWeekAgg[d.dayOfWeek].activeDaySet.add(d.dayKey);
      monthOfYear[d.month - 1].count++;

      if (d.hasExplicitTime && d.hour !== undefined) {
        timestampedEventCount++;
        hourOfDay[d.hour].count++;
      } else {
        dateOnlyEventCount++;
      }
    }

    // Time-to-Finish durations for sessions with explicit started_at & completed_at
    if (h.status === 'Finished' && h.started_at && h.completed_at) {
      const sDate = parseAnalyticsDate(h.started_at);
      const cDate = parseAnalyticsDate(h.completed_at);
      if (sDate && cDate && cDate.localMidnightMs >= sDate.localMidnightMs) {
        const days = Math.round((cDate.localMidnightMs - sDate.localMidnightMs) / MS_PER_DAY);
        allFinishDurations.push(days);
        finishDurationsByType[media.type].push(days);
        const bucket = durationBucketDefs.find(b => days >= b.min && days <= b.max);
        if (bucket) bucket.mediaIds.add(media.id);
      }
    }
  }

  let maxDailyCount = 0;
  let peakDay: { dayKey: string; count: number } | undefined;
  const activeDayKeys = Object.keys(dailyMap).sort();
  const activeWeeksSet = new Set<string>();

  for (const key of activeDayKeys) {
    const cell = dailyMap[key];
    if (cell.count > maxDailyCount) {
      maxDailyCount = cell.count;
      peakDay = { dayKey: key, count: cell.count };
    }
    const parsed = parseAnalyticsDate(key);
    if (parsed) {
      // ISO week bucket key by Monday start
      const monday = addDaysToDayKey(key, -parsed.dayOfWeek);
      activeWeeksSet.add(monday);
    }
  }

  // Compute longest & current streaks
  let longestStreakDays = 0;
  let longestStreakStart: string | undefined;
  let longestStreakEnd: string | undefined;
  let runStart = '';
  let runLen = 0;
  let prevDay = '';

  for (const dayKey of activeDayKeys) {
    if (prevDay && diffDaysBetweenDayKeys(prevDay, dayKey) === 1) {
      runLen++;
    } else {
      runStart = dayKey;
      runLen = 1;
    }
    if (runLen > longestStreakDays) {
      longestStreakDays = runLen;
      longestStreakStart = runStart;
      longestStreakEnd = dayKey;
    }
    prevDay = dayKey;
  }

  let currentStreakDays = 0;
  let cursorKey = dailyMap[todayKey] ? todayKey : addDaysToDayKey(todayKey, -1);
  if (dailyMap[cursorKey]) {
    while (dailyMap[cursorKey]) {
      currentStreakDays++;
      cursorKey = addDaysToDayKey(cursorKey, -1);
    }
  }

  const totalEventsInDensity = activeDayKeys.reduce((acc, k) => acc + dailyMap[k].count, 0);
  const peakMonthTrend = trends.reduce<{ bucketKey: string; label: string; count: number } | undefined>(
    (best, t) => {
      const count = t.finishedCount + t.episodeCount + t.abandonedCount + t.startedCount;
      if (!best || count > best.count) {
        return { bucketKey: t.bucketKey, label: t.label, count };
      }
      return best;
    },
    undefined
  );

  const medianDaysByType: Partial<Record<MediaType, number>> = {};
  for (const type of MEDIA_TYPES) {
    const med = median(finishDurationsByType[type]);
    if (med !== null) medianDaysByType[type] = med;
  }

  // ------------------------------------------
  // 5. Overlap Calendar Intervals & Concurrency Sweep-Line
  // ------------------------------------------
  const rawOverlapIntervals: OverlapInterval[] = [];
  const episodeLogsForRollup: Array<{
    media: Media;
    history: MediaHistory;
    dayKey: string;
  }> = [];

  for (const h of matchingHistory) {
    const media = mediaById[h.media_id];
    if (!media) continue;
    if (h.status === 'Planned') continue;

    if (h.status === 'Watched Episode' && filters.rollUpTvEpisodes && media.type === 'TV Series') {
      const epDate = getPrimaryHistoryDate(h);
      if (epDate) {
        episodeLogsForRollup.push({ media, history: h, dayKey: epDate.dayKey });
      }
      continue;
    }

    const startParsed = parseAnalyticsDate(h.started_at);
    const completedParsed = parseAnalyticsDate(h.completed_at);
    const createdParsed = parseAnalyticsDate(h.created_at);
    const updatedParsed = parseAnalyticsDate(h.updated_at);

    if (startParsed && completedParsed) {
      const sKey = startParsed.dayKey <= completedParsed.dayKey ? startParsed.dayKey : completedParsed.dayKey;
      const eKey = startParsed.dayKey <= completedParsed.dayKey ? completedParsed.dayKey : startParsed.dayKey;
      rawOverlapIntervals.push({
        id: `ov_${h.id}`,
        media,
        historyId: h.id,
        status: h.status,
        startDayKey: sKey,
        endDayKey: eKey,
        isSingleDay: sKey === eKey,
        isOngoing: false,
        context: h.context,
        score: h.score,
      });
      continue;
    }

    if (h.status === 'Currently') {
      const sKey = (startParsed || createdParsed)?.dayKey;
      if (!sKey) continue;
      const clampedEnd = todayKey >= sKey ? todayKey : sKey;
      rawOverlapIntervals.push({
        id: `ov_${h.id}`,
        media,
        historyId: h.id,
        status: 'Currently',
        startDayKey: sKey,
        endDayKey: clampedEnd,
        isSingleDay: false,
        isOngoing: true,
        context: h.context,
        score: h.score,
      });
      continue;
    }

    if (h.status === 'Paused') {
      const sKey = (startParsed || createdParsed)?.dayKey;
      if (!sKey) continue;
      if (filters.includePausedInOverlap) {
        const endCandidate = (completedParsed || updatedParsed)?.dayKey || todayKey;
        const eKey = endCandidate >= sKey ? endCandidate : sKey;
        rawOverlapIntervals.push({
          id: `ov_${h.id}`,
          media,
          historyId: h.id,
          status: 'Paused',
          startDayKey: sKey,
          endDayKey: eKey,
          isSingleDay: sKey === eKey,
          isOngoing: !completedParsed,
          isPausedSpan: true,
          context: h.context,
          score: h.score,
        });
      } else {
        rawOverlapIntervals.push({
          id: `ov_${h.id}`,
          media,
          historyId: h.id,
          status: 'Paused',
          startDayKey: sKey,
          endDayKey: sKey,
          isSingleDay: true,
          isOngoing: false,
          context: h.context,
          score: h.score,
        });
      }
      continue;
    }

    const singleDate = completedParsed || startParsed || createdParsed;
    if (!singleDate) continue;
    rawOverlapIntervals.push({
      id: `ov_${h.id}`,
      media,
      historyId: h.id,
      status: h.status,
      startDayKey: singleDate.dayKey,
      endDayKey: singleDate.dayKey,
      isSingleDay: true,
      isOngoing: false,
      context: h.context,
      score: h.score,
    });
  }

  // Roll up TV episode logs into contiguous clusters (gap <= 7 days) unless already inside a show span
  if (filters.rollUpTvEpisodes && episodeLogsForRollup.length > 0) {
    const byShow = new Map<string, typeof episodeLogsForRollup>();
    for (const item of episodeLogsForRollup) {
      const list = byShow.get(item.media.id) || [];
      list.push(item);
      byShow.set(item.media.id, list);
    }

    for (const [mediaId, logs] of byShow.entries()) {
      const showSpans = rawOverlapIntervals.filter(iv => iv.media.id === mediaId);
      const uncoveredLogs = logs
        .filter(
          log =>
            !showSpans.some(
              span => log.dayKey >= span.startDayKey && log.dayKey <= span.endDayKey
            )
        )
        .sort((a, b) => a.dayKey.localeCompare(b.dayKey));

      if (uncoveredLogs.length === 0) continue;

      let clusterStart = uncoveredLogs[0].dayKey;
      let clusterEnd = uncoveredLogs[0].dayKey;
      let clusterCount = 1;
      let anchor = uncoveredLogs[0];

      const pushCluster = () => {
        rawOverlapIntervals.push({
          id: `ov_ep_cluster_${mediaId}_${clusterStart}_${clusterEnd}`,
          media: anchor.media,
          historyId: anchor.history.id,
          status: 'Watched Episode',
          startDayKey: clusterStart,
          endDayKey: clusterEnd,
          isSingleDay: clusterStart === clusterEnd,
          isOngoing: false,
          episodeCount: clusterCount,
          context: `${clusterCount} episode${clusterCount === 1 ? '' : 's'} watched`,
        });
      };

      for (let i = 1; i < uncoveredLogs.length; i++) {
        const current = uncoveredLogs[i];
        if (diffDaysBetweenDayKeys(clusterEnd, current.dayKey) <= 7) {
          clusterEnd = current.dayKey;
          clusterCount++;
        } else {
          pushCluster();
          clusterStart = current.dayKey;
          clusterEnd = current.dayKey;
          clusterCount = 1;
          anchor = current;
        }
      }
      pushCluster();
    }
  }

  // Concurrency calculation per day across all overlap intervals
  const activeMediaByDay: Record<string, string[]> = {};
  const concurrencyByDay: Record<string, number> = {};
  const pairOverlapCounts = new Map<string, number>();

  for (const iv of rawOverlapIntervals) {
    const days = enumerateDayKeys(iv.startDayKey, iv.endDayKey);
    for (const dayKey of days) {
      let arr = activeMediaByDay[dayKey];
      if (!arr) {
        arr = [];
        activeMediaByDay[dayKey] = arr;
      }
      if (!arr.includes(iv.media.id)) {
        arr.push(iv.media.id);
      }
    }
  }

  let peakConcurrencyCount = 0;
  let peakConcurrencyDays: string[] = [];
  let sumConcurrency = 0;
  let overlapDaysCount = 0;
  let crossTypeOverlapDays = 0;

  const allConcurrencyDays = Object.keys(activeMediaByDay).sort();
  for (const dayKey of allConcurrencyDays) {
    const ids = activeMediaByDay[dayKey];
    const count = ids.length;
    concurrencyByDay[dayKey] = count;
    sumConcurrency += count;
    if (count >= 2) {
      overlapDaysCount++;
      const typesPresent = new Set(ids.map(id => mediaById[id]?.type).filter(Boolean));
      if (typesPresent.size >= 2) crossTypeOverlapDays++;

      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = ids[i] < ids[j] ? ids[i] : ids[j];
          const b = ids[i] < ids[j] ? ids[j] : ids[i];
          const pairKey = `${a}::${b}`;
          pairOverlapCounts.set(pairKey, (pairOverlapCounts.get(pairKey) || 0) + 1);
        }
      }
    }
    if (count > peakConcurrencyCount) {
      peakConcurrencyCount = count;
      peakConcurrencyDays = [dayKey];
    } else if (count === peakConcurrencyCount && count > 0) {
      peakConcurrencyDays.push(dayKey);
    }
  }

  const peakMediaIds =
    peakConcurrencyDays.length > 0 ? activeMediaByDay[peakConcurrencyDays[0]] || [] : [];

  const topOverlappingPairs: OverlapPairSummary[] = Array.from(pairOverlapCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([pairKey, overlapDays]) => {
      const [idA, idB] = pairKey.split('::');
      const mediaA = mediaById[idA];
      const mediaB = mediaById[idB];
      if (!mediaA || !mediaB) return null;
      return { mediaA, mediaB, overlapDays };
    })
    .filter((pair): pair is OverlapPairSummary => pair !== null);

  // ------------------------------------------
  // 6. Library Health, Local Files & Checkpoints
  // ------------------------------------------
  const fileTypeMap = new Map<string, { fileCount: number; bytes: number }>();
  const extMap = new Map<string, { fileCount: number; bytes: number }>();
  const availMap = new Map<LocalFileStatus, { fileCount: number; bytes: number }>([
    ['available', { fileCount: 0, bytes: 0 }],
    ['missing', { fileCount: 0, bytes: 0 }],
    ['disconnected', { fileCount: 0, bytes: 0 }],
    ['unavailable', { fileCount: 0, bytes: 0 }],
  ]);

  let matchedFiles = 0;
  let unmatchedFiles = 0;
  const localBackedMediaSet = new Set<string>();

  for (const f of matchingLocalFiles) {
    if (f.media_id && matchingMediaIds.has(f.media_id)) {
      matchedFiles++;
      localBackedMediaSet.add(f.media_id);
    } else {
      unmatchedFiles++;
    }

    const ft = fileTypeMap.get(f.file_type) || { fileCount: 0, bytes: 0 };
    ft.fileCount++;
    ft.bytes += f.size || 0;
    fileTypeMap.set(f.file_type, ft);

    const ext = (f.extension || 'unknown').toLowerCase().replace(/^\./, '') || 'unknown';
    const ex = extMap.get(ext) || { fileCount: 0, bytes: 0 };
    ex.fileCount++;
    ex.bytes += f.size || 0;
    extMap.set(ext, ex);

    const availStatus: LocalFileStatus =
      f.availability || (f.exists ? 'available' : 'missing');
    const av = availMap.get(availStatus) || { fileCount: 0, bytes: 0 };
    av.fileCount++;
    av.bytes += f.size || 0;
    availMap.set(availStatus, av);
  }

  const fileTypeLabels: Record<LocalFile['file_type'], string> = {
    movie: 'Movies',
    tv_episode: 'TV Episodes',
    game_executable: 'Games',
    other: 'Other',
  };

  const inProgressCheckpoints: CheckpointRow[] = dataset.playbackProgress
    .filter(
      p =>
        matchingMediaIds.has(p.media_id) &&
        !p.is_completed &&
        p.position_seconds > 10 &&
        p.duration_seconds > 0
    )
    .map(p => {
      const media = mediaById[p.media_id];
      if (!media) return null;
      const pctComplete = Math.min(99, Math.max(1, Math.round((p.position_seconds / p.duration_seconds) * 100)));
      return {
        progress: p,
        media,
        pctComplete,
        remainingSeconds: Math.max(0, p.duration_seconds - p.position_seconds),
      };
    })
    .filter((row): row is CheckpointRow => row !== null)
    .sort((a, b) => b.progress.updated_at.localeCompare(a.progress.updated_at));

  // Stale Currently items (> 60 days without activity)
  const staleCurrentlyItems: StaleCurrentlyRow[] = matchingMedia
    .filter(m => derivedStatusByMediaId[m.id] === 'Currently')
    .map((m): StaleCurrentlyRow | null => {
      const list = historyByMedia.get(m.id) || [];
      const latest = list[list.length - 1];
      const latestDate =
        parseAnalyticsDate(latest?.updated_at) ||
        parseAnalyticsDate(latest?.started_at) ||
        parseAnalyticsDate(latest?.created_at);
      if (!latestDate) return null;
      const daysStale = diffDaysBetweenDayKeys(latestDate.dayKey, todayKey);
      if (daysStale < 60) return null;
      return {
        media: m,
        startedAt: parseAnalyticsDate(latest?.started_at)?.dayKey,
        lastActivityDayKey: latestDate.dayKey,
        daysStale,
      };
    })
    .filter((row): row is StaleCurrentlyRow => row !== null)
    .sort((a, b) => b.daysStale - a.daysStale);

  // Metadata Completeness
  const buildCompleteness = (label: string, predicate: (m: Media) => boolean): MetadataCompletenessItem => {
    const missingIds: string[] = [];
    let presentCount = 0;
    for (const m of matchingMedia) {
      if (predicate(m)) presentCount++;
      else missingIds.push(m.id);
    }
    const totalCount = matchingMedia.length;
    return {
      label,
      presentCount,
      totalCount,
      pct: totalCount > 0 ? Math.round((presentCount / totalCount) * 100) : 100,
      missingMediaIds: missingIds,
    };
  };

  const metadataCompleteness: MetadataCompletenessItem[] = [
    buildCompleteness('Genres', m => (m.genres?.length || 0) > 0),
    buildCompleteness('Poster Artwork', m => Boolean(m.poster?.trim())),
    buildCompleteness('Backdrop Artwork', m => Boolean(m.backdrop?.trim())),
    buildCompleteness('Runtime (Film / TV)', m => m.type === 'VideoGame' || Boolean(m.runtime && m.runtime > 0)),
    buildCompleteness('Release Year', m => Boolean(m.release_year)),
    buildCompleteness('External Provider ID', m => (m.external_ids?.length || 0) > 0),
  ];

  // Top engaged media from settings.search_engagement
  const topEngagedMedia: EngagedMediaRow[] = Object.entries(dataset.searchEngagement || {})
    .map(([mediaId, stats]): EngagedMediaRow | null => {
      const media = mediaById[mediaId];
      if (!media || !matchingMediaIds.has(mediaId)) return null;
      const openCount = stats.openCount || 0;
      const searchHitCount = stats.searchHitCount || 0;
      const totalEngagement = openCount + searchHitCount;
      if (totalEngagement <= 0) return null;
      const lastActiveAt =
        stats.lastOpenedAt && stats.lastSearchedAt
          ? stats.lastOpenedAt >= stats.lastSearchedAt
            ? stats.lastOpenedAt
            : stats.lastSearchedAt
          : stats.lastOpenedAt || stats.lastSearchedAt;
      return { media, openCount, searchHitCount, totalEngagement, lastActiveAt };
    })
    .filter((row): row is EngagedMediaRow => row !== null)
    .sort((a, b) => b.totalEngagement - a.totalEngagement)
    .slice(0, 12);

  return {
    generatedAtDayKey: todayKey,
    availableYears,
    mediaById,
    derivedStatusByMediaId,
    kpis: {
      totalLibraryTitles: dataset.media.length,
      filteredCatalogTitles: matchingMedia.length,
      addedInWindow: addedInWindowMedia.length,
      finishedCount,
      uniqueFinishedTitles: uniqueFinishedSet.size,
      currentlyActiveCount,
      pausedCount,
      plannedCount,
      abandonedCount,
      rewatchCount,
      episodeLogsCount,
      totalSessionsInWindow: matchingHistory.length,
      completionRatePct,
      abandonmentRatePct,
      rewatchRatePct,
      avgScore: computeAvgScore(scores),
      ratedCount: scores.length,
      estimatedWatchMinutes,
      runtimeCoveragePct,
      totalLocalBytes,
    },
    trends,
    breakdowns: {
      byType,
      byGenre: genreAgg.finalize(18),
      byKeyword: keywordAgg.finalize(16),
      byLanguage: langAgg.finalize(12),
      byDecade: decadeAgg.finalize().sort((a, b) => {
        if (a.name === 'Unknown') return 1;
        if (b.name === 'Unknown') return -1;
        return a.name.localeCompare(b.name);
      }),
      byPublisher: pubAgg.finalize(15),
      byDeveloper: devAgg.finalize(15),
      byCast: castAgg.finalize(15),
      bySource: sourceAgg.finalize(10),
      byContext: contextAgg.finalize(12),
      ratingHistogram,
      rewatchLeaders: rewatchLeaders.slice(0, 12),
      rewatchScoreDelta: {
        comparableTitles: firstScores.length,
        avgFirstScore: computeAvgScore(firstScores),
        avgRewatchScore: computeAvgScore(rewatchScores),
      },
      abandonedScoreAvg: computeAvgScore(abandonedScores),
      abandonedComebacks: abandonedComebacks.slice(0, 10),
      recentMilestones,
    },
    density: {
      dailyMap,
      maxDailyCount,
      dayOfWeek: dayOfWeekAgg.map(d => ({
        label: d.label,
        index: d.index,
        count: d.count,
        activeDays: d.activeDaySet.size,
      })),
      hourOfDay,
      timestampedEventCount,
      dateOnlyEventCount,
      monthOfYear,
      streaks: {
        currentStreakDays,
        longestStreakDays,
        longestStreakStart,
        longestStreakEnd,
        totalActiveDays: activeDayKeys.length,
        activeWeeksCount: activeWeeksSet.size,
        avgEventsPerActiveWeek:
          activeWeeksSet.size > 0
            ? Number((totalEventsInDensity / activeWeeksSet.size).toFixed(1))
            : 0,
        peakDay,
        peakMonth: peakMonthTrend,
      },
      timeToFinishBuckets: durationBucketDefs.map(b => ({
        label: b.label,
        count: b.mediaIds.size,
        mediaIds: Array.from(b.mediaIds),
      })),
      medianDaysToFinish: median(allFinishDurations),
      medianDaysByType,
    },
    overlap: {
      intervals: rawOverlapIntervals.sort((a, b) => b.endDayKey.localeCompare(a.endDayKey)),
      concurrencyByDay,
      activeMediaByDay,
      peakConcurrency: {
        count: peakConcurrencyCount,
        dayKeys: peakConcurrencyDays,
        mediaIds: peakMediaIds,
      },
      avgConcurrentActive:
        allConcurrencyDays.length > 0
          ? Number((sumConcurrency / allConcurrencyDays.length).toFixed(2))
          : 0,
      overlapDaysCount,
      crossTypeOverlapDays,
      topOverlappingPairs,
    },
    libraryHealth: {
      totalLocalFiles: matchingLocalFiles.length,
      matchedFiles,
      unmatchedFiles,
      totalBytes: totalLocalBytes,
      localBackedMediaCount: localBackedMediaSet.size,
      localBackedPct:
        matchingMedia.length > 0
          ? Math.round((localBackedMediaSet.size / matchingMedia.length) * 100)
          : 0,
      byFileType: (Object.keys(fileTypeLabels) as LocalFile['file_type'][])
        .map(key => {
          const row = fileTypeMap.get(key) || { fileCount: 0, bytes: 0 };
          return { key, label: fileTypeLabels[key], fileCount: row.fileCount, bytes: row.bytes };
        })
        .filter(r => r.fileCount > 0),
      byAvailability: (['available', 'missing', 'disconnected', 'unavailable'] as LocalFileStatus[]).map(
        status => {
          const row = availMap.get(status) || { fileCount: 0, bytes: 0 };
          return {
            status,
            label: status.charAt(0).toUpperCase() + status.slice(1),
            fileCount: row.fileCount,
            bytes: row.bytes,
          };
        }
      ),
      topExtensions: Array.from(extMap.entries())
        .map(([key, val]) => ({
          key,
          label: `.${key}`,
          fileCount: val.fileCount,
          bytes: val.bytes,
        }))
        .sort((a, b) => b.bytes - a.bytes || b.fileCount - a.fileCount)
        .slice(0, 8),
      inProgressCheckpoints,
      staleCurrentlyItems,
      metadataCompleteness,
      topEngagedMedia,
    },
    gaming,
  };
}

const GAMING_SLICE_COLORS = [
  '#a855f7',
  '#E27D12',
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#f43f5e',
  '#6366f1',
  '#64748b',
];

function getWeekBucketInfo(parsed: ParsedAnalyticsDate): { key: string; label: string } {
  const mondayKey = addDaysToDayKey(parsed.dayKey, -parsed.dayOfWeek);
  const mondayParsed = parseAnalyticsDate(mondayKey);
  const label = mondayParsed
    ? `${MONTH_NAMES[mondayParsed.month - 1]} ${String(mondayParsed.day).padStart(2, '0')}`
    : mondayKey;
  return { key: mondayKey, label };
}

// Only cumulative counters are persisted. Apportion them across local midnights
// using elapsed time, including the actual length of days with DST transitions.
function gameSessionDays(gs: GameSession) {
  const parts: { date: ParsedAnalyticsDate; session: GameSession }[] = [];
  const start = parseAnalyticsDate(gs.started_at);
  if (!start) return parts;
  const end = parseAnalyticsDate(gs.ended_at || gs.last_heartbeat)?.timestampMs ?? start.timestampMs;
  const elapsed = end - start.timestampMs;
  const total = Math.max(0, gs.total_duration_seconds || 0);
  const foreground = Math.min(total, Math.max(0, gs.foreground_duration_seconds || 0));
  let date = start;
  do {
    const midnight = new Date(date.year, date.month - 1, date.day + 1).getTime();
    const until = Math.min(midnight, end);
    const fraction = elapsed > 0 ? (until - date.timestampMs) / elapsed : 1;
    parts.push({
      date,
      session: {
        ...gs,
        started_at: date === start ? gs.started_at : new Date(date.timestampMs).toISOString(),
        ended_at: gs.ended_at && until < end ? new Date(until).toISOString() : gs.ended_at,
        last_heartbeat: until < end ? new Date(until).toISOString() : gs.last_heartbeat,
        total_duration_seconds: total * fraction,
        foreground_duration_seconds: foreground * fraction,
      },
    });
    if (midnight >= end || !Number.isFinite(midnight) || midnight <= date.timestampMs) break;
    const next = parseAnalyticsDate(new Date(midnight).toISOString());
    if (!next) break;
    date = next;
  } while (date.timestampMs < end);
  return parts;
}

export function buildGamingAnalyticsReport(
  dataset: AnalyticsDataset,
  filters: AnalyticsFilterState = DEFAULT_ANALYTICS_FILTERS,
  mediaByIdInput?: Record<string, Media>,
  nowDate: Date = new Date(),
  currentStatuses?: Record<string, MediaStatus>
): GamingAnalyticsReport {
  const todayKey = dayKeyFromLocalDate(nowDate);
  const mediaById: Record<string, Media> = mediaByIdInput || {};
  if (!mediaByIdInput) {
    for (const m of dataset.media) {
      mediaById[m.id] = m;
    }
  }

  const { startDayKey, endDayKey } = getTimeframeBounds(
    filters.timeframe,
    nowDate,
    filters.customDateStart,
    filters.customDateEnd
  );

  const gameIds = new Set(dataset.media.filter(m => m.type === 'VideoGame').map(m => m.id));
  const included = new Set<string>();
  for (const id of gameIds) {
    if (filters.mediaType !== 'All' && filters.mediaType !== 'VideoGame') continue;
    if (filters.status !== 'All') {
      const status = currentStatuses?.[id] ?? deriveCurrentStatus(dataset.history.filter(h => h.media_id === id));
      if (status !== filters.status) continue;
    }
    included.add(id);
  }

  const yearsSet = new Set<number>();
  const played = new Set<string>();
  const filteredSessions: GameSession[] = [];
  const days = new Map<string, ReturnType<typeof gameSessionDays>>();
  for (const gs of dataset.gameSessions || []) {
    if (!gameIds.has(gs.media_id) || !mediaById[gs.media_id]) continue;
    played.add(gs.media_id);
    const parts = gameSessionDays(gs);
    for (const part of parts) yearsSet.add(part.date.year);
    if (!included.has(gs.media_id)) continue;
    if (filters.gameId && filters.gameId !== 'all' && filters.gameId !== gs.media_id) continue;
    const inRange = parts.filter(p => isDayKeyInBounds(p.date.dayKey, startDayKey, endDayKey));
    if (!inRange.length) continue;
    days.set(gs.id, inRange);
    const last = inRange[inRange.length - 1].session;
    filteredSessions.push({
      ...last,
      started_at: inRange[0].session.started_at,
      total_duration_seconds: inRange.reduce((sum, p) => sum + p.session.total_duration_seconds, 0),
      foreground_duration_seconds: inRange.reduce((sum, p) => sum + p.session.foreground_duration_seconds, 0),
    });
  }
  filteredSessions.sort((a, b) => b.started_at.localeCompare(a.started_at));
  const availableGames = dataset.media
    .filter(m => gameIds.has(m.id))
    .sort((a, b) => Number(played.has(b.id)) - Number(played.has(a.id)) || a.title.localeCompare(b.title));

  let totalRunningSeconds = 0;
  let totalForegroundSeconds = 0;
  let completedSessions = 0;
  let crashedSessions = 0;
  let interruptedSessions = 0;
  let activeSessions = 0;
  let veyviewLaunchedCount = 0;
  let externalLaunchedCount = 0;
  let longestSession: GamingAnalyticsReport['longestSession'] = null;

  type MutableGameAgg = {
    media: Media;
    totalSeconds: number;
    foregroundSeconds: number;
    sessionCount: number;
    longestSeconds: number;
    lastPlayedAt?: string;
  };
  const byGame = new Map<string, MutableGameAgg>();

  type MutableTimeBucket = {
    key: string;
    label: string;
    totalSeconds: number;
    foregroundSeconds: number;
    sessionIds: Set<string>;
    mediaIds: Set<string>;
  };
  const dailyBuckets = new Map<string, MutableTimeBucket>();
  const weeklyBuckets = new Map<string, MutableTimeBucket>();
  const monthlyBuckets = new Map<string, MutableTimeBucket>();
  const yearlyBuckets = new Map<string, MutableTimeBucket>();
  const dailyMap: Record<string, GamingHeatmapCell> = {};

  const pushToBucket = (
    map: Map<string, MutableTimeBucket>,
    key: string,
    label: string,
    gs: GameSession
  ) => {
    let b = map.get(key);
    if (!b) {
      b = { key, label, totalSeconds: 0, foregroundSeconds: 0, sessionIds: new Set(), mediaIds: new Set() };
      map.set(key, b);
    }
    b.totalSeconds += gs.total_duration_seconds || 0;
    b.foregroundSeconds += gs.foreground_duration_seconds || 0;
    b.sessionIds.add(gs.id);
    b.mediaIds.add(gs.media_id);
  };

  for (const gs of filteredSessions) {
    const media = mediaById[gs.media_id];
    if (!media) continue;
    const total = Math.max(0, gs.total_duration_seconds || 0);
    const fg = Math.min(total, Math.max(0, gs.foreground_duration_seconds || 0));

    totalRunningSeconds += total;
    totalForegroundSeconds += fg;

    if (gs.status === 'normal') completedSessions++;
    else if (gs.status === 'crashed') crashedSessions++;
    else if (gs.status === 'interrupted') interruptedSessions++;
    else if (gs.status === 'active') activeSessions++;

    if (gs.launch_source === 'veyview') veyviewLaunchedCount++;
    else externalLaunchedCount++;

    if (!longestSession || total > longestSession.durationSeconds) {
      longestSession = { session: gs, media, durationSeconds: total };
    }

    const playedStamp = gs.ended_at || gs.last_heartbeat || gs.started_at;
    let gameAgg = byGame.get(media.id);
    if (!gameAgg) {
      gameAgg = {
        media,
        totalSeconds: 0,
        foregroundSeconds: 0,
        sessionCount: 0,
        longestSeconds: 0,
        lastPlayedAt: playedStamp,
      };
      byGame.set(media.id, gameAgg);
    }
    gameAgg.totalSeconds += total;
    gameAgg.foregroundSeconds += fg;
    gameAgg.sessionCount += 1;
    if (total > gameAgg.longestSeconds) gameAgg.longestSeconds = total;
    if (!gameAgg.lastPlayedAt || playedStamp > gameAgg.lastPlayedAt) {
      gameAgg.lastPlayedAt = playedStamp;
    }

    for (const { date: parsed, session: part } of days.get(gs.id) || []) {
      const dayLabel = `${MONTH_NAMES[parsed.month - 1]} ${String(parsed.day).padStart(2, '0')}`;
      pushToBucket(dailyBuckets, parsed.dayKey, dayLabel, part);

      const week = getWeekBucketInfo(parsed);
      pushToBucket(weeklyBuckets, week.key, week.label, part);

      const monthKey = `${parsed.year}-${String(parsed.month).padStart(2, '0')}`;
      const monthLabel = `${MONTH_NAMES[parsed.month - 1]} ${String(parsed.year).slice(-2)}`;
      pushToBucket(monthlyBuckets, monthKey, monthLabel, part);

      const yearKey = String(parsed.year);
      pushToBucket(yearlyBuckets, yearKey, yearKey, part);

      let cell = dailyMap[parsed.dayKey];
      if (!cell) {
        cell = {
          dayKey: parsed.dayKey,
          totalSeconds: 0,
          foregroundSeconds: 0,
          sessionCount: 0,
          mediaIds: [],
          sessions: [],
        };
        dailyMap[parsed.dayKey] = cell;
      }
      cell.totalSeconds += part.total_duration_seconds;
      cell.foregroundSeconds += part.foreground_duration_seconds;
      cell.sessionCount += 1;
      if (!cell.mediaIds.includes(media.id)) cell.mediaIds.push(media.id);
      cell.sessions.push({ session: part, media });
    }
  }

  const finalizeBuckets = (map: Map<string, MutableTimeBucket>): GamingTimeBucket[] =>
    Array.from(map.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(b => ({
        key: b.key,
        label: b.label,
        totalSeconds: b.totalSeconds,
        foregroundSeconds: b.foregroundSeconds,
        sessionCount: b.sessionIds.size,
        mediaIds: Array.from(b.mediaIds),
      }));

  const mostPlayedGames: GamePlaytimeLeaderRow[] = Array.from(byGame.values())
    .sort((a, b) => b.totalSeconds - a.totalSeconds || b.sessionCount - a.sessionCount)
    .map(g => {
      const bg = Math.max(0, g.totalSeconds - g.foregroundSeconds);
      return {
        media: g.media,
        totalSeconds: g.totalSeconds,
        foregroundSeconds: g.foregroundSeconds,
        backgroundSeconds: bg,
        foregroundPct: g.totalSeconds > 0 ? Math.round((g.foregroundSeconds / g.totalSeconds) * 100) : 0,
        sessionCount: g.sessionCount,
        averageSessionSeconds: g.sessionCount > 0 ? g.totalSeconds / g.sessionCount : 0,
        longestSessionSeconds: g.longestSeconds,
        lastPlayedAt: g.lastPlayedAt,
        sharePct: totalRunningSeconds > 0 ? Number(((g.totalSeconds / totalRunningSeconds) * 100).toFixed(1)) : 0,
      };
    });

  const distributionSlices: GamingDistributionSlice[] = [];
  if (totalRunningSeconds > 0) {
    const topGames = mostPlayedGames.slice(0, 6);
    const otherGames = mostPlayedGames.slice(6);
    topGames.forEach((g, idx) => {
      distributionSlices.push({
        id: g.media.id,
        label: g.media.title,
        totalSeconds: g.totalSeconds,
        sharePct: g.sharePct,
        color: GAMING_SLICE_COLORS[idx % GAMING_SLICE_COLORS.length],
        mediaId: g.media.id,
      });
    });
    if (otherGames.length > 0) {
      const otherSeconds = otherGames.reduce((acc, g) => acc + g.totalSeconds, 0);
      distributionSlices.push({
        id: '__other__',
        label: `Other (${otherGames.length} games)`,
        totalSeconds: otherSeconds,
        sharePct: Number(((otherSeconds / totalRunningSeconds) * 100).toFixed(1)),
        color: GAMING_SLICE_COLORS[7],
      });
    }
  }

  // Heatmap streaks & peak
  const activeDayKeys = Object.keys(dailyMap).sort();
  let maxDailySeconds = 0;
  let peakDay: GamingAnalyticsReport['heatmap']['peakDay'];
  for (const key of activeDayKeys) {
    const cell = dailyMap[key];
    if (cell.totalSeconds > maxDailySeconds) {
      maxDailySeconds = cell.totalSeconds;
      peakDay = {
        dayKey: key,
        totalSeconds: cell.totalSeconds,
        sessionCount: cell.sessionCount,
      };
    }
  }

  let longestStreakDays = 0;
  let longestStreakStart: string | undefined;
  let longestStreakEnd: string | undefined;
  let runStart = '';
  let runLen = 0;
  for (let i = 0; i < activeDayKeys.length; i++) {
    const k = activeDayKeys[i];
    if (i === 0 || diffDaysBetweenDayKeys(activeDayKeys[i - 1], k) === 1) {
      if (runLen === 0) runStart = k;
      runLen++;
    } else {
      if (runLen > longestStreakDays) {
        longestStreakDays = runLen;
        longestStreakStart = runStart;
        longestStreakEnd = activeDayKeys[i - 1];
      }
      runStart = k;
      runLen = 1;
    }
  }
  if (runLen > longestStreakDays && activeDayKeys.length > 0) {
    longestStreakDays = runLen;
    longestStreakStart = runStart;
    longestStreakEnd = activeDayKeys[activeDayKeys.length - 1];
  }

  let currentStreakDays = 0;
  if (activeDayKeys.length > 0) {
    const yesterdayKey = addDaysToDayKey(todayKey, -1);
    let cursor = dailyMap[todayKey] ? todayKey : dailyMap[yesterdayKey] ? yesterdayKey : '';
    while (cursor && dailyMap[cursor]) {
      currentStreakDays++;
      cursor = addDaysToDayKey(cursor, -1);
    }
  }

  const totalSessions = filteredSessions.length;
  const totalBackgroundSeconds = Math.max(0, totalRunningSeconds - totalForegroundSeconds);

  return {
    totalRunningSeconds,
    totalForegroundSeconds,
    totalBackgroundSeconds,
    foregroundPct:
      totalRunningSeconds > 0 ? Math.round((totalForegroundSeconds / totalRunningSeconds) * 100) : 0,
    totalSessions,
    completedSessions,
    crashedSessions,
    interruptedSessions,
    activeSessions,
    veyviewLaunchedCount,
    externalLaunchedCount,
    averageSessionSeconds: totalSessions > 0 ? totalRunningSeconds / totalSessions : 0,
    longestSession,
    uniqueGamesPlayed: byGame.size,
    availableGames,
    availableYears: Array.from(yearsSet).sort((a, b) => b - a),
    bucketsByGranularity: {
      daily: finalizeBuckets(dailyBuckets),
      weekly: finalizeBuckets(weeklyBuckets),
      monthly: finalizeBuckets(monthlyBuckets),
      yearly: finalizeBuckets(yearlyBuckets),
    },
    mostPlayedGames,
    distributionSlices,
    heatmap: {
      dailyMap,
      maxDailySeconds,
      activeDaysCount: activeDayKeys.length,
      currentStreakDays,
      longestStreakDays,
      longestStreakStart,
      longestStreakEnd,
      peakDay,
    },
    recentSessions: filteredSessions
      .slice(0, 50)
      .map(session => ({ session, media: mediaById[session.media_id] }))
      .filter((item): item is { session: GameSession; media: Media } => Boolean(item.media)),
  };
}
