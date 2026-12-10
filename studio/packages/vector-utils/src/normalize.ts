// ============================================================
// @pfs/vector-utils — UPM Normalization
// ============================================================

import type {
  RawPoint,
  BezierCommand,
  VectorContour,
  FontMetricsGlobal,
  DualGlyph,
  SkeletonPoint,
  SkeletonPath,
  Point,
  BBox,
} from "@pfs/schema";

// ---------------------------------------------------------------------------
// Canvas bounding box
// ---------------------------------------------------------------------------

/** Describes the drawing canvas coordinate space. */
export interface CanvasBounds {
  /** Left edge X (usually 0). */
  left: number;
  /** Top edge Y (usually 0). */
  top: number;
  /** Width of the canvas in pixels. */
  width: number;
  /** Height of the canvas in pixels. */
  height: number;
}

// ---------------------------------------------------------------------------
// Internal transform helpers
// ---------------------------------------------------------------------------

/**
 * Build a transform that maps canvas pixels to font units.
 *
 * The transform:
 * 1. Translates so that `canvasTop` becomes 0.
 * 2. Scales uniformly so that the canvas height maps to the font's full
 *    vertical extent (ascender − descender).
 * 3. Flips the Y axis (canvas is Y-down; font is Y-up) and shifts so that
 *    the canvas bottom aligns with the font descender.
 * 4. Translates X so that the canvas left edge maps to 0.
 */
interface Transform {
  scaleX: number;
  scaleY: number; // negative — includes Y-flip
  translateX: number;
  translateY: number;
}

function buildTransform(
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): Transform {
  const fontHeight = metrics.ascender - metrics.descender; // e.g. 800 − (−200) = 1000
  const scale = fontHeight / canvas.height;

  return {
    scaleX: scale,
    scaleY: -scale, // flip Y
    translateX: -canvas.left * scale,
    translateY: metrics.ascender, // canvas top → ascender
  };
}

function applyTransform(x: number, y: number, t: Transform): { x: number; y: number } {
  return {
    x: x * t.scaleX + t.translateX,
    y: y * t.scaleY + t.translateY,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Normalize an array of `RawPoint`s from canvas coordinates into font units.
 *
 * - Scales uniformly so the canvas height maps to `ascender − descender`.
 * - Flips Y (canvas Y-down → font Y-up).
 * - Positions the top of the canvas at `ascender` and the bottom at
 *   `descender`.
 * - Preserves `pressure` and `timestamp` unchanged.
 *
 * @param points  Points in canvas pixel space.
 * @param canvas  Bounding box of the drawing canvas.
 * @param metrics Font-global metrics (UPM, ascender, descender …).
 * @returns New array of points in font units.
 */
export function normalizePoints(
  points: readonly RawPoint[],
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): RawPoint[] {
  const t = buildTransform(canvas, metrics);
  return points.map((p) => {
    const { x, y } = applyTransform(p.x, p.y, t);
    return { x, y, pressure: p.pressure, timestamp: p.timestamp };
  });
}

/**
 * Normalize a single `BezierCommand` from canvas to font units.
 *
 * The `values` array is treated as consecutive `(x, y)` pairs, all of which
 * are transformed in place.
 *
 * @returns A new `BezierCommand` with transformed coordinates.
 */
export function normalizeBezierCommand(
  cmd: BezierCommand,
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): BezierCommand {
  const t = buildTransform(canvas, metrics);
  const values: number[] = [];

  for (let i = 0; i < cmd.values.length; i += 2) {
    const { x, y } = applyTransform(cmd.values[i], cmd.values[i + 1], t);
    values.push(x, y);
  }

  return { type: cmd.type, values };
}

/**
 * Normalize an entire `VectorContour` from canvas coordinates into font
 * units.
 *
 * @returns A new `VectorContour` with all commands transformed.
 */
export function normalizeContour(
  contour: VectorContour,
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): VectorContour {
  return {
    id: contour.id,
    closed: contour.closed,
    commands: contour.commands.map((cmd) =>
      normalizeBezierCommand(cmd, canvas, metrics),
    ),
  };
}

/**
 * Normalize a raw X value from canvas pixels to font units (horizontal only).
 *
 * Useful for computing `advanceWidth`, `leftSideBearing`, etc.
 *
 * @param xCanvas  Horizontal position in canvas pixels.
 * @param canvas   Canvas bounding box.
 * @param metrics  Font metrics.
 * @returns The X position in font units.
 */
export function normalizeX(
  xCanvas: number,
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): number {
  const t = buildTransform(canvas, metrics);
  return xCanvas * t.scaleX + t.translateX;
}

/**
 * Normalize a raw Y value from canvas pixels to font units (includes
 * Y-flip).
 *
 * @param yCanvas  Vertical position in canvas pixels (Y-down).
 * @param canvas   Canvas bounding box.
 * @param metrics  Font metrics.
 * @returns The Y position in font units (Y-up).
 */
export function normalizeY(
  yCanvas: number,
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): number {
  const t = buildTransform(canvas, metrics);
  return yCanvas * t.scaleY + t.translateY;
}

/**
 * Compute the uniform scale factor that maps canvas pixels to font units.
 *
 * @param canvas   Canvas bounding box.
 * @param metrics  Font metrics.
 * @returns Scale multiplier (pixels → font units).
 */
export function getScaleFactor(
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): number {
  return (metrics.ascender - metrics.descender) / canvas.height;
}


// ---------------------------------------------------------------------------
// DualGlyph Normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a `DualGlyph` from canvas-pixel space into font-unit space.
 *
 * Uses the same canvas→UPM mapping as `normalizePoints` and
 * `normalizeContour` (uniform scale, Y-flip, ascender at canvas top).
 *
 * @param glyph   A `DualGlyph` whose coordinates are in canvas pixels.
 * @param canvas  Canvas bounding box.
 * @param metrics Font metrics (UPM, ascender, descender).
 * @returns A new `DualGlyph` with all coordinates in font units.
 */
export function normalizeDualGlyph(
  glyph: DualGlyph,
  canvas: CanvasBounds,
  metrics: FontMetricsGlobal,
): DualGlyph {
  const t = buildTransform(canvas, metrics);
  const scale = Math.abs(t.scaleX); // uniform — take positive magnitude

  // --- Skeleton paths ------------------------------------------------------
  const skeletons: SkeletonPath[] = glyph.skeletons.map((sp) => ({
    id: sp.id,
    points: sp.points.map((pt) => {
      const { x, y } = applyTransform(pt.x, pt.y, t);
      return {
        x,
        y,
        width: pt.width * scale,                // scale half-width uniformly
        tangentAngle: -pt.tangentAngle,          // Y-flip inverts the angle
        ...(pt.pressure !== undefined ? { pressure: pt.pressure } : {}),
      } satisfies SkeletonPoint;
    }),
    ...(sp.role !== undefined ? { role: sp.role } : {}),
  }));

  // --- Contours (Point[][]) ------------------------------------------------
  const contours: Point[][] = glyph.contours.map((ring) =>
    ring.map((pt) => applyTransform(pt.x, pt.y, t)),
  );

  // --- BBox ----------------------------------------------------------------
  const bbox = computeBBoxFromContours(contours);

  return {
    char: glyph.char,
    source: glyph.source,
    skeletons,
    contours,
    bbox,
    approved: glyph.approved,
  };
}

/**
 * Re-normalize all seed `DualGlyph` objects to a shared typographic grid:
 *
 * - **Uppercase / symbols** scale so that the glyph bbox height equals
 *   `targetCapHeight` (default 700) and the bottom edge sits on `baseline`.
 * - **Lowercase** (`a`–`z` minus ascenders `b d f h k l t`) scale so that
 *   the bbox height equals `targetXHeight` (default 500).
 *
 * Relative stroke widths within each glyph are preserved (uniform scale).
 *
 * @param glyphs          Array of DualGlyphs already in font-unit space.
 * @param baseline        Target baseline Y (default 0).
 * @param targetCapHeight Target cap-height (default 700).
 * @param targetXHeight   Target x-height (default 500).
 * @returns New array of `DualGlyph` objects with normalised positions.
 */
export function normalizeDualGlyphsToMetrics(
  glyphs: readonly DualGlyph[],
  baseline: number = 0,
  targetCapHeight: number = 700,
  targetXHeight: number = 500,
): DualGlyph[] {
  // Characters whose height should map to x-height rather than cap-height.
  const xHeightChars = new Set(
    "acegmnopqrsuvwxyz".split(""),
  );

  return glyphs.map((glyph) => {
    const srcH = glyph.bbox.height;
    if (srcH <= 0) return glyph; // degenerate — pass through

    const isLowerBody = xHeightChars.has(glyph.char);
    const targetH = isLowerBody ? targetXHeight : targetCapHeight;
    const scale = targetH / srcH;

    // Translate so that bbox.minY (bottom of glyph in Y-up space) moves to
    // `baseline`, then scale about the new baseline.
    const offsetX = -glyph.bbox.minX * scale;
    const offsetY = baseline - glyph.bbox.minY * scale;

    const skeletons: SkeletonPath[] = glyph.skeletons.map((sp) => ({
      id: sp.id,
      points: sp.points.map((pt) => ({
        x: pt.x * scale + offsetX,
        y: pt.y * scale + offsetY,
        width: pt.width * scale,
        tangentAngle: pt.tangentAngle,
        ...(pt.pressure !== undefined ? { pressure: pt.pressure } : {}),
      } satisfies SkeletonPoint)),
      ...(sp.role !== undefined ? { role: sp.role } : {}),
    }));

    const contours: Point[][] = glyph.contours.map((ring) =>
      ring.map((pt) => ({
        x: pt.x * scale + offsetX,
        y: pt.y * scale + offsetY,
      })),
    );

    const bbox = computeBBoxFromContours(contours);

    return {
      char: glyph.char,
      source: glyph.source,
      skeletons,
      contours,
      bbox,
      approved: glyph.approved,
    } satisfies DualGlyph;
  });
}

// ---------------------------------------------------------------------------
// Internal – compute BBox from Point[][]
// ---------------------------------------------------------------------------

function computeBBoxFromContours(contours: readonly Point[][]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const ring of contours) {
    for (const pt of ring) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}
