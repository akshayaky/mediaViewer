import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from '../sync/lanTransport';
import { dbService } from './DatabaseService';
import { tmdbProvider } from '../providers/TMDBProvider';
import { igdbProvider } from '../providers/IGDBProvider';
import { searchMediaMetadata } from './MediaSearchService';
import { MetadataSearchOptions, MetadataSearchResult } from '../providers/interfaces';
import { AppSettings, ExternalID, Media, MediaHistory, MediaState, MediaType } from '../types/media';

export const DEFAULT_EXTENSION_API_PORT = 47891;

export interface ExtensionBridgeRequest {
  method: 'GET' | 'POST';
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

export interface ExtensionBridgeResponse {
  status: number;
  headers?: Record<string, string>;
  body: string;
}

interface TauriExtensionIncomingEvent {
  requestId: string;
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

export interface ExtensionMediaSummary {
  id: string;
  type: MediaType;
  title: string;
  original_title?: string;
  release_year?: number;
  poster?: string;
  backdrop?: string;
  description?: string;
  genres: string[];
  external_ids: ExternalID[];
}

export interface ExtensionSearchResultItem extends MetadataSearchResult {
  alreadyInLibrary: boolean;
  inWishlist: boolean;
  existingMediaId?: string;
  existingStatus?: string;
}

export interface ExtensionBridgeDeps {
  getSettings: () => Promise<AppSettings>;
  getMediaById: (id: string) => Promise<Media | null>;
  getMediaByExternalId: (provider: string, externalId: string) => Promise<Media | null>;
  findSuspectedDuplicates: (title: string, releaseYear?: number) => Promise<Media[]>;
  saveMedia: (media: Media) => Promise<void>;
  saveHistory: (history: MediaHistory) => Promise<void>;
  getHistoryForMedia: (mediaId: string) => Promise<MediaHistory[]>;
  getMediaState: (mediaId: string) => Promise<MediaState>;
  searchMetadata: (query: string, type: MediaType, options?: MetadataSearchOptions) => Promise<MetadataSearchResult[]>;
  getTmdbDetails: (externalId: string) => Promise<Partial<Media>>;
  getTmdbExternalIds: (mediaType: 'movie' | 'tv', tmdbId: string) => Promise<{ imdb_id?: string; tvdb_id?: number }>;
  findTmdbByImdbId: (imdbId: string) => Promise<MetadataSearchResult[]>;
  getTmdbById: (mediaType: 'movie' | 'tv', tmdbId: string) => Promise<MetadataSearchResult | null>;
  getIgdbDetails: (externalId: string) => Promise<Partial<Media>>;
  findIgdbByExternalOrSlug: (opts: { igdbId?: string; igdbSlug?: string; steamAppId?: string }) => Promise<MetadataSearchResult[]>;
  getPort: () => number | null;
  notifyLibraryUpdated: () => void;
  openMediaInApp: (media: Media) => Promise<void>;
}

function generateSecureTokenHex(bytesLength = 32): string {
  const bytes = new Uint8Array(bytesLength);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeExtensionMediaType(raw?: string | null): MediaType | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned === 'all') return undefined;
  if (cleaned === 'film' || cleaned === 'movie' || cleaned === 'movies') return 'Film';
  if (cleaned === 'tv series' || cleaned === 'tv' || cleaned === 'series' || cleaned === 'show' || cleaned === 'tv_show' || cleaned === 'tvshow') {
    return 'TV Series';
  }
  if (cleaned === 'videogame' || cleaned === 'video_game' || cleaned === 'video game' || cleaned === 'game' || cleaned === 'games') {
    return 'VideoGame';
  }
  return undefined;
}

function normalizeTitleForComparison(title: string): string {
  return title.toLowerCase().replace(/[\W_]+/g, ' ').trim();
}

function jsonResponse(status: number, payload: unknown): ExtensionBridgeResponse {
  return {
    status,
    body: JSON.stringify(payload),
  };
}

function parseJsonBody(raw: string): Record<string, any> | null {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
    return null;
  } catch {
    return null;
  }
}

function summarizeMedia(media: Media): ExtensionMediaSummary {
  return {
    id: media.id,
    type: media.type,
    title: media.title,
    original_title: media.original_title,
    release_year: media.release_year,
    poster: media.poster,
    backdrop: media.backdrop,
    description: media.description,
    genres: media.genres || [],
    external_ids: media.external_ids || [],
  };
}

function isMediaInWishlist(history: MediaHistory[]): boolean {
  return history.some(h => h.status === 'Planned' && h.context === 'Wishlist');
}

function collectExternalIdRefs(input: {
  provider?: string;
  externalId?: string;
  externalIds?: Array<{ provider?: string; externalId?: string }>;
  imdbId?: string;
  tmdbId?: string;
  tmdbType?: string;
  igdbId?: string;
  steamAppId?: string;
}): Array<{ provider: string; externalId: string }> {
  const refs: Array<{ provider: string; externalId: string }> = [];
  const seen = new Set<string>();

  const pushRef = (provider?: string, externalId?: string) => {
    const p = provider?.trim();
    const id = externalId?.trim();
    if (!p || !id) return;
    const key = `${p.toLowerCase()}:${id.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ provider: p, externalId: id });
    }
  };

  if (Array.isArray(input.externalIds)) {
    for (const item of input.externalIds) {
      pushRef(item?.provider, item?.externalId);
    }
  }
  pushRef(input.provider, input.externalId);

  if (input.imdbId && /^tt\d+$/i.test(input.imdbId.trim())) {
    pushRef('IMDb', input.imdbId.trim().toLowerCase());
  }
  if (input.tmdbId && /^\d+$/.test(String(input.tmdbId).trim())) {
    const prefix = input.tmdbType === 'tv' ? 'tv' : input.tmdbType === 'movie' ? 'movie' : undefined;
    if (prefix) {
      pushRef('TMDB', `${prefix}:${String(input.tmdbId).trim()}`);
    } else {
      pushRef('TMDB', `movie:${String(input.tmdbId).trim()}`);
      pushRef('TMDB', `tv:${String(input.tmdbId).trim()}`);
    }
  }
  if (input.igdbId) {
    const cleanIgdb = String(input.igdbId).replace(/^igdb:/i, '').trim();
    if (/^\d+$/.test(cleanIgdb)) {
      pushRef('IGDB', `igdb:${cleanIgdb}`);
    }
  }
  if (input.steamAppId && /^\d+$/.test(String(input.steamAppId).trim())) {
    pushRef('Steam', String(input.steamAppId).trim());
  }

  return refs;
}

export function createExtensionRequestHandler(deps: ExtensionBridgeDeps) {
  async function findExistingMatch(params: {
    externalIds?: Array<{ provider: string; externalId: string }>;
    title?: string;
    releaseYear?: number;
    type?: MediaType;
  }): Promise<{ media: Media; matchReason: 'external_id' | 'title_year_type'; state: MediaState; inWishlist: boolean } | null> {
    for (const ref of params.externalIds || []) {
      const found = await deps.getMediaByExternalId(ref.provider, ref.externalId);
      if (found) {
        const [history, state] = await Promise.all([
          deps.getHistoryForMedia(found.id),
          deps.getMediaState(found.id),
        ]);
        return {
          media: found,
          matchReason: 'external_id',
          state,
          inWishlist: isMediaInWishlist(history),
        };
      }
    }

    if (params.title && params.title.trim()) {
      const suspected = await deps.findSuspectedDuplicates(params.title.trim(), params.releaseYear);
      const targetNorm = normalizeTitleForComparison(params.title);
      const matched = suspected.find(item => {
        if (params.type && item.type !== params.type) return false;
        const itemNorm = normalizeTitleForComparison(item.title);
        const origNorm = item.original_title ? normalizeTitleForComparison(item.original_title) : '';
        const titleMatches = itemNorm === targetNorm || (origNorm !== '' && origNorm === targetNorm);
        if (!titleMatches) {
          // Allow near-match only when year AND type both match cleanly.
          if (!params.releaseYear || item.release_year !== params.releaseYear) {
            return false;
          }
        }
        if (params.releaseYear && item.release_year && item.release_year !== params.releaseYear) {
          return false;
        }
        return true;
      });

      if (matched) {
        const [history, state] = await Promise.all([
          deps.getHistoryForMedia(matched.id),
          deps.getMediaState(matched.id),
        ]);
        return {
          media: matched,
          matchReason: 'title_year_type',
          state,
          inWishlist: isMediaInWishlist(history),
        };
      }
    }

    return null;
  }

  async function annotateCandidates(
    candidates: MetadataSearchResult[],
    extraHints?: { imdbId?: string; steamAppId?: string }
  ): Promise<ExtensionSearchResultItem[]> {
    const seen = new Set<string>();
    const annotated: ExtensionSearchResultItem[] = [];

    for (const candidate of candidates) {
      const dedupeKey = `${candidate.provider}:${candidate.external_id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const refs = collectExternalIdRefs({
        provider: candidate.provider,
        externalId: candidate.external_id,
        imdbId: extraHints?.imdbId,
        steamAppId: candidate.type === 'VideoGame' ? extraHints?.steamAppId : undefined,
      });

      const match = await findExistingMatch({
        externalIds: refs,
        title: candidate.title,
        releaseYear: candidate.release_year,
        type: candidate.type,
      });

      annotated.push({
        ...candidate,
        alreadyInLibrary: Boolean(match),
        inWishlist: match?.inWishlist ?? false,
        existingMediaId: match?.media.id,
        existingStatus: match?.state.current_status,
      });
    }

    return annotated;
  }

  async function resolveCandidatesFromPayload(payload: Record<string, any>): Promise<{
    candidates: MetadataSearchResult[];
    strategy: string;
  }> {
    const mediaType = normalizeExtensionMediaType(payload.type);
    const title = typeof payload.title === 'string' ? payload.title.trim() : '';
    const rawYear = payload.releaseYear ?? payload.year;
    const releaseYear = typeof rawYear === 'number' && Number.isFinite(rawYear)
      ? rawYear
      : typeof rawYear === 'string' && /^\d{4}$/.test(rawYear.trim())
      ? Number.parseInt(rawYear.trim(), 10)
      : undefined;

    const imdbId = typeof payload.imdbId === 'string' ? payload.imdbId.trim() : undefined;
    const tmdbId = payload.tmdbId ? String(payload.tmdbId).trim() : undefined;
    const tmdbType = payload.tmdbType === 'tv' ? 'tv' : payload.tmdbType === 'movie' ? 'movie' : undefined;
    const igdbId = payload.igdbId ? String(payload.igdbId).trim() : undefined;
    const igdbSlug = typeof payload.igdbSlug === 'string' ? payload.igdbSlug.trim() : undefined;
    const steamAppId = payload.steamAppId ? String(payload.steamAppId).trim() : undefined;

    if (tmdbId && tmdbType) {
      const direct = await deps.getTmdbById(tmdbType, tmdbId);
      if (direct) {
        return { candidates: [direct], strategy: 'tmdb_id' };
      }
    }

    if (imdbId && /^tt\d+$/i.test(imdbId)) {
      const imdbMatches = await deps.findTmdbByImdbId(imdbId);
      if (imdbMatches.length > 0) {
        return { candidates: imdbMatches, strategy: 'imdb_id' };
      }
    }

    if (igdbId || igdbSlug || steamAppId) {
      const igdbMatches = await deps.findIgdbByExternalOrSlug({ igdbId, igdbSlug, steamAppId });
      if (igdbMatches.length > 0) {
        return { candidates: igdbMatches, strategy: 'igdb_direct' };
      }
    }

    if (title) {
      const typesToSearch: MediaType[] = mediaType ? [mediaType] : ['Film', 'TV Series', 'VideoGame'];
      const searchOptions: MetadataSearchOptions = releaseYear ? { releaseYear } : {};
      let results = (await Promise.all(
        typesToSearch.map(t => deps.searchMetadata(title, t, searchOptions))
      )).flat();

      // If year-constrained search returned nothing, retry without year filter so user still sees candidates.
      if (results.length === 0 && releaseYear) {
        results = (await Promise.all(
          typesToSearch.map(t => deps.searchMetadata(title, t, {}))
        )).flat();
      }

      return { candidates: results.slice(0, 15), strategy: 'title_search' };
    }

    return { candidates: [], strategy: 'none' };
  }

  async function handleAddOrWishlist(
    payload: Record<string, any>,
    mode: 'library' | 'wishlist'
  ): Promise<ExtensionBridgeResponse> {
    const targetProvider = typeof payload.provider === 'string' ? payload.provider.trim() : '';
    const targetExternalId = typeof payload.externalId === 'string' ? payload.externalId.trim() : '';
    const explicitType = normalizeExtensionMediaType(payload.type);
    const imdbIdHint = typeof payload.imdbId === 'string' && /^tt\d+$/i.test(payload.imdbId.trim())
      ? payload.imdbId.trim().toLowerCase()
      : undefined;
    const steamAppIdHint = payload.steamAppId && /^\d+$/.test(String(payload.steamAppId).trim())
      ? String(payload.steamAppId).trim()
      : undefined;

    let candidate: MetadataSearchResult | null = null;

    if (targetProvider && targetExternalId) {
      const guessedType: MediaType =
        explicitType ??
        (targetProvider.toUpperCase() === 'IGDB' || targetProvider.toUpperCase() === 'RAWG'
          ? 'VideoGame'
          : targetExternalId.startsWith('tv:')
          ? 'TV Series'
          : 'Film');

      candidate = {
        title: typeof payload.title === 'string' ? payload.title.trim() : targetExternalId,
        original_title: typeof payload.originalTitle === 'string' ? payload.originalTitle : undefined,
        release_year: typeof payload.releaseYear === 'number' ? payload.releaseYear : undefined,
        description: typeof payload.description === 'string' ? payload.description : undefined,
        poster: typeof payload.poster === 'string' ? payload.poster : undefined,
        backdrop: typeof payload.backdrop === 'string' ? payload.backdrop : undefined,
        type: guessedType,
        provider: targetProvider,
        external_id: targetExternalId,
      };
    } else {
      const resolved = await resolveCandidatesFromPayload(payload);
      if (resolved.candidates.length > 0) {
        candidate = resolved.candidates[0];
      }
    }

    if (!candidate) {
      const settings = await deps.getSettings();
      const hasTmdb = Boolean(settings.tmdb_api_key?.trim());
      const hasIgdb = Boolean(settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim());
      const missingHint = !hasTmdb && !hasIgdb
        ? ' Configure TMDB / IGDB API keys in Veyview Settings -> Integrations.'
        : '';
      return jsonResponse(422, {
        error: `No matching metadata could be resolved from Veyview providers.${missingHint}`,
      });
    }

    // Fetch full details from the authoritative provider before saving & checking secondary duplicates.
    const isGame = candidate.type === 'VideoGame' || candidate.provider === 'IGDB' || candidate.provider === 'RAWG';
    let details: Partial<Media> = {};
    let resolvedImdbId = imdbIdHint;

    try {
      if (isGame) {
        details = await deps.getIgdbDetails(candidate.external_id);
      } else {
        details = await deps.getTmdbDetails(candidate.external_id);
        if (!resolvedImdbId && (candidate.external_id.startsWith('movie:') || candidate.external_id.startsWith('tv:'))) {
          const tmdbType = candidate.external_id.startsWith('tv:') ? 'tv' : 'movie';
          const ext = await deps.getTmdbExternalIds(tmdbType, candidate.external_id);
          if (ext.imdb_id) {
            resolvedImdbId = ext.imdb_id.toLowerCase();
          }
        }
      }
    } catch (err) {
      console.warn('ExtensionBridge metadata detail enrichment warning:', err);
    }

    const finalTitle = details.title || candidate.title;
    const finalYear = details.release_year ?? candidate.release_year;
    const finalType: MediaType = details.type || candidate.type;

    const dupRefs = collectExternalIdRefs({
      provider: candidate.provider,
      externalId: candidate.external_id,
      imdbId: resolvedImdbId,
      steamAppId: finalType === 'VideoGame' ? steamAppIdHint : undefined,
    });

    const existingMatch = await findExistingMatch({
      externalIds: dupRefs,
      title: finalTitle,
      releaseYear: finalYear,
      type: finalType,
    });

    if (existingMatch) {
      return jsonResponse(200, {
        added: false,
        alreadyExists: true,
        matchReason: existingMatch.matchReason,
        inWishlist: existingMatch.inWishlist,
        media: summarizeMedia(existingMatch.media),
        state: existingMatch.state,
      });
    }

    const now = new Date().toISOString();
    const suffix = Math.random().toString(36).slice(2, 7);
    const mediaId = `media_${Date.now()}_${suffix}`;

    const externalIds: ExternalID[] = dupRefs.map((ref, idx) => ({
      id: `ext_${Date.now()}_${idx}_${suffix}`,
      media_id: mediaId,
      provider: ref.provider,
      external_id: ref.externalId,
    }));

    const media: Media = {
      id: mediaId,
      type: finalType,
      title: finalTitle,
      original_title: details.original_title || candidate.original_title,
      release_year: finalYear,
      language: details.language || candidate.language,
      description: details.description || candidate.description,
      genres: details.genres || [],
      keywords: details.keywords,
      runtime: details.runtime,
      poster: details.poster || candidate.poster,
      backdrop: details.backdrop || candidate.backdrop,
      logo: details.logo,
      publisher: details.publisher,
      publisher_logo: details.publisher_logo,
      developer: details.developer,
      developer_logo: details.developer_logo,
      cast: details.cast,
      seasons: details.seasons,
      metadata_source: details.metadata_source || candidate.provider,
      metadata_refreshed_at: now,
      created_at: now,
      updated_at: now,
      external_ids: externalIds,
    };

    const notes = typeof payload.notes === 'string' && payload.notes.trim() ? payload.notes.trim() : undefined;
    const history: MediaHistory = {
      id: `hist_${Date.now()}_${suffix}`,
      media_id: mediaId,
      status: 'Planned',
      context: mode === 'wishlist' ? 'Wishlist' : undefined,
      thoughts: notes,
      source: 'Extension',
      created_at: now,
      updated_at: now,
    };

    await deps.saveMedia(media);
    await deps.saveHistory(history);
    deps.notifyLibraryUpdated();

    const state = await deps.getMediaState(mediaId);
    return jsonResponse(201, {
      added: true,
      alreadyExists: false,
      inWishlist: mode === 'wishlist',
      media: summarizeMedia(media),
      state,
    });
  }

  return async function handleRequest(req: ExtensionBridgeRequest): Promise<ExtensionBridgeResponse> {
    const queryParams = new URLSearchParams(req.query || '');

    if (req.method === 'GET' && req.path === '/api/status') {
      const settings = await deps.getSettings();
      return jsonResponse(200, {
        running: true,
        authenticated: true,
        version: '1.0.0',
        port: deps.getPort(),
        providers: {
          tmdb: Boolean(settings.tmdb_api_key?.trim()),
          igdb: Boolean(settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim()),
          rawg: Boolean(settings.rawg_api_key?.trim()),
        },
      });
    }

    if (req.method === 'GET' && req.path === '/api/media/search') {
      const q = (queryParams.get('q') || '').trim();
      if (!q) {
        return jsonResponse(400, { error: 'Query parameter "q" is required.' });
      }
      if (q.length > 200) {
        return jsonResponse(400, { error: 'Query parameter "q" is too long.' });
      }

      const rawType = queryParams.get('type');
      const mappedType = normalizeExtensionMediaType(rawType);
      if (rawType && rawType.trim().toLowerCase() !== 'all' && !mappedType) {
        return jsonResponse(400, { error: `Unsupported media type: ${rawType}` });
      }

      const yearParam = queryParams.get('year');
      const releaseYear = yearParam && /^\d{4}$/.test(yearParam.trim())
        ? Number.parseInt(yearParam.trim(), 10)
        : undefined;

      const typesToSearch: MediaType[] = mappedType ? [mappedType] : ['Film', 'TV Series', 'VideoGame'];
      const rawResults = (await Promise.all(
        typesToSearch.map(t => deps.searchMetadata(q, t, releaseYear ? { releaseYear } : {}))
      )).flat();

      const results = await annotateCandidates(rawResults.slice(0, 24));
      const settings = await deps.getSettings();
      return jsonResponse(200, {
        query: q,
        type: mappedType || 'all',
        results,
        providers: {
          tmdb: Boolean(settings.tmdb_api_key?.trim()),
          igdb: Boolean(settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim()),
          rawg: Boolean(settings.rawg_api_key?.trim()),
        },
      });
    }

    if (req.method === 'GET' && req.path === '/api/media/item') {
      const id = (queryParams.get('id') || '').trim();
      const provider = (queryParams.get('provider') || '').trim();
      const externalId = (queryParams.get('externalId') || '').trim();

      let media: Media | null = null;
      if (id) {
        media = await deps.getMediaById(id);
      } else if (provider && externalId) {
        media = await deps.getMediaByExternalId(provider, externalId);
      } else {
        return jsonResponse(400, { error: 'Provide either "id" or "provider" + "externalId".' });
      }

      if (!media) {
        return jsonResponse(404, { error: 'Media item not found.' });
      }

      const [history, state] = await Promise.all([
        deps.getHistoryForMedia(media.id),
        deps.getMediaState(media.id),
      ]);
      return jsonResponse(200, {
        media: summarizeMedia(media),
        state,
        inWishlist: isMediaInWishlist(history),
      });
    }

    if (req.method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed' });
    }

    const body = parseJsonBody(req.body);
    if (!body) {
      return jsonResponse(400, { error: 'Request body must be a valid JSON object.' });
    }

    if (req.path === '/api/media/resolve') {
      const { candidates, strategy } = await resolveCandidatesFromPayload(body);
      const imdbId = typeof body.imdbId === 'string' ? body.imdbId.trim() : undefined;
      const steamAppId = body.steamAppId ? String(body.steamAppId).trim() : undefined;
      const annotated = await annotateCandidates(candidates, { imdbId, steamAppId });
      const settings = await deps.getSettings();

      return jsonResponse(200, {
        strategy,
        results: annotated,
        providers: {
          tmdb: Boolean(settings.tmdb_api_key?.trim()),
          igdb: Boolean(settings.twitch_client_id?.trim() && settings.twitch_client_secret?.trim()),
          rawg: Boolean(settings.rawg_api_key?.trim()),
        },
      });
    }

    if (req.path === '/api/media/check') {
      const externalIds = collectExternalIdRefs(body);
      const title = typeof body.title === 'string' ? body.title.trim() : undefined;
      const rawYear = body.releaseYear ?? body.year;
      const releaseYear = typeof rawYear === 'number' && Number.isFinite(rawYear) ? rawYear : undefined;
      const type = normalizeExtensionMediaType(body.type);

      if (externalIds.length === 0 && !title) {
        return jsonResponse(400, { error: 'Provide externalIds or title to check for duplicates.' });
      }

      const existing = await findExistingMatch({ externalIds, title, releaseYear, type });
      if (!existing) {
        return jsonResponse(200, { exists: false, inWishlist: false });
      }

      return jsonResponse(200, {
        exists: true,
        matchReason: existing.matchReason,
        inWishlist: existing.inWishlist,
        media: summarizeMedia(existing.media),
        state: existing.state,
      });
    }

    if (req.path === '/api/media/add') {
      return handleAddOrWishlist(body, 'library');
    }

    if (req.path === '/api/media/wishlist') {
      return handleAddOrWishlist(body, 'wishlist');
    }

    if (req.path === '/api/media/open') {
      const mediaId = typeof body.mediaId === 'string' ? body.mediaId.trim() : '';
      if (!mediaId) {
        return jsonResponse(400, { error: 'Field "mediaId" is required.' });
      }
      const media = await deps.getMediaById(mediaId);
      if (!media) {
        return jsonResponse(404, { error: 'Media item not found.' });
      }
      await deps.openMediaInApp(media);
      return jsonResponse(200, { ok: true, mediaId: media.id });
    }

    return jsonResponse(404, { error: 'Unknown extension endpoint' });
  };
}

export class ExtensionBridgeService {
  private unlisten: UnlistenFn | null = null;
  private activePort: number | null = null;
  private openMediaCallback: ((media: Media) => void) | null = null;
  private readonly handleRequest: (req: ExtensionBridgeRequest) => Promise<ExtensionBridgeResponse>;

  constructor() {
    this.handleRequest = createExtensionRequestHandler({
      getSettings: () => dbService.getSettings(),
      getMediaById: id => dbService.getMediaById(id),
      getMediaByExternalId: (provider, extId) => dbService.getMediaByExternalId(provider, extId),
      findSuspectedDuplicates: (title, year) => dbService.findSuspectedDuplicates(title, year),
      saveMedia: media => dbService.saveMedia(media),
      saveHistory: history => dbService.saveHistory(history),
      getHistoryForMedia: mediaId => dbService.getHistoryForMedia(mediaId),
      getMediaState: mediaId => dbService.getMediaState(mediaId),
      searchMetadata: (query, type, options) => searchMediaMetadata(query, type, options),
      getTmdbDetails: externalId => tmdbProvider.getMediaDetails(externalId),
      getTmdbExternalIds: (mediaType, tmdbId) => tmdbProvider.getExternalIds(mediaType, tmdbId),
      findTmdbByImdbId: imdbId => tmdbProvider.findByImdbId(imdbId),
      getTmdbById: (mediaType, tmdbId) => tmdbProvider.getSearchResultById(mediaType, tmdbId),
      getIgdbDetails: externalId => igdbProvider.getMediaDetails(externalId),
      findIgdbByExternalOrSlug: opts => igdbProvider.findByExternalOrSlug(opts),
      getPort: () => this.activePort,
      notifyLibraryUpdated: () => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('library-scanned'));
        }
      },
      openMediaInApp: async media => {
        if (isTauriRuntime()) {
          await invoke('extension_focus_main_window');
        }
        if (this.openMediaCallback) {
          this.openMediaCallback(media);
        }
      },
    });
  }

  public getActivePort(): number | null {
    return this.activePort;
  }

  public setOpenMediaCallback(cb: ((media: Media) => void) | null): void {
    this.openMediaCallback = cb;
  }

  public async getOrCreateToken(): Promise<string> {
    const settings = await dbService.getSettings();
    const existing = settings.extension_api_token?.trim();
    if (existing && existing.length >= 16) {
      return existing;
    }
    const token = generateSecureTokenHex(32);
    await dbService.saveSetting('extension_api_token', token);
    return token;
  }

  public async regenerateToken(): Promise<string> {
    const token = generateSecureTokenHex(32);
    await dbService.saveSetting('extension_api_token', token);
    if (isTauriRuntime()) {
      await invoke('extension_server_set_token', { token });
    }
    return token;
  }

  public async start(onOpenMedia?: (media: Media) => void): Promise<number | null> {
    if (onOpenMedia) {
      this.openMediaCallback = onOpenMedia;
    }
    if (!isTauriRuntime()) {
      return null;
    }

    const token = await this.getOrCreateToken();
    const settings = await dbService.getSettings();
    const preferredPort = settings.extension_api_port || DEFAULT_EXTENSION_API_PORT;

    if (!this.unlisten) {
      this.unlisten = await listen<TauriExtensionIncomingEvent>(
        'extension:incoming-request',
        async event => {
          const payload = event.payload;
          let response: ExtensionBridgeResponse;
          try {
            response = await this.handleRequest({
              method: payload.method.toUpperCase() === 'GET' ? 'GET' : 'POST',
              path: payload.path,
              query: payload.query || '',
              headers: payload.headers || {},
              body: payload.body || '',
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Internal extension bridge error';
            response = jsonResponse(500, { error: msg });
          }

          try {
            await invoke('extension_server_respond', {
              requestId: payload.requestId,
              status: response.status,
              body: response.body,
              headers: response.headers ?? null,
            });
          } catch {
            // Request may have timed out or closed before JS responded.
          }
        }
      );
    }

    const port = await invoke<number>('extension_server_start', {
      token,
      preferredPort,
    });
    this.activePort = port;
    return port;
  }

  public async stop(): Promise<void> {
    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }
    if (isTauriRuntime()) {
      try {
        await invoke('extension_server_stop');
      } catch {
        // Ignore shutdown errors
      }
    }
    this.activePort = null;
  }
}

export const extensionBridgeService = new ExtensionBridgeService();
