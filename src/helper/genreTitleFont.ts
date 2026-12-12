export const GENRE_TITLE_FONT_STACKS = {
  action: "'Oswald', sans-serif",
  scifi: "'Orbitron', sans-serif",
  fantasy: "'Cinzel', serif",
  drama: "'Playfair Display', serif",
  comedy: "'Fredoka', sans-serif",
} as const;

const EXACT_GENRE_FONT_MAP: Record<string, string> = {
  // Action / Thriller / Crime / War / Western / Arcade
  action: GENRE_TITLE_FONT_STACKS.action,
  adventure: GENRE_TITLE_FONT_STACKS.action,
  thriller: GENRE_TITLE_FONT_STACKS.action,
  crime: GENRE_TITLE_FONT_STACKS.action,
  war: GENRE_TITLE_FONT_STACKS.action,
  western: GENRE_TITLE_FONT_STACKS.action,
  shooter: GENRE_TITLE_FONT_STACKS.action,
  fighting: GENRE_TITLE_FONT_STACKS.action,
  racing: GENRE_TITLE_FONT_STACKS.action,
  sport: GENRE_TITLE_FONT_STACKS.action,
  sports: GENRE_TITLE_FONT_STACKS.action,
  arcade: GENRE_TITLE_FONT_STACKS.action,

  // Sci-Fi / Cyberpunk / Tech
  'science fiction': GENRE_TITLE_FONT_STACKS.scifi,
  'sci-fi': GENRE_TITLE_FONT_STACKS.scifi,
  scifi: GENRE_TITLE_FONT_STACKS.scifi,
  cyberpunk: GENRE_TITLE_FONT_STACKS.scifi,
  mecha: GENRE_TITLE_FONT_STACKS.scifi,
  space: GENRE_TITLE_FONT_STACKS.scifi,

  // Fantasy / History / Epic / RPG / Strategy
  fantasy: GENRE_TITLE_FONT_STACKS.fantasy,
  history: GENRE_TITLE_FONT_STACKS.fantasy,
  historical: GENRE_TITLE_FONT_STACKS.fantasy,
  mythology: GENRE_TITLE_FONT_STACKS.fantasy,
  rpg: GENRE_TITLE_FONT_STACKS.fantasy,
  strategy: GENRE_TITLE_FONT_STACKS.fantasy,
  tactical: GENRE_TITLE_FONT_STACKS.fantasy,

  // Drama / Horror / Mystery / Romance / Documentary
  drama: GENRE_TITLE_FONT_STACKS.drama,
  romance: GENRE_TITLE_FONT_STACKS.drama,
  mystery: GENRE_TITLE_FONT_STACKS.drama,
  horror: GENRE_TITLE_FONT_STACKS.drama,
  documentary: GENRE_TITLE_FONT_STACKS.drama,
  biography: GENRE_TITLE_FONT_STACKS.drama,
  music: GENRE_TITLE_FONT_STACKS.drama,
  musical: GENRE_TITLE_FONT_STACKS.drama,
  noir: GENRE_TITLE_FONT_STACKS.drama,

  // Comedy / Animation / Family / Casual
  comedy: GENRE_TITLE_FONT_STACKS.comedy,
  animation: GENRE_TITLE_FONT_STACKS.comedy,
  anime: GENRE_TITLE_FONT_STACKS.comedy,
  family: GENRE_TITLE_FONT_STACKS.comedy,
  kids: GENRE_TITLE_FONT_STACKS.comedy,
  platform: GENRE_TITLE_FONT_STACKS.comedy,
  platformer: GENRE_TITLE_FONT_STACKS.comedy,
  puzzle: GENRE_TITLE_FONT_STACKS.comedy,
  indie: GENRE_TITLE_FONT_STACKS.comedy,
  simulator: GENRE_TITLE_FONT_STACKS.comedy,
  simulation: GENRE_TITLE_FONT_STACKS.comedy,
};

const KEYWORD_GENRE_RULES: ReadonlyArray<{ keywords: readonly string[]; fontFamily: string }> = [
  { keywords: ['sci-fi', 'science fiction', 'cyberpunk', 'mecha'], fontFamily: GENRE_TITLE_FONT_STACKS.scifi },
  { keywords: ['fantasy', 'role-playing', 'rpg', 'strategy', 'history', 'historical'], fontFamily: GENRE_TITLE_FONT_STACKS.fantasy },
  { keywords: ['action', 'adventure', 'thriller', 'crime', 'war', 'western', 'shooter', 'fighting', 'hack and slash', "beat 'em up", 'racing', 'sport'], fontFamily: GENRE_TITLE_FONT_STACKS.action },
  { keywords: ['horror', 'mystery', 'drama', 'romance', 'documentary', 'music'], fontFamily: GENRE_TITLE_FONT_STACKS.drama },
  { keywords: ['comedy', 'animation', 'anime', 'family', 'kids', 'platform', 'puzzle', 'indie', 'simulat'], fontFamily: GENRE_TITLE_FONT_STACKS.comedy },
];

/**
 * Resolves a CSS font-family stack for a media title without an official logo,
 * based on its primary genre (`genres[0]`). Returns `undefined` when no genre
 * matches so callers fall back to default typography.
 */
export function getGenreTitleFontFamily(genres?: readonly string[] | null): string | undefined {
  const primary = genres?.[0]?.trim().toLowerCase();
  if (!primary) return undefined;

  const exact = EXACT_GENRE_FONT_MAP[primary];
  if (exact) return exact;

  for (const rule of KEYWORD_GENRE_RULES) {
    if (rule.keywords.some(keyword => primary.includes(keyword))) {
      return rule.fontFamily;
    }
  }

  return undefined;
}
