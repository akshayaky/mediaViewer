import { describe, expect, it } from 'vitest';
import { GENRE_TITLE_FONT_STACKS, getGenreTitleFontFamily } from '../helper/genreTitleFont';

describe('getGenreTitleFontFamily', () => {
  it('selects a font based on the primary genre (genres[0])', () => {
    expect(getGenreTitleFontFamily(['Action', 'Comedy'])).toBe(GENRE_TITLE_FONT_STACKS.action);
    expect(getGenreTitleFontFamily(['Science Fiction', 'Drama'])).toBe(GENRE_TITLE_FONT_STACKS.scifi);
    expect(getGenreTitleFontFamily(['Fantasy', 'Adventure'])).toBe(GENRE_TITLE_FONT_STACKS.fantasy);
    expect(getGenreTitleFontFamily(['Drama', 'Action'])).toBe(GENRE_TITLE_FONT_STACKS.drama);
    expect(getGenreTitleFontFamily(['Comedy', 'Thriller'])).toBe(GENRE_TITLE_FONT_STACKS.comedy);
  });

  it('normalizes casing and whitespace', () => {
    expect(getGenreTitleFontFamily(['  horror  '])).toBe(GENRE_TITLE_FONT_STACKS.drama);
    expect(getGenreTitleFontFamily(['SCI-FI'])).toBe(GENRE_TITLE_FONT_STACKS.scifi);
  });

  it('matches compound genre strings from TMDB and IGDB', () => {
    expect(getGenreTitleFontFamily(['Sci-Fi & Fantasy'])).toBe(GENRE_TITLE_FONT_STACKS.scifi);
    expect(getGenreTitleFontFamily(['Action & Adventure'])).toBe(GENRE_TITLE_FONT_STACKS.action);
    expect(getGenreTitleFontFamily(['Role-playing (RPG)'])).toBe(GENRE_TITLE_FONT_STACKS.fantasy);
  });

  it('returns undefined as the final fallback when genres are missing or unmatched', () => {
    expect(getGenreTitleFontFamily(undefined)).toBeUndefined();
    expect(getGenreTitleFontFamily(null)).toBeUndefined();
    expect(getGenreTitleFontFamily([])).toBeUndefined();
    expect(getGenreTitleFontFamily([''])).toBeUndefined();
    expect(getGenreTitleFontFamily(['Unrecognized Genre'])).toBeUndefined();
  });
});
