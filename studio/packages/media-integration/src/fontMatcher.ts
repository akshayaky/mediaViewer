// ============================================================
// @pfs/media-integration — StyleDNA → Open-Source Font Matcher
// ============================================================
// Matches extracted logo/handwriting StyleDNA against a curated
// catalog of open-license (OFL / Apache) Google Fonts and outputs
// parametric CSS transfers (weight, stretch, slant, tracking) for
// TV show, movie, and game detail pages.

import type { StyleDNA, StyleTerminalStyle } from "@pfs/schema";

export type FontArchetype =
  | "serif"
  | "sans-serif"
  | "display"
  | "slab"
  | "monospace"
  | "script"
  | "stencil";

export interface CatalogFontEntry {
  /** Exact Google Fonts family name. */
  family: string;
  /** Broad typographic category. */
  category: FontArchetype;
  /** CSS generic fallback stack. */
  fallback: string;
  /** Dominant terminal geometry matching StyleDNA.terminalStyle. */
  terminalStyle: StyleTerminalStyle;
  /** Supported stroke-width range in 1000-UPM font units [thin, bold]. */
  weightRangeU: [number, number];
  /** Available CSS weights on Google Fonts (100–900). */
  availableWeights: number[];
  /** Typical vertical-to-horizontal stroke contrast ratio (1.0 = monoline). */
  contrastRatio: number;
  /** Typical uppercase width / capHeight ratio (0.35 = condensed, 1.0+ = wide). */
  aspectRatio: number;
  /** Curvature exponent (2.0 = circular, >3.0 = boxy/squircle, <1.8 = angular). */
  squircleFactor: number;
  /** Inherent slant angle in degrees (0 for upright, ~8-12 for comic/italic display). */
  inherentSlant: number;
  /** Whether Google Fonts serves a true italic variant. */
  supportsItalic: boolean;
  /** True for stencil-cut display faces. */
  isStencil?: boolean;
  /** True for hollow/outline-only display faces. */
  isOutlineOnly?: boolean;
  /** Typical media genres where this style shines. */
  genres: string[];
}

export interface MatchFontsOptions {
  /** Maximum number of ranked matches to return. Default 5. */
  limit?: number;
  /** Optional genre hint (e.g. "sci-fi", "horror", "drama", "comedy", "action"). */
  genreHint?: string;
  /** Optional dominant logo color (hex) to include in generated CSS. */
  dominantColor?: string;
  /** Whether to apply subtle CSS scaleX/skewX fine-tuning to close remaining gaps. Default true. */
  applyParametricTransfer?: boolean;
}

export interface ParametricCssTransfer {
  fontFamily: string;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  letterSpacing: string;
  transform?: string;
  color?: string;
}

export interface MatchedFontCandidate {
  font: CatalogFontEntry;
  /** Similarity score from 0 to 100 (higher = closer match). */
  score: number;
  /** Concise human-readable reasons why this font matched. */
  reasons: string[];
  /** Ready-to-apply CSS style object for React/DOM. */
  recommendedCss: ParametricCssTransfer;
  /** Direct Google Fonts CSS2 stylesheet URL. */
  googleFontsCssUrl: string;
  /** Ready-to-copy CSS snippet for a media detail page title. */
  cssSnippet: string;
}

// ============================================================
// Curated Open-License (OFL / Apache) Film, TV & Game Font Index
// ============================================================

export const OPEN_SOURCE_FONT_CATALOG: readonly CatalogFontEntry[] = [
  // --- High-Contrast & Prestige Serifs (Drama, Prestige TV, Period, Horror) ---
  {
    family: "Cinzel",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [48, 125],
    availableWeights: [400, 500, 600, 700, 800, 900],
    contrastRatio: 1.85,
    aspectRatio: 0.78,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["fantasy", "prestige-drama", "historical", "thriller"],
  },
  {
    family: "Bodoni Moda",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [45, 130],
    availableWeights: [400, 500, 600, 700, 800, 900],
    contrastRatio: 2.6,
    aspectRatio: 0.62,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["prestige-drama", "fashion", "thriller", "satire"],
  },
  {
    family: "Cormorant Garamond",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [36, 95],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 2.1,
    aspectRatio: 0.56,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["period", "horror", "prestige-drama", "mystery"],
  },
  {
    family: "Playfair Display",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [55, 145],
    availableWeights: [400, 500, 600, 700, 800, 900],
    contrastRatio: 2.25,
    aspectRatio: 0.68,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["drama", "satire", "romance", "prestige-drama"],
  },
  {
    family: "DM Serif Display",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [75, 125],
    availableWeights: [400],
    contrastRatio: 2.4,
    aspectRatio: 0.66,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["drama", "satire", "indie"],
  },
  {
    family: "Abril Fatface",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [115, 175],
    availableWeights: [400],
    contrastRatio: 2.8,
    aspectRatio: 0.64,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["comedy", "satire", "period", "musical"],
  },
  {
    family: "Prata",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [50, 90],
    availableWeights: [400],
    contrastRatio: 2.2,
    aspectRatio: 0.65,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["drama", "mystery", "thriller"],
  },
  {
    family: "EB Garamond",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [45, 105],
    availableWeights: [400, 500, 600, 700, 800],
    contrastRatio: 1.75,
    aspectRatio: 0.62,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["historical", "literary", "horror", "drama"],
  },
  {
    family: "Libre Baskerville",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [55, 115],
    availableWeights: [400, 700],
    contrastRatio: 1.85,
    aspectRatio: 0.74,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["thriller", "drama", "documentary", "crime"],
  },
  {
    family: "IM Fell English",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [55, 100],
    availableWeights: [400],
    contrastRatio: 1.9,
    aspectRatio: 0.58,
    squircleFactor: 1.9,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["horror", "historical", "gothic", "folk-horror"],
  },
  {
    family: "Cormorant Unicase",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [40, 100],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 2.15,
    aspectRatio: 0.72,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["fantasy", "horror", "prestige-drama"],
  },
  // --- Condensed High-Contrast Serifs (Horror / Southern Gothic / Thriller Posters) ---
  {
    family: "Bodoni Moda SC",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [50, 130],
    availableWeights: [400, 500, 600, 700, 800, 900],
    contrastRatio: 2.45,
    aspectRatio: 0.48,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["thriller", "horror", "crime", "drama"],
  },
  {
    family: "Playfair Display SC",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [60, 140],
    availableWeights: [400, 700, 900],
    contrastRatio: 2.2,
    aspectRatio: 0.52,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["crime", "thriller", "drama", "horror"],
  },
  {
    family: "Bellefair",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [42, 78],
    availableWeights: [400],
    contrastRatio: 1.8,
    aspectRatio: 0.44,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["horror", "thriller", "drama", "mystery"],
  },
  {
    family: "Amethysta",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [48, 88],
    availableWeights: [400],
    contrastRatio: 1.75,
    aspectRatio: 0.50,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["horror", "mystery", "fantasy"],
  },
  {
    family: "Old Standard TT",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [55, 110],
    availableWeights: [400, 700],
    contrastRatio: 2.35,
    aspectRatio: 0.46,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["period", "thriller", "crime", "horror"],
  },
  {
    family: "Uncial Antiqua",
    category: "serif",
    fallback: "Georgia, serif",
    terminalStyle: "flared",
    weightRangeU: [70, 125],
    availableWeights: [400],
    contrastRatio: 1.9,
    aspectRatio: 0.78,
    squircleFactor: 1.85,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["fantasy", "medieval", "rpg", "game"],
  },

  // --- Condensed & Poster Sans-Serifs (Action, Indie Posters, Thrillers) ---
  {
    family: "Six Caps",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [45, 95],
    availableWeights: [400],
    contrastRatio: 1.08,
    aspectRatio: 0.30,
    squircleFactor: 2.6,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["indie", "drama", "poster", "thriller"],
  },
  {
    family: "Big Shoulders Display",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [40, 155],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.12,
    aspectRatio: 0.36,
    squircleFactor: 2.5,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["indie", "comedy", "drama", "documentary"],
  },
  {
    family: "Bebas Neue",
    category: "sans-serif",
    fallback: "Impact, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [75, 130],
    availableWeights: [400],
    contrastRatio: 1.08,
    aspectRatio: 0.42,
    squircleFactor: 2.5,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["action", "thriller", "sports", "documentary"],
  },
  {
    family: "Oswald",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [42, 135],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.12,
    aspectRatio: 0.46,
    squircleFactor: 2.3,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["thriller", "drama", "action", "news"],
  },
  {
    family: "Antonio",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [40, 135],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.10,
    aspectRatio: 0.40,
    squircleFactor: 2.4,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["indie", "drama", "documentary"],
  },
  {
    family: "Barlow Condensed",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [42, 150],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.08,
    aspectRatio: 0.48,
    squircleFactor: 2.4,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["thriller", "sci-fi", "drama", "action"],
  },
  {
    family: "Saira Condensed",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [45, 160],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.10,
    aspectRatio: 0.46,
    squircleFactor: 2.8,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["action", "racing", "sports", "game"],
  },
  {
    family: "Teko",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [50, 140],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.06,
    aspectRatio: 0.44,
    squircleFactor: 3.2,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["action", "sci-fi", "game", "esports"],
  },
  {
    family: "Anton",
    category: "sans-serif",
    fallback: "Impact, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [145, 225],
    availableWeights: [400],
    contrastRatio: 1.15,
    aspectRatio: 0.54,
    squircleFactor: 2.5,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["action", "comedy", "blockbuster", "sports"],
  },
  {
    family: "Fjalla One",
    category: "sans-serif",
    fallback: "Arial Narrow, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [75, 125],
    availableWeights: [400],
    contrastRatio: 1.12,
    aspectRatio: 0.48,
    squircleFactor: 2.3,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["thriller", "drama", "indie"],
  },

  // --- Geometric, Bold & Modern Sans-Serifs (Tech Thrillers, Modern Cinema) ---
  {
    family: "Montserrat",
    category: "sans-serif",
    fallback: "Helvetica, Arial, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [42, 185],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.06,
    aspectRatio: 0.84,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["thriller", "modern", "drama", "sci-fi"],
  },
  {
    family: "Archivo Black",
    category: "sans-serif",
    fallback: "Arial Black, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [155, 235],
    availableWeights: [400],
    contrastRatio: 1.18,
    aspectRatio: 0.86,
    squircleFactor: 2.2,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["thriller", "action", "comedy", "documentary"],
  },
  {
    family: "Syne",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [65, 195],
    availableWeights: [400, 500, 600, 700, 800],
    contrastRatio: 1.25,
    aspectRatio: 0.96,
    squircleFactor: 2.2,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["indie", "thriller", "art-house", "sci-fi"],
  },
  {
    family: "Space Grotesk",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [48, 135],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.15,
    aspectRatio: 0.78,
    squircleFactor: 2.3,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "tech", "thriller", "documentary"],
  },
  {
    family: "Poppins",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [42, 185],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.05,
    aspectRatio: 0.82,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["comedy", "modern", "thriller", "tech"],
  },
  {
    family: "Nunito",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [45, 170],
    availableWeights: [300, 400, 600, 700, 800, 900],
    contrastRatio: 1.06,
    aspectRatio: 0.78,
    squircleFactor: 2.0,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["family", "animation", "comedy"],
  },
  {
    family: "Rubik",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [50, 195],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.08,
    aspectRatio: 0.84,
    squircleFactor: 2.4,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["thriller", "tech", "comedy", "game"],
  },
  {
    family: "Fredoka",
    category: "display",
    fallback: "Arial Rounded MT Bold, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [65, 185],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.05,
    aspectRatio: 0.86,
    squircleFactor: 2.1,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["animation", "family", "comedy", "kids"],
  },
  {
    family: "Outfit",
    category: "sans-serif",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [40, 180],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.06,
    aspectRatio: 0.80,
    squircleFactor: 2.1,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["thriller", "modern", "sci-fi", "drama"],
  },
  {
    family: "Righteous",
    category: "display",
    fallback: "Helvetica, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [80, 130],
    availableWeights: [400],
    contrastRatio: 1.15,
    aspectRatio: 0.82,
    squircleFactor: 2.5,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["retro", "sci-fi", "game", "animation"],
  },

  // --- Sci-Fi, Cyberpunk & Futuristic Wide Sans (Dune, Space, Games) ---
  {
    family: "Orbitron",
    category: "display",
    fallback: "sans-serif",
    terminalStyle: "flat",
    weightRangeU: [55, 165],
    availableWeights: [400, 500, 600, 700, 800, 900],
    contrastRatio: 1.08,
    aspectRatio: 0.96,
    squircleFactor: 3.8,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "cyberpunk", "game", "space"],
  },
  {
    family: "Michroma",
    category: "sans-serif",
    fallback: "sans-serif",
    terminalStyle: "flat",
    weightRangeU: [65, 110],
    availableWeights: [400],
    contrastRatio: 1.10,
    aspectRatio: 1.15,
    squircleFactor: 3.6,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "space", "thriller", "game"],
  },
  {
    family: "Syncopate",
    category: "sans-serif",
    fallback: "sans-serif",
    terminalStyle: "flat",
    weightRangeU: [55, 135],
    availableWeights: [400, 700],
    contrastRatio: 1.10,
    aspectRatio: 1.12,
    squircleFactor: 2.8,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "space", "prestige-drama"],
  },
  {
    family: "Audiowide",
    category: "display",
    fallback: "sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [80, 135],
    availableWeights: [400],
    contrastRatio: 1.12,
    aspectRatio: 0.95,
    squircleFactor: 3.4,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "racing", "game", "action"],
  },
  {
    family: "Chakra Petch",
    category: "sans-serif",
    fallback: "sans-serif",
    terminalStyle: "chiseled",
    weightRangeU: [48, 135],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.08,
    aspectRatio: 0.78,
    squircleFactor: 3.5,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["sci-fi", "cyberpunk", "game", "mecha"],
  },
  {
    family: "Exo 2",
    category: "sans-serif",
    fallback: "sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [42, 165],
    availableWeights: [300, 400, 500, 600, 700, 800, 900],
    contrastRatio: 1.08,
    aspectRatio: 0.82,
    squircleFactor: 2.7,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["sci-fi", "tech", "game", "action"],
  },
  {
    family: "Rajdhani",
    category: "sans-serif",
    fallback: "sans-serif",
    terminalStyle: "flat",
    weightRangeU: [45, 125],
    availableWeights: [300, 400, 500, 600, 700],
    contrastRatio: 1.05,
    aspectRatio: 0.68,
    squircleFactor: 3.2,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "tech", "action", "game"],
  },
  {
    family: "Russo One",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [115, 185],
    availableWeights: [400],
    contrastRatio: 1.12,
    aspectRatio: 0.88,
    squircleFactor: 3.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["action", "game", "sports", "sci-fi"],
  },

  // --- Cartoon, Comic, Bold Display & Action ---
  {
    family: "Bangers",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [130, 240],
    availableWeights: [400],
    contrastRatio: 1.25,
    aspectRatio: 0.66,
    squircleFactor: 2.0,
    inherentSlant: 9.0,
    supportsItalic: false,
    genres: ["animation", "comic", "superhero", "action", "kids"],
  },
  {
    family: "Luckiest Guy",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [155, 260],
    availableWeights: [400],
    contrastRatio: 1.15,
    aspectRatio: 0.92,
    squircleFactor: 2.2,
    inherentSlant: 4.0,
    supportsItalic: false,
    genres: ["animation", "comedy", "kids", "game"],
  },
  {
    family: "Bungee",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [140, 230],
    availableWeights: [400],
    contrastRatio: 1.08,
    aspectRatio: 0.92,
    squircleFactor: 2.8,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["game", "animation", "arcade", "comedy"],
  },
  {
    family: "Tilt Warp",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [130, 220],
    availableWeights: [400],
    contrastRatio: 1.12,
    aspectRatio: 0.88,
    squircleFactor: 2.5,
    inherentSlant: 3.0,
    supportsItalic: false,
    genres: ["animation", "comedy", "retro", "game"],
  },

  // --- Slab Serifs (Western, Comedy, Action, Retro) ---
  {
    family: "Alfa Slab One",
    category: "slab",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [155, 240],
    availableWeights: [400],
    contrastRatio: 1.45,
    aspectRatio: 0.92,
    squircleFactor: 2.2,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["western", "comedy", "action", "retro"],
  },
  {
    family: "Arvo",
    category: "slab",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [65, 130],
    availableWeights: [400, 700],
    contrastRatio: 1.18,
    aspectRatio: 0.78,
    squircleFactor: 2.2,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["documentary", "comedy", "drama"],
  },
  {
    family: "Rye",
    category: "slab",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [95, 165],
    availableWeights: [400],
    contrastRatio: 1.85,
    aspectRatio: 0.88,
    squircleFactor: 2.1,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["western", "period", "adventure"],
  },

  // --- Stencil & Outline Display (Military, Action, Sci-Fi) ---
  {
    family: "Black Ops One",
    category: "stencil",
    fallback: "Impact, sans-serif",
    terminalStyle: "flat",
    weightRangeU: [135, 210],
    availableWeights: [400],
    contrastRatio: 1.15,
    aspectRatio: 0.82,
    squircleFactor: 3.2,
    inherentSlant: 0,
    supportsItalic: false,
    isStencil: true,
    genres: ["military", "action", "war", "game"],
  },
  {
    family: "Stardos Stencil",
    category: "stencil",
    fallback: "Georgia, serif",
    terminalStyle: "serif",
    weightRangeU: [75, 140],
    availableWeights: [400, 700],
    contrastRatio: 1.65,
    aspectRatio: 0.72,
    squircleFactor: 2.1,
    inherentSlant: 0,
    supportsItalic: false,
    isStencil: true,
    genres: ["war", "thriller", "documentary", "crime"],
  },
  {
    family: "Bungee Outline",
    category: "display",
    fallback: "Impact, sans-serif",
    terminalStyle: "rounded",
    weightRangeU: [40, 120],
    availableWeights: [400],
    contrastRatio: 1.05,
    aspectRatio: 0.92,
    squircleFactor: 2.8,
    inherentSlant: 0,
    supportsItalic: false,
    isOutlineOnly: true,
    genres: ["arcade", "retro", "game", "comedy"],
  },

  // --- Monospace / Typewriter / Tech (Found-Footage, Hacking, Crime) ---
  {
    family: "Special Elite",
    category: "monospace",
    fallback: "Courier New, monospace",
    terminalStyle: "serif",
    weightRangeU: [55, 95],
    availableWeights: [400],
    contrastRatio: 1.25,
    aspectRatio: 0.72,
    squircleFactor: 2.1,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["crime", "documentary", "horror", "mystery"],
  },
  {
    family: "Share Tech Mono",
    category: "monospace",
    fallback: "Courier New, monospace",
    terminalStyle: "flat",
    weightRangeU: [48, 85],
    availableWeights: [400],
    contrastRatio: 1.05,
    aspectRatio: 0.62,
    squircleFactor: 3.0,
    inherentSlant: 0,
    supportsItalic: false,
    genres: ["sci-fi", "hacking", "thriller", "tech"],
  },
  {
    family: "JetBrains Mono",
    category: "monospace",
    fallback: "monospace",
    terminalStyle: "flat",
    weightRangeU: [42, 130],
    availableWeights: [300, 400, 500, 600, 700, 800],
    contrastRatio: 1.05,
    aspectRatio: 0.64,
    squircleFactor: 2.5,
    inherentSlant: 0,
    supportsItalic: true,
    genres: ["tech", "sci-fi", "thriller"],
  },

  // --- Expressive / Horror / Brush ---
  {
    family: "Permanent Marker",
    category: "script",
    fallback: "cursive",
    terminalStyle: "rounded",
    weightRangeU: [80, 145],
    availableWeights: [400],
    contrastRatio: 1.25,
    aspectRatio: 0.84,
    squircleFactor: 2.0,
    inherentSlant: 6.0,
    supportsItalic: false,
    genres: ["indie", "comedy", "horror", "teen"],
  },
  {
    family: "Creepster",
    category: "display",
    fallback: "cursive",
    terminalStyle: "flared",
    weightRangeU: [95, 165],
    availableWeights: [400],
    contrastRatio: 1.5,
    aspectRatio: 0.58,
    squircleFactor: 1.8,
    inherentSlant: 2.0,
    supportsItalic: false,
    genres: ["horror", "campy", "halloween"],
  },
];

// ============================================================
// Feature-Space Matching & Parametric Transfer
// ============================================================

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function terminalDistance(a: StyleTerminalStyle, b: StyleTerminalStyle): number {
  if (a === b) return 0;
  const sansGroup = new Set<StyleTerminalStyle>(["flat", "rounded", "chiseled"]);
  const serifGroup = new Set<StyleTerminalStyle>(["serif", "flared"]);
  if (sansGroup.has(a) && sansGroup.has(b)) return 0.10;
  if (serifGroup.has(a) && serifGroup.has(b)) return 0.35;
  return 1.0;
}

function pickNearestCssWeight(font: CatalogFontEntry, targetWeightU: number): number {
  const [loU, hiU] = font.weightRangeU;
  const weights = font.availableWeights;
  if (weights.length === 1) return weights[0];
  const t = clamp((targetWeightU - loU) / Math.max(1, hiU - loU), 0, 1);
  const idx = Math.round(t * (weights.length - 1));
  return weights[idx];
}

export function buildGoogleFontsCssUrl(
  family: string,
  weight: number,
  italic: boolean,
): string {
  const encoded = encodeURIComponent(family).replace(/%20/g, "+");
  if (italic) {
    return `https://fonts.googleapis.com/css2?family=${encoded}:ital,wght@1,${weight}&display=swap`;
  }
  return `https://fonts.googleapis.com/css2?family=${encoded}:wght@${weight}&display=swap`;
}

/**
 * Rank open-source Google Fonts against an extracted `StyleDNA` vector and
 * compute parametric CSS transfers (weight, stretch, slant, tracking) ready
 * for TV show, movie, and game detail pages.
 */
export function matchFontsToStyleDNA(
  dna: StyleDNA,
  options: MatchFontsOptions = {},
): MatchedFontCandidate[] {
  const {
    limit = 5,
    genreHint,
    dominantColor,
    applyParametricTransfer = true,
  } = options;

  const targetWeight = clamp(dna.baseWeight || 90, 20, 300);
  const targetContrast = clamp(dna.contrastRatio || 1.15, 0.5, 4.0);
  const targetAspect = clamp(dna.aspectRatio || 0.72, 0.25, 1.4);
  const targetSquircle = clamp(dna.squircleFactor || 2.0, 1.2, 5.0);
  const targetSlant = clamp(dna.slantAngle || 0, -25, 25);
  const isStencil = Boolean(dna.logoFlags?.isStencil);
  const isOutlineOnly = Boolean(dna.logoFlags?.isOutlineOnly) && targetWeight < 85;
  const genreLower = genreHint?.trim().toLowerCase();

  const scored = OPEN_SOURCE_FONT_CATALOG.map((font) => {
    const [loU, hiU] = font.weightRangeU;

    // 1. Terminal style compatibility (heavy weight so serifs stay serif)
    const dTerm = terminalDistance(dna.terminalStyle, font.terminalStyle);

    // 2. Aspect ratio (condensed vs normal vs wide)
    const dAspect = Math.abs(targetAspect - font.aspectRatio) / 0.45;

    // 3. Stroke contrast ratio
    const dContrast = Math.abs(targetContrast - font.contrastRatio) / 1.1;

    // 4. Stroke weight (0 if inside supported range, else normalized overshoot)
    let dWeight = 0;
    if (targetWeight < loU) {
      dWeight = (loU - targetWeight) / 85;
    } else if (targetWeight > hiU) {
      dWeight = (targetWeight - hiU) / 85;
    } else {
      const midU = (loU + hiU) * 0.5;
      dWeight = (Math.abs(targetWeight - midU) / Math.max(40, hiU - loU)) * 0.22;
    }

    // 5. Squircle / geometric boxiness
    const dSquircle = Math.abs(targetSquircle - font.squircleFactor) / 2.2;

    // 6. Slant / Italic compatibility
    const absSlant = Math.abs(targetSlant);
    let dSlant = 0;
    if (absSlant >= 4) {
      const effectiveSlant =
        font.inherentSlant > 0
          ? font.inherentSlant
          : font.supportsItalic
            ? 9
            : 0;
      dSlant = Math.abs(absSlant - effectiveSlant) / 10;
    } else if (font.inherentSlant >= 5) {
      dSlant = font.inherentSlant / 12;
    }

    // 7. Special logo flags (stencil / outline-only)
    let dFlags = 0;
    if (isStencil && !font.isStencil) dFlags += 0.9;
    if (!isStencil && font.isStencil) dFlags += 1.2;
    if (isOutlineOnly && !font.isOutlineOnly) dFlags += 0.9;
    if (!isOutlineOnly && font.isOutlineOnly) dFlags += 1.3;

    // 8. Optional genre hint nudge
    const genreBonus =
      genreLower && font.genres.some((g) => g.includes(genreLower) || genreLower.includes(g))
        ? -0.22
        : 0;

    // Weighted L2-like combined distance
    const dist =
      dTerm * 2.1 +
      dAspect * 1.55 +
      dContrast * 1.25 +
      dWeight * 1.15 +
      dSquircle * 0.45 +
      dSlant * 0.65 +
      dFlags +
      genreBonus;

    const score = Math.round(clamp(100 * Math.exp(-0.42 * Math.max(0, dist)), 5, 99));

    // Choose CSS weight & italic
    const cssWeight = pickNearestCssWeight(font, targetWeight);
    const useItalic = absSlant >= 5 && font.supportsItalic && font.inherentSlant < 3;

    // Parametric CSS transfer for residual aspect ratio or slant delta
    const transforms: string[] = [];
    if (applyParametricTransfer) {
      const ratioDelta = targetAspect / Math.max(0.25, font.aspectRatio);
      if (Math.abs(ratioDelta - 1) > 0.08) {
        const clampedScaleX = clamp(ratioDelta, 0.78, 1.25);
        transforms.push(`scaleX(${clampedScaleX.toFixed(2)})`);
      }
      if (absSlant >= 4 && !useItalic && Math.abs(targetSlant - font.inherentSlant) >= 3) {
        const skew = clamp(-(targetSlant - font.inherentSlant), -14, 14);
        transforms.push(`skewX(${skew.toFixed(1)}deg)`);
      }
    }

    // Tracking: wider cinematic titles look sharper with slight positive tracking
    const trackingEm =
      targetAspect >= 0.85
        ? 0.08
        : targetAspect <= 0.45
          ? 0.02
          : 0.04;

    const recommendedCss: ParametricCssTransfer = {
      fontFamily: `"${font.family}", ${font.fallback}`,
      fontWeight: cssWeight,
      fontStyle: useItalic ? "italic" : "normal",
      letterSpacing: `${trackingEm.toFixed(2)}em`,
      ...(transforms.length > 0 ? { transform: transforms.join(" ") } : {}),
      ...(dominantColor ? { color: dominantColor } : {}),
    };

    const googleFontsCssUrl = buildGoogleFontsCssUrl(font.family, cssWeight, useItalic);

    // Human-readable match reasons
    const reasons: string[] = [];
    if (dTerm === 0) {
      reasons.push(
        font.terminalStyle === "serif"
          ? `Serif geometry (${font.contrastRatio.toFixed(1)}x contrast)`
          : `${font.terminalStyle[0].toUpperCase()}${font.terminalStyle.slice(1)} sans terminals`,
      );
    }
    if (dAspect < 0.35) {
      reasons.push(
        font.aspectRatio < 0.52
          ? `Condensed proportions (${font.aspectRatio.toFixed(2)})`
          : font.aspectRatio > 0.9
            ? `Wide display proportions (${font.aspectRatio.toFixed(2)})`
            : `Balanced proportions (${font.aspectRatio.toFixed(2)})`,
      );
    }
    if (dWeight < 0.3) {
      reasons.push(`Weight ${cssWeight} fits ${Math.round(targetWeight)}u stroke`);
    }
    if (absSlant >= 4 && (font.inherentSlant >= 4 || font.supportsItalic)) {
      reasons.push(`Supports ${Math.round(absSlant)}° slant`);
    }
    if (isStencil && font.isStencil) reasons.push("Matches stencil breaks");
    if (isOutlineOnly && font.isOutlineOnly) reasons.push("Matches hollow outline");
    if (reasons.length === 0) {
      reasons.push(`${font.category} match (${font.genres.slice(0, 2).join(", ")})`);
    }

    const cssLines = [
      `/* Load: ${googleFontsCssUrl} */`,
      `.media-detail-title {`,
      `  font-family: ${recommendedCss.fontFamily};`,
      `  font-weight: ${recommendedCss.fontWeight};`,
      ...(recommendedCss.fontStyle !== "normal" ? [`  font-style: ${recommendedCss.fontStyle};`] : []),
      `  letter-spacing: ${recommendedCss.letterSpacing};`,
      ...(recommendedCss.transform ? [`  transform: ${recommendedCss.transform};`, `  transform-origin: left center;`] : []),
      ...(recommendedCss.color ? [`  color: ${recommendedCss.color};`] : []),
      `}`,
    ];

    return {
      font,
      score,
      reasons: reasons.slice(0, 3),
      recommendedCss,
      googleFontsCssUrl,
      cssSnippet: cssLines.join("\n"),
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit));
}

const injectedGoogleFontUrls = new Set<string>();

/**
 * Dynamically inject a matched Google Fonts CSS2 `<link>` into `document.head`
 * (idempotent / deduplicated) for instant live preview in web & desktop apps.
 */
export function loadMatchedGoogleFont(candidate: MatchedFontCandidate): void {
  if (typeof document === "undefined") return;
  const url = candidate.googleFontsCssUrl;
  if (injectedGoogleFontUrls.has(url)) return;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  document.head.appendChild(link);
  injectedGoogleFontUrls.add(url);
}
