import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockTauriDatabase } from './tauriSqlMock';

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { loadTauriSqlMock } = await import('./tauriSqlMock');
  return { default: { load: loadTauriSqlMock } };
});

import { dbService } from '../services/DatabaseService';
import {
  createExtensionRequestHandler,
  ExtensionBridgeDeps,
} from '../services/ExtensionBridgeService';
import { Media } from '../types/media';

function createTestDeps(overrides: Partial<ExtensionBridgeDeps> = {}): {
  deps: ExtensionBridgeDeps;
  openedMedia: Media[];
  notifyCount: { value: number };
} {
  const openedMedia: Media[] = [];
  const notifyCount = { value: 0 };

  const deps: ExtensionBridgeDeps = {
    getSettings: () =>
      Promise.resolve({
        tmdb_api_key: 'test-tmdb-key',
        twitch_client_id: 'test-twitch-id',
        twitch_client_secret: 'test-twitch-secret',
      }),
    getMediaById: id => dbService.getMediaById(id),
    getMediaByExternalId: (provider, extId) => dbService.getMediaByExternalId(provider, extId),
    findSuspectedDuplicates: (title, year) => dbService.findSuspectedDuplicates(title, year),
    saveMedia: media => dbService.saveMedia(media),
    saveHistory: history => dbService.saveHistory(history),
    getHistoryForMedia: mediaId => dbService.getHistoryForMedia(mediaId),
    getMediaState: mediaId => dbService.getMediaState(mediaId),
    searchMetadata: async (query, type) => {
      if (type === 'Film') {
        return [
          {
            title: 'Interstellar',
            release_year: 2014,
            type: 'Film',
            description: 'Space epic',
            poster: 'https://image.tmdb.org/t/p/w500/interstellar.jpg',
            external_id: 'movie:157336',
            provider: 'TMDB',
          },
        ];
      }
      if (type === 'TV Series') {
        return [
          {
            title: `${query} Series`,
            release_year: 2020,
            type: 'TV Series',
            external_id: 'tv:999',
            provider: 'TMDB',
          },
        ];
      }
      return [
        {
          title: 'Elden Ring',
          release_year: 2022,
          type: 'VideoGame',
          poster: 'https://images.igdb.com/igdb/image/upload/t_cover_big/er.jpg',
          external_id: 'igdb:119133',
          provider: 'IGDB',
        },
      ];
    },
    getTmdbDetails: async extId => {
      if (extId === 'tv:1396') {
        return {
          title: 'Breaking Bad',
          type: 'TV Series',
          release_year: 2008,
          genres: ['Drama', 'Crime'],
          seasons: [
            {
              season_number: 1,
              name: 'Season 1',
              episode_count: 7,
              episodes: [{ episode_number: 1, name: 'Pilot' }],
            },
          ],
          metadata_source: 'TMDB',
        };
      }
      return {
        title: 'Interstellar',
        type: 'Film',
        release_year: 2014,
        genres: ['Adventure', 'Drama', 'Science Fiction'],
        runtime: 169,
        poster: 'https://image.tmdb.org/t/p/w500/interstellar.jpg',
        backdrop: 'https://image.tmdb.org/t/p/w1280/interstellar_bg.jpg',
        metadata_source: 'TMDB',
      };
    },
    getTmdbExternalIds: async (_mediaType, tmdbId) => {
      if (tmdbId.includes('157336')) return { imdb_id: 'tt0816692' };
      if (tmdbId.includes('1396')) return { imdb_id: 'tt0903747' };
      return {};
    },
    findTmdbByImdbId: async imdbId => {
      if (imdbId === 'tt0816692') {
        return [
          {
            title: 'Interstellar',
            release_year: 2014,
            type: 'Film',
            external_id: 'movie:157336',
            provider: 'TMDB',
          },
        ];
      }
      return [];
    },
    getTmdbById: async (mediaType, tmdbId) => {
      if (mediaType === 'tv' && tmdbId === '1396') {
        return {
          title: 'Breaking Bad',
          release_year: 2008,
          type: 'TV Series',
          external_id: 'tv:1396',
          provider: 'TMDB',
        };
      }
      return null;
    },
    getIgdbDetails: async () => ({
      title: 'Elden Ring',
      type: 'VideoGame',
      release_year: 2022,
      genres: ['Role-playing (RPG)', 'Adventure'],
      developer: 'FromSoftware',
      publisher: 'Bandai Namco Entertainment',
      poster: 'https://images.igdb.com/igdb/image/upload/t_cover_big/er.jpg',
      metadata_source: 'IGDB',
    }),
    findIgdbByExternalOrSlug: async opts => {
      if (opts.steamAppId === '1245620' || opts.igdbSlug === 'elden-ring') {
        return [
          {
            title: 'Elden Ring',
            release_year: 2022,
            type: 'VideoGame',
            external_id: 'igdb:119133',
            provider: 'IGDB',
          },
        ];
      }
      return [];
    },
    getPort: () => 47891,
    notifyLibraryUpdated: () => {
      notifyCount.value += 1;
    },
    openMediaInApp: async media => {
      openedMedia.push(media);
    },
    ...overrides,
  };

  return { deps, openedMedia, notifyCount };
}

describe('ExtensionBridgeService HTTP Request Handler', () => {
  beforeEach(async () => {
    await dbService.init();
    resetMockTauriDatabase();
  });

  it('returns status with provider configuration flags', async () => {
    const { deps } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const res = await handler({
      method: 'GET',
      path: '/api/status',
      query: '',
      headers: {},
      body: '',
    });

    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body).toMatchObject({
      running: true,
      authenticated: true,
      port: 47891,
      providers: { tmdb: true, igdb: true, rawg: false },
    });
  });

  it('searches metadata and validates query parameters', async () => {
    const { deps } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const bad = await handler({
      method: 'GET',
      path: '/api/media/search',
      query: 'q=',
      headers: {},
      body: '',
    });
    expect(bad.status).toBe(400);

    const ok = await handler({
      method: 'GET',
      path: '/api/media/search',
      query: 'q=Interstellar&type=movie',
      headers: {},
      body: '',
    });
    expect(ok.status).toBe(200);
    const parsed = JSON.parse(ok.body);
    expect(parsed.type).toBe('Film');
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].external_id).toBe('movie:157336');
    expect(parsed.results[0].alreadyInLibrary).toBe(false);
  });

  it('resolves IMDb, TMDB, and Steam/IGDB identifiers', async () => {
    const { deps } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const imdbRes = await handler({
      method: 'POST',
      path: '/api/media/resolve',
      query: '',
      headers: {},
      body: JSON.stringify({ imdbId: 'tt0816692' }),
    });
    expect(JSON.parse(imdbRes.body).strategy).toBe('imdb_id');
    expect(JSON.parse(imdbRes.body).results[0].title).toBe('Interstellar');

    const tmdbRes = await handler({
      method: 'POST',
      path: '/api/media/resolve',
      query: '',
      headers: {},
      body: JSON.stringify({ tmdbType: 'tv', tmdbId: '1396' }),
    });
    expect(JSON.parse(tmdbRes.body).strategy).toBe('tmdb_id');
    expect(JSON.parse(tmdbRes.body).results[0].type).toBe('TV Series');

    const steamRes = await handler({
      method: 'POST',
      path: '/api/media/resolve',
      query: '',
      headers: {},
      body: JSON.stringify({ steamAppId: '1245620' }),
    });
    expect(JSON.parse(steamRes.body).strategy).toBe('igdb_direct');
    expect(JSON.parse(steamRes.body).results[0].external_id).toBe('igdb:119133');
  });

  it('adds movie to library, stores TMDB+IMDb external IDs, and prevents duplicates', async () => {
    const { deps, notifyCount } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const addRes = await handler({
      method: 'POST',
      path: '/api/media/add',
      query: '',
      headers: {},
      body: JSON.stringify({
        provider: 'TMDB',
        externalId: 'movie:157336',
        type: 'Film',
      }),
    });

    expect(addRes.status).toBe(201);
    const addedBody = JSON.parse(addRes.body);
    expect(addedBody.added).toBe(true);
    expect(addedBody.alreadyExists).toBe(false);
    expect(addedBody.media.title).toBe('Interstellar');
    expect(notifyCount.value).toBe(1);

    // Verify IMDb ID was captured too
    const byImdb = await dbService.getMediaByExternalId('IMDb', 'tt0816692');
    expect(byImdb?.id).toBe(addedBody.media.id);

    // Duplicate attempt by IMDb ID must not create a second record
    const dupRes = await handler({
      method: 'POST',
      path: '/api/media/add',
      query: '',
      headers: {},
      body: JSON.stringify({
        imdbId: 'tt0816692',
        title: 'Interstellar',
        type: 'Film',
        releaseYear: 2014,
      }),
    });
    expect(dupRes.status).toBe(200);
    const dupBody = JSON.parse(dupRes.body);
    expect(dupBody.added).toBe(false);
    expect(dupBody.alreadyExists).toBe(true);
    expect(dupBody.media.id).toBe(addedBody.media.id);

    const allMedia = await dbService.getAllMedia();
    expect(allMedia).toHaveLength(1);
  });

  it('adds TV show as a single parent entry and preserves IGDB game metadata + wishlist context', async () => {
    const { deps } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const tvRes = await handler({
      method: 'POST',
      path: '/api/media/add',
      query: '',
      headers: {},
      body: JSON.stringify({ tmdbType: 'tv', tmdbId: '1396' }),
    });
    expect(tvRes.status).toBe(201);
    const tvBody = JSON.parse(tvRes.body);
    expect(tvBody.media.type).toBe('TV Series');
    const savedTv = await dbService.getMediaById(tvBody.media.id);
    expect(savedTv?.seasons).toHaveLength(1);

    const wishGameRes = await handler({
      method: 'POST',
      path: '/api/media/wishlist',
      query: '',
      headers: {},
      body: JSON.stringify({ steamAppId: '1245620' }),
    });
    expect(wishGameRes.status).toBe(201);
    const wishBody = JSON.parse(wishGameRes.body);
    expect(wishBody.inWishlist).toBe(true);

    const savedGame = await dbService.getMediaById(wishBody.media.id);
    expect(savedGame?.developer).toBe('FromSoftware');
    expect(savedGame?.publisher).toBe('Bandai Namco Entertainment');
    expect(savedGame?.metadata_source).toBe('IGDB');

    const history = await dbService.getHistoryForMedia(wishBody.media.id);
    expect(history[0]?.status).toBe('Planned');
    expect(history[0]?.context).toBe('Wishlist');

    // Only 2 canonical rows (1 TV show + 1 game)
    expect(await dbService.getAllMedia()).toHaveLength(2);
  });

  it('checks secondary duplicates by normalized title, year, and type without false positives across years', async () => {
    const { deps } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    await dbService.saveMedia({
      id: 'm_dune_2021',
      type: 'Film',
      title: 'Dune',
      release_year: 2021,
      genres: ['Sci-Fi'],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const sameYear = await handler({
      method: 'POST',
      path: '/api/media/check',
      query: '',
      headers: {},
      body: JSON.stringify({ title: 'Dune!', releaseYear: 2021, type: 'Film' }),
    });
    expect(JSON.parse(sameYear.body).exists).toBe(true);
    expect(JSON.parse(sameYear.body).matchReason).toBe('title_year_type');

    const diffYear = await handler({
      method: 'POST',
      path: '/api/media/check',
      query: '',
      headers: {},
      body: JSON.stringify({ title: 'Dune', releaseYear: 1984, type: 'Film' }),
    });
    expect(JSON.parse(diffYear.body).exists).toBe(false);
  });

  it('opens existing media in Veyview and rejects malformed JSON', async () => {
    const { deps, openedMedia } = createTestDeps();
    const handler = createExtensionRequestHandler(deps);

    const addRes = await handler({
      method: 'POST',
      path: '/api/media/add',
      query: '',
      headers: {},
      body: JSON.stringify({ provider: 'TMDB', externalId: 'movie:157336', type: 'Film' }),
    });
    const mediaId = JSON.parse(addRes.body).media.id;

    const openRes = await handler({
      method: 'POST',
      path: '/api/media/open',
      query: '',
      headers: {},
      body: JSON.stringify({ mediaId }),
    });
    expect(openRes.status).toBe(200);
    expect(openedMedia).toHaveLength(1);
    expect(openedMedia[0].id).toBe(mediaId);

    const badJson = await handler({
      method: 'POST',
      path: '/api/media/check',
      query: '',
      headers: {},
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);
  });
});
