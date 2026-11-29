import {
  AddMediaResponse,
  DetectedCandidateHint,
  DetectedPageMedia,
  DuplicateCheckResponse,
  MediaType,
  SearchResultItem,
  SearchTypeFilter,
  VeyviewStatusResponse,
} from '../types/media';
import { DEFAULT_VEYVIEW_PORT } from './storage';

export class VeyviewConnectionError extends Error {
  public readonly kind: 'offline' | 'unauthorized' | 'http';
  public readonly status?: number;

  constructor(message: string, kind: 'offline' | 'unauthorized' | 'http', status?: number) {
    super(message);
    this.name = 'VeyviewConnectionError';
    this.kind = kind;
    this.status = status;
  }
}

export interface SearchApiResponse {
  query: string;
  type: MediaType | 'all';
  results: SearchResultItem[];
  providers: {
    tmdb: boolean;
    igdb: boolean;
    rawg: boolean;
  };
}

export interface ResolveApiResponse {
  strategy: string;
  results: SearchResultItem[];
  providers: {
    tmdb: boolean;
    igdb: boolean;
    rawg: boolean;
  };
}

export class VeyviewClient {
  private port: number;
  private token: string;

  constructor(port = DEFAULT_VEYVIEW_PORT, token = '') {
    this.port = port;
    this.token = token.trim();
  }

  public configure(port: number, token: string): void {
    this.port = port > 0 ? port : DEFAULT_VEYVIEW_PORT;
    this.token = token.trim();
  }

  private getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    timeoutMs = 15000
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = {};
    if (this.token) {
      headers['X-Veyview-Token'] = this.token;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let res: Response;
    try {
      res = await fetch(`${this.getBaseUrl()}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch {
      throw new VeyviewConnectionError(
        'Veyview desktop app is not running or unreachable on 127.0.0.1.',
        'offline'
      );
    } finally {
      clearTimeout(timer);
    }

    let parsed: any = {};
    try {
      parsed = await res.json();
    } catch {
      parsed = {};
    }

    if (res.status === 401) {
      throw new VeyviewConnectionError(
        parsed?.error || 'Invalid or missing extension authentication token.',
        'unauthorized',
        401
      );
    }

    if (!res.ok) {
      throw new VeyviewConnectionError(
        parsed?.error || `Veyview returned HTTP ${res.status}`,
        'http',
        res.status
      );
    }

    return parsed as T;
  }

  public async getStatus(): Promise<VeyviewStatusResponse> {
    return this.request<VeyviewStatusResponse>('GET', '/api/status', undefined, 3500);
  }

  public async searchMedia(query: string, type: SearchTypeFilter = 'all'): Promise<SearchApiResponse> {
    const params = new URLSearchParams({ q: query.trim(), type });
    return this.request<SearchApiResponse>('GET', `/api/media/search?${params.toString()}`);
  }

  public async resolvePageMedia(
    input: Partial<DetectedPageMedia> | DetectedCandidateHint
  ): Promise<ResolveApiResponse> {
    return this.request<ResolveApiResponse>('POST', '/api/media/resolve', {
      title: input.title,
      type: input.type,
      releaseYear: input.releaseYear,
      imdbId: input.imdbId,
      tmdbId: input.tmdbId,
      tmdbType: input.tmdbType,
      igdbId: 'igdbId' in input ? input.igdbId : undefined,
      igdbSlug: input.igdbSlug,
      steamAppId: input.steamAppId,
      poster: input.poster,
    });
  }

  public async checkDuplicate(params: {
    provider?: string;
    externalId?: string;
    imdbId?: string;
    tmdbId?: string;
    tmdbType?: 'movie' | 'tv';
    igdbId?: string;
    steamAppId?: string;
    title?: string;
    releaseYear?: number;
    type?: MediaType;
  }): Promise<DuplicateCheckResponse> {
    return this.request<DuplicateCheckResponse>('POST', '/api/media/check', params);
  }

  public async addToLibrary(payload: {
    provider?: string;
    externalId?: string;
    title?: string;
    type?: MediaType;
    releaseYear?: number;
    poster?: string;
    backdrop?: string;
    description?: string;
    imdbId?: string;
    tmdbId?: string;
    tmdbType?: 'movie' | 'tv';
    igdbSlug?: string;
    steamAppId?: string;
    notes?: string;
  }): Promise<AddMediaResponse> {
    return this.request<AddMediaResponse>('POST', '/api/media/add', payload);
  }

  public async addToWishlist(payload: {
    provider?: string;
    externalId?: string;
    title?: string;
    type?: MediaType;
    releaseYear?: number;
    poster?: string;
    backdrop?: string;
    description?: string;
    imdbId?: string;
    tmdbId?: string;
    tmdbType?: 'movie' | 'tv';
    igdbSlug?: string;
    steamAppId?: string;
    notes?: string;
  }): Promise<AddMediaResponse> {
    return this.request<AddMediaResponse>('POST', '/api/media/wishlist', payload);
  }

  public async openInVeyview(mediaId: string): Promise<{ ok: boolean; mediaId: string }> {
    return this.request<{ ok: boolean; mediaId: string }>('POST', '/api/media/open', { mediaId });
  }
}
