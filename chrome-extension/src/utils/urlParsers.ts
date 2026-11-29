import { MediaType } from '../types/media';

export function extractYearFromText(text?: string | null): number | undefined {
  if (!text) return undefined;
  const matches = text.match(/\b(19\d{2}|20\d{2})\b/g);
  if (!matches || matches.length === 0) return undefined;
  const parsed = Number.parseInt(matches[0], 10);
  if (parsed >= 1900 && parsed <= 2099) {
    return parsed;
  }
  return undefined;
}

export function cleanTrailingSiteTitle(raw: string): string {
  return raw
    .replace(/\s*[-–—|]\s*(IMDb|The Movie Database \(TMDB\)|TMDB|IGDB\.com|IGDB|Wikipedia)\s*$/i, '')
    .replace(/\s+on\s+Steam\s*$/i, '')
    .replace(/^Save\s+\d+%\s+on\s+/i, '')
    .replace(/\s*\(\d{4}\)\s*$/i, '')
    .trim();
}

export function cleanWikipediaTitle(raw: string): string {
  return raw
    .replace(/\s*[-–—]\s*Wikipedia\s*$/i, '')
    .replace(/\s*\((?:\d{4}\s+)?(?:film|TV series|television series|miniseries|video game|anime)\)\s*$/i, '')
    .trim();
}

export function cleanGoogleQuery(rawQuery: string): string {
  return rawQuery
    .replace(/\b(movie|film|tv show|tv series|series|show|video game|game|imdb|tmdb|steam|igdb|wikipedia|cast|release date|trailer|watch online|review|reviews)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParsedProviderUrl {
  site: 'imdb' | 'tmdb' | 'steam' | 'igdb' | 'wikipedia' | 'google' | 'unknown';
  imdbId?: string;
  tmdbId?: string;
  tmdbType?: 'movie' | 'tv';
  steamAppId?: string;
  igdbSlug?: string;
  googleQuery?: string;
  defaultType?: MediaType;
}

export function parseMediaUrl(rawUrl: string): ParsedProviderUrl {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { site: 'unknown' };
  }

  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (host === 'imdb.com' || host.endsWith('.imdb.com')) {
    const match = path.match(/\/title\/(tt\d+)/i);
    return {
      site: 'imdb',
      imdbId: match ? match[1].toLowerCase() : undefined,
    };
  }

  if (host === 'themoviedb.org' || host.endsWith('.themoviedb.org')) {
    const match = path.match(/^\/(movie|tv)\/(\d+)/i);
    if (match) {
      const tmdbType = match[1].toLowerCase() === 'tv' ? 'tv' : 'movie';
      return {
        site: 'tmdb',
        tmdbType,
        tmdbId: match[2],
        defaultType: tmdbType === 'tv' ? 'TV Series' : 'Film',
      };
    }
    return { site: 'tmdb' };
  }

  if (host === 'store.steampowered.com') {
    const match = path.match(/\/app\/(\d+)/i);
    return {
      site: 'steam',
      steamAppId: match ? match[1] : undefined,
      defaultType: 'VideoGame',
    };
  }

  if (host === 'igdb.com' || host.endsWith('.igdb.com')) {
    const match = path.match(/^\/games\/([a-z0-9-]+)/i);
    if (match && match[1].toLowerCase() !== 'top-100' && match[1].toLowerCase() !== 'coming_soon') {
      return {
        site: 'igdb',
        igdbSlug: match[1].toLowerCase(),
        defaultType: 'VideoGame',
      };
    }
    return { site: 'igdb', defaultType: 'VideoGame' };
  }

  if (host.endsWith('.wikipedia.org')) {
    return { site: 'wikipedia' };
  }

  if (/^(www\.)?google\.[a-z.]+$/i.test(host) && path.startsWith('/search')) {
    const q = url.searchParams.get('q') || '';
    return {
      site: 'google',
      googleQuery: cleanGoogleQuery(q) || q.trim(),
    };
  }

  return { site: 'unknown' };
}
