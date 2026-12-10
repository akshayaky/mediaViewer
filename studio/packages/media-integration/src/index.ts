// ============================================================
// @pfs/media-integration — Media Library Typography Contracts
// ============================================================

export type MediaEntityType =
  | "movie"
  | "tv_series"
  | "game"
  | "franchise"
  | "collection";

export type MediaRenderMode = "logo" | "font" | "matched_font";

export interface GeneratedFontEntry {
  id: string;
  projectId: string;
  familyName: string;
  styleName: string;
  format: "ttf" | "otf" | "woff" | "woff2";
  fileUrl: string;
  glyphCount: number;
}

export interface MediaFontAssociation {
  id: string;
  mediaType: MediaEntityType;
  mediaId: string;
  fontId: string | null;
  renderMode: MediaRenderMode;
  logoAssetUrl?: string | null;
  /** Optional matched open-source font family + CSS transfer from `matchFontsToStyleDNA`. */
  matchedFont?: {
    family: string;
    cssUrl: string;
    fontWeight?: number;
    fontStyle?: "normal" | "italic";
    letterSpacing?: string;
    transform?: string;
  } | null;
  scope: "title_only" | "hero_and_title";
}

export interface ResolvedMediaTitle {
  mode: MediaRenderMode;
  logoUrl?: string;
  fontFamily: string;
  fallbackStack: string;
  googleFontsCssUrl?: string;
  fontWeight?: number;
  fontStyle?: "normal" | "italic";
  letterSpacing?: string;
  transform?: string;
}

/**
 * Resolve whether a media item's title/hero should render as its preserved
 * original logo artwork or using its assigned reconstructed typeface.
 * Normal UI typography outside title/hero sections remains untouched.
 */
export function resolveMediaTypography(
  association: MediaFontAssociation | undefined,
  fontsById: Record<string, GeneratedFontEntry>,
  fallbackStack: string = "system-ui, -apple-system, sans-serif",
): ResolvedMediaTitle {
  if (!association) {
    return { mode: "font", fontFamily: fallbackStack, fallbackStack };
  }

  if (association.renderMode === "logo" && association.logoAssetUrl) {
    return {
      mode: "logo",
      logoUrl: association.logoAssetUrl,
      fontFamily: fallbackStack,
      fallbackStack,
    };
  }

  if (association.renderMode === "matched_font" && association.matchedFont) {
    const mf = association.matchedFont;
    return {
      mode: "matched_font",
      fontFamily: `"${mf.family}", ${fallbackStack}`,
      fallbackStack,
      googleFontsCssUrl: mf.cssUrl,
      fontWeight: mf.fontWeight,
      fontStyle: mf.fontStyle,
      letterSpacing: mf.letterSpacing,
      transform: mf.transform,
    };
  }

  const font = association.fontId ? fontsById[association.fontId] : undefined;
  if (!font) {
    return { mode: "font", fontFamily: fallbackStack, fallbackStack };
  }

  return {
    mode: "font",
    fontFamily: `"PFS_Media_${font.id}", ${fallbackStack}`,
    fallbackStack,
  };
}

const loadedFontCache = new Map<string, FontFace>();

/**
 * Load and cache a generated font into `document.fonts` for media title rendering.
 */
export async function loadMediaFontFace(font: GeneratedFontEntry): Promise<string> {
  const family = `PFS_Media_${font.id}`;
  if (loadedFontCache.has(family)) {
    return family;
  }

  const face = new FontFace(family, `url(${font.fileUrl})`);
  const loaded = await face.load();
  document.fonts.add(loaded);
  loadedFontCache.set(family, loaded);
  return family;
}

// ============================================================
// Title-Guided Logo Box Alignment (for Media Detail Pages)
// ============================================================

export interface MediaLogoBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pixelCount?: number;
  ignored?: boolean;
  assignedChar?: string;
}

export interface MediaLogoMappingResult {
  title: string;
  boxes: MediaLogoBox[];
  matchedCount: number;
  expectedCount: number;
  uniqueChars: string[];
}

/**
 * Deterministically cluster detected logo bounding boxes into horizontal text
 * rows (top-to-bottom, left-to-right), flag non-letter graphic outliers, and
 * map the known TV show / movie / game title onto the active letter boxes.
 */
export function alignBoxesToMediaTitle(
  rawBoxes: readonly MediaLogoBox[],
  title: string,
): MediaLogoMappingResult {
  const chars = Array.from(title.replace(/\s+/g, ""));
  if (rawBoxes.length === 0) {
    return { title, boxes: [], matchedCount: 0, expectedCount: chars.length, uniqueChars: [] };
  }

  // 1. Cluster into horizontal rows by vertical overlap
  const byY = [...rawBoxes].sort((a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5));
  const rows: MediaLogoBox[][] = [];
  for (const box of byY) {
    const cy = box.y + box.height * 0.5;
    let placed = false;
    for (const row of rows) {
      const top = Math.min(...row.map((r) => r.y));
      const bot = Math.max(...row.map((r) => r.y + r.height));
      const overlap = Math.min(bot, box.y + box.height) - Math.max(top, box.y);
      if (overlap > Math.min(bot - top, box.height) * 0.25 || (cy >= top && cy <= bot)) {
        row.push({ ...box });
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([{ ...box }]);
  }

  rows.sort((ra, rb) => Math.min(...ra.map((r) => r.y)) - Math.min(...rb.map((r) => r.y)));
  const ordered: MediaLogoBox[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    ordered.push(...row);
  }

  // 2. Flag extreme graphic/icon outliers unless already explicitly marked
  const heights = ordered.map((b) => b.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 40;
  let charIdx = 0;
  const uniqueSet = new Set<string>();

  const mapped = ordered.map((b) => {
    const aspect = b.width / Math.max(1, b.height);
    const autoIgnored =
      ordered.length >= 3 &&
      ((b.height < medH * 0.28 && aspect > 3.5) ||
        b.height > medH * 2.4 ||
        b.width > medH * 3.8);
    const ignored = b.ignored ?? autoIgnored;
    if (ignored) {
      return { ...b, ignored: true, assignedChar: "" };
    }
    const ch = chars[charIdx] ?? "";
    charIdx++;
    if (ch) uniqueSet.add(ch);
    return { ...b, ignored: false, assignedChar: ch };
  });

  return {
    title,
    boxes: mapped,
    matchedCount: Math.min(charIdx, chars.length),
    expectedCount: chars.length,
    uniqueChars: Array.from(uniqueSet),
  };
}

export * from "./fontMatcher.js";
