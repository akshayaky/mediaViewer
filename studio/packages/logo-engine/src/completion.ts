import type {
  DualGlyph,
  FontMetricsGlobal,
  GlyphProvenance,
  GlyphRecord,
  RowTypographyMetrics,
  StyleDNA,
  VectorContour,
} from "@pfs/schema";
import {
  applyStyleDNAToGlyph,
  buildComponentBank,
  constructDualGlyph,
  extractDualStyleDNA,
  GLYPH_BLUEPRINTS,
} from "@pfs/core-engine";
import {
  buildDonorGlyphContours,
  DONOR_ATTRIBUTIONS,
  DONOR_PROFILES,
  type DonorAttribution,
  type DonorFamilyId,
} from "./donorPack.js";
import { computeHeadingSideBearing, headingInkSpan, median } from "./metrics.js";
import type { TracedGlyphOutput } from "./types.js";

export interface CompletionRouteReport {
  winningRoute: "procedural" | `adapted:${DonorFamilyId}`;
  proceduralMeanIoU: number;
  donorScores: Record<DonorFamilyId, number>;
  hiddenLettersTested: string[];
  attribution?: DonorAttribution;
}

export interface CompletedAlphabetResult {
  glyphs: Record<string, GlyphRecord>;
  provenanceByChar: Record<string, GlyphProvenance>;
  routeReport: CompletionRouteReport;
  unsupportedChars: string[];
}

function flattenContoursToPolys(contours: readonly VectorContour[]): Array<Array<{ x: number; y: number }>> {
  const polys: Array<Array<{ x: number; y: number }>> = [];
  for (const c of contours) {
    const pts: Array<{ x: number; y: number }> = [];
    let cx = 0;
    let cy = 0;
    for (const cmd of c.commands) {
      if (cmd.type === "M" || cmd.type === "L") {
        cx = cmd.values[0];
        cy = cmd.values[1];
        pts.push({ x: cx, y: cy });
      } else if (cmd.type === "Q") {
        const [x1, y1, x2, y2] = cmd.values;
        for (let s = 1; s <= 4; s++) {
          const t = s / 4;
          const mt = 1 - t;
          pts.push({
            x: mt * mt * cx + 2 * mt * t * x1 + t * t * x2,
            y: mt * mt * cy + 2 * mt * t * y1 + t * t * y2,
          });
        }
        cx = x2;
        cy = y2;
      } else if (cmd.type === "C") {
        const [x1, y1, x2, y2, x3, y3] = cmd.values;
        for (let s = 1; s <= 4; s++) {
          const t = s / 4;
          const mt = 1 - t;
          pts.push({
            x: mt ** 3 * cx + 3 * mt ** 2 * t * x1 + 3 * mt * t ** 2 * x2 + t ** 3 * x3,
            y: mt ** 3 * cy + 3 * mt ** 2 * t * y1 + 3 * mt * t ** 2 * y2 + t ** 3 * y3,
          });
        }
        cx = x3;
        cy = y3;
      }
    }
    if (pts.length >= 3) polys.push(pts);
  }
  return polys;
}

function measureContoursBounds(contours: readonly VectorContour[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const polys = flattenContoursToPolys(contours);
  for (const poly of polys) {
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return Number.isFinite(minX)
    ? { minX, maxX, minY, maxY }
    : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
}

/**
 * Rasterize contours onto a shared isotropic grid anchored at each glyph's left ink edge,
 * preserving relative widths, curves, and counters via even-odd polygon parity.
 */
function rasterizeContoursShared(
  contours: readonly VectorContour[],
  metrics: FontMetricsGlobal,
  sharedWidthUnits: number,
  gridW: number = 40,
  gridH: number = 36,
): Uint8Array {
  const mask = new Uint8Array(gridW * gridH);
  const polys = flattenContoursToPolys(contours);
  if (polys.length === 0) return mask;

  const bounds = measureContoursBounds(contours);
  const padY = Math.max(30, metrics.capHeight * 0.06);
  const yMin = metrics.descender - padY;
  const yMax = metrics.ascender + padY;
  const ySpan = Math.max(100, yMax - yMin);
  const pxSize = Math.max(ySpan / gridH, Math.max(100, sharedWidthUnits) / Math.max(1, gridW - 4));
  const xOrigin = bounds.minX - pxSize * 2;
  const yTop = (yMin + yMax) * 0.5 + (gridH * 0.5) * pxSize;

  for (let gy = 0; gy < gridH; gy++) {
    const fy = yTop - (gy + 0.5) * pxSize;
    for (let gx = 0; gx < gridW; gx++) {
      const fx = xOrigin + (gx + 0.5) * pxSize;
      let inside = false;
      for (const poly of polys) {
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i].x;
          const yi = poly[i].y;
          const xj = poly[j].x;
          const yj = poly[j].y;
          if (yi > fy !== yj > fy && fx < ((xj - xi) * (fy - yi)) / (yj - yi + 1e-9) + xi) {
            inside = !inside;
          }
        }
      }
      if (inside) mask[gy * gridW + gx] = 1;
    }
  }
  return mask;
}

function maskIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) inter++;
    if (a[i] || b[i]) union++;
  }
  return union > 0 ? inter / union : 0;
}

function dualGlyphToVectorContours(dg: DualGlyph, idPrefix: string): VectorContour[] {
  return dg.contours
    .filter((ring) => ring.length >= 3)
    .map((ring, idx) => ({
      id: `${idPrefix}_${idx}`,
      closed: true,
      commands: [
        { type: "M", values: [Math.round(ring[0].x), Math.round(ring[0].y)] },
        ...ring.slice(1).map((p) => ({
          type: "L" as const,
          values: [Math.round(p.x), Math.round(p.y)],
        })),
        { type: "Z" as const, values: [] },
      ],
    }));
}

function validateContours(contours: readonly VectorContour[], advanceWidth: number): boolean {
  if (contours.length === 0 || !Number.isFinite(advanceWidth) || advanceWidth <= 0) return false;
  for (const c of contours) {
    if (c.commands.length < 3) return false;
    for (const cmd of c.commands) {
      for (const v of cmd.values) {
        if (!Number.isFinite(v)) return false;
      }
    }
  }
  return true;
}

function addDiacriticAccent(
  baseContours: VectorContour[],
  mark: string,
  metrics: FontMetricsGlobal,
  advanceWidth: number,
  isUpper: boolean,
): VectorContour[] {
  const cx = advanceWidth * 0.5;
  const topY = isUpper ? metrics.capHeight + 35 : metrics.xHeight + 35;
  const accentH = 55;
  const accentW = 65;

  if (mark === "\u0308") {
    const r = 24;
    const mkDot = (dx: number, id: string): VectorContour => ({
      id,
      closed: true,
      commands: [
        { type: "M", values: [cx + dx - r, topY] },
        { type: "L", values: [cx + dx + r, topY] },
        { type: "L", values: [cx + dx + r, topY + r * 2] },
        { type: "L", values: [cx + dx - r, topY + r * 2] },
        { type: "Z", values: [] },
      ],
    });
    return [...baseContours, mkDot(-48, "acc_d1"), mkDot(48, "acc_d2")];
  }

  const dir = mark === "\u0300" ? -1 : 1;
  const accent: VectorContour = {
    id: "acc_m",
    closed: true,
    commands: [
      { type: "M", values: [cx - accentW * 0.5, topY + (dir < 0 ? accentH : 0)] },
      { type: "L", values: [cx + accentW * 0.5, topY + (dir > 0 ? accentH : 0)] },
      { type: "L", values: [cx + accentW * 0.5, topY + (dir > 0 ? accentH : 0) + 32] },
      { type: "L", values: [cx - accentW * 0.5, topY + (dir < 0 ? accentH : 0) + 32] },
      { type: "Z", values: [] },
    ],
  };
  return [...baseContours, accent];
}

function estimateObservedFit(
  duals: readonly DualGlyph[],
  dna: StyleDNA,
  metrics: FontMetricsGlobal,
): { widthScale: number; weightScale: number; slantDeg: number } {
  if (duals.length === 0) {
    return { widthScale: 1.0, weightScale: 1.0, slantDeg: 0 };
  }
  const narrow = new Set(["I", "i", "l", "j", "1", "!", "|", "'", "."]);
  const wide = new Set(["M", "W", "m", "w"]);
  const lower = new Set("acemnorsuvwxz".split(""));
  const roundOuter = new Set("OCGQSocgqs0689".split(""));
  const serifOverhang =
    dna.terminalStyle === "serif" && dna.contrastRatio > 1.45
      ? (dna.serifMetrics?.width ?? 0)
      : 0;
  const slantRad = (Math.max(-25, Math.min(25, dna.slantAngle ?? 0)) * Math.PI) / 180;
  const shearTan = Math.abs(Math.tan(slantRad));

  const normRatios: number[] = [];
  for (const d of duals) {
    if (d.bbox.height <= 0 || d.bbox.width <= 0) continue;
    if (!/[A-Za-z0-9]/.test(d.char)) continue;
    // Remove italic shear expansion and serif wing overhang from core horizontal bbox width
    let unslantedW = Math.max(d.bbox.width * 0.4, d.bbox.width - d.bbox.height * shearTan * 0.72);
    if (serifOverhang > 0 && !roundOuter.has(d.char)) {
      unslantedW = Math.max(unslantedW * 0.55, unslantedW - Math.min(unslantedW * 0.25, serifOverhang * 1.35));
    }
    const raw = unslantedW / Math.max(1, metrics.capHeight);
    const factor = narrow.has(d.char) ? 0.38 : wide.has(d.char) ? 1.35 : lower.has(d.char) ? 0.84 : 1.0;
    normRatios.push(Math.max(0.32, Math.min(1.45, raw / factor)));
  }
  const medRatio = normRatios.length > 0 ? median(normRatios, 0.72) : 0.72;
  const widthScale = Math.max(0.55, Math.min(1.45, medRatio / 0.72));

  const weightScale = dna.baseWeight / 90;
  const slantDeg = Math.max(-22, Math.min(22, dna.slantAngle ?? 0));
  return { widthScale, weightScale, slantDeg };
}

/**
 * Place and scale constructed contours identically for both cross-validation scoring
 * and final heading/studio compilation.
 */
function placeCandidateGlyph(
  baseChar: string,
  contours: VectorContour[],
  rawAdvanceWidth: number,
  estimatedMetrics: FontMetricsGlobal,
  variant: "studio" | "heading",
  sideBearing: number,
  slantAngleDeg: number = 0,
): { contours: VectorContour[]; advanceWidth: number; leftSideBearing: number } {
  const placed = contours.map((c) => ({
    ...c,
    commands: c.commands.map((cmd) => ({
      ...cmd,
      values: [...cmd.values],
    })),
  }));

  if (placed.length === 0) {
    return { contours: placed, advanceWidth: rawAdvanceWidth, leftSideBearing: sideBearing };
  }

  const shearTan =
    Math.abs(slantAngleDeg) >= 4.0
      ? Math.tan((Math.abs(slantAngleDeg) * Math.PI) / 180)
      : 0;
  const isForwardSlant = slantAngleDeg >= 4.0;

  const span = variant === "heading" ? headingInkSpan(baseChar, estimatedMetrics) : null;
  if (span) {
    let left = Infinity;
    let right = -Infinity;
    let low = Infinity;
    let high = -Infinity;
    for (const contour of placed) {
      for (const { values } of contour.commands) {
        for (let i = 0; i < values.length; i += 2) {
          left = Math.min(left, values[i]);
          right = Math.max(right, values[i]);
          low = Math.min(low, values[i + 1]);
          high = Math.max(high, values[i + 1]);
        }
      }
    }
    if (Number.isFinite(left)) {
      const yScale = (span[1] - span[0]) / Math.max(1, high - low);
      const targetH = span[1] - span[0];
      const overhang = shearTan > 0 ? targetH * shearTan * 0.65 : 0;
      const targetLeft = Math.round(sideBearing - (isForwardSlant ? overhang * 0.35 : 0));
      for (const contour of placed) {
        for (const { values } of contour.commands) {
          for (let i = 0; i < values.length; i += 2) {
            values[i] = Math.round(targetLeft + values[i] - left);
            values[i + 1] = Math.round(span[0] + (values[i + 1] - low) * yScale);
          }
        }
      }
      const adv = Math.max(120, Math.round(right - left - overhang * 0.8) + sideBearing * 2);
      return {
        contours: placed,
        advanceWidth: adv,
        leftSideBearing: targetLeft,
      };
    }
  } else {
    // Normalize left edge to sideBearing even when headingInkSpan is null (punctuation)
    let left = Infinity;
    let right = -Infinity;
    for (const contour of placed) {
      for (const { values } of contour.commands) {
        for (let i = 0; i < values.length; i += 2) {
          left = Math.min(left, values[i]);
          right = Math.max(right, values[i]);
        }
      }
    }
    if (Number.isFinite(left)) {
      for (const contour of placed) {
        for (const { values } of contour.commands) {
          for (let i = 0; i < values.length; i += 2) {
            values[i] = Math.round(sideBearing + values[i] - left);
          }
        }
      }
      return {
        contours: placed,
        advanceWidth: Math.max(100, Math.round(right - left) + sideBearing * 2),
        leftSideBearing: sideBearing,
      };
    }
  }

  return { contours: placed, advanceWidth: rawAdvanceWidth, leftSideBearing: sideBearing };
}

/**
 * Select a deterministic, order-invariant cross-validation subset spanning stems,
 * bowls/curves, diagonals, and distinctive shapes.
 */
function selectCrossValidationSubset(glyphs: readonly TracedGlyphOutput[]): TracedGlyphOutput[] {
  const usable = glyphs.filter((g) => g.dualGlyph !== null);
  if (usable.length <= 8) return [...usable];

  const stemSet = new Set("EFHILTUefhilt1".split(""));
  const bowlSet = new Set("BCDGOPQRSabcdgeopqrs0235689".split(""));
  const diagSet = new Set("AKMNVWXYZkvwxyz47".split(""));

  const quality = (g: TracedGlyphOutput) =>
    g.confidence - (g.sourceRegion.rejectionReason ? 0.1 : 0) + Math.min(0.05, g.evidenceCount * 0.01);

  const buckets = [
    usable.filter((g) => stemSet.has(g.char)),
    usable.filter((g) => bowlSet.has(g.char)),
    usable.filter((g) => diagSet.has(g.char)),
    usable.filter((g) => !stemSet.has(g.char) && !bowlSet.has(g.char) && !diagSet.has(g.char)),
  ].map((b) =>
    [...b].sort((a, b2) => {
      const dq = quality(b2) - quality(a);
      if (Math.abs(dq) > 1e-6) return dq;
      return (a.char.codePointAt(0) ?? 0) - (b2.char.codePointAt(0) ?? 0);
    }),
  );

  const selected: TracedGlyphOutput[] = [];
  const usedChars = new Set<string>();
  let round = 0;
  while (selected.length < 8 && round < 8) {
    let added = false;
    for (const bucket of buckets) {
      if (round < bucket.length && selected.length < 8) {
        const cand = bucket[round];
        if (!usedChars.has(cand.char)) {
          usedChars.add(cand.char);
          selected.push(cand);
          added = true;
        }
      }
    }
    if (!added) break;
    round++;
  }

  return selected.sort(
    (a, b) => (a.char.codePointAt(0) ?? 0) - (b.char.codePointAt(0) ?? 0),
  );
}

/**
 * Complete missing characters for a logo using two candidate routes:
 *  1) Procedural (@pfs/core-engine StyleDNA + ComponentBank + Blueprints)
 *  2) Adapted (4-donor open-font pack fitted to observed letter proportions)
 * Chooses the winning route deterministically via leave-one-out hidden-letter
 * cross-validation using production placement and shared isotropic rasterization.
 */
export function completeAlphabet(
  acceptedGlyphs: readonly TracedGlyphOutput[],
  estimatedMetrics: FontMetricsGlobal,
  requestedCharacters: string | string[],
  variant: "studio" | "heading" = "studio",
  rowMetrics?: readonly RowTypographyMetrics[],
): CompletedAlphabetResult {
  const charList = Array.isArray(requestedCharacters)
    ? requestedCharacters
    : Array.from(new Set(Array.from(requestedCharacters)));

  // Canonicalize input glyph ordering so fitting and candidate selection are strictly permutation-invariant
  const canonicalGlyphs = [...acceptedGlyphs].sort((a, b) => {
    const ca = a.char.codePointAt(0) ?? 0;
    const cb = b.char.codePointAt(0) ?? 0;
    return ca !== cb ? ca - cb : a.unicode - b.unicode;
  });

  const allDuals = canonicalGlyphs
    .map((g) => g.dualGlyph)
    .filter((d): d is DualGlyph => d !== null);

  const donorIds: DonorFamilyId[] = ["sans", "serif", "condensed", "geometric"];
  const donorScores: Record<DonorFamilyId, number> = {
    sans: 0,
    serif: 0,
    condensed: 0,
    geometric: 0,
  };
  let proceduralMeanIoU = 0;
  const hiddenLettersTested: string[] = [];

  const sideBearing =
    variant === "heading"
      ? computeHeadingSideBearing(estimatedMetrics, rowMetrics)
      : 45;

  function applyObservedTraits(glyphs: readonly TracedGlyphOutput[], dna: StyleDNA): {
    hasSerif: boolean;
    terminalStyle: StyleDNA["terminalStyle"];
    serifWidth: number;
    serifHeight: number;
  } {
    const measured = glyphs.map((g) => g.stemWidthUnits).filter((w): w is number => w !== undefined && w > 0);
    const primary = rowMetrics?.length
      ? rowMetrics.reduce((tallest, row) => (row.capHeightPx > tallest.capHeightPx ? row : tallest))
      : undefined;
    const fallback = primary?.capHeightPx
      ? (primary.medianStrokeWidthPx * estimatedMetrics.capHeight) / primary.capHeightPx
      : dna.baseWeight;
    dna.baseWeight = Math.max(12, Math.min(estimatedMetrics.capHeight * 0.42, median(measured, fallback)));
    // A scanline measures one painted edge. Reconstruct the full stem before
    // the outline expander hollows it out, otherwise both edges become hairlines.
    if (dna.logoFlags.isOutlineOnly) {
      dna.baseWeight = Math.min(estimatedMetrics.capHeight * 0.32, dna.baseWeight * 4);
    }

    // Keep clean logo fills crisp instead of amplifying 64x64 skeleton rasterization quantization
    dna.organicMetrics.strokeWobble = 0;

    const contrasts: number[] = [];
    const slants: Array<{ deg: number; q: number }> = [];
    const barHeights: number[] = [];
    const roundWidths: number[] = [];
    const straightWidths: number[] = [];
    const serifWidths: number[] = [];
    const serifHeights: number[] = [];
    const termVotes: Record<StyleDNA["terminalStyle"], number> = {
      flat: 0,
      rounded: 0,
      chiseled: 0,
      flared: 0,
      serif: 0,
    };

    for (const g of glyphs) {
      if (
        g.stemWidthUnits &&
        g.horizStrokeUnits &&
        g.horizStrokeUnits > 0 &&
        /^[ABCDEFGHJLPQRSTZacdefghjopqrsuz023456789]$/.test(g.char)
      ) {
        contrasts.push(Math.max(0.65, Math.min(4.2, g.stemWidthUnits / g.horizStrokeUnits)));
      }
      if (typeof g.slantDeg === "number") {
        slants.push({ deg: g.slantDeg, q: g.slantQuality ?? 3.0 });
      }
      if (typeof g.barHeightNorm === "number") {
        barHeights.push(g.barHeightNorm);
      }
      if (g.terminalStyle) {
        termVotes[g.terminalStyle] = (termVotes[g.terminalStyle] ?? 0) + 1;
      } else if (typeof g.hasSerif === "boolean") {
        termVotes[g.hasSerif ? "serif" : "flat"]++;
      }
      if (g.hasSerif && g.serifWidthUnits && g.serifWidthUnits > 2) {
        serifWidths.push(g.serifWidthUnits);
      }
      if (g.hasSerif && g.serifHeightUnits && g.serifHeightUnits > 2) {
        serifHeights.push(g.serifHeightUnits);
      }
      if (g.unslantedWidthUnits && g.unslantedWidthUnits > 0) {
        const isLower = g.char >= "a" && g.char <= "z";
        const normW = g.unslantedWidthUnits / (isLower ? Math.max(0.55, dna.xHeightRatio) : 1.0);
        if (/^[OCGQDoce0]$/.test(g.char)) roundWidths.push(normW);
        else if (/^[HEFNUhnuf]$/.test(g.char)) straightWidths.push(normW);
      }
    }

    if (contrasts.length > 0) {
      const medC = median(contrasts, 1.0);
      dna.contrastRatio = medC >= 0.88 && medC <= 1.15 ? 1.0 : medC;
    }

    if (slants.length >= 2) {
      const medSlant = median(slants.map((s) => s.deg), 0);
      dna.slantAngle = Math.abs(medSlant) >= 2.5 ? Math.max(-22, Math.min(22, medSlant)) : 0;
    } else if (slants.length === 1 && slants[0].q >= 3.5 && Math.abs(slants[0].deg) >= 3.5) {
      dna.slantAngle = Math.max(-22, Math.min(22, slants[0].deg));
    } else {
      dna.slantAngle = 0;
    }

    if (barHeights.length > 0) {
      dna.barHeight = Math.max(0.28, Math.min(0.72, median(barHeights, dna.barHeight)));
    }

    if (roundWidths.length > 0 && straightWidths.length > 0) {
      const ratio = median(roundWidths, 1) / Math.max(1, median(straightWidths, 1) * 1.02);
      dna.roundWidthScale = Math.max(0.84, Math.min(1.24, ratio));
    }

    const totalVotes = Object.values(termVotes).reduce((a, b) => a + b, 0);
    let terminalStyle: StyleDNA["terminalStyle"] = dna.terminalStyle;
    if (totalVotes > 0) {
      if (termVotes.serif >= Math.max(1, Math.ceil(totalVotes * 0.45))) {
        terminalStyle = "serif";
      } else if (termVotes.flared > termVotes.flat && termVotes.flared >= termVotes.rounded) {
        terminalStyle = "flared";
      } else if (termVotes.rounded > termVotes.flat && termVotes.rounded > termVotes.flared) {
        terminalStyle = "rounded";
      } else if (termVotes.flat > 0) {
        terminalStyle = "flat";
      }
    }

    const hasSerif = terminalStyle === "serif";
    dna.terminalStyle = terminalStyle;
    const serifWidth = hasSerif
      ? Math.max(10, Math.round(median(serifWidths, dna.baseWeight * 0.45)))
      : 0;
    const serifHeight = hasSerif
      ? Math.max(10, Math.round(median(serifHeights, dna.baseWeight * 0.32)))
      : 0;
    dna.serifMetrics = { width: serifWidth, height: serifHeight };

    return { hasSerif, terminalStyle, serifWidth, serifHeight };
  }

  // Cross-validate when >= 4 distinct accepted letters exist
  if (allDuals.length >= 4) {
    const testSubset = selectCrossValidationSubset(canonicalGlyphs);
    let procSum = 0;
    let count = 0;

    for (const hidden of testSubset) {
      if (!hidden.dualGlyph) continue;
      const remainingGlyphs = canonicalGlyphs.filter((g) => g.char !== hidden.char);
      const remainingDuals = remainingGlyphs
        .map((g) => g.dualGlyph)
        .filter((d): d is DualGlyph => d !== null);
      if (remainingDuals.length === 0) continue;

      hiddenLettersTested.push(hidden.char);
      const subDna = extractDualStyleDNA(remainingDuals, estimatedMetrics);
      const subTraits = applyObservedTraits(remainingGlyphs, subDna);
      const subBank = buildComponentBank(remainingDuals);

      // Shape all candidate predictions first using production placement so we share one coordinate grid
      let procPlaced: { contours: VectorContour[]; advanceWidth: number; leftSideBearing: number } | null = null;
      try {
        const procRaw = constructDualGlyph(hidden.char, subDna, subBank, estimatedMetrics);
        const procStyled = applyStyleDNAToGlyph(procRaw, subDna);
        const procContours = dualGlyphToVectorContours(procStyled, "cv_p");
        procPlaced = placeCandidateGlyph(
          hidden.char,
          procContours,
          Math.max(140, Math.round(procStyled.bbox.width + sideBearing * 2)),
          estimatedMetrics,
          variant,
          sideBearing,
          subDna.slantAngle,
        );
      } catch {
        procPlaced = null;
      }

      const fit = estimateObservedFit(remainingDuals, subDna, estimatedMetrics);
      const donorPlaced: Record<DonorFamilyId, { contours: VectorContour[]; advanceWidth: number; leftSideBearing: number }> = {
        sans: { contours: [], advanceWidth: 500, leftSideBearing: sideBearing },
        serif: { contours: [], advanceWidth: 500, leftSideBearing: sideBearing },
        condensed: { contours: [], advanceWidth: 500, leftSideBearing: sideBearing },
        geometric: { contours: [], advanceWidth: 500, leftSideBearing: sideBearing },
      };

      for (const did of donorIds) {
        const donorTargetWidthScale = DONOR_PROFILES[did].widthScale * 0.28 + fit.widthScale * 0.72;
        const built = buildDonorGlyphContours(
          hidden.char,
          did,
          estimatedMetrics,
          donorTargetWidthScale / DONOR_PROFILES[did].widthScale,
          fit.weightScale,
          fit.slantDeg,
          {
            contrastRatio: subDna.contrastRatio,
            stressAngle: subDna.stressAngle,
            hasSerif: subTraits.hasSerif,
            terminalStyle: subTraits.terminalStyle,
            serifWidth: subTraits.serifWidth,
            serifHeight: subTraits.serifHeight,
            squircleFactor: subDna.squircleFactor,
            barHeight: subDna.barHeight,
            roundWidthScale: subDna.roundWidthScale,
            sideBearing,
            isOutlineOnly: subDna.logoFlags.isOutlineOnly,
            isStencil: subDna.logoFlags.isStencil,
            stencilGapWidth: subDna.logoFlags.stencilGapWidth,
          },
        );
        donorPlaced[did] = placeCandidateGlyph(
          hidden.char,
          built.contours,
          built.advanceWidth,
          estimatedMetrics,
          variant,
          sideBearing,
          fit.slantDeg,
        );
      }

      // Compute shared horizontal span across ground truth and all candidates
      const gtBounds = measureContoursBounds(hidden.glyph.contours);
      let sharedWidth = Math.max(100, gtBounds.maxX - gtBounds.minX);
      if (procPlaced) {
        const pb = measureContoursBounds(procPlaced.contours);
        sharedWidth = Math.max(sharedWidth, pb.maxX - pb.minX);
      }
      for (const did of donorIds) {
        const db = measureContoursBounds(donorPlaced[did].contours);
        sharedWidth = Math.max(sharedWidth, db.maxX - db.minX);
      }

      const gtRast = rasterizeContoursShared(hidden.glyph.contours, estimatedMetrics, sharedWidth);

      if (procPlaced && procPlaced.contours.length > 0) {
        const procRast = rasterizeContoursShared(procPlaced.contours, estimatedMetrics, sharedWidth);
        const iou = maskIoU(gtRast, procRast);
        const advErr =
          Math.abs(procPlaced.advanceWidth - hidden.glyph.metrics.advanceWidth) /
          Math.max(1, estimatedMetrics.capHeight);
        procSum += Math.max(0, iou - advErr * 0.2);
      }

      for (const did of donorIds) {
        const cand = donorPlaced[did];
        const dRast = rasterizeContoursShared(cand.contours, estimatedMetrics, sharedWidth);
        const iou = maskIoU(gtRast, dRast);
        const advErr =
          Math.abs(cand.advanceWidth - hidden.glyph.metrics.advanceWidth) /
          Math.max(1, estimatedMetrics.capHeight);
        donorScores[did] += Math.max(0, iou - advErr * 0.2);
      }
      count++;
    }

    if (count > 0) {
      proceduralMeanIoU = procSum / count;
      for (const did of donorIds) {
        donorScores[did] /= count;
      }
    }
  }

  // Deterministic tie-broken route selection
  let bestDonor: DonorFamilyId = "sans";
  let bestDonorScore = -1;
  for (const did of donorIds) {
    if (donorScores[did] > bestDonorScore + 1e-6) {
      bestDonorScore = donorScores[did];
      bestDonor = did;
    }
  }

  const procMargin = proceduralMeanIoU >= 0.32 ? 0.015 : 0.035;
  const winningRoute: CompletionRouteReport["winningRoute"] =
    proceduralMeanIoU > bestDonorScore + procMargin ? "procedural" : `adapted:${bestDonor}`;

  // Refit using ALL accepted letters in canonical order
  const fullDna =
    allDuals.length > 0 ? extractDualStyleDNA(allDuals, estimatedMetrics) : null;
  const fullTraits = fullDna
    ? applyObservedTraits(canonicalGlyphs, fullDna)
    : { hasSerif: false, terminalStyle: "flat" as const, serifWidth: 0, serifHeight: 0 };
  const fullBank = allDuals.length > 0 ? buildComponentBank(allDuals) : null;
  const fullFit = fullDna
    ? estimateObservedFit(allDuals, fullDna, estimatedMetrics)
    : { widthScale: 1.0, weightScale: 1.0, slantDeg: 0 };

  const glyphs: Record<string, GlyphRecord> = {};
  const provenanceByChar: Record<string, GlyphProvenance> = {};
  const unsupportedChars: string[] = [];

  // Always preserve all traced glyphs first
  for (const g of canonicalGlyphs) {
    glyphs[g.unicode.toString()] = g.glyph;
    provenanceByChar[g.char] = "traced";
  }

  // Generate requested missing characters
  for (const ch of charList) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (glyphs[code.toString()]) continue;

    if (ch === " ") {
      const baseSb = Math.round(estimatedMetrics.capHeight * 0.06);
      const extraSb = Math.max(0, sideBearing - baseSb);
      const spaceAdv = Math.round(estimatedMetrics.unitsPerEm * 0.28 + extraSb * 1.4);
      provenanceByChar[ch] = "adapted";
      glyphs[code.toString()] = {
        unicode: code,
        char: ch,
        origin: "reconstructed_interpolated",
        provenance: "adapted",
        locked: false,
        confidence: 0.9,
        rulesApplied: [`route:${winningRoute}`, `variant:${variant}`],
        rawStrokes: [],
        contours: [],
        metrics: { advanceWidth: spaceAdv, leftSideBearing: 0, rightSideBearing: 0 },
      };
      continue;
    }

    const nfd = ch.normalize("NFD");
    const baseChar = nfd[0];
    const combiningMark = nfd.length > 1 ? nfd.slice(1) : "";

    let contours: VectorContour[] = [];
    let advanceWidth = 500;
    let provenance: GlyphProvenance =
      winningRoute === "procedural" ? "procedural" : "adapted";

    if (winningRoute === "procedural" && fullDna && fullBank && GLYPH_BLUEPRINTS[baseChar]) {
      try {
        const raw = constructDualGlyph(baseChar, fullDna, fullBank, estimatedMetrics);
        const styled = applyStyleDNAToGlyph(raw, fullDna);
        contours = dualGlyphToVectorContours(styled, `proc_${code}`);
        advanceWidth = Math.max(140, Math.round(styled.bbox.width + sideBearing * 2));
      } catch {
        provenance = "adapted";
      }
    }

    if (contours.length === 0) {
      const donorId = winningRoute.startsWith("adapted:")
        ? (winningRoute.split(":")[1] as DonorFamilyId)
        : bestDonor;
      const donorTargetWidthScale = DONOR_PROFILES[donorId].widthScale * 0.2 + fullFit.widthScale * 0.8;
      const built = buildDonorGlyphContours(
        baseChar,
        donorId,
        estimatedMetrics,
        donorTargetWidthScale / DONOR_PROFILES[donorId].widthScale,
        fullFit.weightScale,
        fullFit.slantDeg,
        {
          contrastRatio: fullDna?.contrastRatio,
          stressAngle: fullDna?.stressAngle,
          hasSerif: fullTraits.hasSerif,
          terminalStyle: fullTraits.terminalStyle,
          serifWidth: fullTraits.serifWidth,
          serifHeight: fullTraits.serifHeight,
          squircleFactor: fullDna?.squircleFactor,
          barHeight: fullDna?.barHeight,
          roundWidthScale: fullDna?.roundWidthScale,
          sideBearing,
          isOutlineOnly: fullDna?.logoFlags.isOutlineOnly,
          isStencil: fullDna?.logoFlags.isStencil,
          stencilGapWidth: fullDna?.logoFlags.stencilGapWidth,
        },
      );
      contours = built.contours;
      advanceWidth = built.advanceWidth;
      provenance = "adapted";
    }

    const placed = placeCandidateGlyph(
      baseChar,
      contours,
      advanceWidth,
      estimatedMetrics,
      variant,
      sideBearing,
      fullDna?.slantAngle ?? 0,
    );
    contours = placed.contours;
    advanceWidth = placed.advanceWidth;
    const glyphLsb = placed.leftSideBearing;

    if (combiningMark && contours.length > 0) {
      contours = addDiacriticAccent(
        contours,
        combiningMark[0],
        estimatedMetrics,
        advanceWidth,
        baseChar === baseChar.toUpperCase(),
      );
    }

    if (ch !== " " && !validateContours(contours, advanceWidth)) {
      unsupportedChars.push(ch);
      continue;
    }

    provenanceByChar[ch] = provenance;
    glyphs[code.toString()] = {
      unicode: code,
      char: ch,
      origin: provenance === "procedural" ? "reconstructed_geometric" : "reconstructed_interpolated",
      provenance,
      locked: false,
      confidence: provenance === "procedural" ? 0.72 : 0.8,
      rulesApplied: [
        `route:${winningRoute}`,
        `variant:${variant}`,
      ],
      rawStrokes: [],
      contours,
      metrics: {
        advanceWidth,
        leftSideBearing: glyphLsb,
        rightSideBearing: sideBearing,
      },
    };
  }

  return {
    glyphs,
    provenanceByChar,
    routeReport: {
      winningRoute,
      proceduralMeanIoU: Number(proceduralMeanIoU.toFixed(4)),
      donorScores: {
        sans: Number(donorScores.sans.toFixed(4)),
        serif: Number(donorScores.serif.toFixed(4)),
        condensed: Number(donorScores.condensed.toFixed(4)),
        geometric: Number(donorScores.geometric.toFixed(4)),
      },
      hiddenLettersTested,
      attribution: winningRoute.startsWith("adapted:")
        ? DONOR_ATTRIBUTIONS[winningRoute.split(":")[1] as DonorFamilyId]
        : undefined,
    },
    unsupportedChars,
  };
}
