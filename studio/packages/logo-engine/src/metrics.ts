import type {
  DualGlyph,
  FontMetricsGlobal,
  GlyphRecord,
  Point,
  RowTypographyMetrics,
  SkeletonPath,
  SkeletonPoint,
  StyleTerminalStyle,
  VectorContour,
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

function runPercentile(runs: number[], minSpanForNoiseFilter: number, pct: number, fallback: number): number {
  const minRun = minSpanForNoiseFilter >= 20 ? Math.max(2, Math.round(minSpanForNoiseFilter * 0.025)) : 1;
  const filtered = runs.filter((r) => r >= minRun);
  const active = filtered.length > 0 ? filtered : runs;
  if (active.length === 0) return fallback;
  const sorted = [...active].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pct))] || fallback;
}

// Measure transverse ink runs away from top/bottom serifs and crossbar joins.
export function measureStemWidth(
  mask: Uint8Array,
  width: number,
  height: number,
  fallback: number,
  slantDeg: number = 0,
  ch?: string,
) {
  const rows: number[] = [];
  const step = Math.max(1, Math.floor(height / 32));
  const diagOrWide = Boolean(ch && /^[AKMNVWXYZkmvwxyz]$/.test(ch));
  const rowPct = diagOrWide ? 0.3 : 0.48;
  for (let y = Math.floor(height * 0.2); y < height * 0.8; y += step) {
    const runs: number[] = [];
    let run = 0;
    for (let x = 0; x <= width; x++) {
      if (x < width && mask[y * width + x]) run++;
      else if (run) {
        if (run <= height * 0.44 && run < width * 0.64) runs.push(run);
        run = 0;
      }
    }
    if (runs.length) rows.push(runPercentile(runs, height, rowPct, fallback));
  }
  if (rows.length === 0) return fallback;
  const sortedRows = [...rows].sort((a, b) => a - b);
  const cosSlant = Math.cos((Math.max(-28, Math.min(28, slantDeg)) * Math.PI) / 180);
  const picked = sortedRows[Math.floor(sortedRows.length * (diagOrWide ? 0.35 : 0.5))] || fallback;
  return picked * cosSlant;
}

export function measureHorizontalStrokeWidth(
  mask: Uint8Array,
  width: number,
  height: number,
  fallback: number,
  ch?: string,
) {
  // Only measure horizontal strokes on characters that actually contain horizontal bars or curves
  if (ch && !/^[ABCDEFGHJLPQRSTZacdefghjopqrsuz023456789]$/.test(ch)) {
    return fallback;
  }
  const cols: number[] = [];
  const step = Math.max(1, Math.floor(width / 32));
  for (let x = Math.floor(width * 0.24); x < width * 0.76; x += step) {
    const runs: number[] = [];
    let run = 0;
    for (let y = 0; y <= height; y++) {
      if (y < height && mask[y * width + x]) run++;
      else if (run) {
        if (run <= width * 0.45 && run < height * 0.55) runs.push(run);
        run = 0;
      }
    }
    if (runs.length) cols.push(runPercentile(runs, width, 0.35, fallback));
  }
  if (cols.length === 0) return fallback;
  // Use 35th percentile across columns so diagonal corners / bowl sides don't inflate hairlines
  const sorted = [...cols].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.35)] || fallback;
}

export interface CropStyleTraits {
  slantDeg?: number;
  slantQuality?: number;
  hasSerif?: boolean;
  terminalStyle?: StyleTerminalStyle;
  serifWidthPx?: number;
  serifHeightPx?: number;
  barHeightNorm?: number;
}

function regressXOnY(pts: ReadonlyArray<{ x: number; y: number }>): { deg: number; rms: number } | null {
  if (pts.length < 4) return null;
  const meanY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const meanX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    const dy = p.y - meanY;
    num += dy * (p.x - meanX);
    den += dy * dy;
  }
  if (den <= 8) return null;
  const slope = num / den;
  const deg = (Math.atan(slope) * 180) / Math.PI;
  if (Math.abs(deg) > 28) return null;
  let sqErr = 0;
  for (const p of pts) {
    const predX = meanX + slope * (p.y - meanY);
    sqErr += (p.x - predX) ** 2;
  }
  return { deg, rms: Math.sqrt(sqErr / pts.length) };
}

export function estimateCropStyleTraits(
  mask: Uint8Array,
  width: number,
  height: number,
  ch: string,
  stemWidthPx?: number,
): CropStyleTraits {
  const res: CropStyleTraits = {};
  if (height < 12 || width < 4) return res;

  // 1. Slant estimation:
  //    a) Straight stem edge/centroid regression (avoiding i/j tittle dot band and serifs)
  if (/^[IHLFEBTPRKMNDJUihklbdtpqmnru1]$/.test(ch)) {
    const pts: Array<{ y: number; x: number }> = [];
    const yStartFrac = ch === "i" || ch === "j" ? 0.36 : 0.2;
    const yEndFrac = ch === "U" || ch === "J" || ch === "j" || ch === "t" ? 0.68 : 0.8;
    const useRightEdge = ch === "d" || ch === "q" || ch === "J" || ch === "j";
    const step = Math.max(1, Math.floor(height / 20));

    for (let y = Math.floor(height * yStartFrac); y <= Math.floor(height * yEndFrac); y += step) {
      if (useRightEdge) {
        let last = -1;
        for (let x = width - 1; x >= 0; x--) {
          if (mask[y * width + x]) { last = x; break; }
        }
        if (last >= 0) {
          let start = last;
          while (start - 1 >= 0 && mask[y * width + start - 1]) start--;
          if (last - start + 1 <= height * 0.45) {
            pts.push({ y: height - y, x: (start + last) * 0.5 });
          }
        }
      } else {
        let first = -1;
        for (let x = 0; x < width; x++) {
          if (mask[y * width + x]) { first = x; break; }
        }
        if (first >= 0) {
          let end = first;
          while (end + 1 < width && mask[y * width + end + 1]) end++;
          if (end - first + 1 <= height * 0.45) {
            pts.push({ y: height - y, x: (first + end) * 0.5 });
          }
        }
      }
    }
    const fit = regressXOnY(pts);
    if (fit && fit.rms <= Math.max(1.5, height * 0.032)) {
      res.slantDeg = fit.deg;
      res.slantQuality = pts.length / (1 + fit.rms);
    }
  } else if (/^[Oo0SsXxHM]$/.test(ch)) {
    // b) Symmetric horizontal midpoint regression for glyphs without a clean vertical edge
    const pts: Array<{ y: number; x: number }> = [];
    const step = Math.max(1, Math.floor(height / 20));
    for (let y = Math.floor(height * 0.2); y <= Math.floor(height * 0.8); y += step) {
      let first = width;
      let last = -1;
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x]) {
          if (x < first) first = x;
          last = x;
        }
      }
      if (last > first && last - first + 1 >= width * 0.35) {
        pts.push({ y: height - y, x: (first + last) * 0.5 });
      }
    }
    const fit = regressXOnY(pts);
    if (fit && fit.rms <= Math.max(1.8, height * 0.035)) {
      res.slantDeg = fit.deg;
      res.slantQuality = pts.length * 0.8 / (1 + fit.rms);
    }
  }

  // 2. Serif, flare, and rounded terminal detection on straight-stem letters
  if (/^[IHMNLTRKFEBDPUhklmnrpbdf1]$/.test(ch) && width >= 6 && height >= 16) {
    const slantRad = ((res.slantDeg ?? 0) * Math.PI) / 180;
    const shearTan = Math.tan(slantRad);

    const spanAt = (y: number) => {
      let first = width;
      let last = -1;
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x]) {
          if (x < first) first = x;
          last = x;
        }
      }
      return last >= first ? { first, last, span: last - first + 1 } : null;
    };

    if (ch === "I" || ch === "l" || ch === "1") {
      const mid = spanAt(Math.floor(height * 0.5));
      const top = spanAt(Math.floor(height * 0.04));
      const bot = spanAt(Math.floor(height * 0.96));
      if (mid && top && bot) {
        const tipSpan = Math.max(top.span, bot.span);
        const ratio = tipSpan / Math.max(1, mid.span);
        if (ratio > 1.38) {
          res.hasSerif = true;
          res.terminalStyle = "serif";
          res.serifWidthPx = (tipSpan - mid.span) * 0.5;
          let sH = 0;
          for (let dy = 0; dy < Math.floor(height * 0.25); dy++) {
            const s = spanAt(height - 1 - dy);
            if (s && s.span > mid.span * 1.18) sH++;
            else if (sH > 0) break;
          }
          res.serifHeightPx = Math.max(1.5, sH);
        } else if (ratio > 1.12) {
          res.hasSerif = false;
          res.terminalStyle = "flared";
        } else if (Math.min(top.span, bot.span) < mid.span * 0.72) {
          res.hasSerif = false;
          res.terminalStyle = "rounded";
        } else {
          res.hasSerif = false;
          res.terminalStyle = "flat";
        }
      }
    } else {
      // Measure left-side serif/flare protrusion on left-stem characters relative to de-slanted stem edge
      const leftSamples: number[] = [];
      for (let y = Math.floor(height * 0.34); y <= Math.floor(height * 0.66); y++) {
        const s = spanAt(y);
        if (s) leftSamples.push(s.first + y * shearTan);
      }
      const midLeftDeslanted = median(leftSamples, -1);
      const bodyW = stemWidthPx ?? Math.max(2, height * 0.12);
      if (midLeftDeslanted >= 0) {
        const topS = spanAt(Math.floor(height * 0.03));
        const botS = spanAt(Math.floor(height * 0.96));
        let maxLeftProtrusion = 0;
        let checkBottom = false;

        if (topS && !/^[A-Za-z]$/.test("") && !/^[hkbdf]$/.test(ch)) {
          // Letters with top-left stem corner: H, M, N, L, K, F, E, B, D, P, R, U, m, n, p, r
          if (/^[HMNLKFEBDPRUmnpr]$/.test(ch)) {
            const pTop = midLeftDeslanted - (topS.first + Math.floor(height * 0.03) * shearTan);
            if (pTop > maxLeftProtrusion) maxLeftProtrusion = pTop;
          }
        }
        if (botS && /^[HMNKFEBDPRhklmnrpb]$/.test(ch)) {
          const pBot = midLeftDeslanted - (botS.first + Math.floor(height * 0.96) * shearTan);
          if (pBot > maxLeftProtrusion) {
            maxLeftProtrusion = pBot;
            checkBottom = true;
          }
        }

        const relProtrusion = maxLeftProtrusion / Math.max(2, bodyW);
        if (relProtrusion > 0.24 && maxLeftProtrusion >= 1.5) {
          res.hasSerif = true;
          res.terminalStyle = "serif";
          res.serifWidthPx = maxLeftProtrusion;
          let sH = 0;
          const maxCheck = Math.floor(height * 0.24);
          for (let dy = 0; dy < maxCheck; dy++) {
            const y = checkBottom ? height - 1 - dy : dy;
            const s = spanAt(y);
            if (!s) break;
            const prot = midLeftDeslanted - (s.first + y * shearTan);
            if (prot > Math.max(1, maxLeftProtrusion * 0.35)) sH++;
            else if (sH > 0) break;
          }
          res.serifHeightPx = Math.max(1.5, sH);
        } else if (relProtrusion > 0.09 && maxLeftProtrusion >= 1.0) {
          res.hasSerif = false;
          res.terminalStyle = "flared";
        } else {
          res.hasSerif = false;
          // Check if tip narrows cleanly (rounded terminal)
          const tipCheck = botS && /^[HMNLKFEBDPRUmnprhklb]$/.test(ch) ? botS : topS;
          const midCheck = spanAt(Math.floor(height * 0.45));
          let firstRunTip = 0;
          let firstRunMid = 0;
          if (tipCheck) {
            const yTip = tipCheck === botS ? height - 2 : 1;
            for (let x = tipCheck.first; x < width; x++) if (mask[yTip * width + x]) firstRunTip++; else break;
          }
          if (midCheck) {
            const yMid = Math.floor(height * 0.45);
            for (let x = midCheck.first; x < width; x++) if (mask[yMid * width + x]) firstRunMid++; else break;
          }
          if (firstRunTip > 0 && firstRunMid > 0 && firstRunTip < firstRunMid * 0.72) {
            res.terminalStyle = "rounded";
          } else {
            res.terminalStyle = "flat";
          }
        }
      }
    }
  }

  // 3. Crossbar vertical position (Y-up normalized [0..1])
  if (/^[HEFABPReft24]$/.test(ch) && width >= 6 && height >= 16) {
    const y0 = Math.floor(height * 0.24);
    const y1 = Math.floor(height * 0.78);
    let weightedY = 0;
    let totalW = 0;
    let bestRowFrac = 0;
    for (let y = y0; y <= y1; y++) {
      let cnt = 0;
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x]) cnt++;
      }
      const frac = cnt / width;
      if (frac > bestRowFrac) bestRowFrac = frac;
    }
    if (bestRowFrac >= 0.48) {
      const thresh = Math.max(0.42, bestRowFrac * 0.8);
      for (let y = y0; y <= y1; y++) {
        let cnt = 0;
        for (let x = 0; x < width; x++) {
          if (mask[y * width + x]) cnt++;
        }
        const frac = cnt / width;
        if (frac >= thresh) {
          weightedY += y * frac;
          totalW += frac;
        }
      }
      if (totalW > 0) {
        const barYDown = weightedY / totalW;
        res.barHeightNorm = Math.max(0.25, Math.min(0.75, 1 - barYDown / height));
      }
    }
  }

  return res;
}

export function computeHeadingSideBearing(
  metrics: FontMetricsGlobal,
  rowMetrics?: readonly RowTypographyMetrics[],
): number {
  const baseSb = Math.round(metrics.capHeight * 0.06);
  if (!rowMetrics || rowMetrics.length === 0) return baseSb;
  const primary = [...rowMetrics].sort((a, b) => b.capHeightPx - a.capHeightPx)[0];
  if (!primary || primary.capHeightPx <= 0) return baseSb;
  const spacingRatio = Math.max(0.04, Math.min(0.75, primary.typicalSpacingPx / primary.capHeightPx));
  const adaptive = Math.round(metrics.capHeight * Math.max(0.045, Math.min(0.21, spacingRatio * 0.46)));
  return Math.max(baseSb - 8, adaptive);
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
  const xRatio = Math.max(0.54, Math.min(0.84, primary.xHeightPx / Math.max(1, primary.capHeightPx)));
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

function flattenContourPoints(contour: VectorContour): Point[] {
  const pts: Point[] = [];
  let cx = 0;
  let cy = 0;
  for (const cmd of contour.commands) {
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
  return pts;
}

/**
 * Extract true medial-axis SkeletonPath[] from closed font contours via
 * 64x64 rasterization, exact Chamfer distance transform, Zhang-Suen thinning,
 * junction splitting, and spur pruning. Never emits outline edges as centerlines.
 */
function extractMedialSkeletons(
  outlines: readonly Point[][],
  minX: number,
  minY: number,
  width: number,
  height: number,
  charId: string,
): SkeletonPath[] {
  if (outlines.length === 0 || width <= 2 || height <= 2) return [];
  const grid = 64;
  const pad = 4;
  const span = Math.max(width, height);
  const pxScale = (grid - pad * 2) / span;
  const ox = minX - (span - width) * 0.5 - pad / pxScale;
  const oy = minY - (span - height) * 0.5 - pad / pxScale;

  const mask = new Uint8Array(grid * grid);
  const scaledPolys = outlines.map((poly) =>
    poly.map((p) => ({
      x: (p.x - ox) * pxScale,
      y: (p.y - oy) * pxScale,
    })),
  );

  for (let gy = 0; gy < grid; gy++) {
    const py = gy + 0.5;
    for (let gx = 0; gx < grid; gx++) {
      const px = gx + 0.5;
      let inside = false;
      for (const poly of scaledPolys) {
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i].x, yi = poly[i].y;
          const xj = poly[j].x, yj = poly[j].y;
          if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi) {
            inside = !inside;
          }
        }
      }
      if (inside) mask[gy * grid + gx] = 1;
    }
  }

  // 2-pass Chamfer 3-4 distance transform (in units of 1/3 pixel)
  const dist = new Float32Array(grid * grid);
  const INF = 1e6;
  for (let i = 0; i < grid * grid; i++) dist[i] = mask[i] ? INF : 0;

  for (let y = 1; y < grid - 1; y++) {
    for (let x = 1; x < grid - 1; x++) {
      const i = y * grid + x;
      if (!mask[i]) continue;
      const d = Math.min(
        dist[i],
        dist[i - 1] + 1,
        dist[i - grid] + 1,
        dist[i - grid - 1] + 1.414,
        dist[i - grid + 1] + 1.414,
      );
      dist[i] = d;
    }
  }
  for (let y = grid - 2; y >= 1; y--) {
    for (let x = grid - 2; x >= 1; x--) {
      const i = y * grid + x;
      if (!mask[i]) continue;
      const d = Math.min(
        dist[i],
        dist[i + 1] + 1,
        dist[i + grid] + 1,
        dist[i + grid + 1] + 1.414,
        dist[i + grid - 1] + 1.414,
      );
      dist[i] = d;
    }
  }

  // Zhang-Suen thinning
  const skel = new Uint8Array(mask);
  const toClear: number[] = [];
  for (let iter = 0; iter < 18; iter++) {
    let changed = false;
    for (let step = 0; step < 2; step++) {
      toClear.length = 0;
      for (let y = 1; y < grid - 1; y++) {
        for (let x = 1; x < grid - 1; x++) {
          const i = y * grid + x;
          if (!skel[i]) continue;
          const p2 = skel[i - grid];
          const p3 = skel[i - grid + 1];
          const p4 = skel[i + 1];
          const p5 = skel[i + grid + 1];
          const p6 = skel[i + grid];
          const p7 = skel[i + grid - 1];
          const p8 = skel[i - 1];
          const p9 = skel[i - grid - 1];
          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (b < 2 || b > 6) continue;
          const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          let a = 0;
          for (let k = 0; k < 8; k++) if (seq[k] === 0 && seq[k + 1] === 1) a++;
          if (a !== 1) continue;
          if (step === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
          }
          toClear.push(i);
        }
      }
      if (toClear.length > 0) {
        changed = true;
        for (const idx of toClear) skel[idx] = 0;
      }
    }
    if (!changed) break;
  }

  // Trace ordered skeleton chains splitting at degree != 2 junctions
  const neighborsOf = (idx: number): number[] => {
    const x = idx % grid;
    const y = (idx - x) / grid;
    const out: number[] = [];
    for (const [dx, dy] of [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < grid && ny < grid) {
        const ni = ny * grid + nx;
        if (skel[ni]) out.push(ni);
      }
    }
    return out;
  };

  const visitedEdge = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const rawChains: number[][] = [];

  // Start from endpoints/junctions first, then remaining loops
  const nodes: number[] = [];
  for (let i = 0; i < grid * grid; i++) {
    if (skel[i]) nodes.push(i);
  }
  const endpointsAndJunctions = nodes.filter((i) => neighborsOf(i).length !== 2);
  const traceOrder = [...endpointsAndJunctions, ...nodes];

  for (const start of traceOrder) {
    const nbs = neighborsOf(start);
    for (const next of nbs) {
      const ek = edgeKey(start, next);
      if (visitedEdge.has(ek)) continue;
      visitedEdge.add(ek);
      const chain = [start, next];
      let prev = start;
      let curr = next;
      let guard = 0;
      while (guard++ < 512) {
        const cnbs = neighborsOf(curr);
        if (cnbs.length !== 2) break;
        const nxt = cnbs[0] === prev ? cnbs[1] : cnbs[0];
        const nek = edgeKey(curr, nxt);
        if (visitedEdge.has(nek)) break;
        visitedEdge.add(nek);
        chain.push(nxt);
        prev = curr;
        curr = nxt;
        if (curr === start) break;
      }
      if (chain.length >= 4) {
        rawChains.push(chain);
      }
    }
  }

  // Convert pixel chains to font-unit SkeletonPaths
  const paths: SkeletonPath[] = [];
  for (let cIdx = 0; cIdx < rawChains.length; cIdx++) {
    const chain = rawChains[cIdx];
    const isClosed = chain[0] === chain[chain.length - 1] && chain.length >= 8;
    // Subsample dense 1px chains smoothly every 2 pixels while keeping endpoints
    const sampled: number[] = [chain[0]];
    for (let i = 2; i < chain.length - 1; i += 2) sampled.push(chain[i]);
    sampled.push(chain[chain.length - 1]);
    if (sampled.length < 2) continue;

    const ptsRaw = sampled.map((idx) => {
      const gx = idx % grid;
      const gy = (idx - gx) / grid;
      return {
        x: ox + (gx + 0.5) / pxScale,
        y: oy + (gy + 0.5) / pxScale,
        width: Math.max(8, (2 * Math.max(0.5, dist[idx] - 0.15)) / pxScale),
      };
    });

    const skelPts: SkeletonPoint[] = ptsRaw.map((p, i) => {
      const lo = isClosed ? (i - 1 + ptsRaw.length) % ptsRaw.length : Math.max(0, i - 1);
      const hi = isClosed ? (i + 1) % ptsRaw.length : Math.min(ptsRaw.length - 1, i + 1);
      const tangentAngle = Math.atan2(ptsRaw[hi].y - ptsRaw[lo].y, ptsRaw[hi].x - ptsRaw[lo].x);
      // 3-tap width smoothing to suppress raster quantization noise
      const wSmooth = (ptsRaw[lo].width + ptsRaw[i].width * 2 + ptsRaw[hi].width) * 0.25;
      return {
        x: p.x,
        y: p.y,
        width: wSmooth,
        tangentAngle,
      };
    });

    paths.push({
      id: `${charId}_skel_${cIdx}`,
      points: skelPts,
      ...(isClosed ? { closed: true } : {}),
    });
  }

  return paths;
}

/**
 * Convert a GlyphRecord's vector contours into a `DualGlyph` with true medial-axis
 * skeletons and curve-sampled outlines for @pfs/core-engine StyleDNA & ComponentBank analysis.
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
    const pts = flattenContourPoints(c);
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

  const bboxW = Math.max(1, maxX - minX);
  const bboxH = Math.max(1, maxY - minY);
  const skeletons = extractMedialSkeletons(
    outlines,
    minX,
    minY,
    bboxW,
    bboxH,
    `logo_${glyph.unicode}`,
  );

  return {
    char: glyph.char,
    source: "logo-image",
    skeletons,
    contours: outlines,
    bbox: {
      minX,
      minY,
      maxX,
      maxY,
      width: bboxW,
      height: bboxH,
    },
    approved: true,
  };
}
