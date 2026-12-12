import { Font } from "fonteditor-core";
import { createDefaultProject } from "@pfs/schema";
import { buildComponentBank } from "@pfs/core-engine";
import { compileFont, completeAlphabet, extractLogoFont } from "../index.js";
import { buildBenchmarkFixtures } from "./fixtures.js";

export const DEFAULT_HEADING_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 &():.,-!?/'\"éèêëáàâäñóöúüç";

export const BENCHMARK_SEED = 20261212;

export interface ReferenceFontSpec {
  id: string;
  split: "tune" | "reserved";
  style: string;
  file: string;
  label: string;
  allowLowercase: boolean;
}

export const REFERENCE_FONTS: readonly ReferenceFontSpec[] = [
  // Tuning families (8 distinct families)
  { id: "century_gothic", split: "tune", style: "geometric_sans", file: "GOTHIC.TTF", label: "Century Gothic", allowLowercase: true },
  { id: "bodoni_mt", split: "tune", style: "high_contrast_serif", file: "BOD_R.TTF", label: "Bodoni MT", allowLowercase: true },
  { id: "agency_fb", split: "tune", style: "condensed_sans", file: "AGENCYB.TTF", label: "Agency FB Bold", allowLowercase: true },
  { id: "arial_black", split: "tune", style: "heavy_sans", file: "ariblk.ttf", label: "Arial Black", allowLowercase: true },
  { id: "times_italic", split: "tune", style: "italic_serif", file: "timesi.ttf", label: "Times New Roman Italic", allowLowercase: true },
  { id: "rockwell_bold", split: "tune", style: "slab_serif", file: "ROCKB.TTF", label: "Rockwell Bold", allowLowercase: true },
  { id: "eras_bold", split: "tune", style: "italic_display_sans", file: "ERASBD.TTF", label: "Eras Bold ITC", allowLowercase: true },
  { id: "stencil", split: "tune", style: "stencil_display", file: "STENCIL.TTF", label: "Stencil (Unicase)", allowLowercase: false },

  // Reserved holdout families (3 completely disjoint families, never tuned on)
  { id: "baskerville", split: "reserved", style: "transitional_serif", file: "BASKVILL.TTF", label: "Baskerville Old Face", allowLowercase: true },
  { id: "impact", split: "reserved", style: "condensed_heavy", file: "impact.ttf", label: "Impact", allowLowercase: true },
  { id: "trebuchet_italic", split: "reserved", style: "italic_humanist_sans", file: "trebucit.ttf", label: "Trebuchet MS Italic", allowLowercase: true },
];

export interface WordPairSpec {
  id: string;
  source: string;
  target: string;
  isLowerOrMixed: boolean;
}

export const WORD_PAIRS: readonly WordPairSpec[] = [
  { id: "hand_to_vex_spot", source: "HAND", target: "VEX SPOT", isLowerOrMixed: false },
  { id: "motor_to_clash", source: "MOTOR", target: "CLASH", isLowerOrMixed: false },
  { id: "silver_to_gotham", source: "SILVER", target: "GOTHAM", isLowerOrMixed: false },
  { id: "void_to_blush", source: "VOID", target: "BLUSH", isLowerOrMixed: false },
  { id: "handy_to_vex_spot_lc", source: "handy", target: "vex spot", isLowerOrMixed: true },
  { id: "silver_to_gotham_mc", source: "Silver", target: "Gotham", isLowerOrMixed: true },
];

export const HEADING_PHRASES = [
  "Overview & Synopsis",
  "Top Cast Members",
  "Seasons & Episode Guide (2 Seasons)",
  "Velvet Horizon & Quick Jax",
];

export interface TtfPoint {
  x: number;
  y: number;
  onCurve: boolean;
}

export interface ParsedTtfGlyph {
  unicode: number;
  advanceWidth: number;
  leftSideBearing: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  contours: TtfPoint[][];
}

export interface ParsedTtfFace {
  unitsPerEm: number;
  capHeight: number;
  byUnicode: Map<number, ParsedTtfGlyph>;
}

export function parseTtfBuffer(bytes: Uint8Array): ParsedTtfFace {
  const font = Font.create(bytes.slice().buffer, {
    type: "ttf",
    compound2simple: true,
  }).get();
  const byUnicode = new Map<number, ParsedTtfGlyph>();
  for (const g of font.glyf ?? []) {
    if (!g.unicode || g.unicode.length === 0) continue;
    const contours: TtfPoint[][] = (g.contours ?? []).map((c) =>
      c.map((p) => ({ x: p.x, y: p.y, onCurve: Boolean(p.onCurve) })),
    );
    const parsed: ParsedTtfGlyph = {
      unicode: g.unicode[0],
      advanceWidth: g.advanceWidth ?? 0,
      leftSideBearing: g.leftSideBearing ?? g.xMin ?? 0,
      xMin: g.xMin ?? 0,
      xMax: g.xMax ?? 0,
      yMin: g.yMin ?? 0,
      yMax: g.yMax ?? 0,
      contours,
    };
    for (const u of g.unicode) {
      byUnicode.set(u, parsed);
    }
  }
  const gH = byUnicode.get("H".charCodeAt(0));
  const capHeight =
    font["OS/2"]?.sCapHeight && font["OS/2"].sCapHeight > 0
      ? font["OS/2"].sCapHeight
      : gH && gH.yMax > gH.yMin
        ? gH.yMax - gH.yMin
        : Math.round((font.head?.unitsPerEm || 1000) * 0.7);
  return {
    unitsPerEm: font.head?.unitsPerEm || 1000,
    capHeight,
    byUnicode,
  };
}

/**
 * Flatten TrueType contours (including implied on-curve midpoints between consecutive off-curve points)
 * into closed polygons in font-unit coordinates.
 */
export function flattenTtfContours(contours: readonly TtfPoint[][], quadSteps: number = 10): Array<Array<{ x: number; y: number }>> {
  const polys: Array<Array<{ x: number; y: number }>> = [];
  for (const raw of contours) {
    const n = raw.length;
    if (n < 2) continue;

    // Build explicit sequence starting at an on-curve point
    const expanded: TtfPoint[] = [];
    for (let i = 0; i < n; i++) {
      const curr = raw[i];
      const next = raw[(i + 1) % n];
      expanded.push(curr);
      if (!curr.onCurve && !next.onCurve) {
        expanded.push({
          x: (curr.x + next.x) * 0.5,
          y: (curr.y + next.y) * 0.5,
          onCurve: true,
        });
      }
    }

    const firstOnIdx = expanded.findIndex((p) => p.onCurve);
    if (firstOnIdx < 0) continue;
    const seq = [...expanded.slice(firstOnIdx), ...expanded.slice(0, firstOnIdx)];
    const m = seq.length;
    const pts: Array<{ x: number; y: number }> = [{ x: seq[0].x, y: seq[0].y }];

    let i = 0;
    while (i < m) {
      const p0 = seq[i];
      const p1 = seq[(i + 1) % m];
      if (p1.onCurve) {
        pts.push({ x: p1.x, y: p1.y });
        i += 1;
      } else {
        const p2 = seq[(i + 2) % m];
        for (let s = 1; s <= quadSteps; s++) {
          const t = s / quadSteps;
          const mt = 1 - t;
          pts.push({
            x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
            y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
          });
        }
        i += 2;
      }
    }
    if (pts.length >= 4) {
      const last = pts[pts.length - 1];
      if (Math.hypot(last.x - pts[0].x, last.y - pts[0].y) < 1e-4) {
        pts.pop();
      }
    }
    if (pts.length >= 3) {
      polys.push(pts);
    }
  }
  return polys;
}

/**
 * Non-zero winding rule point-in-polygons test (matches TrueType / DirectWrite / FreeType fill).
 */
export function isInsideNonZero(px: number, py: number, polys: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): boolean {
  let winding = 0;
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      if (a.y <= py) {
        if (b.y > py) {
          const isLeft = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
          if (isLeft > 0) winding++;
        }
      } else {
        if (b.y <= py) {
          const isLeft = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
          if (isLeft < 0) winding--;
        }
      }
    }
  }
  return winding !== 0;
}

export interface RenderedWordResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  expectedRegions: Array<{
    char: string;
    bbox: { x: number; y: number; width: number; height: number };
    mask: Uint8Array;
  }>;
}

/**
 * Render a word from a parsed TTF font into an antialiased 4x4 supersampled RGBA buffer.
 */
export function renderTtfWordToRgba(
  face: ParsedTtfFace,
  text: string,
  targetCapPx: number = 96,
): RenderedWordResult {
  const scale = targetCapPx / Math.max(1, face.capHeight);
  const chars = Array.from(text);

  let maxAscPx = targetCapPx;
  let maxDescPx = Math.round(targetCapPx * 0.35);
  let totalAdvPx = 0;

  for (const ch of chars) {
    const g = face.byUnicode.get(ch.charCodeAt(0));
    if (!g) {
      totalAdvPx += Math.round(face.unitsPerEm * 0.3 * scale);
      continue;
    }
    maxAscPx = Math.max(maxAscPx, Math.ceil(g.yMax * scale) + 4);
    maxDescPx = Math.max(maxDescPx, Math.ceil(-g.yMin * scale) + 4);
    totalAdvPx += g.advanceWidth * scale;
  }

  const marginX = 28;
  const marginY = 20;
  const width = Math.max(64, Math.ceil(totalAdvPx + marginX * 2 + 24));
  const height = Math.max(64, Math.ceil(maxAscPx + maxDescPx + marginY * 2));
  const baselineY = marginY + maxAscPx;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const expectedRegions: RenderedWordResult["expectedRegions"] = [];

  const subOffsets = [0.125, 0.375, 0.625, 0.875];
  let penX = marginX;

  for (const ch of chars) {
    const g = face.byUnicode.get(ch.charCodeAt(0));
    if (ch === " " || !g) {
      penX += (g?.advanceWidth ?? face.unitsPerEm * 0.28) * scale;
      continue;
    }
    const polys = flattenTtfContours(g.contours, 10).map((poly) =>
      poly.map((p) => ({
        x: penX + p.x * scale,
        y: baselineY - p.y * scale,
      })),
    );
    const charMask = new Uint8Array(width * height);
    let minPxX = width;
    let maxPxX = -1;
    let minPxY = height;
    let maxPxY = -1;

    if (polys.length > 0) {
      const gx0 = Math.max(0, Math.floor(penX + g.xMin * scale) - 2);
      const gx1 = Math.min(width - 1, Math.ceil(penX + g.xMax * scale) + 2);
      const gy0 = Math.max(0, Math.floor(baselineY - g.yMax * scale) - 2);
      const gy1 = Math.min(height - 1, Math.ceil(baselineY - g.yMin * scale) + 2);

      for (let py = gy0; py <= gy1; py++) {
        for (let px = gx0; px <= gx1; px++) {
          let hits = 0;
          for (const oy of subOffsets) {
            for (const ox of subOffsets) {
              if (isInsideNonZero(px + ox, py + oy, polys)) hits++;
            }
          }
          if (hits > 0) {
            const cov = hits / 16;
            const pIdx = py * width + px;
            if (cov >= 0.45) {
              charMask[pIdx] = 1;
              if (px < minPxX) minPxX = px;
              if (px > maxPxX) maxPxX = px;
              if (py < minPxY) minPxY = py;
              if (py > maxPxY) maxPxY = py;
            }
            const idx = pIdx * 4;
            const alpha = Math.min(255, Math.round(rgba[idx + 3] + cov * 255));
            rgba[idx] = 255;
            rgba[idx + 1] = 255;
            rgba[idx + 2] = 255;
            rgba[idx + 3] = alpha;
          }
        }
      }
    }

    if (maxPxX >= minPxX && maxPxY >= minPxY) {
      expectedRegions.push({
        char: ch,
        bbox: {
          x: minPxX,
          y: minPxY,
          width: maxPxX - minPxX + 1,
          height: maxPxY - minPxY + 1,
        },
        mask: charMask,
      });
    }
    penX += g.advanceWidth * scale;
  }

  return { rgba, width, height, expectedRegions };
}

function medianNum(vals: readonly number[], fallback: number): number {
  if (vals.length === 0) return fallback;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

export interface FaceCalibration {
  baselineY: number;
  scale: number;
}

export const COMMON_CAP_PX = 96;
export const COMMON_BOX_W = 240;
export const COMMON_BOX_H = 240;
export const COMMON_ORIGIN_X = 56;
export const COMMON_BASELINE_Y = 176;

export function calibrateFaceFromObserved(
  face: ParsedTtfFace,
  observedChars: readonly string[],
): FaceCalibration {
  const valid = observedChars
    .map((ch) => ({ ch, g: face.byUnicode.get(ch.charCodeAt(0)) }))
    .filter((x): x is { ch: string; g: ParsedTtfGlyph } => Boolean(x.g && x.g.contours.length > 0));

  if (valid.length === 0) {
    return { baselineY: 0, scale: COMMON_CAP_PX / Math.max(1, face.capHeight) };
  }

  const nonDesc = valid.filter((x) => !/[gjpqyQ,;]/ .test(x.ch));
  const basePool = nonDesc.length > 0 ? nonDesc : valid;
  const baselineY = medianNum(
    basePool.map((x) => x.g.yMin),
    0,
  );

  const capOrAsc = valid.filter((x) => /[A-Z0-9bdfhklt]/.test(x.ch));
  const topPool = capOrAsc.length > 0 ? capOrAsc : valid;
  const topY = medianNum(
    topPool.map((x) => x.g.yMax),
    face.capHeight,
  );
  const span = Math.max(20, topY - baselineY);
  return { baselineY, scale: COMMON_CAP_PX / span };
}

export function rasterizeTtfGlyphCommon(
  glyph: ParsedTtfGlyph,
  cal: FaceCalibration,
  alignXMode: "origin" | "leftEdge" = "origin",
): Uint8Array {
  const mask = new Uint8Array(COMMON_BOX_W * COMMON_BOX_H);
  const xShiftPx = alignXMode === "leftEdge" ? -glyph.xMin * cal.scale : 0;
  const polys = flattenTtfContours(glyph.contours, 10).map((poly) =>
    poly.map((p) => ({
      x: COMMON_ORIGIN_X + p.x * cal.scale + xShiftPx,
      y: COMMON_BASELINE_Y - (p.y - cal.baselineY) * cal.scale,
    })),
  );
  if (polys.length === 0) return mask;

  const gx0 = Math.max(0, Math.floor(COMMON_ORIGIN_X + glyph.xMin * cal.scale + xShiftPx) - 1);
  const gx1 = Math.min(COMMON_BOX_W - 1, Math.ceil(COMMON_ORIGIN_X + glyph.xMax * cal.scale + xShiftPx) + 1);
  const gy0 = Math.max(0, Math.floor(COMMON_BASELINE_Y - (glyph.yMax - cal.baselineY) * cal.scale) - 1);
  const gy1 = Math.min(COMMON_BOX_H - 1, Math.ceil(COMMON_BASELINE_Y - (glyph.yMin - cal.baselineY) * cal.scale) + 1);

  for (let py = gy0; py <= gy1; py++) {
    for (let px = gx0; px <= gx1; px++) {
      if (isInsideNonZero(px + 0.5, py + 0.5, polys)) {
        mask[py * COMMON_BOX_W + px] = 1;
      }
    }
  }
  return mask;
}

export function computeMaskIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) inter++;
    if (a[i] || b[i]) union++;
  }
  return union > 0 ? inter / union : 0;
}

/** Compare a cropped prediction to a full-frame truth mask without resizing
 * either one. A correct box with the wrong owned pixels should score poorly. */
export function assignmentInkIoU(
  ink: Uint8Array,
  box: { x: number; y: number; width: number; height: number },
  truth: Uint8Array,
  width: number,
): number {
  let intersection = 0;
  let union = truth.reduce((n, value) => n + Number(!!value), 0);
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const x = box.x + i % box.width;
    const y = box.y + Math.floor(i / box.width);
    if (x < width && truth[y * width + x]) intersection++;
    else union++;
  }
  return union ? intersection / union : 0;
}

function extractBoundaryPoints(mask: Uint8Array, w: number, h: number): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!mask[row + x]) continue;
      if (
        x === 0 ||
        y === 0 ||
        x === w - 1 ||
        y === h - 1 ||
        !mask[row + x - 1] ||
        !mask[row + x + 1] ||
        !mask[row - w + x] ||
        !mask[row + w + x]
      ) {
        pts.push({ x, y });
      }
    }
  }
  return pts;
}

export function computeNormalizedContourDistance(maskA: Uint8Array, maskB: Uint8Array): number {
  const ptsA = extractBoundaryPoints(maskA, COMMON_BOX_W, COMMON_BOX_H);
  const ptsB = extractBoundaryPoints(maskB, COMMON_BOX_W, COMMON_BOX_H);
  if (ptsA.length === 0 || ptsB.length === 0) return 1.0;

  const avgNearest = (src: typeof ptsA, dst: typeof ptsB) => {
    let sum = 0;
    for (let i = 0; i < src.length; i++) {
      const p = src[i];
      let bestSq = Infinity;
      for (let j = 0; j < dst.length; j++) {
        const q = dst[j];
        const dSq = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
        if (dSq < bestSq) bestSq = dSq;
      }
      sum += Math.sqrt(bestSq);
    }
    return sum / src.length;
  };

  const meanPx = 0.5 * (avgNearest(ptsA, ptsB) + avgNearest(ptsB, ptsA));
  return meanPx / COMMON_CAP_PX;
}

export interface CharEvalMetric {
  char: string;
  iou: number;
  shapeIou: number;
  contourDistNorm: number;
  advErrNorm: number;
  missing: boolean;
  lsbMismatchUnits: number;
}

export interface CaseEvalResult {
  familyId: string;
  split: "tune" | "reserved";
  caseId: string;
  sourceWord: string;
  targetWord: string;
  eligible: boolean;
  winningRoute: string;
  logoCaseStyle: string;
  assignmentPrecision: number;
  assignmentRecall: number;
  assignmentInkPrecision: number;
  observedFidelityMeanIoU: number;
  unseenCharMetrics: CharEvalMetric[];
  unseenMedianIoU: number;
  unseenMedianShapeIoU: number;
  unseenMedianContourDist: number;
  unseenMedianAdvErr: number;
  missingUnseenCount: number;
  headingCharCoverageOk: boolean;
  durationMs: number;
  lsbMismatchCount: number;
  worstUnseenChar?: CharEvalMetric;
}

export interface FamilySummary {
  familyId: string;
  label: string;
  style: string;
  split: "tune" | "reserved";
  caseCount: number;
  fallbackCount: number;
  medianUnseenIoU: number;
  medianUnseenShapeIoU: number;
  medianContourDist: number;
  medianAdvErr: number;
  medianObservedIoU: number;
  assignmentPrecision: number;
  assignmentRecall: number;
  missingCount: number;
  lsbMismatchCount: number;
  worstCase?: { caseId: string; char: string; iou: number };
}

export interface NegativeControlResult {
  id: string;
  eligible: boolean;
  passed: boolean;
  reasons: string[];
}

export interface IndependentEvalReport {
  engineVersion: string;
  seed: number;
  splitRun: "tune" | "reserved" | "all";
  missingFonts: string[];
  cases: CaseEvalResult[];
  familySummaries: FamilySummary[];
  meanFamilyMedianUnseenIoU: number;
  meanFamilyMedianShapeIoU: number;
  meanFamilyMedianContourDist: number;
  meanFamilyMedianAdvErr: number;
  totalFallbacks: number;
  totalMissingGlyphs: number;
  negativeControls: NegativeControlResult[];
  falseAcceptances: number;
}

function bboxIoU(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

export async function runIndependentEvaluation(
  fontBuffers: Map<string, Uint8Array>,
  splitRun: "tune" | "reserved" | "all" = "tune",
): Promise<IndependentEvalReport> {
  const specs = REFERENCE_FONTS.filter((f) => splitRun === "all" || f.split === splitRun);
  const missingFonts: string[] = [];
  const cases: CaseEvalResult[] = [];
  const familySummaries: FamilySummary[] = [];

  for (const spec of specs) {
    const buf = fontBuffers.get(spec.file);
    if (!buf) {
      missingFonts.push(spec.file);
      continue;
    }
    const refFace = parseTtfBuffer(buf);
    const famCases: CaseEvalResult[] = [];

    for (const pair of WORD_PAIRS) {
      if (!spec.allowLowercase && pair.isLowerOrMixed) continue;

      const rendered = renderTtfWordToRgba(refFace, pair.source, 96);
      const t0 = performance.now();
      const out = extractLogoFont({
        rgba: rendered.rgba,
        width: rendered.width,
        height: rendered.height,
        titleCandidates: [pair.source],
        locale: "en",
        requestedCharacters: DEFAULT_HEADING_CHARSET,
        options: { variant: "heading", includeRegionInk: true },
      });

      let compFace: ParsedTtfFace | null = null;
      if (out.headingRecommendation.eligible && out.completion) {
        const project = createDefaultProject(`Eval_${spec.id}_${pair.id}`);
        project.metrics = out.estimatedMetrics;
        project.glyphs = out.completion.glyphs;
        const compiled = await compileFont(project, "ttf");
        if (compiled.validation.valid) {
          compFace = parseTtfBuffer(compiled.bytes);
        }
      }
      const durationMs = performance.now() - t0;

      // Q1: Match occurrences by label and position, then compare owned pixels.
      const preds = out.sourceRegions
        .filter((r) => r.status === "accepted" && r.assignedChar)
        .map((r) => ({ char: r.assignedChar, bbox: r.bbox, ink: out.regionInk?.[r.id] }));
      const gtUsed = new Set<number>();
      let matched = 0;
      let inkMatched = 0;
      for (const p of preds) {
        let bestIdx = -1;
        let bestScore = 0.25;
        for (let i = 0; i < rendered.expectedRegions.length; i++) {
          if (gtUsed.has(i)) continue;
          if (rendered.expectedRegions[i].char === p.char) {
            const iou = bboxIoU(p.bbox, rendered.expectedRegions[i].bbox);
            if (iou > bestScore) {
              bestScore = iou;
              bestIdx = i;
            }
          }
        }
        if (bestIdx >= 0) {
          gtUsed.add(bestIdx);
          matched++;
          if (p.ink && assignmentInkIoU(p.ink, p.bbox, rendered.expectedRegions[bestIdx].mask, rendered.width) >= 0.45) {
            inkMatched++;
          }
        }
      }
      const assignmentPrecision = preds.length > 0 ? matched / preds.length : 0;
      const assignmentRecall = rendered.expectedRegions.length > 0 ? matched / rendered.expectedRegions.length : 0;
      const assignmentInkPrecision = preds.length > 0 ? inkMatched / preds.length : 0;

      // Calibrate common coordinate system using observed characters only
      const observedChars = Array.from(
        new Set(out.acceptedGlyphs.map((g) => g.char).filter((ch) => refFace.byUnicode.has(ch.charCodeAt(0)))),
      );

      const refCal = calibrateFaceFromObserved(refFace, observedChars);
      const compCal = compFace ? calibrateFaceFromObserved(compFace, observedChars) : null;

      // Q2: Compiled trace fidelity on observed chars
      const obsIoUs: number[] = [];
      let lsbMismatchCount = 0;
      if (compFace && compCal) {
        for (const ch of observedChars) {
          const rg = refFace.byUnicode.get(ch.charCodeAt(0));
          const cg = compFace.byUnicode.get(ch.charCodeAt(0));
          if (!rg || !cg || cg.contours.length === 0) {
            obsIoUs.push(0);
            continue;
          }
          if (Math.abs(cg.leftSideBearing - cg.xMin) > 2) lsbMismatchCount++;
          const rMask = rasterizeTtfGlyphCommon(rg, refCal, "origin");
          const cMask = rasterizeTtfGlyphCommon(cg, compCal, "origin");
          obsIoUs.push(computeMaskIoU(rMask, cMask));
        }
      }
      const observedFidelityMeanIoU =
        obsIoUs.length > 0 ? obsIoUs.reduce((a, b) => a + b, 0) / obsIoUs.length : 0;

      // Q3: Unseen letters (strictly absent from source after case folding)
      const sourceFolded = new Set(Array.from(pair.source.replace(/\s+/g, "")).map((c) => c.toLowerCase()));
      const unseenChars = Array.from(
        new Set(
          Array.from(pair.target).filter((ch) => ch !== " " && !sourceFolded.has(ch.toLowerCase())),
        ),
      );

      const unseenMetrics: CharEvalMetric[] = [];
      for (const ch of unseenChars) {
        const rg = refFace.byUnicode.get(ch.charCodeAt(0));
        if (!rg) continue;
        const cg = compFace?.byUnicode.get(ch.charCodeAt(0));
        if (!out.headingRecommendation.eligible || !compFace || !compCal || !cg || cg.contours.length === 0) {
          unseenMetrics.push({
            char: ch,
            iou: 0,
            shapeIou: 0,
            contourDistNorm: 1.0,
            advErrNorm: 1.0,
            missing: true,
            lsbMismatchUnits: 0,
          });
          continue;
        }
        const lsbMismatchUnits = Math.abs(cg.leftSideBearing - cg.xMin);
        if (lsbMismatchUnits > 2) lsbMismatchCount++;

        const rMask = rasterizeTtfGlyphCommon(rg, refCal, "origin");
        const cMask = rasterizeTtfGlyphCommon(cg, compCal, "origin");
        const rShapeMask = rasterizeTtfGlyphCommon(rg, refCal, "leftEdge");
        const cShapeMask = rasterizeTtfGlyphCommon(cg, compCal, "leftEdge");

        const iou = computeMaskIoU(rMask, cMask);
        const shapeIou = computeMaskIoU(rShapeMask, cShapeMask);
        const contourDistNorm = computeNormalizedContourDistance(rMask, cMask);
        const advErrNorm =
          Math.abs(cg.advanceWidth * compCal.scale - rg.advanceWidth * refCal.scale) / COMMON_CAP_PX;

        unseenMetrics.push({
          char: ch,
          iou,
          shapeIou,
          contourDistNorm,
          advErrNorm,
          missing: false,
          lsbMismatchUnits,
        });
      }

      const missingUnseenCount = unseenMetrics.filter((m) => m.missing).length;
      const worstUnseenChar =
        unseenMetrics.length > 0
          ? [...unseenMetrics].sort((a, b) => a.iou - b.iou)[0]
          : undefined;

      const headingCharCoverageOk =
        Boolean(compFace) &&
        HEADING_PHRASES.every((phrase) => {
          const displayed =
            out.logoCaseStyle === "uppercase"
              ? phrase.toUpperCase()
              : out.logoCaseStyle === "lowercase"
                ? phrase.toLowerCase()
                : phrase;
          return Array.from(displayed).every(c => {
            const glyph = compFace!.byUnicode.get(c.codePointAt(0)!);
            return glyph && (c === " " || glyph.contours.length > 0);
          });
        });

      const caseRes: CaseEvalResult = {
        familyId: spec.id,
        split: spec.split,
        caseId: pair.id,
        sourceWord: pair.source,
        targetWord: pair.target,
        eligible: out.headingRecommendation.eligible && !!compFace,
        winningRoute: out.completion?.routeReport.winningRoute ?? "fallback",
        logoCaseStyle: out.logoCaseStyle ?? "mixed",
        assignmentPrecision,
        assignmentRecall,
        assignmentInkPrecision,
        observedFidelityMeanIoU,
        unseenCharMetrics: unseenMetrics,
        unseenMedianIoU: medianNum(unseenMetrics.map((m) => m.iou), 0),
        unseenMedianShapeIoU: medianNum(unseenMetrics.map((m) => m.shapeIou), 0),
        unseenMedianContourDist: medianNum(unseenMetrics.map((m) => m.contourDistNorm), 1),
        unseenMedianAdvErr: medianNum(unseenMetrics.map((m) => m.advErrNorm), 1),
        missingUnseenCount,
        headingCharCoverageOk,
        durationMs,
        lsbMismatchCount,
        worstUnseenChar,
      };
      cases.push(caseRes);
      famCases.push(caseRes);
    }

    const allFamUnseen = famCases.flatMap((c) => c.unseenCharMetrics);
    const worstInFam = [...allFamUnseen].sort((a, b) => a.iou - b.iou)[0];
    const worstCaseObj = famCases.find((c) => c.unseenCharMetrics.includes(worstInFam));

    familySummaries.push({
      familyId: spec.id,
      label: spec.label,
      style: spec.style,
      split: spec.split,
      caseCount: famCases.length,
      fallbackCount: famCases.filter((c) => !c.eligible).length,
      medianUnseenIoU: medianNum(allFamUnseen.map((m) => m.iou), 0),
      medianUnseenShapeIoU: medianNum(allFamUnseen.map((m) => m.shapeIou), 0),
      medianContourDist: medianNum(allFamUnseen.map((m) => m.contourDistNorm), 1),
      medianAdvErr: medianNum(allFamUnseen.map((m) => m.advErrNorm), 1),
      medianObservedIoU: medianNum(famCases.map((c) => c.observedFidelityMeanIoU), 0),
      assignmentPrecision:
        famCases.reduce((s, c) => s + c.assignmentPrecision, 0) / Math.max(1, famCases.length),
      assignmentRecall:
        famCases.reduce((s, c) => s + c.assignmentRecall, 0) / Math.max(1, famCases.length),
      missingCount: famCases.reduce((s, c) => s + c.missingUnseenCount, 0),
      lsbMismatchCount: famCases.reduce((s, c) => s + c.lsbMismatchCount, 0),
      worstCase:
        worstInFam && worstCaseObj
          ? { caseId: worstCaseObj.caseId, char: worstInFam.char, iou: worstInFam.iou }
          : undefined,
    });
  }

  // Negative controls (should NOT be eligible for companion heading font)
  const negativeControls = runNegativeControls();
  const falseAcceptances = negativeControls.filter((n) => !n.passed).length;

  const meanFamilyMedianUnseenIoU =
    familySummaries.reduce((s, f) => s + f.medianUnseenIoU, 0) / Math.max(1, familySummaries.length);
  const meanFamilyMedianShapeIoU =
    familySummaries.reduce((s, f) => s + f.medianUnseenShapeIoU, 0) / Math.max(1, familySummaries.length);
  const meanFamilyMedianContourDist =
    familySummaries.reduce((s, f) => s + f.medianContourDist, 0) / Math.max(1, familySummaries.length);
  const meanFamilyMedianAdvErr =
    familySummaries.reduce((s, f) => s + f.medianAdvErr, 0) / Math.max(1, familySummaries.length);

  return {
    engineVersion: cases[0]?.eligible !== undefined ? extractEngineVer() : "unknown",
    seed: BENCHMARK_SEED,
    splitRun,
    missingFonts,
    cases,
    familySummaries,
    meanFamilyMedianUnseenIoU,
    meanFamilyMedianShapeIoU,
    meanFamilyMedianContourDist,
    meanFamilyMedianAdvErr,
    totalFallbacks: familySummaries.reduce((s, f) => s + f.fallbackCount, 0),
    totalMissingGlyphs: familySummaries.reduce((s, f) => s + f.missingCount, 0),
    negativeControls,
    falseAcceptances,
  };
}

function extractEngineVer(): string {
  const out = extractLogoFont({
    rgba: new Uint8ClampedArray(16),
    width: 2,
    height: 2,
    titleCandidates: ["A"],
  });
  return out.engineVersion;
}

function runNegativeControls(): NegativeControlResult[] {
  const results: NegativeControlResult[] = [];

  // 1. Sparse 2-letter monogram
  {
    const w = 240, h = 100;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 20; y < 80; y++) {
      for (let x = 60; x < 76; x++) rgba[(y * w + x) * 4 + 3] = 255;
      for (let x = 110; x < 170; x++) {
        if (y < 34 || (x >= 132 && x < 148)) rgba[(y * w + x) * 4 + 3] = 255;
      }
    }
    const out = extractLogoFont({ rgba, width: w, height: h, titleCandidates: ["IT"], requestedCharacters: DEFAULT_HEADING_CHARSET, options: { variant: "heading" } });
    results.push({
      id: "neg_sparse_monogram_IT",
      eligible: out.headingRecommendation.eligible,
      passed: !out.headingRecommendation.eligible,
      reasons: out.rejectionReasons,
    });
  }

  // 2. Deterministic splatter / non-letter decorative blobs
  {
    const w = 480, h = 160;
    const rgba = new Uint8ClampedArray(w * h * 4);
    let s = BENCHMARK_SEED;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0xffffffff;
    };
    for (let b = 0; b < 42; b++) {
      const cx = Math.floor(20 + rand() * (w - 40));
      const cy = Math.floor(15 + rand() * (h - 30));
      const rx = Math.floor(3 + rand() * 14);
      const ry = Math.floor(3 + rand() * 18);
      for (let y = Math.max(0, cy - ry); y < Math.min(h, cy + ry); y++) {
        for (let x = Math.max(0, cx - rx); x < Math.min(w, cx + rx); x++) {
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) {
            const idx = (y * w + x) * 4;
            rgba[idx] = 220;
            rgba[idx + 1] = 40;
            rgba[idx + 2] = 40;
            rgba[idx + 3] = 255;
          }
        }
      }
    }
    const out = extractLogoFont({ rgba, width: w, height: h, titleCandidates: ["SPLASH"], requestedCharacters: DEFAULT_HEADING_CHARSET, options: { variant: "heading" } });
    results.push({
      id: "neg_splatter_blobs",
      eligible: out.headingRecommendation.eligible,
      passed: !out.headingRecommendation.eligible,
      reasons: out.rejectionReasons,
    });
  }

  // 3. Winged illustration flanking tiny unreadable dots
  {
    const w = 520, h = 200;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 20; y < 180; y++) {
      for (let x = 20; x < 160; x++) {
        if (Math.abs(y - 100) < (x - 20) * 0.6 && ((x + y) % 9 < 5)) {
          const i = (y * w + x) * 4;
          rgba[i] = 255; rgba[i + 1] = 210; rgba[i + 2] = 80; rgba[i + 3] = 255;
        }
      }
      for (let x = 360; x < 500; x++) {
        if (Math.abs(y - 100) < (500 - x) * 0.6 && ((x + y) % 9 < 5)) {
          const i = (y * w + x) * 4;
          rgba[i] = 255; rgba[i + 1] = 210; rgba[i + 2] = 80; rgba[i + 3] = 255;
        }
      }
    }
    const out = extractLogoFont({ rgba, width: w, height: h, titleCandidates: ["PREMAM"], requestedCharacters: DEFAULT_HEADING_CHARSET, options: { variant: "heading" } });
    results.push({
      id: "neg_winged_illustration",
      eligible: out.headingRecommendation.eligible,
      passed: !out.headingRecommendation.eligible,
      reasons: out.rejectionReasons,
    });
  }

  // 4. Empty transparent image
  {
    const rgba = new Uint8ClampedArray(200 * 100 * 4);
    const out = extractLogoFont({ rgba, width: 200, height: 100, titleCandidates: ["BLANK"], requestedCharacters: DEFAULT_HEADING_CHARSET, options: { variant: "heading" } });
    results.push({
      id: "neg_blank_image",
      eligible: out.headingRecommendation.eligible,
      passed: !out.headingRecommendation.eligible,
      reasons: out.rejectionReasons,
    });
  }

  return results;
}

export interface DiagnosticSummary {
  permutationChangedCount: number;
  permutationTotalCases: number;
  permutationDetails: Array<{ id: string; routes: string[]; widths: number[]; changed: boolean }>;
  emptyComponentBanks: number;
  totalComponentBankParts: number;
  internalLooMeanIoU: number;
  internalLooCount: number;
  inkOwnedAssignmentRate: number;
}

/**
 * Separate internal diagnostics (never conflated with independent unseen evaluation):
 * 1) Full cyclic permutation stability on acceptedGlyphs (fixtures + rendered tuning cases)
 * 2) ComponentBank emptiness check
 * 3) Internal leave-one-out removing ALL occurrences of hidden char before fitting
 * 4) Ink-based lowercase 'i' stem/dot ownership check
 */
export function runInternalDiagnostics(fontBuffers: Map<string, Uint8Array>): DiagnosticSummary {
  const fixtures = buildBenchmarkFixtures();
  const permDetails: DiagnosticSummary["permutationDetails"] = [];
  let permChanged = 0;
  let permTotal = 0;
  let emptyBanks = 0;
  let totalParts = 0;

  // Test all cyclic rotations of acceptedGlyphs on the 10 eligible fixtures
  for (const fx of fixtures) {
    const out = extractLogoFont({
      rgba: fx.rgba,
      width: fx.width,
      height: fx.height,
      titleCandidates: fx.titleCandidates,
      locale: "en",
      requestedCharacters: "Z",
      options: { variant: "heading" },
    });
    const duals = out.acceptedGlyphs.map((g) => g.dualGlyph).filter((d): d is NonNullable<typeof d> => Boolean(d));
    const bank = buildComponentBank(duals);
    const parts = bank.stems.length + bank.bowls.length + bank.arches.length + bank.terminals.length;
    totalParts += parts;
    if (parts === 0 && duals.length > 0) emptyBanks++;

    if (out.acceptedGlyphs.length >= 4) {
      permTotal++;
      const routes: string[] = [];
      const widths: number[] = [];
      const sigs = new Set<string>();
      for (let r = 0; r < out.acceptedGlyphs.length; r++) {
        const rotated = [...out.acceptedGlyphs.slice(r), ...out.acceptedGlyphs.slice(0, r)];
        const c = completeAlphabet(rotated, out.estimatedMetrics, "Z", "heading", out.rowMetrics);
        const route = c.routeReport.winningRoute;
        const w = c.glyphs["90"]?.metrics.advanceWidth ?? 0;
        const contours = c.glyphs["90"]?.contours.map((ct) => ct.commands) ?? [];
        routes.push(route);
        widths.push(w);
        sigs.add(JSON.stringify({ route, w, contours }));
      }
      const changed = sigs.size > 1;
      if (changed) permChanged++;
      permDetails.push({ id: fx.id, routes, widths, changed });
    }
  }

  // Ink-based lowercase 'i' stem + dot ownership check
  const alien = fixtures.find((f) => f.id === "detached_dots_alien")!;
  const alienOut = extractLogoFont({
    rgba: alien.rgba,
    width: alien.width,
    height: alien.height,
    titleCandidates: alien.titleCandidates,
    locale: "en",
    options: { variant: "heading" },
  });
  const expectedI = alien.expectedRegions.find((r) => r.char === "i");
  const predI = alienOut.sourceRegions.find((r) => r.status === "accepted" && r.assignedChar === "i");
  let inkOwnedAssignmentRate = 0;
  if (expectedI && predI) {
    // Check ink overlap inside expectedI bbox (both dot at top and stem at bottom)
    let gtInk = 0, interInk = 0, predInk = 0;
    const x0 = Math.min(expectedI.bbox.x, predI.bbox.x);
    const y0 = Math.min(expectedI.bbox.y, predI.bbox.y);
    const x1 = Math.max(expectedI.bbox.x + expectedI.bbox.width, predI.bbox.x + predI.bbox.width);
    const y1 = Math.max(expectedI.bbox.y + expectedI.bbox.height, predI.bbox.y + predI.bbox.height);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const isGt = alien.groundTruthMask[y * alien.width + x] === 1 &&
          x >= expectedI.bbox.x && x < expectedI.bbox.x + expectedI.bbox.width &&
          y >= expectedI.bbox.y && y < expectedI.bbox.y + expectedI.bbox.height;
        const isPred = alien.groundTruthMask[y * alien.width + x] === 1 &&
          x >= predI.bbox.x && x < predI.bbox.x + predI.bbox.width &&
          y >= predI.bbox.y && y < predI.bbox.y + predI.bbox.height;
        if (isGt) gtInk++;
        if (isPred) predInk++;
        if (isGt && isPred) interInk++;
      }
    }
    inkOwnedAssignmentRate = gtInk + predInk - interInk > 0 ? interInk / (gtInk + predInk - interInk) : 0;
  }

  // Internal LOO removing ALL occurrences of hidden char on SILVER rendered in tuning fonts
  const looScores: number[] = [];
  for (const spec of REFERENCE_FONTS.filter((f) => f.split === "tune").slice(0, 4)) {
    const buf = fontBuffers.get(spec.file);
    if (!buf) continue;
    const face = parseTtfBuffer(buf);
    const rendered = renderTtfWordToRgba(face, "SILVER", 96);
    const out = extractLogoFont({
      rgba: rendered.rgba,
      width: rendered.width,
      height: rendered.height,
      titleCandidates: ["SILVER"],
      locale: "en",
      requestedCharacters: "SILVER",
      options: { variant: "heading" },
    });
    if (out.acceptedGlyphs.length < 4) continue;
    for (const hidden of out.acceptedGlyphs) {
      const remaining = out.acceptedGlyphs.filter(
        (g) => g.char.toLowerCase() !== hidden.char.toLowerCase(),
      );
      if (remaining.length < 3) continue;
      const comp = completeAlphabet(remaining, out.estimatedMetrics, hidden.char, "heading", out.rowMetrics);
      const predGlyph = comp.glyphs[hidden.unicode.toString()];
      if (!predGlyph) {
        looScores.push(0);
        continue;
      }
      const cal: FaceCalibration = { baselineY: 0, scale: COMMON_CAP_PX / Math.max(1, out.estimatedMetrics.capHeight) };
      const toSimpleTtf = (glyph: typeof predGlyph): ParsedTtfGlyph => {
        const contours: TtfPoint[][] = glyph.contours.map((c) => {
          const pts: TtfPoint[] = [];
          for (const cmd of c.commands) {
            if (cmd.type === "M" || cmd.type === "L") {
              pts.push({ x: cmd.values[0], y: cmd.values[1], onCurve: true });
            } else if (cmd.type === "Q") {
              pts.push({ x: cmd.values[0], y: cmd.values[1], onCurve: false });
              pts.push({ x: cmd.values[2], y: cmd.values[3], onCurve: true });
            } else if (cmd.type === "C") {
              pts.push({ x: cmd.values[4], y: cmd.values[5], onCurve: true });
            }
          }
          return pts;
        });
        let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
        for (const c of contours) {
          for (const p of c) {
            xMin = Math.min(xMin, p.x); xMax = Math.max(xMax, p.x);
            yMin = Math.min(yMin, p.y); yMax = Math.max(yMax, p.y);
          }
        }
        return {
          unicode: glyph.unicode,
          advanceWidth: glyph.metrics.advanceWidth,
          leftSideBearing: glyph.metrics.leftSideBearing,
          xMin: Number.isFinite(xMin) ? xMin : 0,
          xMax: Number.isFinite(xMax) ? xMax : 0,
          yMin: Number.isFinite(yMin) ? yMin : 0,
          yMax: Number.isFinite(yMax) ? yMax : 0,
          contours,
        };
      };
      const gtMask = rasterizeTtfGlyphCommon(toSimpleTtf(hidden.glyph), cal, "leftEdge");
      const prMask = rasterizeTtfGlyphCommon(toSimpleTtf(predGlyph), cal, "leftEdge");
      looScores.push(computeMaskIoU(gtMask, prMask));
    }
  }

  return {
    permutationChangedCount: permChanged,
    permutationTotalCases: permTotal,
    permutationDetails: permDetails,
    emptyComponentBanks: emptyBanks,
    totalComponentBankParts: totalParts,
    internalLooMeanIoU: looScores.length > 0 ? looScores.reduce((a, b) => a + b, 0) / looScores.length : 0,
    internalLooCount: looScores.length,
    inkOwnedAssignmentRate,
  };
}

/**
 * Render a strip of text using a parsed TTF into an RGBA buffer for visual comparison sheets.
 */
export function renderTtfPhraseStrip(
  face: ParsedTtfFace,
  text: string,
  capPx: number,
  fgRgba: [number, number, number, number] = [245, 245, 245, 255],
  bgRgba: [number, number, number, number] = [20, 22, 28, 255],
  fixedHeight?: number,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const scale = capPx / Math.max(1, face.capHeight);
  const chars = Array.from(text);
  let totalAdvPx = 0;
  for (const ch of chars) {
    const g = face.byUnicode.get(ch.charCodeAt(0));
    totalAdvPx += (g?.advanceWidth ?? face.unitsPerEm * 0.28) * scale;
  }
  const marginX = 16;
  const height = fixedHeight ?? Math.round(capPx * 1.8);
  const baselineY = Math.round(height * 0.72);
  const width = Math.max(80, Math.ceil(totalAdvPx + marginX * 2));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = bgRgba[0];
    rgba[i * 4 + 1] = bgRgba[1];
    rgba[i * 4 + 2] = bgRgba[2];
    rgba[i * 4 + 3] = bgRgba[3];
  }

  const subOffsets = [0.167, 0.5, 0.833];
  let penX = marginX;
  for (const ch of chars) {
    const g = face.byUnicode.get(ch.charCodeAt(0));
    if (ch === " " || !g) {
      penX += (g?.advanceWidth ?? face.unitsPerEm * 0.28) * scale;
      continue;
    }
    const polys = flattenTtfContours(g.contours, 8).map((poly) =>
      poly.map((p) => ({
        x: penX + p.x * scale,
        y: baselineY - p.y * scale,
      })),
    );
    if (polys.length > 0) {
      const gx0 = Math.max(0, Math.floor(penX + g.xMin * scale) - 1);
      const gx1 = Math.min(width - 1, Math.ceil(penX + g.xMax * scale) + 1);
      const gy0 = Math.max(0, Math.floor(baselineY - g.yMax * scale) - 1);
      const gy1 = Math.min(height - 1, Math.ceil(baselineY - g.yMin * scale) + 1);
      for (let py = gy0; py <= gy1; py++) {
        for (let px = gx0; px <= gx1; px++) {
          let hits = 0;
          for (const oy of subOffsets) {
            for (const ox of subOffsets) {
              if (isInsideNonZero(px + ox, py + oy, polys)) hits++;
            }
          }
          if (hits > 0) {
            const cov = (hits / 9) * (fgRgba[3] / 255);
            const idx = (py * width + px) * 4;
            rgba[idx] = Math.round(rgba[idx] * (1 - cov) + fgRgba[0] * cov);
            rgba[idx + 1] = Math.round(rgba[idx + 1] * (1 - cov) + fgRgba[1] * cov);
            rgba[idx + 2] = Math.round(rgba[idx + 2] * (1 - cov) + fgRgba[2] * cov);
            rgba[idx + 3] = 255;
          }
        }
      }
    }
    penX += g.advanceWidth * scale;
  }
  return { rgba, width, height };
}

export function measureWarmLatencyMs(
  fontBuffers: Map<string, Uint8Array>,
  runs: number = 12,
): { medianMs: number; p95Ms: number; sampleCount: number } {
  const sampleSpecs = REFERENCE_FONTS.filter((f) => f.split === "tune").slice(0, 4);
  const inputs: Array<{ rgba: Uint8ClampedArray; width: number; height: number; title: string }> = [];
  for (const spec of sampleSpecs) {
    const buf = fontBuffers.get(spec.file);
    if (!buf) continue;
    const face = parseTtfBuffer(buf);
    for (const word of ["HAND", "SILVER"]) {
      const r = renderTtfWordToRgba(face, word, 96);
      inputs.push({ rgba: r.rgba, width: r.width, height: r.height, title: word });
    }
  }
  // Warmup
  for (const inp of inputs.slice(0, 2)) {
    extractLogoFont({
      rgba: inp.rgba,
      width: inp.width,
      height: inp.height,
      titleCandidates: [inp.title],
      locale: "en",
      requestedCharacters: DEFAULT_HEADING_CHARSET,
      options: { variant: "heading" },
    });
  }
  const timings: number[] = [];
  for (let i = 0; i < runs; i++) {
    const inp = inputs[i % inputs.length];
    const t0 = performance.now();
    extractLogoFont({
      rgba: inp.rgba,
      width: inp.width,
      height: inp.height,
      titleCandidates: [inp.title],
      locale: "en",
      requestedCharacters: DEFAULT_HEADING_CHARSET,
      options: { variant: "heading" },
    });
    timings.push(performance.now() - t0);
  }
  timings.sort((a, b) => a - b);
  const medianMs = timings[Math.floor(timings.length / 2)] ?? 0;
  const p95Ms = timings[Math.min(timings.length - 1, Math.floor(timings.length * 0.95))] ?? 0;
  return { medianMs, p95Ms, sampleCount: timings.length };
}
