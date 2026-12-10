import type {
  DualGlyph,
  FontMetricsGlobal,
  GlyphRecord,
  Point,
  RowTypographyMetrics,
} from "@pfs/schema";
import type { AlignedRegion } from "./alignment.js";

const DESCENDER_CHARS = new Set(["g", "j", "p", "q", "y", ",", ";", "Q"]);
const PUNCTUATION_CHARS = new Set([
  "-", "—", "_", ".", ",", ":", ";", "'", "\"", "`", "~", "*", "+", "=", "!", "?", "/", "\\", "(", ")", "[", "]", "&",
]);
const LOWERCASE_XHEIGHT_CHARS = new Set([
  "a", "c", "e", "m", "n", "o", "r", "s", "u", "v", "w", "x", "z",
]);
const CAP_OR_ASCENDER_CHARS = new Set([
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
  "b", "d", "f", "h", "k", "l", "t",
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
]);

// Measure transverse ink runs away from top/bottom serifs and crossbar joins.
// Use each scanline once so a busy glyph cannot dominate the font's weight.
export function measureStemWidth(mask: Uint8Array, width: number, height: number, fallback: number) {
  const rows: number[] = [];
  const step = Math.max(1, Math.floor(height / 32));
  for (let y = Math.floor(height * 0.15); y < height * 0.85; y += step) {
    const runs: number[] = [];
    let run = 0;
    for (let x = 0; x <= width; x++) {
      if (x < width && mask[y * width + x]) run++;
      else if (run) {
        if (run <= height * 0.48) runs.push(run);
        run = 0;
      }
    }
    if (runs.length) rows.push(median(runs, fallback));
  }
  return median(rows, fallback);
}

export function headingInkSpan(ch: string, metrics: FontMetricsGlobal): [number, number] | null {
  if (!/^[a-z0-9]$/i.test(ch)) return null;
  const bottom = /[gjpqy]/.test(ch) ? metrics.descender : metrics.baseline;
  const top = /[acemnorsuvwxzgpqy]/.test(ch) ? metrics.xHeight : metrics.capHeight;
  return [bottom, top];
}

export function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Estimate robust per-row typography metrics in detection-image pixels,
 * then scale to source-image pixels using `scaleY`.
 */
export function estimateRowMetrics(
  regions: readonly AlignedRegion[],
  scaleX: number,
  scaleY: number,
): RowTypographyMetrics[] {
  const byRow = new Map<number, AlignedRegion[]>();
  for (const r of regions) {
    if (r.status === "ignored" || r.status === "rejected" || !r.assignedChar) continue;
    if (!byRow.has(r.rowIndex)) byRow.set(r.rowIndex, []);
    byRow.get(r.rowIndex)!.push(r);
  }

  const results: RowTypographyMetrics[] = [];

  for (const [rowIndex, rowRegs] of Array.from(byRow.entries()).sort((a, b) => a[0] - b[0])) {
    const letterRegs = rowRegs.filter((r) => !PUNCTUATION_CHARS.has(r.assignedChar));
    const metricPool = letterRegs.length > 0 ? letterRegs : rowRegs;

    const nonDescenders = metricPool.filter((r) => !DESCENDER_CHARS.has(r.assignedChar));
    const baselineCandidates = (nonDescenders.length > 0 ? nonDescenders : metricPool).map(
      (r) => r.y + r.height,
    );
    const baselineDetY = median(baselineCandidates, metricPool[0].y + metricPool[0].height);

    const capRegs = metricPool.filter((r) => CAP_OR_ASCENDER_CHARS.has(r.assignedChar));
    const capTops = (capRegs.length > 0 ? capRegs : metricPool).map((r) => r.y);
    const capTopDetY = median(capTops, metricPool[0].y);
    const capHeightDet = Math.max(8, baselineDetY - capTopDetY);

    const xRegs = metricPool.filter((r) => LOWERCASE_XHEIGHT_CHARS.has(r.assignedChar));
    const xHeightDet =
      xRegs.length > 0
        ? Math.max(4, baselineDetY - median(xRegs.map((r) => r.y), capTopDetY))
        : capHeightDet * 0.72;

    const descRegs = metricPool.filter((r) => DESCENDER_CHARS.has(r.assignedChar));
    const descenderDet =
      descRegs.length > 0
        ? Math.max(0, median(descRegs.map((r) => r.y + r.height - baselineDetY), capHeightDet * 0.25))
        : capHeightDet * 0.25;

    const sortedX = [...rowRegs].sort((a, b) => a.x - b.x);
    const gaps: number[] = [];
    for (let i = 1; i < sortedX.length; i++) {
      const gap = sortedX[i].x - (sortedX[i - 1].x + sortedX[i - 1].width);
      if (gap >= 0 && gap < capHeightDet * 1.2) gaps.push(gap);
    }
    const typicalSpacingDet = median(gaps, capHeightDet * 0.14);

    const measuredStrokes = metricPool
      .map((r) => r.strokeWidthPx)
      .filter((s): s is number => typeof s === "number" && s > 0);
    const medianStrokeDet = median(measuredStrokes, capHeightDet * 0.14);

    results.push({
      rowIndex,
      baselineY: baselineDetY * scaleY,
      capHeightPx: capHeightDet * scaleY,
      xHeightPx: xHeightDet * scaleY,
      ascenderPx: capHeightDet * 1.08 * scaleY,
      descenderPx: descenderDet * scaleY,
      typicalSpacingPx: typicalSpacingDet * scaleX,
      medianStrokeWidthPx: Math.max(1.5, medianStrokeDet * scaleX),
    });
  }

  return results;
}

/**
 * Derive global font metrics (1000 UPM) from the primary text row.
 */
export function deriveGlobalFontMetrics(
  rowMetrics: readonly RowTypographyMetrics[],
  baseMetrics?: FontMetricsGlobal,
): FontMetricsGlobal {
  const unitsPerEm = baseMetrics?.unitsPerEm ?? 1000;
  const capHeight = baseMetrics?.capHeight ?? 700;
  if (rowMetrics.length === 0) {
    return (
      baseMetrics ?? {
        unitsPerEm,
        ascender: 800,
        capHeight,
        xHeight: 500,
        baseline: 0,
        descender: -200,
      }
    );
  }

  // Primary row = row with largest capHeightPx
  const primary = [...rowMetrics].sort((a, b) => b.capHeightPx - a.capHeightPx)[0];
  const xRatio = Math.max(0.60, Math.min(0.80, primary.xHeightPx / Math.max(1, primary.capHeightPx)));
  const descRatio = Math.max(0.15, Math.min(0.4, primary.descenderPx / Math.max(1, primary.capHeightPx)));

  return {
    unitsPerEm,
    ascender: Math.round(capHeight * 1.12),
    capHeight,
    xHeight: Math.round(capHeight * xRatio),
    baseline: 0,
    descender: -Math.round(capHeight * descRatio),
  };
}

/**
 * Convert a GlyphRecord's vector contours into a lightweight DualGlyph
 * for @pfs/core-engine StyleDNA & ComponentBank analysis.
 */
export function glyphRecordToDualGlyph(
  glyph: GlyphRecord,
  _metrics: FontMetricsGlobal,
): DualGlyph | null {
  const outlines: Point[][] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of glyph.contours) {
    const pts: Point[] = [];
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
      outlines.push(pts);
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }

  if (outlines.length === 0) return null;

  return {
    char: glyph.char,
    source: "logo-image",
    skeletons: [],
    contours: outlines,
    bbox: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    },
    approved: true,
  };
}
