// ============================================================
// @pfs/vector-utils — End-to-End Stroke-to-Contour Pipeline
// ============================================================

import type {
  RawStroke,
  VectorContour,
  FontMetricsGlobal,
  DualGlyph,
} from "@pfs/schema";
import { rdpSimplify, chaikinSmooth, mouseStrokesToDualGlyph as _mouseStrokesToDualGlyph } from "./smoothing.js";
import { buildCenterline, expandCenterline, type CapStyle } from "./outline.js";
import { normalizeContour, normalizeDualGlyph, type CanvasBounds } from "./normalize.js";

export interface ProcessStrokesOptions {
  /** Ramer-Douglas-Peucker simplification epsilon in canvas pixels (default: 2.0). */
  simplifyEpsilon?: number;
  /** Number of Chaikin smoothing iterations (default: 2). */
  smoothIterations?: number;
  /** Stroke cap style (default: "round"). */
  capStyle?: CapStyle;
  /** Minimum stroke width in canvas pixels (default: 4). */
  minWidth?: number;
}

/**
 * Default font metrics when none are supplied.
 */
const DEFAULT_METRICS: FontMetricsGlobal = {
  unitsPerEm: 1000,
  ascender: 800,
  capHeight: 700,
  xHeight: 500,
  baseline: 0,
  descender: -200,
};

/**
 * Convert raw canvas strokes into normalized closed `VectorContour` outlines
 * in font units.
 *
 * Pipeline:
 * 1. Simplify each stroke with RDP to remove redundant pointer jitter.
 * 2. Smooth with Chaikin's corner cutting.
 * 3. Build a variable-width centerline from pressure values.
 * 4. Expand the centerline into a closed outline contour.
 * 5. Normalize coordinates from canvas space (Y-down) to font UPM space (Y-up).
 */
export function processStrokesToContours(
  strokes: readonly RawStroke[],
  canvasWidth: number,
  canvasHeight: number,
  unitsPerEm: number = 1000,
  ascender: number = 800,
  descender: number = -200,
  options: ProcessStrokesOptions = {},
): VectorContour[] {
  const {
    simplifyEpsilon = 2.0,
    smoothIterations = 2,
    capStyle = "round",
    minWidth = 4,
  } = options;

  const metrics: FontMetricsGlobal = {
    ...DEFAULT_METRICS,
    unitsPerEm,
    ascender,
    descender,
  };

  const canvas: CanvasBounds = {
    left: 0,
    top: 0,
    width: canvasWidth,
    height: canvasHeight,
  };

  const contours: VectorContour[] = [];

  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;

    // 1. Simplify
    const simplified = rdpSimplify(stroke.points, simplifyEpsilon);
    if (simplified.length < 2) continue;

    // 2. Smooth
    const smoothed = chaikinSmooth(simplified, smoothIterations);
    if (smoothed.length < 2) continue;

    // 3. Build variable-width centerline
    const centerline = buildCenterline(smoothed, stroke.baseWidth).map((pt) => ({
      ...pt,
      halfWidth: Math.max(minWidth / 2, pt.halfWidth),
    }));

    // 4. Expand into closed outline in canvas coordinates
    const canvasContour = expandCenterline(centerline, capStyle, stroke.id);
    if (canvasContour.commands.length < 3) continue;

    // 5. Normalize into font units
    const fontContour = normalizeContour(canvasContour, canvas, metrics);
    contours.push(fontContour);
  }

  return contours;
}

/**
 * Convert a font-unit Y coordinate (Y-up, baseline = 0) into a canvas Y
 * coordinate (Y-down) using the same mapping as `normalizeContour`.
 */
export function fontYToCanvasY(
  fontY: number,
  canvasHeight: number,
  ascender: number = 800,
  descender: number = -200,
): number {
  const fontHeight = ascender - descender;
  if (fontHeight === 0) return 0;
  return ((ascender - fontY) / fontHeight) * canvasHeight;
}


// ---------------------------------------------------------------------------
// DualGlyph Pipeline — mouse strokes → normalised DualGlyph
// ---------------------------------------------------------------------------

export interface DualGlyphPipelineOptions {
  /** Nominal brush diameter in canvas pixels (default: 12). */
  brushSize?: number;
  /** RDP simplification tolerance (default: 2). */
  epsilon?: number;
  /** Chaikin smoothing iterations (default: 2). */
  smoothIterations?: number;
  /** The character the glyph represents (default: "?"). */
  char?: string;
}

/**
 * Full pipeline: raw mouse strokes → simplified / smoothed skeleton →
 * closed contours → normalised to UPM 0 … 1000 EM-square.
 *
 * @param strokes       Raw strokes captured by the drawing canvas.
 * @param canvasWidth   Canvas width in pixels.
 * @param canvasHeight  Canvas height in pixels.
 * @param ascender      Font ascender in font units (default 800).
 * @param descender     Font descender in font units (default −200).
 * @param options       Additional pipeline knobs.
 * @returns A `DualGlyph` normalised to the target EM-square.
 */
export function processStrokesToDualGlyph(
  strokes: readonly RawStroke[],
  canvasWidth: number,
  canvasHeight: number,
  ascender: number = 800,
  descender: number = -200,
  options: DualGlyphPipelineOptions = {},
): DualGlyph {
  const {
    brushSize = 12,
    epsilon = 2,
    smoothIterations = 2,
    char = "?",
  } = options;

  // 1. Build a DualGlyph in canvas-pixel space.
  const canvasGlyph = _mouseStrokesToDualGlyph(
    strokes,
    brushSize,
    char,
    epsilon,
    smoothIterations,
  );

  // 2. Normalise into font-unit space.
  const canvas: CanvasBounds = {
    left: 0,
    top: 0,
    width: canvasWidth,
    height: canvasHeight,
  };

  const metrics: FontMetricsGlobal = {
    ...DEFAULT_METRICS,
    ascender,
    descender,
  };

  return normalizeDualGlyph(canvasGlyph, canvas, metrics);
}
