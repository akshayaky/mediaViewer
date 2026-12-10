// ============================================================
// @pfs/vector-utils — Stroke Smoothing Algorithms
// ============================================================

import type {
  RawPoint,
  RawStroke,
  SkeletonPoint,
  SkeletonPath,
  Point,
  BBox,
  DualGlyph,
} from "@pfs/schema";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Perpendicular distance from point `p` to the line segment `start → end`.
 */
function perpendicularDistance(
  p: RawPoint,
  start: RawPoint,
  end: RawPoint,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSq = dx * dx + dy * dy;

  if (lengthSq === 0) {
    // start and end are the same point
    const ex = p.x - start.x;
    const ey = p.y - start.y;
    return Math.sqrt(ex * ex + ey * ey);
  }

  // Project `p` onto the line defined by start→end, clamped to [0,1]
  const t = Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / lengthSq));
  const projX = start.x + t * dx;
  const projY = start.y + t * dy;
  const ex = p.x - projX;
  const ey = p.y - projY;
  return Math.sqrt(ex * ex + ey * ey);
}

/**
 * Linearly interpolate a `RawPoint` between `a` and `b` at ratio `ratio`.
 */
function lerpPoint(a: RawPoint, b: RawPoint, ratio: number): RawPoint {
  return {
    x: a.x + (b.x - a.x) * ratio,
    y: a.y + (b.y - a.y) * ratio,
    pressure: a.pressure + (b.pressure - a.pressure) * ratio,
    timestamp: a.timestamp + (b.timestamp - a.timestamp) * ratio,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Ramer-Douglas-Peucker polyline simplification.
 *
 * Recursively removes points that fall within `epsilon` distance of the
 * straight line between their neighbours, drastically reducing point count
 * while preserving overall shape.
 *
 * @param points  Ordered array of raw points (at least 2).
 * @param epsilon Maximum allowed perpendicular distance; larger values
 *                produce more aggressive simplification.
 * @returns A simplified copy of the point array.
 */
export function rdpSimplify(points: readonly RawPoint[], epsilon: number): RawPoint[] {
  if (points.length <= 2) {
    return points.slice() as RawPoint[];
  }

  // Find the point with the maximum geometric OR pressure deviation from start→end.
  let maxDist = 0;
  let maxIdx = 0;
  let maxPressureDev = 0;
  let maxPressureIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  const span = Math.max(1, points.length - 1);

  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
    const expectedP = first.pressure + (last.pressure - first.pressure) * (i / span);
    const pDev = Math.abs(points[i].pressure - expectedP);
    if (pDev > maxPressureDev) {
      maxPressureDev = pDev;
      maxPressureIdx = i;
    }
  }

  const splitIdx = maxDist > epsilon ? maxIdx : maxPressureDev > 0.06 ? maxPressureIdx : -1;
  if (splitIdx > 0) {
    maxIdx = splitIdx;
    const left = rdpSimplify(points.slice(0, maxIdx + 1), epsilon);
    const right = rdpSimplify(points.slice(maxIdx), epsilon);
    // Remove duplicate junction point
    return left.slice(0, -1).concat(right);
  }

  // All intermediate points are within epsilon — keep only endpoints.
  return [{ ...first }, { ...last }];
}

/**
 * Chaikin's corner-cutting subdivision.
 *
 * Each iteration replaces every segment A→B with two new points at 25 % and
 * 75 % along the segment, progressively rounding corners while preserving
 * the overall trajectory.  Pressure and timestamp are linearly interpolated.
 *
 * @param points     Input polyline (at least 2 points).
 * @param iterations Number of subdivision passes (typically 2–4).
 * @returns A smoothed copy with `~2^iterations × len` points.
 */
export function chaikinSmooth(points: readonly RawPoint[], iterations: number): RawPoint[] {
  if (points.length < 2 || iterations <= 0) {
    return points.slice() as RawPoint[];
  }

  let current: RawPoint[] = points.slice() as RawPoint[];

  for (let iter = 0; iter < iterations; iter++) {
    const next: RawPoint[] = [];
    // Preserve the first point to anchor the stroke start.
    next.push({ ...current[0] });

    for (let i = 0; i < current.length - 1; i++) {
      const a = current[i];
      const b = current[i + 1];
      next.push(lerpPoint(a, b, 0.25));
      next.push(lerpPoint(a, b, 0.75));
    }

    // Preserve the last point to anchor the stroke end.
    next.push({ ...current[current.length - 1] });
    current = next;
  }

  return current;
}

/**
 * Simple moving-average smoother.
 *
 * Replaces each point's coordinates (and pressure) with the average of a
 * window of `windowSize` neighbouring points centred on it.  First and last
 * points are always preserved exactly to maintain stroke endpoints.
 *
 * @param points     Input polyline.
 * @param windowSize Size of the averaging window (must be an odd positive
 *                   integer ≥ 1).  Values ≤ 1 or windows larger than the
 *                   array return a copy unchanged.
 * @returns A smoothed copy of the point array.
 */
export function movingAverageSmooth(
  points: readonly RawPoint[],
  windowSize: number,
): RawPoint[] {
  const len = points.length;
  const ws = Math.max(1, Math.floor(windowSize));

  if (len <= 2 || ws <= 1) {
    return points.slice() as RawPoint[];
  }

  const half = Math.floor(ws / 2);
  const result: RawPoint[] = new Array<RawPoint>(len);

  // Keep endpoints intact.
  result[0] = { ...points[0] };
  result[len - 1] = { ...points[len - 1] };

  for (let i = 1; i < len - 1; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(len - 1, i + half);
    const count = hi - lo + 1;

    let sx = 0;
    let sy = 0;
    let sp = 0;
    let st = 0;

    for (let j = lo; j <= hi; j++) {
      sx += points[j].x;
      sy += points[j].y;
      sp += points[j].pressure;
      st += points[j].timestamp;
    }

    result[i] = {
      x: sx / count,
      y: sy / count,
      pressure: sp / count,
      timestamp: st / count,
    };
  }

  return result;
}


// ---------------------------------------------------------------------------
// Mouse-Stroke → DualGlyph pipeline
// ---------------------------------------------------------------------------

/**
 * Compute the instantaneous velocity (px / ms) at index `i`, using a
 * central-difference when possible and falling back to one-sided at the
 * boundary.  Returns 0 when timestamps are equal.
 */
function velocityAt(pts: readonly RawPoint[], i: number): number {
  const lo = Math.max(0, i - 1);
  const hi = Math.min(pts.length - 1, i + 1);
  const dx = pts[hi].x - pts[lo].x;
  const dy = pts[hi].y - pts[lo].y;
  const dt = pts[hi].timestamp - pts[lo].timestamp;
  if (dt <= 0) return 0;
  return Math.sqrt(dx * dx + dy * dy) / dt;
}

/**
 * Convert an array of `RawStroke`s captured from mouse / stylus input into a
 * single `DualGlyph` in **canvas-pixel space** (the caller is responsible for
 * normalising to UPM afterwards via `normalizeDualGlyph`).
 *
 * ### Pipeline per stroke
 * 1. **RDP simplification** – remove redundant pointer jitter.
 * 2. **Chaikin smoothing** – round off remaining sharp corners.
 * 3. **Skeleton extraction** – treat the smoothed polyline as the medial axis.
 *    - `width` at each sample = `brushSize` modulated by inverse velocity
 *      (slower drawing → thicker, faster → thinner).
 *    - `tangentAngle` = angle of the direction vector at that sample (radians).
 * 4. **Contour expansion** – left / right offset curves from the skeleton
 *    produce a closed `Point[][]` ring.
 *
 * @param rawStrokes  Strokes captured by the drawing canvas.
 * @param brushSize   Nominal brush diameter in canvas pixels.
 * @param char        The character this glyph represents (default `"?"`).
 * @param epsilon     RDP simplification tolerance (default `2`).
 * @param smoothIter  Chaikin iterations (default `2`).
 * @returns A `DualGlyph` with `source: "mouse"` and `approved: false`.
 */
export function mouseStrokesToDualGlyph(
  rawStrokes: readonly RawStroke[],
  brushSize: number,
  char: string = "?",
  epsilon: number = 2,
  smoothIter: number = 2,
): DualGlyph {
  const skeletons: SkeletonPath[] = [];
  const contours: Point[][] = [];

  // Track global extremes for the bbox.
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;

  for (const stroke of rawStrokes) {
    if (stroke.points.length < 2) continue;

    // --- 1. Simplify -------------------------------------------------------
    const simplified = rdpSimplify(stroke.points, epsilon);
    if (simplified.length < 2) continue;

    // --- 2. Smooth ---------------------------------------------------------
    const smoothed = chaikinSmooth(simplified, smoothIter);
    if (smoothed.length < 2) continue;

    // --- 3. Build skeleton -------------------------------------------------
    // Compute velocities to modulate width.
    const velocities = smoothed.map((_, i) => velocityAt(smoothed, i));

    // Median velocity for normalisation – avoids extreme outliers.
    const sortedV = velocities.filter((v) => v > 0).sort((a, b) => a - b);
    const medianV = sortedV.length > 0 ? sortedV[Math.floor(sortedV.length / 2)] : 1;

    const effectiveBrush = stroke.baseWidth > 0 ? stroke.baseWidth : brushSize;
    const halfBrush = effectiveBrush / 2;
    // Detect if stylus supplied genuinely variable pressure vs constant mouse 0.5
    const pressures = smoothed.map((p) => (p.pressure > 0 ? p.pressure : 0.5));
    const minP = Math.min(...pressures);
    const maxP = Math.max(...pressures);
    const hasStylusPressure = maxP - minP > 0.08;

    const skelPts: SkeletonPoint[] = smoothed.map((pt, i) => {
      // Slower drawing -> thicker, faster -> thinner. Use wider range when
      // drawing with mouse velocity; gentler when real stylus pressure drives width.
      const vRatio = medianV > 0 && velocities[i] > 0 ? velocities[i] / medianV : 1;
      const invVelocityFactor = hasStylusPressure
        ? clamp(1 / Math.max(0.01, Math.pow(vRatio, 0.35)), 0.85, 1.18)
        : clamp(1 / Math.max(0.01, Math.pow(vRatio, 0.55)), 0.65, 1.35);

      const pVal = pt.pressure > 0 ? pt.pressure : 0.5;
      const width = halfBrush * invVelocityFactor * pVal;

      // Tangent direction
      const tangentAngle = tangentAt(smoothed, i);

      return {
        x: pt.x,
        y: pt.y,
        width,
        tangentAngle,
        pressure: pVal,
      } satisfies SkeletonPoint;
    });

    // Detect closed loop stroke (e.g. hand-drawn O / 0)
    let strokeArcLen = 0;
    for (let i = 1; i < skelPts.length; i++) {
      strokeArcLen += Math.hypot(
        skelPts[i].x - skelPts[i - 1].x,
        skelPts[i].y - skelPts[i - 1].y,
      );
    }
    const endDist = Math.hypot(
      skelPts[0].x - skelPts[skelPts.length - 1].x,
      skelPts[0].y - skelPts[skelPts.length - 1].y,
    );
    const isClosedLoop =
      skelPts.length >= 6 &&
      strokeArcLen > effectiveBrush * 4 &&
      endDist < Math.max(effectiveBrush * 1.6, strokeArcLen * 0.14);

    skeletons.push({
      id: stroke.id,
      points: skelPts,
      ...(isClosedLoop ? { closed: true } : {}),
    });

    // --- 4. Build contour from skeleton ------------------------------------
    const contour = skeletonToContour(skelPts);
    contours.push(contour);

    // Update global bbox.
    for (const pt of contour) {
      if (pt.x < gMinX) gMinX = pt.x;
      if (pt.y < gMinY) gMinY = pt.y;
      if (pt.x > gMaxX) gMaxX = pt.x;
      if (pt.y > gMaxY) gMaxY = pt.y;
    }
  }

  // If nothing survived, produce a degenerate bbox at the origin.
  if (!isFinite(gMinX)) {
    gMinX = 0;
    gMinY = 0;
    gMaxX = 0;
    gMaxY = 0;
  }

  const bbox: BBox = {
    minX: gMinX,
    minY: gMinY,
    maxX: gMaxX,
    maxY: gMaxY,
    width: Math.max(0, gMaxX - gMinX),
    height: Math.max(0, gMaxY - gMinY),
  };

  return {
    char,
    source: "mouse",
    skeletons,
    contours,
    bbox,
    approved: false,
  };
}

// ---------------------------------------------------------------------------
// Helpers for the DualGlyph pipeline
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Tangent angle (radians) at index `i` using central differences.
 */
function tangentAt(pts: readonly RawPoint[], i: number): number {
  const lo = Math.max(0, i - 1);
  const hi = Math.min(pts.length - 1, i + 1);
  return Math.atan2(pts[hi].y - pts[lo].y, pts[hi].x - pts[lo].x);
}

/**
 * Expand a skeleton (array of `SkeletonPoint`) into a closed contour ring
 * by offsetting left and right along the perpendicular, then stitching the
 * two edges together.
 */
function skeletonToContour(skel: readonly SkeletonPoint[]): Point[] {
  if (skel.length < 2) return [];

  const left: Point[] = [];
  const right: Point[] = [];

  for (const pt of skel) {
    // Normal is perpendicular to tangent: rotate 90°.
    const nx = -Math.sin(pt.tangentAngle);
    const ny = Math.cos(pt.tangentAngle);
    const w = pt.width; // already half-width

    left.push({ x: pt.x + nx * w, y: pt.y + ny * w });
    right.push({ x: pt.x - nx * w, y: pt.y - ny * w });
  }

  // Closed contour: left path forward, then right path reversed.
  return [...left, ...right.reverse()];
}
