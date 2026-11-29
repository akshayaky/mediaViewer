import { DetectedCandidateHint, DetectedPageMedia, MediaType } from '../types/media';
import {
  cleanGoogleQuery,
  cleanTrailingSiteTitle,
  cleanWikipediaTitle,
  extractYearFromText,
  parseMediaUrl,
} from './urlParsers';

interface JsonLdEntity {
  '@type'?: string | string[];
  name?: string;
  headline?: string;
  datePublished?: string;
  releasedEvent?: { startDate?: string } | Array<{ startDate?: string }>;
  image?: string | { url?: string } | Array<string | { url?: string }>;
  description?: string;
  url?: string;
}

function getMetaContent(doc: Document, selector: string): string | undefined {
  const el = doc.querySelector<HTMLMetaElement>(selector);
  const val = el?.content?.trim();
  return val || undefined;
}

function getCanonicalUrl(doc: Document, fallbackUrl: string): string {
  const link = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  const href = link?.getAttribute('href')?.trim();
  if (href) {
    try {
      return new URL(href, fallbackUrl).toString();
    } catch {
      return href;
    }
  }
  return fallbackUrl;
}

function flattenJsonLd(node: unknown, out: JsonLdEntity[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) flattenJsonLd(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj['@graph'])) {
    flattenJsonLd(obj['@graph'], out);
  }
  if (obj['@type']) {
    out.push(obj as JsonLdEntity);
  }
}

function readJsonLdEntities(doc: Document): JsonLdEntity[] {
  const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'));
  const entities: JsonLdEntity[] = [];
  for (const script of scripts) {
    const raw = script.textContent?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      flattenJsonLd(parsed, entities);
    } catch {
      // Ignore malformed JSON-LD blocks on external pages
    }
  }
  return entities;
}

function mapSchemaTypeToMediaType(rawType?: string | string[]): MediaType | undefined {
  const list = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
  for (const item of list) {
    const lower = String(item).toLowerCase();
    if (lower === 'movie') return 'Film';
    if (lower === 'tvseries' || lower === 'tvminiseries' || lower === 'tvseason') return 'TV Series';
    if (lower === 'videogame') return 'VideoGame';
  }
  return undefined;
}

function extractImageUrl(image: JsonLdEntity['image']): string | undefined {
  if (!image) return undefined;
  if (typeof image === 'string') return image.trim() || undefined;
  if (Array.isArray(image)) {
    for (const entry of image) {
      const url = extractImageUrl(entry);
      if (url) return url;
    }
    return undefined;
  }
  return typeof image.url === 'string' ? image.url.trim() || undefined : undefined;
}

function inferWikipediaMediaType(doc: Document, pageTitle: string): MediaType | undefined {
  const lowerTitle = pageTitle.toLowerCase();
  if (/\bvideo game\b/.test(lowerTitle)) return 'VideoGame';
  if (/\b(tv series|television series|miniseries|anime)\b/.test(lowerTitle)) return 'TV Series';
  if (/\bfilm\b/.test(lowerTitle)) return 'Film';

  const infobox = doc.querySelector('table.infobox');
  if (!infobox) return undefined;

  const infoboxText = (infobox.textContent || '').toLowerCase();
  const gameSignals = ['developer(s)', 'publisher(s)', 'platform(s)', 'engine', 'mode(s)'].filter(k =>
    infoboxText.includes(k)
  ).length;
  if (gameSignals >= 2) return 'VideoGame';

  const tvSignals = ['created by', 'no. of seasons', 'no. of episodes', 'original network', 'executive producer'].filter(k =>
    infoboxText.includes(k)
  ).length;
  if (tvSignals >= 2) return 'TV Series';

  const filmSignals = ['directed by', 'screenplay by', 'cinematography', 'running time', 'box office', 'distributed by'].filter(k =>
    infoboxText.includes(k)
  ).length;
  if (filmSignals >= 2) return 'Film';

  const categories = Array.from(doc.querySelectorAll('#mw-normal-catlinks li a'))
    .map(a => (a.textContent || '').toLowerCase())
    .join(' | ');
  if (categories.includes('video games')) return 'VideoGame';
  if (categories.includes('television series')) return 'TV Series';
  if (categories.includes('films')) return 'Film';

  return undefined;
}

function extractWikipediaInfo(doc: Document, url: string): DetectedPageMedia {
  const canonicalUrl = getCanonicalUrl(doc, url);
  const rawHeading = doc.querySelector('#firstHeading')?.textContent?.trim() || doc.title;
  const mediaType = inferWikipediaMediaType(doc, rawHeading);
  const ogImage = getMetaContent(doc, 'meta[property="og:image"]');
  const infobox = doc.querySelector('table.infobox');

  if (!mediaType || !infobox) {
    return {
      sourceSite: 'wikipedia',
      isSingleItem: false,
      canonicalUrl,
      searchQuery: cleanWikipediaTitle(rawHeading),
    };
  }

  const infoboxTitle = infobox.querySelector('.infobox-above, th.summary')?.textContent?.trim();
  const title = cleanWikipediaTitle(infoboxTitle || rawHeading);

  const bdayText = infobox.querySelector('.bday')?.textContent?.trim();
  let releaseYear = extractYearFromText(bdayText);
  if (!releaseYear) {
    const rows = Array.from(infobox.querySelectorAll('tr'));
    for (const row of rows) {
      const th = (row.querySelector('th')?.textContent || '').toLowerCase();
      if (th.includes('release') || th.includes('original run') || th.includes('aired')) {
        releaseYear = extractYearFromText(row.querySelector('td')?.textContent);
        if (releaseYear) break;
      }
    }
  }
  if (!releaseYear) {
    releaseYear = extractYearFromText(rawHeading);
  }

  const infoboxImg = infobox.querySelector<HTMLImageElement>('td.infobox-image img')?.src;
  const poster = infoboxImg || ogImage;
  const description = getMetaContent(doc, 'meta[name="description"]');

  return {
    sourceSite: 'wikipedia',
    isSingleItem: Boolean(title),
    title,
    type: mediaType,
    releaseYear,
    poster,
    description,
    canonicalUrl,
  };
}

function inferTypeFromGoogleHint(text: string): MediaType | undefined {
  const lower = text.toLowerCase();
  if (/\b(video game|pc game|playstation|xbox|nintendo switch|steam)\b/.test(lower)) return 'VideoGame';
  if (/\b(tv series|television series|tv show|miniseries|sitcom|drama series|anime series)\b/.test(lower)) return 'TV Series';
  if (/\b(film|movie)\b/.test(lower)) return 'Film';
  return undefined;
}

function extractGoogleSearchInfo(doc: Document, url: string, baseQuery?: string): DetectedPageMedia {
  const canonicalUrl = getCanonicalUrl(doc, url);
  const candidates: DetectedCandidateHint[] = [];
  const seenTitles = new Set<string>();

  const pushCandidate = (hint: DetectedCandidateHint) => {
    const clean = hint.title.trim();
    if (!clean || clean.length < 2) return;
    const key = `${clean.toLowerCase()}|${hint.imdbId || hint.tmdbId || hint.steamAppId || hint.igdbSlug || ''}`;
    if (seenTitles.has(key)) return;
    seenTitles.add(key);
    candidates.push({ ...hint, title: clean });
  };

  // 1. Knowledge panel / entity summary if present
  const kpTitle =
    doc.querySelector('[data-attrid="title"]')?.textContent?.trim() ||
    doc.querySelector('.qrShPb span, .PZPZlf.ssJ7i')?.textContent?.trim();
  const kpSubtitle =
    doc.querySelector('[data-attrid="subtitle"]')?.textContent?.trim() ||
    doc.querySelector('.wwUB2c')?.textContent?.trim() ||
    '';

  let detectedPrimaryTitle: string | undefined;
  let detectedPrimaryType: MediaType | undefined;
  let detectedPrimaryYear: number | undefined;

  if (kpTitle && kpSubtitle) {
    const inferredType = inferTypeFromGoogleHint(kpSubtitle);
    if (inferredType) {
      detectedPrimaryTitle = kpTitle;
      detectedPrimaryType = inferredType;
      detectedPrimaryYear = extractYearFromText(kpSubtitle);
      pushCandidate({
        title: kpTitle,
        type: inferredType,
        releaseYear: detectedPrimaryYear,
      });
    }
  }

  // 2. Resilient extraction from visible links pointing to known media providers
  const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'));
  for (const anchor of anchors) {
    const href = anchor.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('/search')) continue;
    let resolvedHref = href;
    if (href.startsWith('/url?')) {
      try {
        const u = new URL(href, url);
        resolvedHref = u.searchParams.get('q') || href;
      } catch {
        continue;
      }
    }

    const parsed = parseMediaUrl(resolvedHref);
    if (parsed.site === 'unknown' || parsed.site === 'google') continue;
    if (parsed.site === 'imdb' && !parsed.imdbId) continue;
    if (parsed.site === 'tmdb' && !parsed.tmdbId) continue;
    if (parsed.site === 'steam' && !parsed.steamAppId) continue;
    if (parsed.site === 'igdb' && !parsed.igdbSlug) continue;

    const headingText = anchor.querySelector('h3')?.textContent?.trim() || anchor.textContent?.trim() || '';
    const cleaned = parsed.site === 'wikipedia'
      ? cleanWikipediaTitle(headingText)
      : cleanTrailingSiteTitle(headingText);

    if (!cleaned || cleaned.length > 120) continue;
    const year = extractYearFromText(headingText);
    const inferredType = parsed.defaultType || inferTypeFromGoogleHint(headingText);

    pushCandidate({
      title: cleaned,
      type: inferredType,
      releaseYear: year,
      url: resolvedHref,
      imdbId: parsed.imdbId,
      tmdbId: parsed.tmdbId,
      tmdbType: parsed.tmdbType,
      igdbSlug: parsed.igdbSlug,
      steamAppId: parsed.steamAppId,
    });

    if (candidates.length >= 8) break;
  }

  const searchInputVal =
    doc.querySelector<HTMLInputElement>('textarea[name="q"], input[name="q"]')?.value?.trim() || '';
  const query = cleanGoogleQuery(baseQuery || searchInputVal) || baseQuery || searchInputVal;

  return {
    sourceSite: 'google',
    isSingleItem: Boolean(detectedPrimaryTitle),
    isSearchPage: true,
    title: detectedPrimaryTitle,
    type: detectedPrimaryType,
    releaseYear: detectedPrimaryYear,
    canonicalUrl,
    searchQuery: query,
    candidates,
  };
}

export function extractMediaFromDocument(doc: Document, rawUrl: string): DetectedPageMedia {
  const parsedUrl = parseMediaUrl(rawUrl);
  const canonicalUrl = getCanonicalUrl(doc, rawUrl);
  const canonicalParsed = parseMediaUrl(canonicalUrl);
  const effectiveUrl = canonicalParsed.site !== 'unknown' ? canonicalParsed : parsedUrl;

  if (effectiveUrl.site === 'google') {
    return extractGoogleSearchInfo(doc, rawUrl, effectiveUrl.googleQuery);
  }

  if (effectiveUrl.site === 'wikipedia') {
    return extractWikipediaInfo(doc, rawUrl);
  }

  const jsonLd = readJsonLdEntities(doc);
  const primaryLd = jsonLd.find(e => mapSchemaTypeToMediaType(e['@type']) !== undefined) || jsonLd[0];
  const ogTitle = getMetaContent(doc, 'meta[property="og:title"]');
  const ogImage = getMetaContent(doc, 'meta[property="og:image"]');
  const ogType = getMetaContent(doc, 'meta[property="og:type"]');
  const ogDesc = getMetaContent(doc, 'meta[property="og:description"]') || getMetaContent(doc, 'meta[name="description"]');

  if (effectiveUrl.site === 'imdb') {
    if (!effectiveUrl.imdbId) {
      return {
        sourceSite: 'imdb',
        isSingleItem: false,
        canonicalUrl,
      };
    }

    const ldType = mapSchemaTypeToMediaType(primaryLd?.['@type']);
    const title = primaryLd?.name?.trim() || (ogTitle ? cleanTrailingSiteTitle(ogTitle) : undefined);
    const releaseYear =
      extractYearFromText(primaryLd?.datePublished) || extractYearFromText(ogTitle) || extractYearFromText(doc.title);
    const poster = extractImageUrl(primaryLd?.image) || ogImage;
    const inferredType: MediaType =
      ldType ||
      (ogType === 'video.tv_show' || /\bTV (Mini )?Series\b/i.test(ogTitle || doc.title) ? 'TV Series' : 'Film');

    return {
      sourceSite: 'imdb',
      isSingleItem: Boolean(title),
      title,
      type: inferredType,
      releaseYear,
      poster,
      description: primaryLd?.description || ogDesc,
      canonicalUrl,
      externalProvider: 'IMDb',
      externalId: effectiveUrl.imdbId,
      imdbId: effectiveUrl.imdbId,
    };
  }

  if (effectiveUrl.site === 'tmdb') {
    if (!effectiveUrl.tmdbId || !effectiveUrl.tmdbType) {
      return {
        sourceSite: 'tmdb',
        isSingleItem: false,
        canonicalUrl,
      };
    }

    const domTitle = doc.querySelector('section.header h2 a')?.textContent?.trim();
    const domYear = doc.querySelector('section.header h2 span.release_date')?.textContent?.trim();
    const title = domTitle || (ogTitle ? cleanTrailingSiteTitle(ogTitle) : undefined);
    const releaseYear = extractYearFromText(domYear) || extractYearFromText(ogTitle) || extractYearFromText(doc.title);

    return {
      sourceSite: 'tmdb',
      isSingleItem: Boolean(title),
      title,
      type: effectiveUrl.tmdbType === 'tv' ? 'TV Series' : 'Film',
      releaseYear,
      poster: ogImage,
      description: ogDesc,
      canonicalUrl,
      externalProvider: 'TMDB',
      externalId: `${effectiveUrl.tmdbType}:${effectiveUrl.tmdbId}`,
      tmdbId: effectiveUrl.tmdbId,
      tmdbType: effectiveUrl.tmdbType,
    };
  }

  if (effectiveUrl.site === 'steam') {
    if (!effectiveUrl.steamAppId) {
      return {
        sourceSite: 'steam',
        isSingleItem: false,
        canonicalUrl,
      };
    }

    const appTitle = doc.querySelector('#appHubAppName')?.textContent?.trim();
    const title = appTitle || (ogTitle ? cleanTrailingSiteTitle(ogTitle) : undefined);
    const releaseDateText = doc.querySelector('.release_date .date')?.textContent?.trim();
    const releaseYear = extractYearFromText(releaseDateText);
    const headerImg = doc.querySelector<HTMLImageElement>('.game_header_image_full')?.src;

    return {
      sourceSite: 'steam',
      isSingleItem: Boolean(title),
      title,
      type: 'VideoGame',
      releaseYear,
      poster: headerImg || ogImage,
      description: ogDesc,
      canonicalUrl,
      externalProvider: 'Steam',
      externalId: effectiveUrl.steamAppId,
      steamAppId: effectiveUrl.steamAppId,
    };
  }

  if (effectiveUrl.site === 'igdb') {
    if (!effectiveUrl.igdbSlug) {
      return {
        sourceSite: 'igdb',
        isSingleItem: false,
        canonicalUrl,
      };
    }

    const h1Title = doc.querySelector('h1')?.textContent?.trim();
    const title = primaryLd?.name?.trim() || h1Title || (ogTitle ? cleanTrailingSiteTitle(ogTitle) : undefined);
    const releaseYear = extractYearFromText(primaryLd?.datePublished) || extractYearFromText(ogTitle);
    const poster = extractImageUrl(primaryLd?.image) || ogImage;

    return {
      sourceSite: 'igdb',
      isSingleItem: Boolean(title),
      title,
      type: 'VideoGame',
      releaseYear,
      poster,
      description: primaryLd?.description || ogDesc,
      canonicalUrl,
      externalProvider: 'IGDB',
      externalId: effectiveUrl.igdbSlug,
      igdbSlug: effectiveUrl.igdbSlug,
    };
  }

  return {
    sourceSite: 'unknown',
    isSingleItem: false,
    canonicalUrl,
  };
}
