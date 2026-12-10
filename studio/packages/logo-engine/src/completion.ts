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
import { headingInkSpan, median } from "./metrics.js";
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

function rasterizeFontContours(
  contours: readonly VectorContour[],
  metrics: FontMetricsGlobal,
  gridW: number = 32,
  gridH: number = 32,
): { mask: Uint8Array; minX: number; maxX: number } {
  const mask = new Uint8Array(gridW * gridH);
  let minX = Infinity;
  let maxX = -Infinity;

  const polys: Array<Array<{ x: number; y: number }>> = [];
  for (const c of contours) {
    const pts: Array<{ x: number; y: number }> = [];
    for (const cmd of c.commands) {
      if (cmd.type === "M" || cmd.type === "L") {
        pts.push({ x: cmd.values[0], y: cmd.values[1] });
      } else if (cmd.type === "C") {
        pts.push({ x: cmd.values[4], y: cmd.values[5] });
      } else if (cmd.type === "Q") {
        pts.push({ x: cmd.values[2], y: cmd.values[3] });
      }
    }
    if (pts.length >= 3) {
      polys.push(pts);
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
      }
    }
  }

  if (polys.length === 0 || !Number.isFinite(minX)) {
    return { mask, minX: 0, maxX: 0 };
  }

  const yMin = metrics.descender;
  const yMax = metrics.ascender;
  const xSpan = Math.max(100, maxX - minX);
  const ySpan = Math.max(100, yMax - yMin);

  for (let gy = 0; gy < gridH; gy++) {
    const fy = yMax - ((gy + 0.5) / gridH) * ySpan;
    for (let gx = 0; gx < gridW; gx++) {
      const fx = minX + ((gx + 0.5) / gridW) * xSpan;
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

  return { mask, minX, maxX };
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
    // Diaeresis (two dots)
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

  // Acute, grave, circumflex, tilde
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
  const avgWidthRatio =
    duals.reduce((s, d) => s + d.bbox.width / Math.max(1, metrics.capHeight), 0) / duals.length;
  const widthScale = Math.max(0.72, Math.min(1.35, avgWidthRatio / 0.72));

  const weightScale = dna.baseWeight / 90;
  const slantDeg = Math.max(-18, Math.min(18, dna.slantAngle ?? 0));
  return { widthScale, weightScale, slantDeg };
}

/**
 * Complete missing characters for a logo using two candidate routes:
 *  1) Procedural (@pfs/core-engine StyleDNA + ComponentBank + Blueprints)
 *  2) Adapted (4-donor open-font pack fitted to observed letter proportions)
 * Chooses the winning route via leave-one-out hidden-letter cross-validation when >= 4
 * distinct accepted letters are available.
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

  const tracedByChar = new Map<string, TracedGlyphOutput>();
  for (const g of acceptedGlyphs) {
    tracedByChar.set(g.char, g);
  }

  const allDuals = acceptedGlyphs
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

  function fitStroke(glyphs: readonly TracedGlyphOutput[], dna: StyleDNA) {
    const measured = glyphs.map(g => g.stemWidthUnits).filter((w): w is number => w !== undefined && w > 0);
    const primary = rowMetrics?.length ? rowMetrics.reduce((tallest, row) => row.capHeightPx > tallest.capHeightPx ? row : tallest) : undefined;
    const fallback = primary?.capHeightPx
      ? primary.medianStrokeWidthPx * estimatedMetrics.capHeight / primary.capHeightPx
      : dna.baseWeight;
    dna.baseWeight = Math.max(8, Math.min(estimatedMetrics.capHeight * 0.48, median(measured, fallback)));
  }

  // Cross-validate when >= 4 distinct accepted letters exist
  if (allDuals.length >= 4) {
    const testSubset = acceptedGlyphs.slice(0, Math.min(3, acceptedGlyphs.length));
    let procSum = 0;
    let count = 0;

    for (const hidden of testSubset) {
      if (!hidden.dualGlyph) continue;
      const remainingDuals = allDuals.filter((d) => d.char !== hidden.char);
      if (remainingDuals.length === 0) continue;

      hiddenLettersTested.push(hidden.char);
      const subDna = extractDualStyleDNA(remainingDuals, estimatedMetrics);
      fitStroke(acceptedGlyphs.filter(g => g !== hidden), subDna);
      const subBank = buildComponentBank(remainingDuals);
      const gtRast = rasterizeFontContours(hidden.glyph.contours, estimatedMetrics);

      // 1. Procedural prediction
      try {
        const procRaw = constructDualGlyph(hidden.char, subDna, subBank, estimatedMetrics);
        const procStyled = applyStyleDNAToGlyph(procRaw, subDna);
        const procContours = dualGlyphToVectorContours(procStyled, "cv_p");
        const procRast = rasterizeFontContours(procContours, estimatedMetrics);
        const iou = maskIoU(gtRast.mask, procRast.mask);
        const advErr =
          Math.abs(procStyled.bbox.width - (hidden.glyph.metrics.advanceWidth - 80)) /
          Math.max(1, estimatedMetrics.capHeight);
        procSum += Math.max(0, iou - advErr * 0.15);
      } catch {
        // Unsupported by procedural rules
      }

      // 2. Donor predictions
      const fit = estimateObservedFit(remainingDuals, subDna, estimatedMetrics);
      for (const did of donorIds) {
        const built = buildDonorGlyphContours(
          hidden.char,
          did,
          estimatedMetrics,
          fit.widthScale / DONOR_PROFILES[did].widthScale,
          fit.weightScale,
          fit.slantDeg,
        );
        const dRast = rasterizeFontContours(built.contours, estimatedMetrics);
        const iou = maskIoU(gtRast.mask, dRast.mask);
        const advErr =
          Math.abs(built.advanceWidth - hidden.glyph.metrics.advanceWidth) /
          Math.max(1, estimatedMetrics.capHeight);
        donorScores[did] += Math.max(0, iou - advErr * 0.15);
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

  // Pick winning route
  let bestDonor: DonorFamilyId = "sans";
  let bestDonorScore = -1;
  for (const did of donorIds) {
    if (donorScores[did] > bestDonorScore) {
      bestDonorScore = donorScores[did];
      bestDonor = did;
    }
  }

  const winningRoute: CompletionRouteReport["winningRoute"] =
    proceduralMeanIoU > bestDonorScore + 0.04 ? "procedural" : `adapted:${bestDonor}`;

  // Refit using ALL accepted letters
  const fullDna =
    allDuals.length > 0 ? extractDualStyleDNA(allDuals, estimatedMetrics) : null;
  if (fullDna) fitStroke(acceptedGlyphs, fullDna);
  const fullBank = allDuals.length > 0 ? buildComponentBank(allDuals) : null;
  const fullFit = fullDna
    ? estimateObservedFit(allDuals, fullDna, estimatedMetrics)
    : { widthScale: 1.0, weightScale: 1.0, slantDeg: 0 };

  const glyphs: Record<string, GlyphRecord> = {};
  const provenanceByChar: Record<string, GlyphProvenance> = {};
  const unsupportedChars: string[] = [];

  // Always preserve all traced glyphs first
  for (const g of acceptedGlyphs) {
    glyphs[g.unicode.toString()] = g.glyph;
    provenanceByChar[g.char] = "traced";
  }

  // Generate requested missing characters
  for (const ch of charList) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (glyphs[code.toString()]) continue; // Never overwrite traced glyphs

    // Support precomposed Latin accents via NFD decomposition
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
        advanceWidth = Math.max(140, Math.round(styled.bbox.width + 90));
      } catch {
        provenance = "adapted";
      }
    }

    if (contours.length === 0) {
      const donorId = winningRoute.startsWith("adapted:")
        ? (winningRoute.split(":")[1] as DonorFamilyId)
        : bestDonor;
      const built = buildDonorGlyphContours(
        baseChar,
        donorId,
        estimatedMetrics,
        fullFit.widthScale / DONOR_PROFILES[donorId].widthScale,
        fullFit.weightScale,
        fullFit.slantDeg,
      );
      contours = built.contours;
      advanceWidth = built.advanceWidth;
      provenance = "adapted";
    }

    // Blueprints describe centerlines. Set the finished ink, including the
    // expanded stroke, on the same baseline and height as traced letters.
    const span = variant === "heading" ? headingInkSpan(baseChar, estimatedMetrics) : null;
    if (span && contours.length) {
      let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
      for (const contour of contours) {
        for (const { values } of contour.commands) {
          for (let i = 0; i < values.length; i += 2) {
            left = Math.min(left, values[i]);
            right = Math.max(right, values[i]);
            low = Math.min(low, values[i + 1]);
            high = Math.max(high, values[i + 1]);
          }
        }
      }
      const yScale = (span[1] - span[0]) / Math.max(1, high - low);
      for (const contour of contours) {
        for (const { values } of contour.commands) {
          for (let i = 0; i < values.length; i += 2) {
            values[i] = Math.round(45 + values[i] - left);
            values[i + 1] = Math.round(span[0] + (values[i + 1] - low) * yScale);
          }
        }
      }
      advanceWidth = Math.round(right - left) + 90;
    }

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
        leftSideBearing: 45,
        rightSideBearing: 45,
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
