// ============================================================
// @pfs/core-engine — Controlled Organic Glyph Variants & Ligatures
// ============================================================

import type {
  FontMetricsGlobal,
  FontStyleDNA,
  GlyphRecord,
  GlyphVariant,
  LigatureRule,
  VectorContour,
  DualGlyph,
  StyleDNA,
  ComponentBank,
} from "@pfs/schema";
import { constructDualGlyph, computeWidthAtAngle } from "./constructor.js";
import { applyStyleDNAToGlyph } from "./generator.js";

function seededRandom(seed: number): () => number {
  let s = (seed * 1664525 + 1013904223) >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

/**
 * Generate `count` controlled organic variants of an existing glyph.
 * Preserves legibility by bounding point perturbations, width scale, and
 * baseline drift to `intensity` (0.0 – 1.0).
 */
export function generateGlyphVariants(
  glyph: GlyphRecord,
  styleDNA: FontStyleDNA,
  _metrics: FontMetricsGlobal,
  count: number = 2,
  intensity: number = 0.45,
): GlyphVariant[] {
  const variants: GlyphVariant[] = [];
  const clampedIntensity = Math.max(0.05, Math.min(1.0, intensity));

  for (let vIdx = 1; vIdx <= count; vIdx++) {
    const rand = seededRandom(glyph.unicode * 131 + vIdx * 4099);
    const widthFactor = 1 + (rand() - 0.5) * 0.08 * clampedIntensity;
    const baselineShift = (rand() - 0.5) * 2 * styleDNA.baselineJitter * clampedIntensity;
    const wobbleAmp = Math.max(4, styleDNA.strokeIrregularity * 22) * clampedIntensity;

    const contours: VectorContour[] = glyph.contours.map((c, cIdx) => ({
      ...c,
      id: `${c.id}_alt${vIdx}_${cIdx}`,
      commands: c.commands.map((cmd) => {
        if (cmd.values.length === 0) return { ...cmd, values: [] };
        const nextValues: number[] = [];
        for (let i = 0; i < cmd.values.length; i += 2) {
          const x = cmd.values[i];
          const y = cmd.values[i + 1];
          const wx = (rand() - 0.5) * wobbleAmp;
          const wy = (rand() - 0.5) * wobbleAmp;
          nextValues.push(Math.round(x * widthFactor + wx));
          nextValues.push(Math.round(y + baselineShift + wy));
        }
        return { ...cmd, values: nextValues };
      }),
    }));

    variants.push({
      id: `var_${glyph.unicode}_alt${vIdx}`,
      label: `alt${vIdx}`,
      rawStrokes: [],
      contours,
      metrics: {
        ...glyph.metrics,
        advanceWidth: Math.round(glyph.metrics.advanceWidth * widthFactor),
      },
    });
  }

  return variants;
}

/**
 * Build a combined ligature glyph (e.g. "fi", "fl", "Th") from existing
 * single-character glyphs by placing them side-by-side with tight kerning.
 */
export function buildLigatureFromGlyphs(
  sequence: string,
  glyphs: Record<string, GlyphRecord>,
  tightness: number = 0.14,
): LigatureRule | null {
  const chars = Array.from(sequence);
  if (chars.length < 2) return null;

  const contours: VectorContour[] = [];
  let cursorX = 0;

  for (let i = 0; i < chars.length; i++) {
    const code = chars[i].codePointAt(0);
    if (code === undefined) return null;
    const g = glyphs[code.toString()];
    if (!g || g.contours.length === 0) return null;

    for (const c of g.contours) {
      contours.push({
        ...c,
        id: `liga_${sequence}_${i}_${c.id}`,
        commands: c.commands.map((cmd) => ({
          ...cmd,
          values: cmd.values.map((v, idx) => (idx % 2 === 0 ? Math.round(v + cursorX) : v)),
        })),
      });
    }

    const kernOverlap = i < chars.length - 1 ? g.metrics.advanceWidth * tightness : 0;
    cursorX += g.metrics.advanceWidth - kernOverlap;
  }

  return {
    id: `liga_${sequence}`,
    sequence,
    contours,
    advanceWidth: Math.round(cursorX),
  };
}


// ============================================================
// Structural Variants & Cross-Glyph Propagation (DualGlyph)
// ============================================================

export type StructuralVariantId =
  | "a_single_story"
  | "a_double_story"
  | "g_single_story"
  | "g_double_story"
  | "apex_pointed"
  | "apex_flat"
  | "R_straight_leg"
  | "R_curved_leg"
  | "Q_straight_tail"
  | "Q_curved_tail";

export interface StructuralVariantOption {
  id: StructuralVariantId;
  char: string;
  label: string;
  glyph: DualGlyph;
}

const DEFAULT_METRICS: FontMetricsGlobal = {
  unitsPerEm: 1000,
  ascender: 800,
  capHeight: 700,
  xHeight: 500,
  baseline: 0,
  descender: -200,
};

function makeVariantGlyph(
  char: string,
  paths: Array<{ role: DualGlyph["skeletons"][number]["role"]; pts: Array<{ x: number; y: number }> }>,
  styleDNA: StyleDNA,
): DualGlyph {
  const skeletons = paths.map((p, idx) => ({
    id: `${char}_var_${idx}`,
    role: p.role,
    points: p.pts.map((pt, i) => {
      const lo = Math.max(0, i - 1);
      const hi = Math.min(p.pts.length - 1, i + 1);
      const tangentAngle = Math.atan2(
        p.pts[hi].y - p.pts[lo].y,
        p.pts[hi].x - p.pts[lo].x,
      );
      return {
        x: pt.x,
        y: pt.y,
        width: computeWidthAtAngle(tangentAngle, styleDNA),
        tangentAngle,
      };
    }),
  }));

  const raw: DualGlyph = {
    char,
    source: "generated",
    skeletons,
    contours: [],
    bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    approved: false,
  };

  return applyStyleDNAToGlyph(raw, styleDNA);
}

function sampleCubicPts(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  steps = 12,
): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

function sampleEllipsePts(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  steps = 18,
): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

/**
 * Generate 2–3 structural variants for ambiguous characters:
 * - `a`: single-story vs. double-story
 * - `g`: single-story vs. double-story
 * - `A, M, N, V, W`: pointed vs. flat-top apex
 * - `R`: straight vs. curved leg
 * - `Q`: straight vs. curved tail
 */
export function generateStructuralVariants(
  char: string,
  styleDNA: StyleDNA,
  bank: ComponentBank,
  metrics: FontMetricsGlobal = DEFAULT_METRICS,
): StructuralVariantOption[] {
  const capH = metrics.capHeight > 0 ? metrics.capHeight : 700;
  const xH = capH * styleDNA.xHeightRatio;
  const descH = metrics.descender < 0 ? metrics.descender : -capH * 0.28;
  const barY = capH * styleDNA.barHeight;

  switch (char) {
    case "a": {
      const single = makeVariantGlyph(
        "a",
        [
          { role: "bowl", pts: sampleEllipsePts(capH * 0.48, xH * 0.5, capH * 0.46, xH * 0.5) },
          { role: "stem", pts: [{ x: capH * 0.94, y: 0 }, { x: capH * 0.94, y: xH }] },
        ],
        styleDNA,
      );
      const double = applyStyleDNAToGlyph(
        constructDualGlyph("a", styleDNA, bank, metrics),
        styleDNA,
      );
      return [
        { id: "a_single_story", char: "a", label: "Single-story a", glyph: single },
        { id: "a_double_story", char: "a", label: "Double-story a", glyph: double },
      ];
    }

    case "g": {
      const single = applyStyleDNAToGlyph(
        constructDualGlyph("g", styleDNA, bank, metrics),
        styleDNA,
      );
      const double = makeVariantGlyph(
        "g",
        [
          { role: "bowl", pts: sampleEllipsePts(capH * 0.48, xH * 0.68, capH * 0.36, xH * 0.32) },
          { role: "tail", pts: [{ x: capH * 0.78, y: xH * 0.92 }, { x: capH * 0.98, y: xH * 0.98 }] },
          {
            role: "bowl",
            pts: sampleEllipsePts(
              capH * 0.48,
              descH * 0.48,
              capH * 0.44,
              Math.abs(descH) * 0.48,
            ),
          },
        ],
        styleDNA,
      );
      return [
        { id: "g_single_story", char: "g", label: "Single-story g", glyph: single },
        { id: "g_double_story", char: "g", label: "Double-story g", glyph: double },
      ];
    }

    case "A": {
      const pointed = applyStyleDNAToGlyph(
        constructDualGlyph("A", styleDNA, bank, metrics),
        styleDNA,
      );
      const flat = makeVariantGlyph(
        "A",
        [
          { role: "diagonal", pts: [{ x: 0, y: 0 }, { x: capH * 0.36, y: capH }] },
          { role: "bar", pts: [{ x: capH * 0.36, y: capH }, { x: capH * 0.64, y: capH }] },
          { role: "diagonal", pts: [{ x: capH * 0.64, y: capH }, { x: capH, y: 0 }] },
          { role: "bar", pts: [{ x: capH * 0.16, y: barY }, { x: capH * 0.84, y: barY }] },
        ],
        styleDNA,
      );
      return [
        { id: "apex_pointed", char: "A", label: "Pointed Apex", glyph: pointed },
        { id: "apex_flat", char: "A", label: "Flat-Top Apex", glyph: flat },
      ];
    }

    case "M": {
      const pointed = applyStyleDNAToGlyph(
        constructDualGlyph("M", styleDNA, bank, metrics),
        styleDNA,
      );
      const flat = makeVariantGlyph(
        "M",
        [
          { role: "stem", pts: [{ x: 0, y: 0 }, { x: 0, y: capH }] },
          { role: "bar", pts: [{ x: 0, y: capH }, { x: capH * 0.2, y: capH }] },
          { role: "diagonal", pts: [{ x: capH * 0.2, y: capH }, { x: capH * 0.42, y: capH * 0.22 }] },
          { role: "bar", pts: [{ x: capH * 0.42, y: capH * 0.22 }, { x: capH * 0.58, y: capH * 0.22 }] },
          { role: "diagonal", pts: [{ x: capH * 0.58, y: capH * 0.22 }, { x: capH * 0.8, y: capH }] },
          { role: "bar", pts: [{ x: capH * 0.8, y: capH }, { x: capH, y: capH }] },
          { role: "stem", pts: [{ x: capH, y: capH }, { x: capH, y: 0 }] },
        ],
        styleDNA,
      );
      return [
        { id: "apex_pointed", char: "M", label: "Pointed Apex", glyph: pointed },
        { id: "apex_flat", char: "M", label: "Flat-Top Apex", glyph: flat },
      ];
    }

    case "N": {
      const pointed = applyStyleDNAToGlyph(
        constructDualGlyph("N", styleDNA, bank, metrics),
        styleDNA,
      );
      const flat = makeVariantGlyph(
        "N",
        [
          { role: "stem", pts: [{ x: 0, y: 0 }, { x: 0, y: capH }] },
          { role: "bar", pts: [{ x: 0, y: capH }, { x: capH * 0.18, y: capH }] },
          { role: "diagonal", pts: [{ x: capH * 0.18, y: capH }, { x: capH * 0.82, y: 0 }] },
          { role: "bar", pts: [{ x: capH * 0.82, y: 0 }, { x: capH, y: 0 }] },
          { role: "stem", pts: [{ x: capH, y: 0 }, { x: capH, y: capH }] },
        ],
        styleDNA,
      );
      return [
        { id: "apex_pointed", char: "N", label: "Pointed Apex", glyph: pointed },
        { id: "apex_flat", char: "N", label: "Flat-Top Apex", glyph: flat },
      ];
    }

    case "V": {
      const pointed = applyStyleDNAToGlyph(
        constructDualGlyph("V", styleDNA, bank, metrics),
        styleDNA,
      );
      const flat = makeVariantGlyph(
        "V",
        [
          { role: "diagonal", pts: [{ x: 0, y: capH }, { x: capH * 0.36, y: 0 }] },
          { role: "bar", pts: [{ x: capH * 0.36, y: 0 }, { x: capH * 0.64, y: 0 }] },
          { role: "diagonal", pts: [{ x: capH * 0.64, y: 0 }, { x: capH, y: capH }] },
        ],
        styleDNA,
      );
      return [
        { id: "apex_pointed", char: "V", label: "Pointed Vertex", glyph: pointed },
        { id: "apex_flat", char: "V", label: "Flat-Bottom Vertex", glyph: flat },
      ];
    }

    case "W": {
      const pointed = applyStyleDNAToGlyph(
        constructDualGlyph("W", styleDNA, bank, metrics),
        styleDNA,
      );
      const flat = makeVariantGlyph(
        "W",
        [
          { role: "diagonal", pts: [{ x: 0, y: capH }, { x: capH * 0.18, y: 0 }] },
          { role: "bar", pts: [{ x: capH * 0.18, y: 0 }, { x: capH * 0.32, y: 0 }] },
          { role: "diagonal", pts: [{ x: capH * 0.32, y: 0 }, { x: capH * 0.44, y: capH * 0.72 }] },
          { role: "bar", pts: [{ x: capH * 0.44, y: capH * 0.72 }, { x: capH * 0.56, y: capH * 0.72 }] },
          { role: "diagonal", pts: [{ x: capH * 0.56, y: capH * 0.72 }, { x: capH * 0.68, y: 0 }] },
          { role: "bar", pts: [{ x: capH * 0.68, y: 0 }, { x: capH * 0.82, y: 0 }] },
          { role: "diagonal", pts: [{ x: capH * 0.82, y: 0 }, { x: capH, y: capH }] },
        ],
        styleDNA,
      );
      return [
        { id: "apex_pointed", char: "W", label: "Pointed Apex", glyph: pointed },
        { id: "apex_flat", char: "W", label: "Flat-Top/Bottom", glyph: flat },
      ];
    }

    case "R": {
      const straight = applyStyleDNAToGlyph(
        constructDualGlyph("R", styleDNA, bank, metrics),
        styleDNA,
      );
      const curved = makeVariantGlyph(
        "R",
        [
          { role: "stem", pts: [{ x: 0, y: 0 }, { x: 0, y: capH }] },
          {
            role: "arch",
            pts: sampleCubicPts(
              { x: 0, y: capH },
              { x: capH, y: capH },
              { x: capH, y: barY },
              { x: 0, y: barY },
            ),
          },
          {
            role: "tail",
            pts: sampleCubicPts(
              { x: capH * 0.5, y: barY },
              { x: capH * 0.85, y: barY * 0.7 },
              { x: capH * 0.72, y: capH * 0.1 },
              { x: capH, y: 0 },
            ),
          },
        ],
        styleDNA,
      );
      return [
        { id: "R_straight_leg", char: "R", label: "Straight Leg", glyph: straight },
        { id: "R_curved_leg", char: "R", label: "Curved Leg", glyph: curved },
      ];
    }

    case "Q": {
      const straight = applyStyleDNAToGlyph(
        constructDualGlyph("Q", styleDNA, bank, metrics),
        styleDNA,
      );
      const curved = makeVariantGlyph(
        "Q",
        [
          { role: "bowl", pts: sampleEllipsePts(capH * 0.5, capH * 0.5, capH * 0.5, capH * 0.5) },
          {
            role: "tail",
            pts: sampleCubicPts(
              { x: capH * 0.55, y: capH * 0.22 },
              { x: capH * 0.72, y: capH * 0.04 },
              { x: capH * 0.88, y: -capH * 0.1 },
              { x: capH * 1.08, y: -capH * 0.04 },
            ),
          },
        ],
        styleDNA,
      );
      return [
        { id: "Q_straight_tail", char: "Q", label: "Straight Tail", glyph: straight },
        { id: "Q_curved_tail", char: "Q", label: "Curved Tail", glyph: curved },
      ];
    }

    default:
      return [];
  }
}

/**
 * Propagate a structural variant choice across related glyphs.
 * Selecting `apex_flat` or `apex_pointed` automatically updates `A`, `M`, `N`, `V`, and `W`.
 */
export function propagateVariantChoice(
  choice: StructuralVariantId,
  currentGlyphs: Record<string, DualGlyph>,
  styleDNA: StyleDNA,
  bank: ComponentBank,
  metrics: FontMetricsGlobal = DEFAULT_METRICS,
): Record<string, DualGlyph> {
  const next = { ...currentGlyphs };

  if (choice === "apex_flat" || choice === "apex_pointed") {
    const apexChars = ["A", "M", "N", "V", "W"];
    for (const ch of apexChars) {
      const existing = next[ch];
      if (existing && existing.approved) continue;
      const options = generateStructuralVariants(ch, styleDNA, bank, metrics);
      const match = options.find((o) => o.id === choice);
      if (match) {
        next[ch] = match.glyph;
      }
    }
    return next;
  }

  const targetChar = choice.charAt(0);
  const options = generateStructuralVariants(targetChar, styleDNA, bank, metrics);
  const match = options.find((o) => o.id === choice);
  if (match) {
    next[targetChar] = match.glyph;
  }
  return next;
}
