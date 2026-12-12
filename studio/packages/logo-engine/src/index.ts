import type {
  FontMetricsGlobal,
  GlyphProvenance,
  GlyphRecord,
  HeadingRecommendation,
  LogoEvidenceRecord,
  LogoEvidenceRegion,
  LogoRejectionReason,
} from "@pfs/schema";
import { alignComponentsToTitle, type AlignedRegion, type AlignmentResult } from "./alignment.js";
import { extractSourceCropCoverage, traceCropToFontContours } from "./contourTracer.js";
import { downsampleRgba, generateMaskCandidates } from "./masks.js";
import { contradictsLabel, ownsInk } from "./letterIdentity.js";
import {
  computeHeadingSideBearing,
  deriveGlobalFontMetrics,
  estimateCropStyleTraits,
  estimateRowMetrics,
  glyphRecordToDualGlyph,
  headingInkSpan,
  measureHorizontalStrokeWidth,
  measureStemWidth,
  median,
} from "./metrics.js";
import {
  LOGO_ENGINE_VERSION,
  type LogoEngineInput,
  type LogoEngineOutput,
  type LogoGradient,
  type MaskCandidate,
  type TracedGlyphOutput,
} from "./types.js";

import { completeAlphabet } from "./completion.js";
export * from "./types.js";
export { downsampleRgba, generateMaskCandidates } from "./masks.js";
export { alignComponentsToTitle } from "./alignment.js";
export { extractSourceCropCoverage, marchingSquaresContours, traceCropToFontContours } from "./contourTracer.js";
export { estimateRowMetrics, deriveGlobalFontMetrics, glyphRecordToDualGlyph } from "./metrics.js";
export { completeAlphabet, type CompletedAlphabetResult, type CompletionRouteReport } from "./completion.js";
export { DONOR_ATTRIBUTIONS, type DonorFamilyId, type DonorAttribution } from "./donorPack.js";
export {
  compileFont,
  contoursToTtfPoints,
  detectUnsupportedFeatures,
  type BrowserFontFormat,
  type CompiledFontResult,
  type FontCompilerValidation,
} from "./compiler.js";

function makeEmptyOutput(
  width: number,
  height: number,
  titleCandidates: string[],
  locale: string,
  reasons: LogoRejectionReason[],
  targetMetrics?: FontMetricsGlobal,
): LogoEngineOutput {
  const estimatedMetrics: FontMetricsGlobal = targetMetrics ?? {
    unitsPerEm: 1000,
    ascender: 800,
    capHeight: 700,
    xHeight: 500,
    baseline: 0,
    descender: -200,
  };
  const headingRecommendation: HeadingRecommendation = {
    eligible: false,
    variant: "fallback",
    confidence: 0,
    distinctAcceptedCount: 0,
    reason: reasons[0] ?? "NO_COMPONENTS",
    rejectionReasons: reasons,
  };
  const logoEvidence: LogoEvidenceRecord = {
    engineVersion: LOGO_ENGINE_VERSION,
    sourceWidth: width,
    sourceHeight: height,
    titleUsed: titleCandidates[0] ?? "",
    titleCandidates,
    locale,
    maskStrategy: "none",
    rowMetrics: [],
    regions: [],
    headingRecommendation,
    rejectionReasons: reasons,
    extractedAt: new Date().toISOString(),
  };

  return {
    engineVersion: LOGO_ENGINE_VERSION,
    acceptedGlyphs: [],
    sourceRegions: [],
    estimatedMetrics,
    rowMetrics: [],
    provenanceByChar: {},
    headingRecommendation,
    rejectionReasons: reasons,
    logoEvidence,
    maskStrategy: "none",
    titleUsed: titleCandidates[0] ?? "",
  };
}

type InkColor = { rgb: number[]; hex: string; h: number; s: number; l: number; chroma: number };

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s, l };
}

function hueDistanceDeg(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

function sameVisualInkColor(a: InkColor, b: InkColor): boolean {
  const rgbDist = Math.hypot(a.rgb[0] - b.rgb[0], a.rgb[1] - b.rgb[1], a.rgb[2] - b.rgb[2]);
  if (rgbDist < 34) return true;
  // Treat low-chroma near-whites (#f9f9ed, chroma 12) as neutral despite high HSL saturation
  const aNeutral = a.chroma <= 32 || a.s < 0.24;
  const bNeutral = b.chroma <= 32 || b.s < 0.24;
  if (aNeutral && bNeutral && Math.abs(a.l - b.l) < 0.36) return true;
  // Bright brushed/silver metallic highlights vs cool steel blue-grey (#fdfdfe vs #9abbc8)
  if (a.chroma <= 52 && b.chroma <= 52 && a.l >= 0.52 && b.l >= 0.52 && Math.abs(a.l - b.l) < 0.44) {
    return true;
  }
  // Same chromatic hue with moderate shading / bevel variation -> same visual ink
  if (
    a.s >= 0.2 &&
    b.s >= 0.2 &&
    a.chroma > 32 &&
    b.chroma > 32 &&
    hueDistanceDeg(a.h, b.h) < 26 &&
    Math.abs(a.l - b.l) < 0.34 &&
    Math.abs(a.s - b.s) < 0.4
  ) {
    return true;
  }
  return false;
}

function sampleLetterColor(
  crop: ReturnType<typeof extractSourceCropCoverage>,
  rgba: LogoEngineInput["rgba"],
  width: number,
  x: number,
  y: number,
): InkColor | undefined {
  const cw = crop.width;
  const ch = crop.height;
  const total = cw * ch;

  // 2-level interior mask erosion so dark outlines, bevels, and anti-aliased fringes
  // contribute far less than the solid interior face of the letter.
  const interior1 = new Uint8Array(total);
  const interior2 = new Uint8Array(total);
  let hasInt1 = false;
  let hasInt2 = false;
  for (let cy = 1; cy < ch - 1; cy++) {
    for (let cx = 1; cx < cw - 1; cx++) {
      const i = cy * cw + cx;
      if (crop.mask[i] && crop.mask[i - 1] && crop.mask[i + 1] && crop.mask[i - cw] && crop.mask[i + cw]) {
        interior1[i] = 1;
        hasInt1 = true;
      }
    }
  }
  if (hasInt1) {
    for (let cy = 2; cy < ch - 2; cy++) {
      for (let cx = 2; cx < cw - 2; cx++) {
        const i = cy * cw + cx;
        if (interior1[i] && interior1[i - 1] && interior1[i + 1] && interior1[i - cw] && interior1[i + cw]) {
          interior2[i] = 1;
          hasInt2 = true;
        }
      }
    }
  }

  // Vote for a joint RGB color weighted by alpha^3 and interior depth.
  const bins = new Map<number, { weight: number; rgb: number[] }>();
  const stride = Math.max(1, Math.floor(Math.sqrt((cw * ch) / 8192)));
  for (let cy = 0; cy < ch; cy += stride) {
    for (let cx = 0; cx < cw; cx += stride) {
      const cIdx = cy * cw + cx;
      if (!crop.mask[cIdx]) continue;
      const i = ((y + cy) * width + x + cx) * 4;
      const [r, g, b, a] = rgba.subarray(i, i + 4);
      const depthW = hasInt2
        ? interior2[cIdx]
          ? 6.0
          : interior1[cIdx]
            ? 2.2
            : 0.35
        : hasInt1
          ? interior1[cIdx]
            ? 4.0
            : 0.45
          : 1.0;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const weight = (a / 255) ** 3 * depthW;
      const bin = bins.get(key) ?? { weight: 0, rgb: [0, 0, 0] };
      bin.weight += weight;
      bin.rgb[0] += r * weight;
      bin.rgb[1] += g * weight;
      bin.rgb[2] += b * weight;
      bins.set(key, bin);
    }
  }
  const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0];
  if (!best?.weight) return;
  const rgb = best.rgb.map((sum) => Math.round(sum / best.weight));
  const { h, s, l } = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const chroma = Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
  return {
    rgb,
    hex: "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join(""),
    h,
    s,
    l,
    chroma,
  };
}

function detectHorizontalGradient(
  sampled: Array<{ reg: AlignedRegion; rawInk: InkColor }>,
): LogoGradient | undefined {
  const byRow = new Map<number, Array<{ reg: AlignedRegion; rawInk: InkColor }>>();
  for (const s of sampled) {
    if (!byRow.has(s.reg.rowIndex)) byRow.set(s.reg.rowIndex, []);
    byRow.get(s.reg.rowIndex)!.push(s);
  }

  let bestGradient: { stops: string[]; span: number } | null = null;
  for (const row of byRow.values()) {
    if (row.length < 4) continue;
    const sorted = [...row].sort((a, b) => a.reg.x - b.reg.x);
    const first = sorted[0].rawInk;
    const last = sorted[sorted.length - 1].rawInk;
    const v = [last.rgb[0] - first.rgb[0], last.rgb[1] - first.rgb[1], last.rgb[2] - first.rgb[2]];
    const len = Math.hypot(v[0], v[1], v[2]);
    if (len < 45) continue;

    // Check if colors progress smoothly from first to last along X (must have >= 1 intermediate shade
    // between 8% and 92% and no abrupt step jump > 65% of the total color span).
    let prevProj = -0.15;
    let monotonic = true;
    let maxPerp = 0;
    let intermediateCount = 0;
    let maxJump = 0;
    let lastProj = 0;
    for (let idx = 0; idx < sorted.length; idx++) {
      const item = sorted[idx];
      const d = [
        item.rawInk.rgb[0] - first.rgb[0],
        item.rawInk.rgb[1] - first.rgb[1],
        item.rawInk.rgb[2] - first.rgb[2],
      ];
      const proj = (d[0] * v[0] + d[1] * v[1] + d[2] * v[2]) / (len * len);
      const perp = Math.hypot(d[0] - proj * v[0], d[1] - proj * v[1], d[2] - proj * v[2]);
      if (perp > maxPerp) maxPerp = perp;
      if (proj < prevProj - 0.12 || proj < -0.15 || proj > 1.15) {
        monotonic = false;
        break;
      }
      if (idx > 0) {
        maxJump = Math.max(maxJump, Math.abs(proj - lastProj));
      }
      if (proj > 0.08 && proj < 0.92) intermediateCount++;
      lastProj = proj;
      prevProj = Math.max(prevProj, proj);
    }

    if (monotonic && maxPerp < 55 && intermediateCount >= 1 && maxJump <= 0.65) {
      if (!bestGradient || len > bestGradient.span) {
        bestGradient = { stops: [first.hex, last.hex], span: len };
      }
    }
  }

  if (!bestGradient) return undefined;
  return { direction: "horizontal", stops: bestGradient.stops };
}

function extractRegionLetterColors(
  input: LogoEngineInput,
  regions: readonly AlignedRegion[],
  scaleX: number,
  scaleY: number,
  mask: MaskCandidate,
  title: string,
): Pick<LogoEngineOutput, "logoColor" | "logoColors" | "logoColorMode" | "letterColors" | "logoGradient"> {
  const acceptedAlnum = regions.filter(
    (r) => r.status === "accepted" && r.assignedChar && !/^[.,:;'"\-_!?]$/.test(r.assignedChar),
  );
  const targetRegions =
    acceptedAlnum.length > 0
      ? acceptedAlnum
      : regions.filter((r) => r.status === "accepted" && r.assignedChar);

  const rawSamples: Array<{ reg: AlignedRegion; rawInk: InkColor }> = [];
  for (const reg of targetRegions) {
    const x = Math.floor(reg.x * scaleX);
    const y = Math.floor(reg.y * scaleY);
    const crop = extractSourceCropCoverage(
      input.rgba,
      input.width,
      input.height,
      x,
      y,
      Math.ceil((reg.x + reg.width) * scaleX) - x,
      Math.ceil((reg.y + reg.height) * scaleY) - y,
      mask.strategy,
      mask,
      { region: reg, scaleX, scaleY },
    );
    const ink = sampleLetterColor(crop, input.rgba, input.width, x, y);
    if (ink) rawSamples.push({ reg, rawInk: ink });
  }
  if (!rawSamples.length) return {};

  // Check for smooth left-to-right color gradient (e.g. yellow -> white) before quantizing
  const gradient = detectHorizontalGradient(rawSamples);

  const palette: InkColor[] = [];
  const letterColors: Record<string, string> = {};
  const letters: { ch: string; color: string; wordIdx: number }[] = [];

  for (const { reg, rawInk } of rawSamples) {
    const similar = palette.find((p) => sameVisualInkColor(p, rawInk));
    if (!similar) palette.push(rawInk);
    const color = (similar ?? rawInk).hex;
    letters.push({ ch: reg.assignedChar, color, wordIdx: reg.wordIndex ?? 0 });
    letterColors[reg.assignedChar] ??= color;
  }

  const colors = letters.map((l) => l.color);
  const counts = new Map<string, number>();
  for (const color of colors) counts.set(color, (counts.get(color) ?? 0) + 1);
  const logoColor = [...counts].sort((a, b) => b[1] - a[1])[0][0];

  if (palette.length === 1) {
    return { logoColor, logoColors: [logoColor], logoColorMode: "uniform" };
  }

  if (gradient) {
    return {
      logoColor: gradient.stops[0],
      logoColors: gradient.stops,
      logoColorMode: "gradient",
      logoGradient: gradient,
    };
  }

  // Group colors per word using wordIndex when available
  const words = title.trim().split(/\s+/);
  if (words.length > 1) {
    const byWord = new Map<number, string[]>();
    for (const l of letters) {
      if (!byWord.has(l.wordIdx)) byWord.set(l.wordIdx, []);
      byWord.get(l.wordIdx)!.push(l.color);
    }
    const wordList = Array.from(byWord.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, cs]) => cs);

    if (wordList.length > 1) {
      const wordDominants = wordList.map((group) => {
        const wc = new Map<string, number>();
        for (const c of group) wc.set(c, (wc.get(c) ?? 0) + 1);
        return [...wc].sort((a, b) => b[1] - a[1])[0];
      });
      const allUniformPerWord = wordList.every((group, idx) => wordDominants[idx][1] >= Math.ceil(group.length * 0.72));
      const distinctWordColors = new Set(wordDominants.map((w) => w[0]));
      if (allUniformPerWord && distinctWordColors.size >= 2) {
        return { logoColor, logoColors: wordDominants.map((w) => w[0]), logoColorMode: "per-word" };
      }
    }
  }

  // If >= 72% of letters share the main color and per-word words did not establish distinct colors,
  // collapse isolated 1-letter bevel/background bleeds (e.g. orange globe grazing 'E' in JOHNNY ENGLISH) to uniform.
  const dominantCount = counts.get(logoColor) ?? 0;
  if (dominantCount >= Math.ceil(letters.length * 0.72) && letters.length >= 5) {
    return { logoColor, logoColors: [logoColor], logoColorMode: "uniform" };
  }

  return { logoColor, logoColors: colors, logoColorMode: "per-letter", letterColors };
}

// Assess the source, independently of how easily our generator can imitate
// the style. A small byline or a large initial need not invalidate a wordmark.
function assessAlignment(mask: MaskCandidate, alignment: AlignmentResult, minConfidence: number) {
  const accepted = alignment.regions.filter(r => r.status === "accepted" && r.confidence >= minConfidence);
  const letters = accepted.filter(r => /^[\p{L}\p{N}]/u.test(r.assignedChar));
  const groups = new Map<string, number[]>();
  for (const r of letters) {
    const key = r.rowIndex + "/" + r.wordIndex;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r.height);
  }
  const totalInk = alignment.regions.reduce((sum, r) => sum + r.pixelCount, 0);
  const inkRatio = accepted.reduce((sum, r) => sum + r.pixelCount, 0) / Math.max(1, totalInk);
  const coverage = accepted.length / Math.max(1, alignment.regions.length);
  const uneven = [...groups.values()].some(heights =>
    heights.length >= 2 && Math.max(...heights) > 1.75 * Math.min(...heights));
  const scattered = coverage < 0.45 && (uneven || inkRatio < 0.52);
  const conflicts = letters.filter(r => contradictsLabel(mask, r)).length;
  const mismatched = conflicts >= 3 && conflicts * 2 > letters.length;
  const distinct = new Set(accepted.map(r => r.assignedChar)).size;
  const swapped = alignment.regions.some(r => r.rejectionReason === "TITLE_MISMATCH");
  return { scattered, mismatched, swapped, distinct, inkRatio };
}

/** Extract a companion font from decoded RGBA pixels and candidate titles. */
export function extractLogoFont(input: LogoEngineInput): LogoEngineOutput {
  const { rgba, width, height, titleCandidates, locale = "en", targetMetrics, options } = input;
  const maxDecodedPixels = options?.maxDecodedPixels ?? 16_000_000;
  const aspectRatioImg = Math.max(width, height) / Math.max(1, Math.min(width, height));
  const detectionMaxEdge =
    options?.detectionMaxEdge ??
    Math.max(640, Math.min(1024, Math.round(Math.sqrt(360_000 * aspectRatioImg))));
  const minConfidence = options?.minConfidence ?? 0.45;
  const minCompanionDistinctLetters = options?.minCompanionDistinctLetters ?? 4;

  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return makeEmptyOutput(width, height, titleCandidates, locale, ["EMPTY_IMAGE"], targetMetrics);
  }
  if (width * height > maxDecodedPixels) {
    return makeEmptyOutput(
      width,
      height,
      titleCandidates,
      locale,
      ["PIXEL_LIMIT_EXCEEDED"],
      targetMetrics,
    );
  }

  const normalizedTitles = titleCandidates
    .map((t) => t.normalize("NFC").trim())
    .filter((t) => t.length > 0);
  if (normalizedTitles.length === 0) {
    return makeEmptyOutput(
      width,
      height,
      titleCandidates,
      locale,
      ["NO_TITLE_CANDIDATES"],
      targetMetrics,
    );
  }

  const expectedCharCount = normalizedTitles[0].replace(/\s+/g, "").length;

  // 1. Downsample for low-res row & component detection
  const ds = downsampleRgba(rgba, width, height, detectionMaxEdge);

  // 2. Generate distinct mask candidates
  const maskCandidates = generateMaskCandidates(ds, expectedCharCount, rgba);
  if (maskCandidates.length === 0 || maskCandidates.every((m) => m.components.length === 0)) {
    return makeEmptyOutput(
      width,
      height,
      normalizedTitles,
      locale,
      ["NO_FOREGROUND_MASK"],
      targetMetrics,
    );
  }

  // 3. Jointly align components and text across top mask candidates
  const pairs = [];
  for (const mc of maskCandidates) {
    const al = alignComponentsToTitle(mc, normalizedTitles);
    // Penalize thin hollow luminance bevel highlights (e.g. 2-3px edge outline on tall letters)
    let hollowBevelPenalty = 0;
    if (mc.strategy === "lum_light_on_dark" || mc.strategy === "lum_dark_on_light") {
      const tallAcc = al.regions.filter(
        (r) => r.status === "accepted" && r.height >= 32 && r.strokeWidthPx !== undefined,
      );
      if (tallAcc.length >= 3) {
        const ratios = tallAcc
          .map((r) => (r.strokeWidthPx ?? 0) / Math.max(1, r.height))
          .sort((a, b) => a - b);
        const medRatio = ratios[Math.floor(ratios.length / 2)];
        if (medRatio < 0.05) hollowBevelPenalty = -3.0;
      }
    }
    const combinedScore = mc.score * 2.0 + al.score + hollowBevelPenalty;
    pairs.push({ mask: mc, alignment: al, combinedScore });
  }

  // Check alternate masks before paying for full-resolution tracing and
  // reconstruction. Keep the top result for diagnostics if all fail.
  pairs.sort((a, b) => b.combinedScore - a.combinedScore);
  let bestPair = pairs[0];
  let assessment = assessAlignment(bestPair.mask, bestPair.alignment, minConfidence);
  if (options?.variant === "heading") {
    for (const pair of pairs.slice(1)) {
      if (!assessment.scattered && !assessment.mismatched && assessment.distinct >= minCompanionDistinctLetters) break;
      const alternative = assessAlignment(pair.mask, pair.alignment, minConfidence);
      if (!alternative.scattered && !alternative.mismatched && alternative.distinct >= minCompanionDistinctLetters) {
        bestPair = pair;
        assessment = alternative;
        break;
      }
    }
  }

  const winningMask = bestPair.mask;
  const winningAlignment = bestPair.alignment;
  if (assessment.mismatched) {
    // Do not publish confidently mislabelled traces to Studio clients that
    // consume acceptedGlyphs without consulting the heading recommendation.
    for (const r of winningAlignment.regions) {
      if (r.status !== "accepted") continue;
      r.status = "uncertain";
      r.confidence = Math.min(0.3, r.confidence);
      r.rejectionReason = "TITLE_MISMATCH";
    }
  }

  // 4. Estimate per-row typography metrics in source coordinates
  const rowMetrics = estimateRowMetrics(winningAlignment.regions, ds.scaleX, ds.scaleY);
  const estimatedMetrics = deriveGlobalFontMetrics(rowMetrics, targetMetrics);
  const rowByIndex = new Map(rowMetrics.map((r) => [r.rowIndex, r]));
  const headingSideBearing =
    options?.variant === "heading" ? computeHeadingSideBearing(estimatedMetrics, rowMetrics) : undefined;

  // 5. Evaluate all occurrences per character and select the cleanest verified candidate
  const byChar = new Map<string, AlignedRegion[]>();
  const sourceRegions: LogoEvidenceRegion[] = [];
  const regionInk: Record<string, Uint8Array> | undefined = options?.includeRegionInk ? {} : undefined;

  for (const reg of winningAlignment.regions) {
    const srcBBox = {
      x: Math.max(0, Math.round(reg.x * ds.scaleX)),
      y: Math.max(0, Math.round(reg.y * ds.scaleY)),
      width: Math.max(1, Math.round(reg.width * ds.scaleX)),
      height: Math.max(1, Math.round(reg.height * ds.scaleY)),
    };

    const evRegion: LogoEvidenceRegion = {
      id: reg.id,
      bbox: srcBBox,
      assignedChar: reg.assignedChar,
      status: reg.status,
      confidence: reg.confidence,
      maskStrategy: winningMask.strategy,
      rowIndex: reg.rowIndex,
      rejectionReason: reg.rejectionReason,
    };
    sourceRegions.push(evRegion);
    if (regionInk && reg.status === "accepted") {
      const ink = new Uint8Array(srcBBox.width * srcBBox.height);
      for (let y = 0; y < srcBBox.height; y++) {
        for (let x = 0; x < srcBBox.width; x++) {
          const dx = Math.floor((srcBBox.x + x + 0.5) / ds.scaleX) - reg.x;
          const dy = Math.floor((srcBBox.y + y + 0.5) / ds.scaleY) - reg.y;
          if (dx >= 0 && dx < reg.width && dy >= 0 && dy < reg.height &&
              ownsInk(winningMask, reg, dx, dy)) ink[y * srcBBox.width + x] = 1;
        }
      }
      regionInk[reg.id] = ink;
    }

    if (reg.status === "accepted" && reg.assignedChar && reg.confidence >= minConfidence) {
      if (!byChar.has(reg.assignedChar)) byChar.set(reg.assignedChar, []);
      byChar.get(reg.assignedChar)!.push(reg);
    }
  }

  // 6. Trace winning occurrence for each accepted character at source resolution
  const acceptedGlyphs: TracedGlyphOutput[] = [];
  const provenanceByChar: Record<string, GlyphProvenance> = {};
  const runRejections = new Set<LogoRejectionReason>();

  for (const [ch, occurrences] of byChar.entries()) {
    // Rank occurrences by confidence + non-split preference + clean aspect ratio
    // (explicitly NOT largest pixel area, so a noisy/shadowed crop loses to a clean crop!)
    const ranked = [...occurrences].sort((a, b) => {
      const scoreA = a.confidence - (a.wasSplit ? 0.08 : 0);
      const scoreB = b.confidence - (b.wasSplit ? 0.08 : 0);
      return scoreB - scoreA;
    });

    const winner = ranked[0];
    const srcX = Math.max(0, Math.floor(winner.x * ds.scaleX));
    const srcY = Math.max(0, Math.floor(winner.y * ds.scaleY));
    const srcW = Math.min(width, Math.ceil((winner.x + winner.width) * ds.scaleX)) - srcX;
    const srcH = Math.min(height, Math.ceil((winner.y + winner.height) * ds.scaleY)) - srcY;

    const row = rowByIndex.get(winner.rowIndex);
    const baselineY = row?.baselineY ?? srcY + srcH;
    const capHeightPx = row?.capHeightPx ?? srcH;
    const strokeWidthPx = row?.medianStrokeWidthPx ?? Math.max(2, srcH * 0.14);

    const crop = extractSourceCropCoverage(
      rgba,
      width,
      height,
      srcX,
      srcY,
      srcW,
      srcH,
      winningMask.strategy,
      winningMask,
      { region: winner, scaleX: ds.scaleX, scaleY: ds.scaleY },
    );

    const span = options?.variant === "heading" ? headingInkSpan(ch, estimatedMetrics) : null;
    const scale = span ? (span[1] - span[0]) / srcH : estimatedMetrics.capHeight / capHeightPx;
    const traceBaseline = span ? srcY + srcH + (span[0] - estimatedMetrics.baseline) / scale : baselineY;
    const traced = traceCropToFontContours(
      crop,
      srcX,
      srcY,
      traceBaseline,
      estimatedMetrics.capHeight / scale,
      strokeWidthPx,
      estimatedMetrics,
      `logo_${ch.codePointAt(0) ?? 0}`,
      headingSideBearing,
    );

    if (traced.contours.length === 0) {
      runRejections.add("STROKE_COLLAPSE");
      continue;
    }

    const unicode = ch.codePointAt(0) ?? 0;
    const provenance: GlyphProvenance = "traced";
    provenanceByChar[ch] = provenance;

    const glyph: GlyphRecord = {
      unicode,
      char: ch,
      origin: "user_imported",
      provenance,
      sourceRegionId: winner.id,
      locked: false,
      confidence: Number(winner.confidence.toFixed(3)),
      rulesApplied: [`logo_engine:${LOGO_ENGINE_VERSION}`, `mask:${winningMask.strategy}`],
      rawStrokes: [],
      contours: traced.contours,
      metrics: {
        advanceWidth: traced.advanceWidth,
        leftSideBearing: traced.leftSideBearing,
        rightSideBearing: traced.rightSideBearing,
      },
    };

    const dualGlyph = glyphRecordToDualGlyph(glyph, estimatedMetrics);
    const sourceRegion = sourceRegions.find((r) => r.id === winner.id)!;
    sourceRegion.evidenceCount = occurrences.length;

    const traits = estimateCropStyleTraits(crop.mask, crop.width, crop.height, ch, strokeWidthPx);
    const vertUnits = measureStemWidth(crop.mask, crop.width, crop.height, strokeWidthPx, traits.slantDeg ?? 0, ch) * scale;
    const horizUnits = measureHorizontalStrokeWidth(crop.mask, crop.width, crop.height, strokeWidthPx, ch) * scale;
    const shearTan = Math.tan(((traits.slantDeg ?? 0) * Math.PI) / 180);
    const cropUnitsW = srcW * scale;
    const cropUnitsH = srcH * scale;
    const unslantedWidthUnits = Math.max(cropUnitsW * 0.4, cropUnitsW - cropUnitsH * Math.abs(shearTan) * 0.7);

    acceptedGlyphs.push({
      unicode,
      char: ch,
      provenance,
      confidence: glyph.confidence,
      sourceRegion,
      glyph,
      dualGlyph,
      evidenceCount: occurrences.length,
      silhouetteIoU: Number(traced.silhouetteIoU.toFixed(4)),
      stemWidthUnits: vertUnits,
      horizStrokeUnits: horizUnits,
      slantDeg: traits.slantDeg,
      slantQuality: traits.slantQuality,
      hasSerif: traits.hasSerif,
      terminalStyle: traits.terminalStyle as TracedGlyphOutput["terminalStyle"],
      serifWidthUnits: traits.serifWidthPx !== undefined ? traits.serifWidthPx * scale : undefined,
      serifHeightUnits: traits.serifHeightPx !== undefined ? traits.serifHeightPx * scale : undefined,
      barHeightNorm: traits.barHeightNorm,
      unslantedWidthUnits,
    });
  }

  // Adjust italic overhang bearings on traced glyphs in heading mode so slanted glyphs
  // share the same optical origin and unslanted advance widths as generated italic glyphs.
  if (options?.variant === "heading" && acceptedGlyphs.length > 0) {
    const validSlants = acceptedGlyphs
      .map((g) => g.slantDeg)
      .filter((s): s is number => typeof s === "number");
    const medSlant = median(validSlants, 0);
    if (Math.abs(medSlant) >= 4.0) {
      const shearTan = Math.tan((Math.abs(medSlant) * Math.PI) / 180);
      const baseSb = headingSideBearing ?? Math.round(estimatedMetrics.capHeight * 0.06);
      for (const ag of acceptedGlyphs) {
        let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
        for (const c of ag.glyph.contours) {
          for (const cmd of c.commands) {
            for (let i = 0; i + 1 < cmd.values.length; i += 2) {
              minX = Math.min(minX, cmd.values[i]);
              maxX = Math.max(maxX, cmd.values[i]);
              minY = Math.min(minY, cmd.values[i + 1]);
              maxY = Math.max(maxY, cmd.values[i + 1]);
            }
          }
        }
        if (!Number.isFinite(minX)) continue;
        const hSpan = Math.max(50, maxY - minY);
        const overhang = hSpan * shearTan * 0.65;
        const shiftX = medSlant > 0 ? Math.round(-overhang * 0.35) : 0;
        if (shiftX !== 0) {
          for (const c of ag.glyph.contours) {
            for (const cmd of c.commands) {
              for (let i = 0; i + 1 < cmd.values.length; i += 2) {
                cmd.values[i] += shiftX;
              }
            }
          }
          ag.dualGlyph = glyphRecordToDualGlyph(ag.glyph, estimatedMetrics);
        }
        const nextLsb = Math.round(baseSb + shiftX);
        const rawW = maxX - minX;
        const nextAdv = Math.max(120, Math.round(rawW - overhang * 0.8 + baseSb * 2));
        ag.glyph.metrics = {
          advanceWidth: nextAdv,
          leftSideBearing: nextLsb,
          rightSideBearing: Math.max(-200, nextAdv - (maxX + shiftX)),
        };
      }
    }
  }

  let completion = undefined;
  if (input.requestedCharacters && acceptedGlyphs.length > 0) {
    completion = completeAlphabet(
      acceptedGlyphs,
      estimatedMetrics,
      input.requestedCharacters,
      options?.variant ?? "studio",
      rowMetrics,
    );
  }

  // 7. Heading recommendation
  const distinctAcceptedCount = acceptedGlyphs.length;
  const avgConf =
    distinctAcceptedCount > 0
      ? acceptedGlyphs.reduce((s, g) => s + g.confidence, 0) / distinctAcceptedCount
      : 0;

  if (distinctAcceptedCount === 0) {
    runRejections.add("INSUFFICIENT_EVIDENCE");
  } else if (distinctAcceptedCount < minCompanionDistinctLetters) {
    runRejections.add("SPARSE_MONOGRAM");
  }

  const titleMismatch = assessment.mismatched || (assessment.swapped && distinctAcceptedCount < minCompanionDistinctLetters);
  if (titleMismatch) runRejections.add("TITLE_MISMATCH");
  if (assessment.scattered) runRejections.add("NON_LETTER_ARTWORK");

  const eligible =
    distinctAcceptedCount >= minCompanionDistinctLetters &&
    avgConf >= minConfidence &&
    !assessment.scattered && !titleMismatch;

  const rejectionReasons = Array.from(runRejections);
  const headingRecommendation: HeadingRecommendation = {
    eligible,
    variant: eligible ? "companion" : "fallback",
    confidence: Number(avgConf.toFixed(3)),
    distinctAcceptedCount,
    reason: eligible
      ? `Accepted ${distinctAcceptedCount} distinct traced glyphs (avg confidence ${avgConf.toFixed(2)})`
      : titleMismatch
        ? "The visible letter shapes conflict with the supplied title"
        : assessment.scattered
          ? `Scattered artwork (recognized ${Math.round(assessment.inkRatio * 100)}% of ink)`
          : distinctAcceptedCount < minCompanionDistinctLetters
            ? `Only ${distinctAcceptedCount} distinct letters accepted (minimum ${minCompanionDistinctLetters} required for companion heading font)`
            : `Average confidence ${avgConf.toFixed(2)} below threshold ${minConfidence}`,
    rejectionReasons,
  };

  const logoEvidence: LogoEvidenceRecord = {
    engineVersion: LOGO_ENGINE_VERSION,
    sourceWidth: width,
    sourceHeight: height,
    titleUsed: winningAlignment.titleUsed,
    titleCandidates: normalizedTitles,
    locale,
    maskStrategy: winningMask.strategy,
    rowMetrics,
    regions: sourceRegions,
    headingRecommendation,
    rejectionReasons,
    extractedAt: new Date().toISOString(),
  };

  const colors = extractRegionLetterColors(input, winningAlignment.regions, ds.scaleX, ds.scaleY, winningMask, winningAlignment.titleUsed);
  // Detect original logo casing style
  const hasUpperInTitle = /[A-Z]/.test(winningAlignment.titleUsed);
  const hasLowerInTitle = /[a-z]/.test(winningAlignment.titleUsed);
  let logoCaseStyle: "uppercase" | "lowercase" | "mixed" = "mixed";
  if (hasUpperInTitle && !hasLowerInTitle) {
    logoCaseStyle = "uppercase";
  } else if (hasLowerInTitle && !hasUpperInTitle) {
    logoCaseStyle = "lowercase";
  }

  return {
    engineVersion: LOGO_ENGINE_VERSION,
    acceptedGlyphs,
    sourceRegions,
    estimatedMetrics,
    rowMetrics,
    provenanceByChar: completion ? completion.provenanceByChar : provenanceByChar,
    headingRecommendation,
    rejectionReasons,
    logoEvidence,
    maskStrategy: winningMask.strategy,
    titleUsed: winningAlignment.titleUsed,
    regionInk,
    ...colors,
    logoCaseStyle,
    completion,
  };
}
