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
import { headingInkSpan, measureStemWidth, deriveGlobalFontMetrics, estimateRowMetrics, glyphRecordToDualGlyph } from "./metrics.js";
import {
  LOGO_ENGINE_VERSION,
  type LogoEngineInput,
  type LogoEngineOutput,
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

type InkColor = { rgb: number[]; hex: string };

function sampleLetterColor(
  crop: ReturnType<typeof extractSourceCropCoverage>, rgba: LogoEngineInput["rgba"],
  width: number, x: number, y: number,
): InkColor | undefined {
  // Vote for a joint RGB color. Independent channel medians can invent a hue,
  // and transparent shadows should contribute less than the opaque letter face.
  const bins = new Map<number, { weight: number; rgb: number[] }>();
  const stride = Math.max(1, Math.floor(Math.sqrt(crop.width * crop.height / 8192)));
  for (let cy = 0; cy < crop.height; cy += stride) {
    for (let cx = 0; cx < crop.width; cx += stride) {
      if (!crop.mask[cy * crop.width + cx]) continue;
      const i = ((y + cy) * width + x + cx) * 4;
      const [r, g, b, a] = rgba.subarray(i, i + 4);
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const weight = (a / 255) ** 3;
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
  const rgb = best.rgb.map(sum => Math.round(sum / best.weight));
  return { rgb, hex: "#" + rgb.map(v => v.toString(16).padStart(2, "0")).join("") };
}

function extractRegionLetterColors(
  input: LogoEngineInput, regions: readonly AlignedRegion[], scaleX: number, scaleY: number,
  mask: MaskCandidate, title: string,
): Pick<LogoEngineOutput, "logoColor" | "logoColors" | "logoColorMode" | "letterColors"> {
  const palette: InkColor[] = [];
  const letterColors: Record<string, string> = {};
  const letters: { ch: string; color: string }[] = [];
  for (const reg of regions) {
    if (reg.status !== "accepted" || !reg.assignedChar) continue;
    const x = Math.floor(reg.x * scaleX);
    const y = Math.floor(reg.y * scaleY);
    const crop = extractSourceCropCoverage(input.rgba, input.width, input.height, x, y,
      Math.ceil((reg.x + reg.width) * scaleX) - x, Math.ceil((reg.y + reg.height) * scaleY) - y,
      mask.strategy, mask);
    const ink = sampleLetterColor(crop, input.rgba, input.width, x, y);
    if (!ink) continue;
    const similar = palette.find(p => Math.hypot(...p.rgb.map((v, i) => v - ink.rgb[i])) < 24);
    if (!similar) palette.push(ink);
    const color = (similar ?? ink).hex;
    letters.push({ ch: reg.assignedChar, color });
    letterColors[reg.assignedChar] ??= color;
  }
  if (!letters.length) return {};
  const colors = letters.map(l => l.color);
  const counts = new Map<string, number>();
  for (const color of colors) counts.set(color, (counts.get(color) ?? 0) + 1);
  const logoColor = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  if (palette.length === 1) return { logoColor, logoColors: [logoColor], logoColorMode: "uniform" };

  const words = title.trim().split(/\s+/);
  if (words.length > 1 && words.join("") === letters.map(l => l.ch).join("")) {
    let offset = 0;
    const groups = words.map(word => {
      const start = offset;
      offset += Array.from(word).length;
      return colors.slice(start, offset);
    });
    if (groups.every(group => group.every(c => c === group[0]))) {
      return { logoColor, logoColors: groups.map(group => group[0]), logoColorMode: "per-word" };
    }
  }
  return { logoColor, logoColors: colors, logoColorMode: "per-letter", letterColors };
}

/**
 * Headless logo-to-font extraction engine.
 * Accepts decoded RGBA pixels, dimensions, title candidates, locale, and requested characters.
 */
export function extractLogoFont(input: LogoEngineInput): LogoEngineOutput {
  const { rgba, width, height, titleCandidates, locale = "en", targetMetrics, options } = input;
  const maxDecodedPixels = options?.maxDecodedPixels ?? 16_000_000;
  const detectionMaxEdge = options?.detectionMaxEdge ?? 640;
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

  // 2. Generate top-2 mask candidates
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

  // 3. Jointly align components and text across top-2 mask candidates
  let bestPair: { mask: MaskCandidate; alignment: AlignmentResult; combinedScore: number } | null =
    null;
  for (const mc of maskCandidates) {
    const al = alignComponentsToTitle(mc, normalizedTitles);
    const combinedScore = mc.score * 2.0 + al.score;
    if (!bestPair || combinedScore > bestPair.combinedScore) {
      bestPair = { mask: mc, alignment: al, combinedScore };
    }
  }

  if (!bestPair) {
    return makeEmptyOutput(width, height, normalizedTitles, locale, ["TITLE_MISMATCH"], targetMetrics);
  }

  const winningMask = bestPair.mask;
  const winningAlignment = bestPair.alignment;

  // 4. Estimate per-row typography metrics in source coordinates
  const rowMetrics = estimateRowMetrics(winningAlignment.regions, ds.scaleX, ds.scaleY);
  const estimatedMetrics = deriveGlobalFontMetrics(rowMetrics, targetMetrics);
  const rowByIndex = new Map(rowMetrics.map((r) => [r.rowIndex, r]));

  // 5. Evaluate all occurrences per character and select the cleanest verified candidate
  const byChar = new Map<string, AlignedRegion[]>();
  const sourceRegions: LogoEvidenceRegion[] = [];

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
      winningMask.strategy, winningMask,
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
      stemWidthUnits: measureStemWidth(crop.mask, crop.width, crop.height, strokeWidthPx) * scale,
    });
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

  const eligible =
    distinctAcceptedCount >= minCompanionDistinctLetters && avgConf >= minConfidence;

  const rejectionReasons = Array.from(runRejections);
  const headingRecommendation: HeadingRecommendation = {
    eligible,
    variant: eligible ? "companion" : "fallback",
    confidence: Number(avgConf.toFixed(3)),
    distinctAcceptedCount,
    reason: eligible
      ? `Accepted ${distinctAcceptedCount} distinct traced glyphs (avg confidence ${avgConf.toFixed(2)})`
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
    ...colors,
    logoCaseStyle,
    completion,
  };
}
