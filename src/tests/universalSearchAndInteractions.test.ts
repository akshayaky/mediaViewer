import { describe, expect, it } from 'vitest';
import {
  parseMediaTextFilter,
  matchesMediaTextFilter,
  SEARCH_FILTER_DEFINITIONS,
  classifyMediaSearchMatch,
  getMatchScore,
  resolveCompanyLogo
} from '../services/MediaTextFilter';
import { Media } from '../types/media';

const createMedia = (partial: Partial<Media>): Media => ({
  id: partial.id || 'media-1',
  type: partial.type || 'Film',
  title: partial.title || 'Inception',
  release_year: partial.release_year ?? 2010,
  language: partial.language || 'en',
  genres: partial.genres || ['Action', 'Sci-Fi'],
  runtime: partial.runtime ?? 148,
  created_at: partial.created_at || '2023-01-01T00:00:00.000Z',
  updated_at: partial.updated_at || '2023-01-01T00:00:00.000Z',
  publisher: partial.publisher,
  developer: partial.developer,
  keywords: partial.keywords,
  cast: partial.cast || [
    { id: '1', name: 'Leonardo DiCaprio' },
    { id: '2', name: 'Joseph Gordon-Levitt' }
  ]
});

describe('Universal Search Filters & Discovery', () => {
  it('exposes all required search filter definitions with syntax and scopes', () => {
    const keys = SEARCH_FILTER_DEFINITIONS.map(d => d.key);
    expect(keys).toContain('type');
    expect(keys).toContain('genre');
    expect(keys).toContain('year');
    expect(keys).toContain('language');
    expect(keys).toContain('status');
    expect(keys).toContain('rating');
    expect(keys).toContain('cast');
    expect(keys).toContain('publisher');
    expect(keys).toContain('developer');
    expect(keys).toContain('runtime');
    expect(keys).toContain('added');
    expect(keys).toContain('watched');
    expect(keys).toContain('local');
    expect(keys).toContain('tag');

    // External scope contains only supported external filters
    const externalDefs = SEARCH_FILTER_DEFINITIONS.filter(d => d.scopes.includes('external'));
    const externalKeys = externalDefs.map(d => d.key);
    expect(externalKeys).toEqual(['year', 'language', 'cast']);

    // Library scope contains all filters
    const libraryDefs = SEARCH_FILTER_DEFINITIONS.filter(d => d.scopes.includes('library'));
    expect(libraryDefs.length).toBe(14);
  });

  it('filters available definitions when typing after slash', () => {
    const filterDefs = (prefix: string, scope: 'library' | 'external' = 'library') => {
      const available = SEARCH_FILTER_DEFINITIONS.filter(d => d.scopes.includes(scope));
      if (!prefix) return available;
      const q = prefix.toLowerCase();
      return available.filter(
        d =>
          d.key.toLowerCase().startsWith(q) ||
          d.syntax.toLowerCase().startsWith(q) ||
          d.label.toLowerCase().split(' ').some(word => word.startsWith(q))
      );
    };

    expect(filterDefs('gen').map(d => d.key)).toEqual(['genre']);
    expect(filterDefs('y').map(d => d.key)).toEqual(['year']);
    expect(filterDefs('stat').map(d => d.key)).toEqual(['status']);
    expect(filterDefs('dev').map(d => d.key)).toEqual(['developer']);
    expect(filterDefs('pub').map(d => d.key)).toEqual(['publisher']);
    expect(filterDefs('nonexistent').length).toBe(0);
  });

  it('correctly simulates filter insertion replacing the slash trigger', () => {
    const insertFilter = (currentValue: string, syntax: string, optionValue?: string) => {
      const textToInsert = optionValue ? `${syntax}${optionValue} ` : syntax;
      const trailingSlashIndex = currentValue.lastIndexOf('/');
      if (trailingSlashIndex >= 0) {
        const beforeSlash = currentValue.slice(0, trailingSlashIndex);
        return beforeSlash ? `${beforeSlash.trimEnd()} ${textToInsert}` : textToInsert;
      }
      return currentValue.trim() ? `${currentValue.trim()} ${textToInsert}` : textToInsert;
    };

    expect(insertFilter('/', 'genre:')).toBe('genre:');
    expect(insertFilter('/gen', 'genre:')).toBe('genre:');
    expect(insertFilter('Batman /', 'year:')).toBe('Batman year:');
    expect(insertFilter('Batman /y', 'year:')).toBe('Batman year:');
    expect(insertFilter('type:movie /', 'status:')).toBe('type:movie status:');
    expect(insertFilter('/', 'type:', 'movie')).toBe('type:movie ');
    expect(insertFilter('Inception /', 'rating:', '5')).toBe('Inception rating:5 ');
  });

  it('ensures slash discovery and bare filter prefix do not trigger free-text query searches', () => {
    // Typing '/' should not produce a query search for literal '/'
    expect(parseMediaTextFilter('/').query).toBe('');
    expect(parseMediaTextFilter('/gen').query).toBe('');
    expect(parseMediaTextFilter('/type').query).toBe('');

    // Suffixing '/' onto existing query preserves previous query without '/'
    expect(parseMediaTextFilter('Inception /').query).toBe('Inception');
    expect(parseMediaTextFilter('Dune /y').query).toBe('Dune');

    // Bare filter prefixes without a value yet do not search for the prefix name
    expect(parseMediaTextFilter('type:').query).toBe('');
    expect(parseMediaTextFilter('genre:').query).toBe('');
    expect(parseMediaTextFilter('Inception status:').query).toBe('Inception');
  });

  it('provides dedicated filter value options for type, genre, status, and rating', async () => {
    const { FILTER_VALUE_OPTIONS } = await import('../components/HighlightedFilterInput');

    expect(FILTER_VALUE_OPTIONS.type.map(o => o.value)).toEqual(['movie', 'show', 'game']);
    expect(FILTER_VALUE_OPTIONS.status.map(o => o.value)).toContain('finished');
    expect(FILTER_VALUE_OPTIONS.status.map(o => o.value)).toContain('watching');
    expect(FILTER_VALUE_OPTIONS.status.map(o => o.value)).toContain('planned');
    expect(FILTER_VALUE_OPTIONS.rating.map(o => o.value)).toContain('5');
    expect(FILTER_VALUE_OPTIONS.rating.map(o => o.value)).toContain('4');
    expect(FILTER_VALUE_OPTIONS.rating.map(o => o.value)).toContain('>3');
    expect(FILTER_VALUE_OPTIONS.genre.map(o => o.value)).toContain('Action');
    expect(FILTER_VALUE_OPTIONS.genre.map(o => o.value)).toContain('Sci-Fi');
    expect(FILTER_VALUE_OPTIONS.local.map(o => o.value)).toEqual(['available', 'remote', 'missing', 'none']);
  });

  it('supports combining multiple diverse search filters', () => {
    const query = 'type:movie year:2010 genre:Sci-Fi cast:Leonardo-DiCaprio rating:>4 runtime:>120 Inception';
    const parsed = parseMediaTextFilter(query);

    expect(parsed.query).toBe('Inception');
    expect(parsed.filters.length).toBe(6);

    const mediaItem = createMedia({
      type: 'Film',
      release_year: 2010,
      genres: ['Action', 'Sci-Fi'],
      runtime: 148,
      cast: [{ id: '1', name: 'Leonardo DiCaprio' }]
    });

    const enriched = {
      ...mediaItem,
      status: 'Finished',
      rating: 5
    };

    expect(matchesMediaTextFilter(enriched, parsed.filters)).toBe(true);

    // If one filter doesn't match, combination fails
    const wrongYear = { ...enriched, release_year: 2011 };
    expect(matchesMediaTextFilter(wrongYear, parsed.filters)).toBe(false);

    const wrongGenre = { ...enriched, genres: ['Comedy'] };
    expect(matchesMediaTextFilter(wrongGenre, parsed.filters)).toBe(false);
  });
});

describe('Metadata Tags to Global Search Syntax', () => {
  const getTypeFilter = (type: Media['type']) => {
    if (type === 'Film') return 'type:movie';
    if (type === 'TV Series') return 'type:show';
    return 'type:game';
  };

  const getGenreFilter = (genre: string) => `genre:${genre.trim().replace(/\s+/g, '-')}`;
  const getYearFilter = (year: number) => `year:${year}`;
  const getLanguageFilter = (lang: string) => `lang:${lang.toLowerCase()}`;
  const getPublisherFilter = (pub: string) => `publisher:${pub.trim().replace(/\s+/g, '-')}`;
  const getDeveloperFilter = (dev: string) => `developer:${dev.trim().replace(/\s+/g, '-')}`;
  const getCastFilter = (name: string) => `cast:${name.trim().replace(/\s+/g, '-')}`;

  it('generates valid search filter queries for each metadata tag', () => {
    expect(getTypeFilter('Film')).toBe('type:movie');
    expect(getTypeFilter('TV Series')).toBe('type:show');
    expect(getTypeFilter('VideoGame')).toBe('type:game');

    expect(getGenreFilter('Action')).toBe('genre:Action');
    expect(getGenreFilter('Sci Fi')).toBe('genre:Sci-Fi');
    expect(getGenreFilter('Action & Adventure')).toBe('genre:Action-&-Adventure');

    expect(getYearFilter(2024)).toBe('year:2024');
    expect(getLanguageFilter('EN')).toBe('lang:en');
    expect(getLanguageFilter('ja-JP')).toBe('lang:ja-jp');

    expect(getPublisherFilter('Nintendo of America')).toBe('publisher:Nintendo-of-America');
    expect(getDeveloperFilter('FromSoftware')).toBe('developer:FromSoftware');
    expect(getCastFilter('Tom Hanks')).toBe('cast:Tom-Hanks');
  });

  it('matches media against the generated metadata filter queries', () => {
    const movie = createMedia({
      type: 'Film',
      release_year: 2024,
      genres: ['Action', 'Sci Fi'],
      language: 'English',
      cast: [{ id: '1', name: 'Tom Hanks' }]
    });

    expect(matchesMediaTextFilter(movie, parseMediaTextFilter(getTypeFilter('Film')).filters)).toBe(true);
    expect(matchesMediaTextFilter(movie, parseMediaTextFilter(getYearFilter(2024)).filters)).toBe(true);
    expect(matchesMediaTextFilter(movie, parseMediaTextFilter(getGenreFilter('Sci Fi')).filters)).toBe(true);
    expect(matchesMediaTextFilter(movie, parseMediaTextFilter(getCastFilter('Tom Hanks')).filters)).toBe(true);
    expect(matchesMediaTextFilter(movie, parseMediaTextFilter('lang:en').filters)).toBe(true);
  });

  it('accurately matches languages across ISO codes and full names without substring collision', () => {
    const englishMovie = createMedia({ title: 'Dune', language: 'English' });
    const malayalamMovie = createMedia({ title: 'Traffic', language: 'Malayalam' });
    const japaneseMovie = createMedia({ title: 'Spirited Away', language: 'Japanese' });
    const frenchMovie = createMedia({ title: 'Amelie', language: 'French' });
    const codeMovie = createMedia({ title: 'Short Film', language: 'en' });
    const localeMovie = createMedia({ title: 'US Film', language: 'en-US' });

    // lang:en should match English, en, en-US
    const enFilter = parseMediaTextFilter('lang:en').filters;
    expect(matchesMediaTextFilter(englishMovie, enFilter)).toBe(true);
    expect(matchesMediaTextFilter(codeMovie, enFilter)).toBe(true);
    expect(matchesMediaTextFilter(localeMovie, enFilter)).toBe(true);
    // lang:en must NOT match French (even though "french" contains the letters "en")
    expect(matchesMediaTextFilter(frenchMovie, enFilter)).toBe(false);
    expect(matchesMediaTextFilter(malayalamMovie, enFilter)).toBe(false);

    // lang:ml matches Malayalam
    const mlFilter = parseMediaTextFilter('lang:ml').filters;
    expect(matchesMediaTextFilter(malayalamMovie, mlFilter)).toBe(true);
    expect(matchesMediaTextFilter(englishMovie, mlFilter)).toBe(false);

    // lang:ja matches Japanese
    const jaFilter = parseMediaTextFilter('lang:ja').filters;
    expect(matchesMediaTextFilter(japaneseMovie, jaFilter)).toBe(true);
    expect(matchesMediaTextFilter(frenchMovie, jaFilter)).toBe(false);
  });

  it('excludes candidates from external results when media is already present in library', () => {
    const localLibrary: Media[] = [
      createMedia({
        id: 'local-1',
        title: 'Dune',
        type: 'Film',
        external_ids: [{ id: 'ext-1', media_id: 'local-1', provider: 'TMDB', external_id: 'movie:438631' }]
      })
    ];

    const externalCandidates = [
      {
        provider: 'TMDB',
        external_id: 'movie:438631',
        title: 'Dune',
        type: 'Film' as const
      },
      {
        provider: 'TMDB',
        external_id: 'movie:999999',
        title: 'Another Movie',
        type: 'Film' as const
      }
    ];

    const filtered = externalCandidates.filter(candidate => !localLibrary.some(item =>
      (candidate.external_id && item.external_ids?.some(ext => ext.external_id === candidate.external_id))
      || (
        item.type === candidate.type
        && item.title.localeCompare(candidate.title, undefined, { sensitivity: 'base' }) === 0
      )
    ));

    // Dune should be excluded because it is already present in the local library
    expect(filtered.map(c => c.title)).toEqual(['Another Movie']);
  });
});

describe('Drag-to-Scroll Logic & Click Suppression', () => {
  it('distinguishes dragging from clicking using movement threshold', () => {
    const DRAG_THRESHOLD = 5;

    const checkDrag = (startX: number, endX: number) => {
      const delta = Math.abs(endX - startX);
      return {
        moved: delta >= DRAG_THRESHOLD,
        suppressClick: delta >= DRAG_THRESHOLD
      };
    };

    // Quick tap or click with slight pointer jitter (< 5px) -> click should NOT be suppressed
    const clickAttempt = checkDrag(100, 103);
    expect(clickAttempt.moved).toBe(false);
    expect(clickAttempt.suppressClick).toBe(false);

    // Intentional drag (> 5px) -> click MUST be suppressed
    const dragAttempt = checkDrag(100, 140);
    expect(dragAttempt.moved).toBe(true);
    expect(dragAttempt.suppressClick).toBe(true);

    // Leftward drag
    const leftDragAttempt = checkDrag(200, 150);
    expect(leftDragAttempt.moved).toBe(true);
    expect(leftDragAttempt.suppressClick).toBe(true);
  });
});

describe('Priority Search Classification & Publisher Logo Resolution', () => {
  it('ranks title matches first, then publisher matches, then keyword matches', () => {
    const exactTitle = createMedia({ id: '1', title: 'Mario', publisher: 'Other' });
    const prefixTitle = createMedia({ id: '2', title: 'Mario Kart 8', publisher: 'Other' });
    const containsTitle = createMedia({ id: '3', title: 'Super Mario Odyssey', publisher: 'Nintendo' });
    const publisherMatch = createMedia({ id: '4', title: 'The Legend of Zelda', publisher: 'Nintendo' });
    const keywordMatch = createMedia({
      id: '5',
      title: 'Unrelated Game',
      publisher: 'Indie',
      keywords: ['nintendo-like', 'platformer']
    });

    const query = 'nintendo';
    const zeldaMatch = classifyMediaSearchMatch(publisherMatch, query);
    const odysseyMatch = classifyMediaSearchMatch(containsTitle, 'mario');
    const exactMatch = classifyMediaSearchMatch(exactTitle, 'mario');
    const prefixMatch = classifyMediaSearchMatch(prefixTitle, 'mario');
    const kwMatch = classifyMediaSearchMatch(keywordMatch, query);

    expect(exactMatch).toEqual({ kind: 'title', score: 0 });
    expect(prefixMatch).toEqual({ kind: 'title', score: 1 });
    expect(odysseyMatch).toEqual({ kind: 'title', score: 2 });
    expect(zeldaMatch).toEqual({ kind: 'publisher', score: 50, matchedPublisher: 'Nintendo' });
    expect(kwMatch).toEqual({ kind: 'keyword', score: 101, matchedKeyword: 'nintendo-like' });

    const mixedMatches = [keywordMatch, publisherMatch, containsTitle]
      .map(item => ({ item, match: classifyMediaSearchMatch(item, 'nintendo') }))
      .filter(entry => entry.match !== null)
      .sort((a, b) => a.match!.score - b.match!.score);

    // For 'nintendo': publisherMatch ('Nintendo') and containsTitle (also publisher 'Nintendo') vs keywordMatch ('nintendo-like')
    const mixedIds = mixedMatches.map(m => m.item.id);
    expect(mixedIds[mixedIds.length - 1]).toBe('5');

    // When a title match and a keyword match both match the same query, title match comes first
    const titleVsKeyword = [
      createMedia({ id: 'kw', title: 'Interstellar', keywords: ['time travel'] }),
      createMedia({ id: 'title', title: 'Time Travel Adventure' })
    ]
      .map(item => ({ item, match: classifyMediaSearchMatch(item, 'time travel') }))
      .filter(entry => entry.match !== null)
      .sort((a, b) => a.match!.score - b.match!.score);

    expect(titleVsKeyword.map(m => m.item.id)).toEqual(['title', 'kw']);
  });

  it('scores multi-token queries after substring matches', () => {
    expect(getMatchScore('The Dark Knight', 'dark knight')).toBe(2);
    expect(getMatchScore('The Knight of Dark', 'dark knight')).toBe(3);
    expect(getMatchScore('Batman Begins', 'dark knight')).toBe(-1);
  });

  it('resolves publisher logos from companyLogos map or item fallback', () => {
    const companyLogos = {
      'Warner Bros.': 'https://example.com/wb.png',
      Nintendo: 'https://example.com/nintendo.png'
    };

    expect(resolveCompanyLogo('Nintendo', companyLogos)).toBe('https://example.com/nintendo.png');
    expect(resolveCompanyLogo('warner bros.', companyLogos)).toBe('https://example.com/wb.png');
    expect(resolveCompanyLogo('A24', companyLogos, 'https://example.com/a24.png')).toBe('https://example.com/a24.png');
    expect(resolveCompanyLogo(undefined, companyLogos)).toBeUndefined();
  });

  it('normalizes punctuation and diacritics for search matching', () => {
    expect(getMatchScore('Spider-Man', 'spiderman')).toBe(0);
    expect(getMatchScore('Spider-Man: Across the Spider-Verse', 'spiderman')).toBe(1);
    expect(getMatchScore('Amélie', 'amelie')).toBe(0);
    expect(getMatchScore('Pokémon: The First Movie', 'pokemon')).toBe(1);
    expect(getMatchScore("Don't Look Up", 'dont look up')).toBe(0);

    expect(classifyMediaSearchMatch(createMedia({ title: 'Spider-Man' }), 'spiderman')).toEqual({
      kind: 'title',
      score: 0
    });
    expect(classifyMediaSearchMatch(createMedia({ title: 'Amélie' }), 'amelie')).toEqual({
      kind: 'title',
      score: 0
    });
  });

  it('supports light typo tolerance while avoiding short-word noise', () => {
    expect(getMatchScore('Avengers', 'avangers')).toBe(4);
    expect(getMatchScore('The Avengers', 'avangers')).toBe(4);
    expect(getMatchScore('Inception', 'incpetion')).toBe(4);
    expect(getMatchScore('The Dark Knight', 'dark knght')).toBe(4);
    expect(getMatchScore('Cat', 'bat')).toBe(-1);

    const avengers = createMedia({ id: 'avg', title: 'The Avengers' });
    const keywordMatch = createMedia({ id: 'kw', title: 'Other Film', keywords: ['avangers'] });
    const results = [keywordMatch, avengers]
      .map(item => ({ item, match: classifyMediaSearchMatch(item, 'avangers') }))
      .filter(entry => entry.match !== null)
      .sort((a, b) => a.match!.score - b.match!.score);

    expect(results.map(r => r.item.id)).toEqual(['avg', 'kw']);
  });
});

describe('Single-Match Inline Ghost Autocomplete', () => {
  it('returns remaining text only when a single cast, publisher, or developer matches the prefix', async () => {
    const { computeSingleFilterGhostCompletion } = await import('../components/UniversalSearchOverlay');
    const candidates = {
      cast: ['Tom Hanks', 'Tom Cruise', 'Leonardo DiCaprio'],
      publisher: ['Nintendo', 'Sony Interactive'],
      developer: ['FromSoftware', 'Valve']
    };

    // Multiple cast matches ('Tom Hanks', 'Tom Cruise') -> null
    expect(computeSingleFilterGhostCompletion('cast:tom', candidates)).toBeNull();

    // Single cast match -> returns remaining hyphenated suffix
    expect(computeSingleFilterGhostCompletion('cast:tom-h', candidates)).toEqual({
      kind: 'cast',
      partial: 'tom-h',
      remainingText: 'anks',
      completedToken: 'cast:Tom-Hanks',
      tokenStartIndex: 0
    });

    // Single publisher match with preceding filter
    expect(computeSingleFilterGhostCompletion('type:game publisher:nint', candidates)).toEqual({
      kind: 'publisher',
      partial: 'nint',
      remainingText: 'endo',
      completedToken: 'publisher:Nintendo',
      tokenStartIndex: 10
    });

    // Single developer match
    expect(computeSingleFilterGhostCompletion('developer:From', candidates)).toEqual({
      kind: 'developer',
      partial: 'From',
      remainingText: 'Software',
      completedToken: 'developer:FromSoftware',
      tokenStartIndex: 0
    });

    // Already complete -> null
    expect(computeSingleFilterGhostCompletion('developer:Valve', candidates)).toBeNull();

    // Empty partial -> null
    expect(computeSingleFilterGhostCompletion('cast:', candidates)).toBeNull();
  });

  it('positions a floating cast bubble at the exact clicked cast icon center when origin matches', async () => {
    const { computeInitialBubblePosition } = await import('../components/UniversalSearchOverlay');

    const item = {
      key: 'cast:leonardo dicaprio',
      initialLeftPct: 8,
      initialTopPct: 14,
      initialRotate: -4
    };

    const result = computeInitialBubblePosition({
      item,
      bubbleWidth: 110,
      bubbleHeight: 106,
      avatarHeight: 80,
      viewportWidth: 1280,
      viewportHeight: 720,
      origin: {
        key: 'cast:leonardo dicaprio',
        rect: { left: 200, top: 400, width: 96, height: 96 }
      }
    });

    // Origin center: (248, 448). Bubble avatar center: (x + 55, y + 40).
    expect(result).toEqual({
      x: 193,
      y: 408,
      rotate: 0,
      fromOrigin: true
    });

    // Non-matching key falls back to perimeter slot position
    const fallback = computeInitialBubblePosition({
      item,
      bubbleWidth: 110,
      bubbleHeight: 106,
      avatarHeight: 80,
      viewportWidth: 1280,
      viewportHeight: 720,
      origin: {
        key: 'cast:other actor',
        rect: { left: 200, top: 400, width: 96, height: 96 }
      }
    });

    expect(fallback.fromOrigin).toBe(false);
    expect(fallback.rotate).toBe(-4);
    expect(fallback.x).toBeCloseTo(0.08 * 1280);
    expect(fallback.y).toBeCloseTo(0.14 * 720);
  });
});
