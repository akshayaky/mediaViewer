// ============================================================
// @pfs/core-engine — Style DNA Analyzer
// ============================================================

import type {
  GlyphRecord,
  FontStyleDNA,
  FontMetricsGlobal,
  TerminalStyle,
  VectorContour,
  DualGlyph,
  StyleDNA,
  StyleTerminalStyle,
  SerifMetrics,
  OrganicMetrics,
  LogoFlags,
  Point,
  SkeletonPoint,
} from "@pfs/schema";

const DEFAULT_STYLE_DNA: FontStyleDNA = {
  avgStrokeWidth: 55,
  strokeWidthVariance: 0.15,
  slantAngleDeg: 0,
  xHeightRatio: 0.71,
  avgWidthRatio: 0.72,
  cornerRoundness: 0.35,
  baselineJitter: 6,
  strokeIrregularity: 0.12,
  terminalStyle: "round",
};

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/** Compute bounding box of a set of vector contours in font units. */
export function computeContoursBBox(contours: readonly VectorContour[]): BBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (const contour of contours) {
    for (const cmd of contour.commands) {
      for (let i = 0; i + 1 < cmd.values.length; i += 2) {
        const x = cmd.values[i];
        const y = cmd.values[i + 1];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }

  if (!found) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  const sqDiffs = values.map((v) => (v - avg) * (v - avg));
  return Math.sqrt(mean(sqDiffs));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Analyze user-drawn glyphs to extract a deterministic `FontStyleDNA` profile.
 * Falls back gracefully to sensible defaults when few glyphs are provided.
 */
export function extractStyleDNA(
  glyphs: readonly GlyphRecord[],
  metrics: FontMetricsGlobal,
): FontStyleDNA {
  const usable = glyphs.filter(
    (g) => g.rawStrokes.length > 0 || g.contours.length > 0,
  );

  if (usable.length === 0) {
    return { ...DEFAULT_STYLE_DNA };
  }

  const strokeWidths: number[] = [];
  const slantAngles: number[] = [];
  const widthRatios: number[] = [];
  const baselineOffsets: number[] = [];
  const strokeWobbles: number[] = [];
  const cornerAngles: number[] = [];
  const endpointPressures: number[] = [];

  const fontHeight = Math.max(1, metrics.ascender - metrics.descender);
  // Approximate font-units-per-canvas-pixel assuming standard 600px canvas
  const approxScale = fontHeight / 600;

  for (const glyph of usable) {
    const bbox = computeContoursBBox(glyph.contours);
    if (bbox) {
      const refHeight = metrics.capHeight > 0 ? metrics.capHeight : bbox.height;
      widthRatios.push(clamp(bbox.width / refHeight, 0.35, 1.35));
      baselineOffsets.push(bbox.minY - metrics.baseline);
    }

    for (const stroke of glyph.rawStrokes) {
      const pts = stroke.points;
      if (pts.length < 2) continue;

      // Effective stroke width in font units
      const pressures = pts.map((p) => p.pressure);
      const avgP = mean(pressures);
      strokeWidths.push(stroke.baseWidth * avgP * approxScale);

      // Endpoint vs middle pressure for terminal style
      const startP = pts[0].pressure;
      const endP = pts[pts.length - 1].pressure;
      endpointPressures.push((startP + endP) / 2 / Math.max(0.05, avgP));

      // Slant angle from near-vertical strokes (canvas Y-down: top-to-bottom has dy > 0)
      const dx = pts[pts.length - 1].x - pts[0].x;
      const dy = pts[pts.length - 1].y - pts[0].y;
      const len = Math.hypot(dx, dy);
      if (len > 30 && Math.abs(dy) > Math.abs(dx) * 1.8) {
        // Canvas Y-down: top-to-bottom right-leaning italic has dy > 0 and dx < 0,
        // so positive forward slant = -dx when dy >= 0 (or +dx when drawn bottom-to-top).
        const signedDx = dy >= 0 ? -dx : dx;
        const signedAngle = (Math.atan2(signedDx, Math.abs(dy)) * 180) / Math.PI;
        if (Math.abs(signedAngle) <= 28) {
          slantAngles.push(signedAngle);
        }
      }

      // Stroke irregularity: perpendicular deviation from chord for short segments
      if (pts.length >= 5 && len > 10) {
        let totalDev = 0;
        let segs = 0;
        for (let i = 1; i < pts.length - 1; i++) {
          const p0 = pts[i - 1];
          const p1 = pts[i];
          const p2 = pts[i + 1];
          const segLen = Math.hypot(p2.x - p0.x, p2.y - p0.y);
          if (segLen < 2) continue;
          const cross = Math.abs(
            (p2.x - p0.x) * (p0.y - p1.y) - (p0.x - p1.x) * (p2.y - p0.y),
          );
          totalDev += cross / segLen;
          segs++;

          // Angle change for corner roundness estimation
          const v1x = p1.x - p0.x;
          const v1y = p1.y - p0.y;
          const v2x = p2.x - p1.x;
          const v2y = p2.y - p1.y;
          const m1 = Math.hypot(v1x, v1y);
          const m2 = Math.hypot(v2x, v2y);
          if (m1 > 3 && m2 > 3) {
            const cosA = clamp((v1x * v2x + v1y * v2y) / (m1 * m2), -1, 1);
            const turnDeg = (Math.acos(cosA) * 180) / Math.PI;
            if (turnDeg > 15 && turnDeg < 140) {
              cornerAngles.push(turnDeg);
            }
          }
        }
        if (segs > 0) {
          strokeWobbles.push(clamp((totalDev / segs) / 6, 0, 1));
        }
      }
    }
  }

  const avgStrokeWidth =
    strokeWidths.length > 0
      ? clamp(mean(strokeWidths), 18, 140)
      : DEFAULT_STYLE_DNA.avgStrokeWidth;

  const strokeWidthVariance =
    strokeWidths.length > 1
      ? clamp(stdDev(strokeWidths) / Math.max(1, avgStrokeWidth), 0, 0.8)
      : DEFAULT_STYLE_DNA.strokeWidthVariance;

  const slantAngleDeg =
    slantAngles.length > 0
      ? clamp(median(slantAngles), -25, 25)
      : DEFAULT_STYLE_DNA.slantAngleDeg;

  const avgWidthRatio =
    widthRatios.length > 0
      ? clamp(mean(widthRatios), 0.45, 1.15)
      : DEFAULT_STYLE_DNA.avgWidthRatio;

  const baselineJitter =
    baselineOffsets.length > 1
      ? clamp(stdDev(baselineOffsets), 0, 35)
      : DEFAULT_STYLE_DNA.baselineJitter;

  const strokeIrregularity =
    strokeWobbles.length > 0
      ? clamp(mean(strokeWobbles), 0, 0.8)
      : DEFAULT_STYLE_DNA.strokeIrregularity;

  // Higher average turn angles at corners -> sharper; smaller gradual turns -> rounder
  const cornerRoundness =
    cornerAngles.length > 0
      ? clamp(1 - mean(cornerAngles) / 110, 0.05, 0.95)
      : DEFAULT_STYLE_DNA.cornerRoundness;

  let terminalStyle: TerminalStyle = DEFAULT_STYLE_DNA.terminalStyle;
  if (endpointPressures.length > 0) {
    const epRatio = mean(endpointPressures);
    if (epRatio < 0.72) {
      terminalStyle = "tapered";
    } else if (cornerRoundness > 0.4) {
      terminalStyle = "round";
    } else {
      terminalStyle = "flat";
    }
  }

  const xHeightRatio =
    metrics.capHeight > 0
      ? clamp(metrics.xHeight / metrics.capHeight, 0.45, 0.85)
      : DEFAULT_STYLE_DNA.xHeightRatio;

  return {
    avgStrokeWidth,
    strokeWidthVariance,
    slantAngleDeg,
    xHeightRatio,
    avgWidthRatio,
    cornerRoundness,
    baselineJitter,
    strokeIrregularity,
    terminalStyle,
  };
}


// ============================================================
// Expanded StyleDNA Extraction from Normalized DualGlyph Seeds
// ============================================================

const DEFAULT_EXPANDED_STYLE_DNA: StyleDNA = {
  baseWeight: 60,
  contrastRatio: 1.0,
  stressAngle: 0,
  slantAngle: 0,
  aspectRatio: 0.72,
  xHeightRatio: 0.71,
  barHeight: 0.52,
  squircleFactor: 2.0,
  terminalStyle: "flat",
  serifMetrics: { width: 0, height: 0 },
  organicMetrics: {
    baselineJitter: 0,
    strokeWobble: 0,
    cornerRadius: 0,
  },
  logoFlags: {
    isOutlineOnly: false,
    isStencil: false,
    stencilGapWidth: 0,
    caseMode: "standard",
  },
};

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Effective full stroke width in font units for a skeleton point. */
function effectiveStrokeWidth(pt: SkeletonPoint, source: DualGlyph["source"]): number {
  // mouseStrokesToDualGlyph stores half-width; logoImageToDualGlyphs stores 2*EDT (full width)
  return source === "mouse" ? pt.width * 2 : pt.width;
}

/** Normalize an angle in radians to [0, PI). */
function normalizeAngleHalfPi(rad: number): number {
  let a = rad % Math.PI;
  if (a < 0) a += Math.PI;
  return a;
}

/**
 * 1. Slant angle: fit linear regressions (x = m*y + b) to near-vertical
 * skeleton segments (within +-30 deg of 90 deg) and take the median angle.
 */
function estimateSlantAngle(glyphs: readonly DualGlyph[]): number {
  const angles: number[] = [];
  const thirtyDegRad = (30 * Math.PI) / 180;

  for (const glyph of glyphs) {
    for (const skel of glyph.skeletons) {
      const pts = skel.points;
      if (pts.length < 2) continue;

      // Collect contiguous near-vertical runs
      let run: SkeletonPoint[] = [];
      const flushRun = () => {
        if (run.length >= 2) {
          const minY = Math.min(...run.map((p) => p.y));
          const maxY = Math.max(...run.map((p) => p.y));
          if (maxY - minY >= 35) {
            // Linear regression x = m * y + b
            const n = run.length;
            let sumY = 0;
            let sumX = 0;
            for (const p of run) {
              sumY += p.y;
              sumX += p.x;
            }
            const meanY = sumY / n;
            const meanX = sumX / n;
            let num = 0;
            let den = 0;
            for (const p of run) {
              const dy = p.y - meanY;
              num += dy * (p.x - meanX);
              den += dy * dy;
            }
            if (den > 1e-6) {
              const m = num / den;
              const deg = (Math.atan(m) * 180) / Math.PI;
              if (Math.abs(deg) <= 30) {
                angles.push(deg);
              }
            }
          }
        }
        run = [];
      };

      for (const pt of pts) {
        const theta = normalizeAngleHalfPi(pt.tangentAngle);
        if (Math.abs(theta - Math.PI / 2) <= thirtyDegRad) {
          run.push(pt);
        } else {
          flushRun();
        }
      }
      flushRun();
    }
  }

  if (angles.length === 0) return DEFAULT_EXPANDED_STYLE_DNA.slantAngle;
  return clamp(median(angles), -30, 30);
}

/**
 * 2. Weight, contrast ratio (W_vertical / W_horizontal), and stress angle.
 */
function estimateWeightContrastStress(glyphs: readonly DualGlyph[]): {
  baseWeight: number;
  contrastRatio: number;
  stressAngle: number;
} {
  const verticalWidths: number[] = [];
  const horizontalWidths: number[] = [];
  const allWidths: number[] = [];

  // 12 angular buckets of 15 degrees across [0, 180)
  const numBins = 12;
  const bins: number[][] = Array.from({ length: numBins }, () => []);

  const thirtyDeg = Math.PI / 6;

  for (const glyph of glyphs) {
    for (const skel of glyph.skeletons) {
      for (const pt of skel.points) {
        const w = effectiveStrokeWidth(pt, glyph.source);
        if (w <= 0 || !Number.isFinite(w)) continue;
        allWidths.push(w);

        const theta = normalizeAngleHalfPi(pt.tangentAngle);
        if (Math.abs(theta - Math.PI / 2) <= thirtyDeg) {
          verticalWidths.push(w);
        } else if (theta <= thirtyDeg || theta >= Math.PI - thirtyDeg) {
          horizontalWidths.push(w);
        }

        const binIdx = Math.min(
          numBins - 1,
          Math.floor((theta / Math.PI) * numBins),
        );
        bins[binIdx].push(w);
      }
    }
  }

  if (allWidths.length === 0) {
    return {
      baseWeight: DEFAULT_EXPANDED_STYLE_DNA.baseWeight,
      contrastRatio: DEFAULT_EXPANDED_STYLE_DNA.contrastRatio,
      stressAngle: DEFAULT_EXPANDED_STYLE_DNA.stressAngle,
    };
  }

  let contrastRatio = DEFAULT_EXPANDED_STYLE_DNA.contrastRatio;
  if (verticalWidths.length > 0 && horizontalWidths.length > 0) {
    const wVert = median(verticalWidths);
    const wHoriz = median(horizontalWidths);
    if (wHoriz > 1e-3) {
      contrastRatio = clamp(wVert / wHoriz, 0.2, 5.0);
    }
  }

  // Treat near-monoline strokes (e.g. uniform mouse brush) as contrast 1.0
  // so small velocity jitter does not invent artificial calligraphic stress.
  const isMonoline = contrastRatio >= 0.93 && contrastRatio <= 1.07;
  if (isMonoline) {
    contrastRatio = 1.0;
  }

  // Representative weight: median for monoline strokes so generated width
  // matches drawn strokes; 80th percentile for high-contrast calligraphy/logos.
  const sortedAll = [...allWidths].sort((a, b) => a - b);
  const pct = isMonoline ? 0.5 : 0.8;
  const weightIdx = Math.min(sortedAll.length - 1, Math.floor(sortedAll.length * pct));
  const baseWeight = clamp(sortedAll[weightIdx], 10, 260);

  // Angle of minimum median width (only meaningful when contrast != 1)
  let stressAngle = DEFAULT_EXPANDED_STYLE_DNA.stressAngle;
  if (!isMonoline) {
    let minBinWidth = Infinity;
    for (let b = 0; b < numBins; b++) {
      if (bins[b].length < 2) continue;
      const med = median(bins[b]);
      if (med < minBinWidth) {
        minBinWidth = med;
        stressAngle = b * (180 / numBins) + 180 / numBins / 2;
      }
    }
  }

  return { baseWeight, contrastRatio, stressAngle };
}

/**
 * 3. Aspect ratio (adjusted for narrow/wide letters) & crossbar barHeight.
 */
function estimateAspectAndBarHeight(
  glyphs: readonly DualGlyph[],
  slantAngle: number,
  metrics?: Partial<FontMetricsGlobal>,
  serifOverhangUnits: number = 0,
): { aspectRatio: number; barHeight: number; xHeightRatio: number } {
  const narrowChars = new Set(["I", "i", "l", "j", "1", "!", "|"]);
  const wideChars = new Set(["M", "W", "m", "w"]);
  const lowerBodyChars = new Set("acegmnopqrsuvwxyz".split(""));
  const roundOuterChars = new Set("OCGQSocgqs0689".split(""));

  const aspectRatios: number[] = [];
  const barHeights: number[] = [];
  const upperHeights: number[] = [];
  const lowerHeights: number[] = [];

  const twentyDeg = (20 * Math.PI) / 180;
  const shearTan = Math.tan((slantAngle * Math.PI) / 180);

  for (const glyph of glyphs) {
    const { bbox, char } = glyph;
    // Measure de-slanted skeleton width so italic shear does not inflate aspectRatio
    let unslantedW = bbox.width;
    let unslantedH = bbox.height;
    const skelPts = glyph.skeletons.flatMap((s) => s.points);
    if (skelPts.length >= 2) {
      let mnX = Infinity, mxX = -Infinity, mnY = Infinity, mxY = -Infinity;
      for (const p of skelPts) {
        const ux = p.x - p.y * shearTan;
        if (ux < mnX) mnX = ux;
        if (ux > mxX) mxX = ux;
        if (p.y < mnY) mnY = p.y;
        if (p.y > mxY) mxY = p.y;
      }
      if (mxY - mnY > 10) {
        unslantedW = Math.max(1, mxX - mnX);
        unslantedH = mxY - mnY;
      }
    }
    if (serifOverhangUnits > 0 && !roundOuterChars.has(char)) {
      unslantedW = Math.max(unslantedW * 0.55, unslantedW - Math.min(unslantedW * 0.25, serifOverhangUnits * 1.35));
    }
    if (unslantedH > 10 && unslantedW > 0) {
      const rawRatio = unslantedW / unslantedH;
      let factor = 1.0;
      if (narrowChars.has(char)) factor = 0.42;
      else if (wideChars.has(char)) factor = 1.35;
      else if (lowerBodyChars.has(char)) factor = 0.86;
      aspectRatios.push(clamp(rawRatio / factor, 0.35, 1.5));

      if (char >= "A" && char <= "Z") {
        upperHeights.push(bbox.height);
      } else if (lowerBodyChars.has(char)) {
        lowerHeights.push(bbox.height);
      }
    }

    // Detect interior horizontal crossbars (skip top/bottom 15% of bbox)
    if (bbox.height > 20) {
      for (const skel of glyph.skeletons) {
        const horizYs: number[] = [];
        for (const pt of skel.points) {
          const theta = normalizeAngleHalfPi(pt.tangentAngle);
          if (theta <= twentyDeg || theta >= Math.PI - twentyDeg) {
            horizYs.push(pt.y);
          } else if (horizYs.length >= 2) {
            const barY = mean(horizYs);
            const relY = (barY - bbox.minY) / bbox.height;
            if (relY > 0.18 && relY < 0.82) {
              barHeights.push(relY);
            }
            horizYs.length = 0;
          } else {
            horizYs.length = 0;
          }
        }
        if (horizYs.length >= 2) {
          const barY = mean(horizYs);
          const relY = (barY - bbox.minY) / bbox.height;
          if (relY > 0.18 && relY < 0.82) {
            barHeights.push(relY);
          }
        }
      }
    }
  }

  const aspectRatio =
    aspectRatios.length > 0
      ? clamp(median(aspectRatios), 0.35, 1.5)
      : DEFAULT_EXPANDED_STYLE_DNA.aspectRatio;

  const barHeight =
    barHeights.length > 0
      ? clamp(median(barHeights), 0.2, 0.82)
      : DEFAULT_EXPANDED_STYLE_DNA.barHeight;

  let xHeightRatio = DEFAULT_EXPANDED_STYLE_DNA.xHeightRatio;
  if (lowerHeights.length > 0 && upperHeights.length > 0) {
    xHeightRatio = clamp(median(lowerHeights) / median(upperHeights), 0.45, 0.88);
  } else if (metrics?.capHeight && metrics?.xHeight && metrics.capHeight > 0) {
    xHeightRatio = clamp(metrics.xHeight / metrics.capHeight, 0.45, 0.88);
  }

  return { aspectRatio, barHeight, xHeightRatio };
}

/**
 * 4. Squircle factor: fit curved bowl segments to |x/a|^n + |y/b|^n = 1.
 */
function estimateSquircleFactor(glyphs: readonly DualGlyph[], slantAngle: number): number {
  const bowlChars = new Set([
    "O", "o", "C", "c", "D", "G", "P", "B", "R", "Q",
    "a", "b", "d", "e", "g", "p", "q", "0", "6", "8", "9",
  ]);
  const fittedNs: number[] = [];
  const shearTan = Math.tan((slantAngle * Math.PI) / 180);

  for (const glyph of glyphs) {
    const isBowlChar = bowlChars.has(glyph.char);
    // Check if glyph has curved skeleton segments even if char label isn't a known bowl
    let hasCurve = isBowlChar;
    if (!hasCurve) {
      for (const skel of glyph.skeletons) {
        if (skel.points.length >= 5) {
          let totalTurn = 0;
          for (let i = 1; i < skel.points.length; i++) {
            let d = Math.abs(skel.points[i].tangentAngle - skel.points[i - 1].tangentAngle);
            if (d > Math.PI) d = 2 * Math.PI - d;
            totalTurn += d;
          }
          if (totalTurn > Math.PI * 0.7) {
            hasCurve = true;
            break;
          }
        }
      }
    }
    if (!hasCurve) continue;

    // For mouse-drawn glyphs, fit the largest curved skeleton centerline directly
    // (avoiding the combined inner+outer stroke ring which biases n downward).
    // For logo images, fit the outer boundary contour (largest bbox).
    let bestContour: readonly Point[] = [];
    let bestSpan = 0;
    const candidateRings: readonly (readonly Point[])[] =
      glyph.source === "mouse" && glyph.skeletons.length > 0
        ? glyph.skeletons.map((s) => s.points)
        : glyph.contours;

    for (const ring of candidateRings) {
      if (ring.length < 8) continue;
      let mnX = Infinity, mxX = -Infinity, mnY = Infinity, mxY = -Infinity;
      for (const p of ring) {
        if (p.x < mnX) mnX = p.x;
        if (p.x > mxX) mxX = p.x;
        if (p.y < mnY) mnY = p.y;
        if (p.y > mxY) mxY = p.y;
      }
      const span = (mxX - mnX) * (mxY - mnY);
      if (span > bestSpan) {
        bestSpan = span;
        bestContour = ring;
      }
    }

    if (bestContour.length < 8) continue;
    // De-slant contour before superellipse fitting so italic circles fit n ≈ 2.0
    const unslanted = bestContour.map((p) => ({
      x: p.x - p.y * shearTan,
      y: p.y,
    }));
    let mnX = Infinity, mxX = -Infinity, mnY = Infinity, mxY = -Infinity;
    for (const p of unslanted) {
      if (p.x < mnX) mnX = p.x;
      if (p.x > mxX) mxX = p.x;
      if (p.y < mnY) mnY = p.y;
      if (p.y > mxY) mxY = p.y;
    }
    const a = (mxX - mnX) / 2;
    const b = (mxY - mnY) / 2;
    if (a < 10 || b < 10) continue;
    const cx = (mnX + mxX) / 2;
    const cy = (mnY + mxY) / 2;

    const uv: Array<{ u: number; v: number }> = [];
    for (const p of unslanted) {
      const u = Math.abs(p.x - cx) / a;
      const v = Math.abs(p.y - cy) / b;
      // Keep points in the quadrant curve region where n is distinguishable
      if (u > 0.1 && u < 0.96 && v > 0.1 && v < 0.96) {
        uv.push({ u, v });
      }
    }
    if (uv.length < 4) continue;

    let bestN = 2.0;
    let bestErr = Infinity;
    for (let n = 1.2; n <= 6.0; n += 0.1) {
      let err = 0;
      for (const { u, v } of uv) {
        const diff = Math.pow(u, n) + Math.pow(v, n) - 1;
        err += diff * diff;
      }
      if (err < bestErr) {
        bestErr = err;
        bestN = n;
      }
    }
    fittedNs.push(bestN);
  }

  if (fittedNs.length === 0) return DEFAULT_EXPANDED_STYLE_DNA.squircleFactor;
  return clamp(median(fittedNs), 1.2, 6.0);
}

/**
 * 5. Terminal style & serif metrics: inspect boundary contours near skeleton endpoints.
 */
function estimateTerminalsAndSerifs(
  glyphs: readonly DualGlyph[],
  baseWeight: number,
): { terminalStyle: StyleTerminalStyle; serifMetrics: SerifMetrics } {
  const votes: Record<StyleTerminalStyle, number> = {
    flat: 0,
    rounded: 0,
    chiseled: 0,
    flared: 0,
    serif: 0,
  };
  const serifWidths: number[] = [];
  const serifHeights: number[] = [];

  const searchR = Math.max(20, baseWeight * 1.6);
  const searchRSq = searchR * searchR;

  for (const glyph of glyphs) {
    if (glyph.contours.length === 0) continue;
    const allContourPts: Point[] = glyph.contours.flat();
    if (allContourPts.length < 4) continue;

    for (const skel of glyph.skeletons) {
      const pts = skel.points;
      if (pts.length < 3) continue;

      // Skip closed loops (endpoints touch)
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < baseWeight * 0.6) {
        continue;
      }

      const endpoints = [
        { pt: first, dirAngle: first.tangentAngle + Math.PI }, // outward
        { pt: last, dirAngle: last.tangentAngle },             // outward
      ];

      for (const { pt, dirAngle } of endpoints) {
        const tx = Math.cos(dirAngle);
        const ty = Math.sin(dirAngle);
        const nx = -ty;
        const ny = tx;

        const bodyW = Math.max(4, effectiveStrokeWidth(pt, glyph.source));

        // Project nearby contour points into (alongTangent, acrossNormal) frame
        const tipBand: Array<{ t: number; n: number }> = [];
        const backBand: Array<{ t: number; n: number }> = [];

        for (const cp of allContourPts) {
          const dx = cp.x - pt.x;
          const dy = cp.y - pt.y;
          if (dx * dx + dy * dy > searchRSq) continue;
          const tProj = dx * tx + dy * ty;
          const nProj = dx * nx + dy * ny;
          if (tProj >= -bodyW * 0.35 && tProj <= bodyW * 0.9) {
            tipBand.push({ t: tProj, n: nProj });
          } else if (tProj < -bodyW * 0.35 && tProj >= -bodyW * 1.4) {
            backBand.push({ t: tProj, n: nProj });
          }
        }

        if (tipBand.length < 3) continue;

        let minNTip = Infinity, maxNTip = -Infinity;
        let maxTTip = -Infinity;
        let tAtNegN = 0, tAtPosN = 0;
        for (const p of tipBand) {
          if (p.n < minNTip) { minNTip = p.n; tAtNegN = p.t; }
          if (p.n > maxNTip) { maxNTip = p.n; tAtPosN = p.t; }
          if (p.t > maxTTip) maxTTip = p.t;
        }
        const tipWidth = maxNTip - minNTip;

        let refBodyWidth = bodyW;
        if (backBand.length >= 2) {
          let mn = Infinity, mx = -Infinity;
          for (const p of backBand) {
            if (p.n < mn) mn = p.n;
            if (p.n > mx) mx = p.n;
          }
          if (mx - mn > 2) refBodyWidth = mx - mn;
        }

        const ratio = tipWidth / Math.max(1, refBodyWidth);
        const chiselSkew = Math.abs(tAtPosN - tAtNegN) / Math.max(1, refBodyWidth);

        if (ratio > 1.55) {
          votes.serif++;
          serifWidths.push((tipWidth - refBodyWidth) / 2);
          serifHeights.push(clamp(refBodyWidth * 0.35, 4, 60));
        } else if (ratio > 1.25) {
          votes.flared++;
        } else if (chiselSkew > 0.38) {
          votes.chiseled++;
        } else if (ratio < 0.8 || maxTTip > refBodyWidth * 0.35) {
          votes.rounded++;
        } else {
          votes.flat++;
        }
      }
    }
  }

  let bestStyle: StyleTerminalStyle = DEFAULT_EXPANDED_STYLE_DNA.terminalStyle;
  let bestVotes = 0;
  for (const [style, count] of Object.entries(votes) as Array<[StyleTerminalStyle, number]>) {
    if (count > bestVotes) {
      bestVotes = count;
      bestStyle = style;
    }
  }

  // Fallback for mouse-drawn glyphs when no contour terminal vote wins
  if (bestVotes === 0 && glyphs.some((g) => g.source === "mouse")) {
    bestStyle = "rounded";
  }

  const serifMetrics: SerifMetrics =
    bestStyle === "serif" && serifWidths.length > 0
      ? {
          width: clamp(median(serifWidths), 4, 120),
          height: clamp(median(serifHeights), 4, 80),
        }
      : { width: 0, height: 0 };

  return { terminalStyle: bestStyle, serifMetrics };
}

/**
 * 6. Organic metrics: baseline Y-variance, stroke wobble from ideal curves,
 *    and corner fillet radius.
 */
function estimateOrganicMetrics(
  glyphs: readonly DualGlyph[],
  baseWeight: number,
): OrganicMetrics {
  const minYs = glyphs.filter((g) => g.bbox.height > 0).map((g) => g.bbox.minY);
  const baselineJitter = minYs.length > 1 ? clamp(stdDev(minYs), 0, 40) : 0;

  const wobbles: number[] = [];
  const cornerRadii: number[] = [];

  for (const glyph of glyphs) {
    for (const skel of glyph.skeletons) {
      const pts = skel.points;
      if (pts.length < 5) continue;

      let totalDev = 0;
      let segs = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const segLen = Math.hypot(p2.x - p0.x, p2.y - p0.y);
        if (segLen < 2) continue;

        const cross = Math.abs(
          (p2.x - p0.x) * (p0.y - p1.y) - (p0.x - p1.x) * (p2.y - p0.y),
        );
        const perpDev = cross / segLen;
        totalDev += perpDev;
        segs++;

        // Estimate corner radius at bends
        const v1x = p1.x - p0.x, v1y = p1.y - p0.y;
        const v2x = p2.x - p1.x, v2y = p2.y - p1.y;
        const m1 = Math.hypot(v1x, v1y);
        const m2 = Math.hypot(v2x, v2y);
        if (m1 > 3 && m2 > 3) {
          const cosA = clamp((v1x * v2x + v1y * v2y) / (m1 * m2), -1, 1);
          const turnRad = Math.acos(cosA);
          if (turnRad > 0.25 && turnRad < 2.2) {
            // Smaller turn per unit step -> larger fillet radius
            cornerRadii.push(clamp((m1 + m2) / (2 * turnRad), 0, baseWeight));
          }
        }
      }
      if (segs > 0) {
        wobbles.push(clamp((totalDev / segs) / Math.max(8, baseWeight * 0.25), 0, 1));
      }
    }
  }

  return {
    baselineJitter,
    strokeWobble: wobbles.length > 0 ? clamp(mean(wobbles), 0, 1) : 0,
    cornerRadius: cornerRadii.length > 0 ? clamp(median(cornerRadii), 0, 60) : 0,
  };
}

/**
 * 7. Logo flags: outline-only, stencil gaps, and case mode.
 */
function contourBBox(pts: readonly Point[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function isBoxContained(
  inner: { minX: number; minY: number; maxX: number; maxY: number },
  outer: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return (
    inner.minX > outer.minX + 1 &&
    inner.maxX < outer.maxX - 1 &&
    inner.minY > outer.minY + 1 &&
    inner.maxY < outer.maxY - 1
  );
}

function estimateLogoFlags(glyphs: readonly DualGlyph[]): LogoFlags {
  // A filled O has a counter at depth 1. An outlined O has an additional
  // island around that counter at depth 2, with the counter itself at depth 3.
  const normallyOpen = /^[CEFGHIJKLMNSTUVWXYZcfhijklmnrstuvwxyz127]$/;
  const multiPartChars = new Set(["i", "j", "!", "?", ";", ":", "="]);

  let outlineEvidence = 0;
  let stencilEvidence = 0;
  const gapWidths: number[] = [];

  let hasUpper = false;
  let hasLower = false;

  let logoCount = 0;
  for (const glyph of glyphs) {
    if (glyph.char >= "A" && glyph.char <= "Z") hasUpper = true;
    if (glyph.char >= "a" && glyph.char <= "z") hasLower = true;

    // Only inspect raster logo imports for hollow-outline / stencil traits;
    // multi-stroke mouse drawings naturally have >=2 contours & slight stroke gaps.
    if (glyph.source !== "logo-image") continue;
    logoCount++;

    const boxes = glyph.contours.map(contourBBox);
    const outerIndices: number[] = [];
    let outline = false;
    for (let i = 0; i < boxes.length; i++) {
      let depth = 0;
      for (let j = 0; j < boxes.length; j++) {
        if (i === j || !isBoxContained(boxes[i], boxes[j])) continue;
        const point = glyph.contours[i][0];
        const ring = glyph.contours[j];
        let inside = false;
        for (let k = 0, prev = ring.length - 1; k < ring.length; prev = k++) {
          const a = ring[prev], b = ring[k];
          if ((a.y > point.y) !== (b.y > point.y) &&
              point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
        }
        if (inside) depth++;
      }
      if (depth === 0) outerIndices.push(i);
      // Ignore pinholes in distressed ink. Two sibling counters (B, 8) do
      // not count as two levels of containment.
      const size = boxes[i];
      if (depth >= (normallyOpen.test(glyph.char) ? 1 : 2) &&
          size.maxX - size.minX > glyph.bbox.width * 0.1 &&
          size.maxY - size.minY > glyph.bbox.height * 0.1) outline = true;
    }

    if (outline) outlineEvidence++;

    // Stencil glyphs have >= 2 disjoint outer contour islands (not nested counter holes)
    if (!multiPartChars.has(glyph.char) && outerIndices.length >= 2) {
      let minGap = Infinity;
      for (let a = 0; a < outerIndices.length; a++) {
        for (let b = a + 1; b < outerIndices.length; b++) {
          const ptsA = glyph.contours[outerIndices[a]];
          const ptsB = glyph.contours[outerIndices[b]];
          for (const p1 of ptsA) {
            for (const p2 of ptsB) {
              const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
              if (d < minGap) minGap = d;
            }
          }
        }
      }
      if (minGap > 6 && minGap < glyph.bbox.height * 0.28) {
        stencilEvidence++;
        gapWidths.push(minGap);
      }
    }
  }

  const caseMode: LogoFlags["caseMode"] =
    hasUpper && !hasLower ? "allcaps" : "standard";

  return {
    isOutlineOnly: logoCount > 0 && outlineEvidence >= Math.ceil(logoCount * 0.4),
    isStencil: logoCount > 0 && stencilEvidence > 0,
    stencilGapWidth: gapWidths.length > 0 ? median(gapWidths) : 0,
    caseMode,
  };
}

/**
 * Extract an expanded `StyleDNA` from 4–5 (or more) normalized `DualGlyph` seed letters.
 * Includes deterministic fallbacks when the seed lacks bowls, crossbars, or lowercase letters.
 */
/**
 * 8. Along-stroke variable thickness: 5-sample normalized taper envelope
 *    [start, 25%, mid, 75%, end] plus within-stroke width variance.
 */
function estimateWidthProfile(glyphs: readonly DualGlyph[]): {
  widthProfile: number[];
  widthVariance: number;
} {
  const buckets: number[][] = [[], [], [], [], []];
  const cvs: number[] = [];

  for (const glyph of glyphs) {
    for (const skel of glyph.skeletons) {
      const pts = skel.points;
      if (pts.length < 5) continue;
      // Skip closed loops for start/end taper estimation
      if (
        skel.closed ||
        Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <
          Math.max(16, effectiveStrokeWidth(pts[0], glyph.source))
      ) {
        continue;
      }

      const widths = pts
        .map((p) => effectiveStrokeWidth(p, glyph.source))
        .filter((w) => w > 0 && Number.isFinite(w));
      if (widths.length < 5) continue;

      const medW = median(widths);
      if (medW <= 1) continue;

      const sdW = stdDev(widths);
      cvs.push(clamp(sdW / medW, 0, 0.8));

      // Compute cumulative arc length to sample at t = 0, 0.25, 0.5, 0.75, 1.0
      const arc: number[] = [0];
      for (let i = 1; i < pts.length; i++) {
        arc.push(arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      }
      const totalArc = arc[arc.length - 1];
      if (totalArc < 20) continue;

      for (let b = 0; b < 5; b++) {
        const targetArc = (b / 4) * totalArc;
        let idx = 0;
        while (idx < arc.length - 1 && arc[idx + 1] < targetArc) idx++;
        const w = effectiveStrokeWidth(pts[idx], glyph.source);
        buckets[b].push(clamp(w / medW, 0.35, 1.85));
      }
    }
  }

  const widthProfile = buckets.map((vals) =>
    vals.length > 0 ? Number(clamp(median(vals), 0.35, 1.85).toFixed(3)) : 1.0,
  );
  // If profile is nearly flat (within ±6%), keep clean [1,1,1,1,1]
  const maxDev = Math.max(...widthProfile.map((v) => Math.abs(v - 1.0)));
  const finalProfile = maxDev < 0.06 ? [1, 1, 1, 1, 1] : widthProfile;
  const widthVariance = cvs.length > 0 ? Number(clamp(median(cvs), 0, 0.8).toFixed(3)) : 0;

  return { widthProfile: finalProfile, widthVariance };
}

export function extractDualStyleDNA(
  glyphs: readonly DualGlyph[],
  metrics?: Partial<FontMetricsGlobal>,
): StyleDNA {
  if (glyphs.length === 0) {
    return {
      ...DEFAULT_EXPANDED_STYLE_DNA,
      serifMetrics: { ...DEFAULT_EXPANDED_STYLE_DNA.serifMetrics },
      organicMetrics: { ...DEFAULT_EXPANDED_STYLE_DNA.organicMetrics },
      logoFlags: { ...DEFAULT_EXPANDED_STYLE_DNA.logoFlags },
    };
  }

  const slantAngle = estimateSlantAngle(glyphs);
  const { baseWeight, contrastRatio, stressAngle } = estimateWeightContrastStress(glyphs);
  const { terminalStyle, serifMetrics } = estimateTerminalsAndSerifs(glyphs, baseWeight);
  const serifOverhang = terminalStyle === "serif" && contrastRatio > 1.45 ? serifMetrics.width : 0;
  const { aspectRatio, barHeight, xHeightRatio } = estimateAspectAndBarHeight(glyphs, slantAngle, metrics, serifOverhang);
  const squircleFactor = estimateSquircleFactor(glyphs, slantAngle);
  const organicMetrics = estimateOrganicMetrics(glyphs, baseWeight);
  const logoFlags = estimateLogoFlags(glyphs);
  const { widthProfile, widthVariance } = estimateWidthProfile(glyphs);

  return {
    baseWeight,
    contrastRatio,
    stressAngle,
    slantAngle,
    aspectRatio,
    xHeightRatio,
    barHeight,
    squircleFactor,
    terminalStyle,
    serifMetrics,
    organicMetrics,
    logoFlags,
    widthProfile,
    widthVariance,
  };
}

/**
 * Derive effective capHeight / xHeight / baseline from the user's drawn seed
 * glyphs so generated characters match the visual scale of the seeds.
 */
export function estimateSeedVerticalMetrics(
  glyphs: readonly DualGlyph[],
  baseMetrics: FontMetricsGlobal,
): FontMetricsGlobal {
  const lowerBodyChars = new Set("acemnorsuvwxz".split(""));
  const ascChars = new Set("bdfhklt".split(""));
  const descChars = new Set("gjpqy".split(""));
  const upperHeights: number[] = [];
  const lowerHeights: number[] = [];
  const ascTops: number[] = [];
  const descBottoms: number[] = [];

  for (const g of glyphs) {
    if (g.bbox.height < 80) continue;
    if (g.char >= "A" && g.char <= "Z") {
      upperHeights.push(g.bbox.height);
    } else if (lowerBodyChars.has(g.char)) {
      lowerHeights.push(g.bbox.height);
    }
    if (ascChars.has(g.char) && g.bbox.maxY > 200) {
      ascTops.push(g.bbox.maxY);
    }
    if (descChars.has(g.char) && g.bbox.minY < -20) {
      descBottoms.push(g.bbox.minY);
    }
  }

  const capHeight =
    upperHeights.length > 0
      ? Math.round(clamp(median(upperHeights), 260, Math.max(baseMetrics.ascender, 850)))
      : baseMetrics.capHeight;

  const xHeight =
    lowerHeights.length > 0
      ? Math.round(clamp(median(lowerHeights), 180, capHeight * 0.92))
      : Math.round(capHeight * clamp(baseMetrics.xHeight / Math.max(1, baseMetrics.capHeight), 0.55, 0.82));

  const ascender =
    ascTops.length > 0
      ? Math.round(clamp(median(ascTops), capHeight, 950))
      : Math.max(baseMetrics.ascender, capHeight + 60);

  const descender =
    descBottoms.length > 0
      ? Math.round(clamp(median(descBottoms), -320, -60))
      : baseMetrics.descender;

  return {
    ...baseMetrics,
    ascender,
    capHeight,
    xHeight,
    descender,
  };
}
