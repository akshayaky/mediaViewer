import { describe, expect, it } from 'vitest';
import { Media } from '../types/media';
import {
  filterSlashSearchDefinitions,
  findMatchedTagKeyword,
  matchesMediaTextFilter,
  parseMediaTextFilter,
  SEARCH_FILTER_DEFINITIONS
} from '../services/MediaTextFilter';

const media = (type: Media['type'], release_year: number, language?: string): Media => ({
  id: `${type}-${release_year}`,
  type,
  title: 'Example',
  release_year,
  language,
  genres: [],
  created_at: '',
  updated_at: ''
});

describe('advanced media text filters', () => {
  it('parses filters regardless of their order and keeps remaining query text', () => {
    const parsed = parseMediaTextFilter('type:game Example y:2000-2010');

    expect(parsed.query).toBe('Example');
    expect(matchesMediaTextFilter(media('VideoGame', 2008), parsed.filters)).toBe(true);
    expect(matchesMediaTextFilter(media('Film', 2008), parsed.filters)).toBe(false);
    expect(matchesMediaTextFilter(media('VideoGame', 2011), parsed.filters)).toBe(false);
  });

  it('supports exact years, ranges, and strict year comparisons', () => {
    expect(matchesMediaTextFilter(media('Film', 2008), parseMediaTextFilter('y:2008').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('Film', 2008), parseMediaTextFilter('y:2000-2010').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('Film', 2008), parseMediaTextFilter('y:>2008').filters)).toBe(false);
    expect(matchesMediaTextFilter(media('Film', 2009), parseMediaTextFilter('y:>2008').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('Film', 2010), parseMediaTextFilter('y:<2010').filters)).toBe(false);
  });

  it('supports all media type aliases and leaves malformed operators as text', () => {
    expect(matchesMediaTextFilter(media('Film', 2020), parseMediaTextFilter('type:video').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('TV Series', 2020), parseMediaTextFilter('type:show').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('VideoGame', 2020), parseMediaTextFilter('type:game').filters)).toBe(true);
    expect(parseMediaTextFilter('y:20 type:books').query).toBe('y:20 type:books');
    expect(parseMediaTextFilter('y:2010-2000').filters).toHaveLength(1);
    expect(matchesMediaTextFilter(media('Film', 2005), parseMediaTextFilter('y:2010-2000').filters)).toBe(true);
  });

  it('matches cast filters with actor names containing spaces', () => {
    const film = {
      ...media('Film', 2020),
      cast: [{ id: 'actor-1', name: 'Jane Doe' }]
    };

    expect(matchesMediaTextFilter(film, parseMediaTextFilter('cast:Jane-Doe').filters)).toBe(true);
    expect(matchesMediaTextFilter(film, parseMediaTextFilter('cast:John-Smith').filters)).toBe(false);
  });

  it('classifies valid, invalid, unsupported, and ordinary query tokens for highlighting', () => {
    const parsed = parseMediaTextFilter('Dune y:2008 type:book format:vhs status:finished');

    expect(parsed.query).toBe('Dune type:book format:vhs');
    expect(parsed.tokens.map(token => [token.text, token.status])).toEqual([
      ['Dune', 'query'],
      [' ', 'query'],
      ['y:2008', 'valid'],
      [' ', 'query'],
      ['type:book', 'invalid'],
      [' ', 'query'],
      ['format:vhs', 'unsupported'],
      [' ', 'query'],
      ['status:finished', 'valid']
    ]);
  });

  it('supports genre, rating, publisher, developer, runtime, and date filters', () => {
    const mediaItem: Media = {
      id: 'test-1',
      type: 'VideoGame',
      title: 'Zelda',
      release_year: 2023,
      genres: ['Action', 'Adventure'],
      publisher: 'Nintendo',
      developer: 'Nintendo EPD',
      runtime: 120,
      created_at: '2023-05-12T00:00:00.000Z',
      updated_at: '2023-05-12T00:00:00.000Z',
      language: 'ja'
    };

    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('genre:Adventure').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('genre:Horror').filters)).toBe(false);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('publisher:Nintendo').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('developer:Valve').filters)).toBe(false);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('runtime:>100').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('runtime:<60').filters)).toBe(false);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('year:2023').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaItem, parseMediaTextFilter('added:2023').filters)).toBe(true);

    const mediaWithState = {
      ...mediaItem,
      status: 'Finished',
      rating: 5,
      last_watched: '2024-01-15T00:00:00.000Z'
    };
    expect(matchesMediaTextFilter(mediaWithState, parseMediaTextFilter('status:finished').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaWithState, parseMediaTextFilter('status:watching').filters)).toBe(false);
    expect(matchesMediaTextFilter(mediaWithState, parseMediaTextFilter('rating:5').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaWithState, parseMediaTextFilter('rating:>3').filters)).toBe(true);
    expect(matchesMediaTextFilter(mediaWithState, parseMediaTextFilter('watched:2024').filters)).toBe(true);
  });

  it('normalizes remaining query spacing when filters are interleaved', () => {
    expect(parseMediaTextFilter('Dune y:2008  Part Two').query).toBe('Dune Part Two');
  });

  it('combines multiple operators as intersections', () => {
    const filters = parseMediaTextFilter('type:movie y:>2000 y:<2010').filters;

    expect(matchesMediaTextFilter(media('Film', 2005), filters)).toBe(true);
    expect(matchesMediaTextFilter(media('Film', 2010), filters)).toBe(false);
    expect(matchesMediaTextFilter(media('VideoGame', 2005), filters)).toBe(false);
  });

  it('supports language filters', () => {
    // Test valid language filter
    const englishFilm = media('Film', 2020, 'en');
    const frenchShow = media('TV Series', 2020, 'fr');
    
    const langFilter = parseMediaTextFilter('lang:en');
    expect(langFilter.filters).toHaveLength(1);
    expect(langFilter.filters[0].kind).toBe('language');
    // expect(langFilter.filters[0].language).toBe('en');
    
    // Should match English media
    expect(matchesMediaTextFilter(englishFilm, langFilter.filters)).toBe(true);
    // Should not match French media
    expect(matchesMediaTextFilter(frenchShow, langFilter.filters)).toBe(false);
    
    // Test case insensitivity
    const langFilter2 = parseMediaTextFilter('LANG:EN');
    expect(matchesMediaTextFilter(englishFilm, langFilter2.filters)).toBe(true);
    
    // Test with language code validation (two-letter code)
    const langFilter3 = parseMediaTextFilter('lang:en-US');
    expect(langFilter3.filters).toHaveLength(1);
    // expect(langFilter3.filters[0].language).toBe('en-us');
    
    // Test invalid language format (should be unsupported)
    const invalidLangFilter = parseMediaTextFilter('lang:english');
    expect(invalidLangFilter.filters).toHaveLength(0); // Should not be parsed as valid
  });

  it('supports local file availability filters', () => {
    const availableMedia = { ...media('Film', 2024), local_files: [{ exists: true }] };
    const missingMedia = { ...media('Film', 2024), local_files: [{ exists: false }] };
    const noFilesMedia = { ...media('Film', 2024), local_files: [] };

    const availableFilters = parseMediaTextFilter('local:available').filters;
    expect(matchesMediaTextFilter(availableMedia, availableFilters)).toBe(true);
    expect(matchesMediaTextFilter(missingMedia, availableFilters)).toBe(false);
    expect(matchesMediaTextFilter(noFilesMedia, availableFilters)).toBe(false);

    const missingFilters = parseMediaTextFilter('local:missing').filters;
    expect(matchesMediaTextFilter(availableMedia, missingFilters)).toBe(false);
    expect(matchesMediaTextFilter(missingMedia, missingFilters)).toBe(true);
    expect(matchesMediaTextFilter(noFilesMedia, missingFilters)).toBe(false);

    const noneFilters = parseMediaTextFilter('local:none').filters;
    expect(matchesMediaTextFilter(availableMedia, noneFilters)).toBe(false);
    expect(matchesMediaTextFilter(missingMedia, noneFilters)).toBe(false);
    expect(matchesMediaTextFilter(noFilesMedia, noneFilters)).toBe(true);

    expect(matchesMediaTextFilter(availableMedia, parseMediaTextFilter('local:yes').filters)).toBe(true);
    expect(matchesMediaTextFilter(noFilesMedia, parseMediaTextFilter('local:no').filters)).toBe(true);

    const remoteFilters = parseMediaTextFilter('local:remote').filters;
    expect(matchesMediaTextFilter({ ...noFilesMedia, remote_available: true }, remoteFilters)).toBe(true);
    expect(matchesMediaTextFilter({ ...noFilesMedia, remote_available: false }, remoteFilters)).toBe(false);
    expect(matchesMediaTextFilter({ ...availableMedia, remote_available: false }, remoteFilters)).toBe(false);
  });

  it('supports tag filters matching media keywords', () => {
    const sciFiFilm = {
      ...media('Film', 2014),
      keywords: ['time travel', 'space exploration', 'wormhole']
    };
    const dramaFilm = {
      ...media('Film', 2014),
      keywords: ['courtroom', 'biography']
    };

    const parsed = parseMediaTextFilter('tag:time-travel');
    expect(parsed.filters).toEqual([{ kind: 'tag', tag: 'time travel' }]);
    expect(parsed.tokens.map(t => [t.text, t.status])).toEqual([['tag:time-travel', 'valid']]);
    expect(matchesMediaTextFilter(sciFiFilm, parsed.filters)).toBe(true);
    expect(matchesMediaTextFilter(dramaFilm, parsed.filters)).toBe(false);

    const quoted = parseMediaTextFilter('tags:"space exploration"');
    expect(matchesMediaTextFilter(sciFiFilm, quoted.filters)).toBe(true);
    expect(findMatchedTagKeyword(sciFiFilm.keywords, parsed.filters)).toBe('time travel');
    expect(findMatchedTagKeyword(sciFiFilm.keywords, quoted.filters)).toBe('space exploration');
  });

  it('supports all type aliases in type: filter and slash discovery', () => {
    expect(matchesMediaTextFilter(media('Film', 2020), parseMediaTextFilter('type:film').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('TV Series', 2020), parseMediaTextFilter('type:tvshow').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('TV Series', 2020), parseMediaTextFilter('type:series').filters)).toBe(true);
    expect(matchesMediaTextFilter(media('VideoGame', 2020), parseMediaTextFilter('type:videogame').filters)).toBe(true);

    const libraryDefs = SEARCH_FILTER_DEFINITIONS.filter(d => d.scopes.includes('library'));
    const typeValueOptions = {
      type: [
        { value: 'movie', label: 'Movie' },
        { value: 'show', label: 'TV Show' },
        { value: 'game', label: 'Video Game' }
      ]
    };

    for (const alias of ['film', 'game', 'videogame', 'tvshow', 'show', 'series']) {
      const matches = filterSlashSearchDefinitions(libraryDefs, alias, typeValueOptions);
      expect(matches[0].definition.key).toBe('type');
      expect(matches[0].matchedOptions[0]).toBe(alias);
    }
  });

  it('matches slash commands against filter values and numeric digit/comparison/range rules', () => {
    const libraryDefs = SEARCH_FILTER_DEFINITIONS.filter(d => d.scopes.includes('library'));

    const movieMatches = filterSlashSearchDefinitions(libraryDefs, 'movie');
    expect(movieMatches.map(m => m.definition.key)).toEqual(['type']);
    expect(movieMatches[0].matchedOptions).toEqual(['movie']);

    const gameMatches = filterSlashSearchDefinitions(libraryDefs, 'game');
    expect(gameMatches.map(m => m.definition.key)).toEqual(['type']);
    expect(gameMatches[0].matchedOptions).toEqual(['game', 'videogame', 'video-game']);

    const actionMatches = filterSlashSearchDefinitions(libraryDefs, 'action');
    expect(actionMatches.map(m => m.definition.key)).toEqual(['genre']);
    expect(actionMatches[0].matchedOptions).toEqual(['Action']);

    const plannedMatches = filterSlashSearchDefinitions(libraryDefs, 'planned');
    expect(plannedMatches.map(m => m.definition.key)).toEqual(['status']);
    expect(plannedMatches[0].matchedOptions).toEqual(['planned']);

    const singleDigitMatches = filterSlashSearchDefinitions(libraryDefs, '5');
    expect(singleDigitMatches.map(m => m.definition.key)).toEqual([
      'rating',
      'year',
      'runtime',
      'added',
      'watched'
    ]);
    expect(singleDigitMatches[0].matchedOptions).toEqual(['5']);

    const multiDigitMatches = filterSlashSearchDefinitions(libraryDefs, '2024');
    expect(multiDigitMatches.map(m => m.definition.key)).toEqual([
      'year',
      'runtime',
      'added',
      'watched'
    ]);
    expect(multiDigitMatches.some(m => m.definition.key === 'rating')).toBe(false);
    expect(multiDigitMatches[0].matchedOptions[0]).toBe('2024');

    const gtYearMatches = filterSlashSearchDefinitions(libraryDefs, '>2020');
    expect(gtYearMatches.map(m => m.definition.key)).toEqual([
      'year',
      'runtime',
      'added',
      'watched'
    ]);
    expect(gtYearMatches[0].matchedOptions[0]).toBe('>2020');

    const ltRatingMatches = filterSlashSearchDefinitions(libraryDefs, '<5');
    expect(ltRatingMatches[0].definition.key).toBe('rating');
    expect(ltRatingMatches[0].matchedOptions[0]).toBe('<5');

    const rangeYearMatches = filterSlashSearchDefinitions(libraryDefs, '2010-2020');
    expect(rangeYearMatches.map(m => m.definition.key)).toEqual([
      'year',
      'runtime',
      'added',
      'watched'
    ]);
    expect(rangeYearMatches[0].matchedOptions[0]).toBe('2010-2020');
  });
});