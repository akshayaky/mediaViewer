import { describe, expect, it } from 'vitest';
import {
  cleanGoogleQuery,
  cleanTrailingSiteTitle,
  cleanWikipediaTitle,
  extractYearFromText,
  parseMediaUrl,
} from '../../chrome-extension/src/utils/urlParsers';

describe('Chrome Extension URL & Title Parsers', () => {
  it('parses IMDb title URLs and ignores search/chart URLs', () => {
    expect(parseMediaUrl('https://www.imdb.com/title/tt0816692/?ref_=nv_sr_srsg_0')).toEqual({
      site: 'imdb',
      imdbId: 'tt0816692',
    });
    expect(parseMediaUrl('https://www.imdb.com/chart/top/')).toEqual({
      site: 'imdb',
      imdbId: undefined,
    });
  });

  it('parses TMDB movie and tv URLs', () => {
    expect(parseMediaUrl('https://www.themoviedb.org/movie/27205-inception')).toEqual({
      site: 'tmdb',
      tmdbType: 'movie',
      tmdbId: '27205',
      defaultType: 'Film',
    });
    expect(parseMediaUrl('https://www.themoviedb.org/tv/1396-breaking-bad')).toEqual({
      site: 'tmdb',
      tmdbType: 'tv',
      tmdbId: '1396',
      defaultType: 'TV Series',
    });
  });

  it('parses Steam and IGDB game URLs', () => {
    expect(parseMediaUrl('https://store.steampowered.com/app/1245620/ELDEN_RING/')).toEqual({
      site: 'steam',
      steamAppId: '1245620',
      defaultType: 'VideoGame',
    });
    expect(parseMediaUrl('https://www.igdb.com/games/hollow-knight-silksong')).toEqual({
      site: 'igdb',
      igdbSlug: 'hollow-knight-silksong',
      defaultType: 'VideoGame',
    });
  });

  it('parses Google Search and Wikipedia URLs', () => {
    expect(parseMediaUrl('https://www.google.com/search?q=Interstellar+movie+2014')).toEqual({
      site: 'google',
      googleQuery: 'Interstellar 2014',
    });
    expect(parseMediaUrl('https://en.wikipedia.org/wiki/Inception')).toEqual({
      site: 'wikipedia',
    });
  });

  it('cleans provider suffixes, wikipedia disambiguations, and extracts years', () => {
    expect(cleanTrailingSiteTitle('Save 50% on Elden Ring on Steam')).toBe('Elden Ring');
    expect(cleanTrailingSiteTitle('Inception (2010) - IMDb')).toBe('Inception');
    expect(cleanWikipediaTitle('Dune (2021 film) - Wikipedia')).toBe('Dune');
    expect(cleanGoogleQuery('Breaking Bad tv series imdb')).toBe('Breaking Bad');
    expect(extractYearFromText('Released November 7, 2014 (USA)')).toBe(2014);
  });
});
