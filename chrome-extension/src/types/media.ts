export type MediaType = 'Film' | 'TV Series' | 'VideoGame';

export type SearchTypeFilter = 'all' | MediaType;

export interface DetectedCandidateHint {
  title: string;
  type?: MediaType;
  releaseYear?: number;
  url?: string;
  imdbId?: string;
  tmdbId?: string;
  tmdbType?: 'movie' | 'tv';
  igdbSlug?: string;
  steamAppId?: string;
  poster?: string;
}

export interface DetectedPageMedia {
  sourceSite: 'imdb' | 'tmdb' | 'steam' | 'igdb' | 'wikipedia' | 'google' | 'unknown';
  isSingleItem: boolean;
  isSearchPage?: boolean;
  title?: string;
  type?: MediaType;
  releaseYear?: number;
  poster?: string;
  description?: string;
  canonicalUrl: string;
  externalProvider?: 'IMDb' | 'TMDB' | 'Steam' | 'IGDB';
  externalId?: string;
  imdbId?: string;
  tmdbId?: string;
  tmdbType?: 'movie' | 'tv';
  igdbId?: string;
  igdbSlug?: string;
  steamAppId?: string;
  searchQuery?: string;
  candidates?: DetectedCandidateHint[];
}

export interface ExtensionConfig {
  port: number;
  token: string;
  lastAction?: 'library' | 'wishlist';
}

export interface VeyviewStatusResponse {
  running: boolean;
  authenticated: boolean;
  version?: string;
  port?: number;
  providers?: {
    tmdb: boolean;
    igdb: boolean;
    rawg: boolean;
  };
  error?: string;
}

export interface SearchResultItem {
  title: string;
  original_title?: string;
  release_year?: number;
  language?: string;
  type: MediaType;
  description?: string;
  poster?: string;
  backdrop?: string;
  external_id: string;
  provider: string;
  alreadyInLibrary: boolean;
  inWishlist: boolean;
  existingMediaId?: string;
  existingStatus?: string;
}

export interface MediaSummary {
  id: string;
  type: MediaType;
  title: string;
  original_title?: string;
  release_year?: number;
  poster?: string;
  backdrop?: string;
  description?: string;
  genres: string[];
  external_ids: Array<{
    id: string;
    media_id: string;
    provider: string;
    external_id: string;
  }>;
}

export interface MediaState {
  media_id: string;
  current_status: string;
  total_watch_play_count: number;
  rewatch_count: number;
  abandoned_count: number;
  currently_watching_playing: boolean;
}

export interface AddMediaResponse {
  added: boolean;
  alreadyExists: boolean;
  inWishlist: boolean;
  matchReason?: 'external_id' | 'title_year_type';
  media: MediaSummary;
  state: MediaState;
  error?: string;
}

export interface DuplicateCheckResponse {
  exists: boolean;
  matchReason?: 'external_id' | 'title_year_type';
  inWishlist: boolean;
  media?: MediaSummary;
  state?: MediaState;
}
