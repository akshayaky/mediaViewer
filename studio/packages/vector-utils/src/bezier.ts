// ============================================================
// @pfs/vector-utils — Bézier Curve Utilities
// ============================================================

import type { RawPoint, BezierCommand } from "@pfs/schema";

// ---------------------------------------------------------------------------
// Core types used internally
// ---------------------------------------------------------------------------

/** A simple 2-D point (font-unit or canvas coordinate). */
export interface Vec2 {
  x: number;
  y: number;
}

/** A cubic Bézier segment defined by four control points. */
export interface CubicSegment {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
}

// ---------------------------------------------------------------------------
// Point-on-curve evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate a cubic Bézier curve at parameter `t ∈ [0, 1]`.
 *
 * Uses the standard de Casteljau / polynomial expansion:
 * ```
 * B(t) = (1-t)³·P0 + 3(1-t)²t·P1 + 3(1-t)t²·P2 + t³·P3
 * ```
 *
 * @returns The point on the curve at parameter `t`.
 */
export function pointOnCubicBezier(t: number, p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2): Vec2 {
  const u = 1 - t;
  const uu = u * u;
  const uuu = uu * u;
  const tt = t * t;
  const ttt = tt * t;

  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

// ---------------------------------------------------------------------------
// Arc-length approximation
// ---------------------------------------------------------------------------

/**
 * Approximate the arc length of a cubic Bézier segment by subdividing it
 * into `segments` straight-line chords and summing their lengths.
 *
 * @param segments Number of linear subdivisions (default 64).
 * @returns Approximate length in the same coordinate units as the control
 *          points.
 */
export function cubicBezierArcLength(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  segments: number = 64,
): number {
  let length = 0;
  let prev = p0;

  for (let i = 1; i <= segments; i++) {
    const cur = pointOnCubicBezier(i / segments, p0, p1, p2, p3);
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    length += Math.sqrt(dx * dx + dy * dy);
    prev = cur;
  }

  return length;
}

// ---------------------------------------------------------------------------
// Split at t (de Casteljau)
// ---------------------------------------------------------------------------

/**
 * Split a cubic Bézier curve at parameter `t` into two cubic segments using
 * de Casteljau's algorithm.
 *
 * @returns A tuple `[left, right]` where `left` spans `[0, t]` and `right`
 *          spans `[t, 1]` of the original curve.
 */
export function splitCubicBezier(
  t: number,
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
): [CubicSegment, CubicSegment] {
  // First level
  const p01 = lerp2(p0, p1, t);
  const p12 = lerp2(p1, p2, t);
  const p23 = lerp2(p2, p3, t);

  // Second level
  const p012 = lerp2(p01, p12, t);
  const p123 = lerp2(p12, p23, t);

  // Third level — point on curve
  const p0123 = lerp2(p012, p123, t);

  return [
    { p0, p1: p01, p2: p012, p3: p0123 },
    { p0: p0123, p1: p123, p2: p23, p3 },
  ];
}

// ---------------------------------------------------------------------------
// Catmull-Rom → Cubic Bézier conversion
// ---------------------------------------------------------------------------

/**
 * Convert a Catmull-Rom spline (defined by an ordered sequence of points)
 * into an array of cubic Bézier segments.
 *
 * The `alpha` parameter controls the knot parameterisation:
 * - 0.0 → uniform
 * - 0.5 → centripetal (recommended — avoids cusps and self-intersections)
 * - 1.0 → chordal
 *
 * For `n` input points the result contains `n − 1` cubic segments, with the
 * first and last points of the spline duplicated internally so the curve
 * passes through every input point.
 *
 * @param points Ordered sequence (≥ 2 points).
 * @param alpha  Parameterisation exponent (default 0.5 — centripetal).
 * @returns Array of `CubicSegment` objects.
 */
export function catmullRomToCubicBezier(
  points: readonly Vec2[],
  alpha: number = 0.5,
): CubicSegment[] {
  if (points.length < 2) {
    return [];
  }

  // Pad start/end by reflecting the first/last tangent so the curve reaches
  // the boundary points naturally.
  const pts: Vec2[] = [
    reflect(points[1], points[0]),
    ...points,
    reflect(points[points.length - 2], points[points.length - 1]),
  ];

  const segments: CubicSegment[] = [];

  for (let i = 0; i < pts.length - 3; i++) {
    const seg = singleCatmullSegment(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], alpha);
    segments.push(seg);
  }

  return segments;
}

// ---------------------------------------------------------------------------
// RawPoint[] → BezierCommand[] convenience helper
// ---------------------------------------------------------------------------

/**
 * Convert a smoothed sequence of `RawPoint`s into an array of
 * `BezierCommand` objects suitable for a `VectorContour`.
 *
 * Internally uses centripetal Catmull-Rom → cubic Bézier conversion.
 *
 * @param points  Smoothed polyline (≥ 2 points).
 * @param alpha   Catmull-Rom parameterisation (default 0.5).
 * @returns Array of `BezierCommand` starting with an `M` move-to.
 */
export function pointsToBezierCommands(
  points: readonly RawPoint[],
  alpha: number = 0.5,
): BezierCommand[] {
  if (points.length === 0) {
    return [];
  }
  if (points.length === 1) {
    return [{ type: "M", values: [points[0].x, points[0].y] }];
  }

  const vecs: Vec2[] = points.map((p) => ({ x: p.x, y: p.y }));
  const cubics = catmullRomToCubicBezier(vecs, alpha);

  const commands: BezierCommand[] = [];

  if (cubics.length === 0) {
    // Degenerate — just a line
    commands.push({ type: "M", values: [vecs[0].x, vecs[0].y] });
    for (let i = 1; i < vecs.length; i++) {
      commands.push({ type: "L", values: [vecs[i].x, vecs[i].y] });
    }
    return commands;
  }

  commands.push({ type: "M", values: [cubics[0].p0.x, cubics[0].p0.y] });

  for (const seg of cubics) {
    commands.push({
      type: "C",
      values: [seg.p1.x, seg.p1.y, seg.p2.x, seg.p2.y, seg.p3.x, seg.p3.y],
    });
  }

  return commands;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Linear interpolation between two 2-D points. */
function lerp2(a: Vec2, b: Vec2, t: number): Vec2 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/** Reflect point `source` across `pivot` (used to extend spline endpoints). */
function reflect(source: Vec2, pivot: Vec2): Vec2 {
  return {
    x: 2 * pivot.x - source.x,
    y: 2 * pivot.y - source.y,
  };
}

/**
 * Convert a single Catmull-Rom segment (four knot points) into a cubic
 * Bézier segment.
 *
 * Uses the knot-interval-aware formula described by Barry & Goldman (1988).
 */
function singleCatmullSegment(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  alpha: number,
): CubicSegment {
  // Compute knot intervals
  const dt0 = knotInterval(p0, p1, alpha);
  const dt1 = knotInterval(p1, p2, alpha);
  const dt2 = knotInterval(p2, p3, alpha);

  // Tangent at p1
  const t1x = (p2.x - p0.x) / (dt0 + dt1) - (p1.x - p0.x) / dt0 + (p2.x - p1.x) / dt1;
  const t1y = (p2.y - p0.y) / (dt0 + dt1) - (p1.y - p0.y) / dt0 + (p2.y - p1.y) / dt1;

  // Tangent at p2
  const t2x = (p3.x - p1.x) / (dt1 + dt2) - (p3.x - p2.x) / dt2 + (p2.x - p1.x) / dt1;
  const t2y = (p3.y - p1.y) / (dt1 + dt2) - (p3.y - p2.y) / dt2 + (p2.y - p1.y) / dt1;

  // Convert tangents to cubic Bézier control points
  const cp1: Vec2 = {
    x: p1.x + (t1x * dt1) / 3,
    y: p1.y + (t1y * dt1) / 3,
  };
  const cp2: Vec2 = {
    x: p2.x - (t2x * dt1) / 3,
    y: p2.y - (t2y * dt1) / 3,
  };

  return { p0: p1, p1: cp1, p2: cp2, p3: p2 };
}

/** Parameterised knot interval: `|p1 − p0|^alpha`. */
function knotInterval(a: Vec2, b: Vec2, alpha: number): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distSq = dx * dx + dy * dy;
  // Raise distance to `alpha` (via half-power of distSq)
  return Math.pow(distSq, alpha * 0.5) || 1e-6; // avoid zero
}
