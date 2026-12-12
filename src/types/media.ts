import type { RemoteSubtitleInfo } from '../sync/types';

export type MediaType = 'Film' | 'TV Series' | 'VideoGame';

export type MediaStatus = 'Finished' | 'Watched Episode' | 'Currently' | 'Abandoned' | 'Planned' | 'Paused';

export interface ExternalID {
  id: string;
  media_id: string;
  provider: 'TMDB' | 'IGDB' | 'RAWG' | 'Steam' | 'Notion' | string;
  external_id: string;
}

export interface CastMember {
  id: string;
  name: string;
  character?: string;
  profile_path?: string;
}

export interface Episode {
  episode_number: number;
  name: string;
  overview?: string;
  air_date?: string;
  still_path?: string;
  vote_average?: number;
}

export interface Season {
  season_number: number;
  name: string;
  overview?: string;
  poster_path?: string;
  episode_count?: number;
  episodes?: Episode[];
}

export interface Media {
  id: string;
  type: MediaType;
  title: string;
  original_title?: string;
  release_year?: number;
  language?: string;
  description?: string;
  genres: string[];
  keywords?: string[];
  runtime?: number;
  poster?: string;
  backdrop?: string;
  logo?: string;
  metadata_source?: string;
  metadata_refreshed_at?: string;
  publisher?: string;
  publisher_logo?: string;
  developer?: string;
  developer_logo?: string;
  cast?: CastMember[];
  seasons?: Season[];
  created_at: string;
  updated_at: string;
  external_ids?: ExternalID[];
  accent_color?: string;
  manually_matched?: boolean;
}

export interface MediaHistory {
  id: string;
  media_id: string;
  started_at?: string;
  completed_at?: string;
  status: MediaStatus;
  score?: number; // 1-5 scale or star rating
  thoughts?: string;
  context?: string; // "2+ Rewatch", "restart", "theater", "resync", "Season 1-2 rewatch"
  source: string; // 'Notion' | 'Manual' | 'Import'
  original_source_record_id?: string;
  created_at: string;
  updated_at?: string;
}

export interface MediaState {
  media_id: string;
  current_status: MediaStatus;
  last_watched_played?: string;
  total_watch_play_count: number;
  rewatch_count: number;
  abandoned_count: number;
  currently_watching_playing: boolean;
  first_watched_played?: string;
  most_recent_completion?: string;
}

export type LocalFileStatus = 'available' | 'missing' | 'disconnected' | 'unavailable';

export interface LocalFile {
  id: string;
  media_id?: string; // Optional until matched
  path: string;
  filename: string;
  extension: string;
  size: number;
  discovered_at: string;
  last_seen_at: string;
  exists: boolean;
  availability?: LocalFileStatus;
  size_verified?: boolean;
  fingerprint?: string;
  file_type: 'movie' | 'tv_episode' | 'game_executable' | 'other';
  launch_info?: string;
  parsed_title?: string;
  parsed_year?: number;
  season?: number;
  episode?: number;
  end_episode?: number;
  remoteOwnerId?: string;
  playRequestId?: string;
  remote_subtitles?: RemoteSubtitleInfo[];
}

export interface Availability {
  id: string;
  media_id: string;
  provider: string; // e.g. 'Netflix', 'Steam', 'Xbox Game Pass'
  country?: string;
  availability_type: 'Stream' | 'Buy' | 'Rent' | 'Local' | 'Subscription';
  url?: string;
  last_checked: string;
}

export interface NotionRawRecord {
  id: string;
  name_raw: string;
  type_raw: string;
  watched_on_raw?: string;
  score_raw?: string;
  status_raw?: string;
  language_raw?: string;
  thoughts_raw?: string;
  publisher_raw?: string;
  imported_at: string;
  parsed_media_id?: string;
  parsed_history_id?: string;
}

export type GameSessionStatus = 'active' | 'normal' | 'crashed' | 'interrupted';

export type GameLaunchSource = 'veyview' | 'external';

export interface GameSession {
  id: string;
  media_id: string;
  local_file_id?: string;
  executable_path?: string;
  process_name?: string;
  pid?: number;
  process_start_time?: number;
  launch_source: GameLaunchSource;
  started_at: string;
  ended_at?: string;
  last_heartbeat: string;
  total_duration_seconds: number;
  foreground_duration_seconds: number;
  status: GameSessionStatus;
  exit_code?: number;
  device_id?: string;
  created_at: string;
  updated_at: string;
}

export interface PlaybackProgress {
  id: string;
  media_id: string;
  season?: number;
  episode?: number;
  position_seconds: number;
  duration_seconds: number;
  updated_at: string;
  is_completed: boolean;
}

export type MediaGridSortField =
  | 'title'
  | 'release_year'
  | 'created_at'
  | 'last_watched'
  | 'completion_date'
  | 'rating'
  | 'type'
  | 'genre'
  | 'language'
  | 'status'
  | 'publisher'
  | 'developer'
  | 'runtime';

export type MediaGridGroupField =
  | 'none'
  | 'type'
  | 'release_year'
  | 'genre'
  | 'language'
  | 'status'
  | 'rating'
  | 'last_watched'
  | 'completion_date'
  | 'publisher'
  | 'developer';

export interface MediaGridPreferences {
  sortBy: MediaGridSortField;
  sortDescending: boolean;
  groupBy: MediaGridGroupField;
  groupDescending: boolean;
  groupLayout?: 'grid' | 'scroll';
}

export interface MediaEngagementEntry {
  openCount: number;
  lastOpenedAt?: string;
  searchHitCount: number;
  lastSearchedAt?: string;
}

export interface AppSettings {
  movies_folder?: string;
  tv_folder?: string;
  games_folder?: string;
  country_region?: string;
  tmdb_api_key?: string;
  twitch_client_id?: string;
  twitch_client_secret?: string;
  rawg_api_key?: string;
  steam_api_key?: string;
  igdb_api_key?: string;
  notion_integration_token?: string;
  notion_database_id?: string;
  notion_oauth_client_id?: string;
  notion_field_mapping?: any;
  notion_last_sync_time?: string;
  notion_sync_errors?: string[];
  streaming_preferences?: string[];
  player_mode?: 'builtin' | 'os_default';
  autoplay_next_episode?: boolean;
  sidebar_hide_enabled?: boolean;
  ui_preferences?: UiPreferences;
  media_grid_preferences?: MediaGridPreferences;
  player_audio_settings?: {
    volume: number;
    muted: boolean;
  };
  player_subtitle_style?: SubtitleStyleSettings;
  player_fill_to_screen?: boolean;
  auto_skip_intro?: boolean;
  auto_skip_recap?: boolean;
  extension_api_token?: string;
  extension_api_port?: number;
  tv_mode?: TvModePreference;
  tv_overscan_padding?: number;
  tv_fullscreen_on_desktop?: boolean;
  external_game_detection_enabled?: boolean;
  search_engagement?: Record<string, MediaEngagementEntry>;
}

export type TvModePreference = 'auto' | 'on' | 'off';

export interface SkipSegmentBounds {
  start: number;
  end: number;
}

export interface MediaSkipSegments {
  id: string;
  media_id?: string;
  external_id: string;
  provider: string;
  media_type: 'movie' | 'tv';
  season: number;
  episode: number;
  intro?: SkipSegmentBounds | null;
  recap?: SkipSegmentBounds | null;
  outro?: SkipSegmentBounds | null;
  status: 'found' | 'not_found' | 'error';
  updated_at: string;
  raw_data?: string;
}

export type MediaCardOrientation = 'portrait' | 'landscape';

export interface UiPreferences {
  home_card_orientation?: MediaCardOrientation;
  card_orientation_by_type: Partial<Record<MediaType, MediaCardOrientation>>;
}

export interface SubtitleStyleSettings {
  preset: 'default' | 'high-contrast' | 'large-text' | 'minimal' | 'custom';
  fontSize: number;
  fontFamily: string;
  textColor: string;
  background: 'none' | 'semi-transparent' | 'solid';
  outline: boolean;
  verticalPosition: number;
}

export interface SelectMediaOptions {
  type?: 'container' | 'circle';
  clickPoint?: { x: number; y: number };
  titleRect?: DOMRect;
  autoPlay?: boolean;
  cardElement?: HTMLElement;
  initialBackdrop?: string;
  initialHistory?: MediaHistory[];
}

