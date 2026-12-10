// ============================================================
// @pfs/vector-utils — Centerline-to-Outline Expansion
// ============================================================

import type {
  BezierCommand,
  VectorContour,
  SkeletonPath,
  StyleDNA,
  Point,
} from "@pfs/schema";

/** Cap style for stroke ends. */
export type CapStyle = "round" | "flat";

/** A centerline point carrying a per-point half-width. */
export interface CenterlinePoint {
  x: number;
  y: number;
  /** Half-width of the stroke at this point (radius from center to edge). */
  halfWidth: number;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Expand a variable-width centerline into a closed outline contour.
 *
 * The algorithm:
 * 1. At each centerline point, compute the direction tangent and derive the
 *    perpendicular unit normal.
 * 2. Offset left and right by `point.halfWidth` along the normal to produce
 *    two parallel edge paths.
 * 3. Connect the left path (forward) to the right path (reversed) with end
 *    caps to form a single closed `VectorContour`.
 *
 * @param centerline  Ordered array of centerline points (≥ 2).
 * @param capStyle    How to cap the stroke ends (`"round"` or `"flat"`).
 * @param contourId   Identifier for the resulting `VectorContour`.
 * @param miterLimit  Cosine-of-angle threshold below which corners are
 *                    rounded instead of mitered (default `cos(150°)`).
 * @returns A closed `VectorContour` whose commands trace the outline.
 */
export function expandCenterline(
  centerline: readonly CenterlinePoint[],
  capStyle: CapStyle = "round",
  contourId: string = "outline",
  miterLimit: number = Math.cos((150 * Math.PI) / 180),
): VectorContour {
  if (centerline.length < 2) {
    return { id: contourId, closed: true, commands: [] };
  }

  const len = centerline.length;

  // --- 1.  Compute tangent directions ---------------------------------

  const tangents: Vec2[] = new Array(len);
  for (let i = 0; i < len; i++) {
    let tx: number;
    let ty: number;
    if (i === 0) {
      tx = centerline[1].x - centerline[0].x;
      ty = centerline[1].y - centerline[0].y;
    } else if (i === len - 1) {
      tx = centerline[len - 1].x - centerline[len - 2].x;
      ty = centerline[len - 1].y - centerline[len - 2].y;
    } else {
      tx = centerline[i + 1].x - centerline[i - 1].x;
      ty = centerline[i + 1].y - centerline[i - 1].y;
    }
    const mag = Math.sqrt(tx * tx + ty * ty) || 1e-9;
    tangents[i] = { x: tx / mag, y: ty / mag };
  }

  // --- 2.  Compute perpendicular normals & offset left / right --------

  const leftPath: Vec2[] = new Array(len);
  const rightPath: Vec2[] = new Array(len);

  for (let i = 0; i < len; i++) {
    const cp = centerline[i];
    const t = tangents[i];
    // Perpendicular: rotate tangent by +90 ° → (−ty, tx)
    const nx = -t.y;
    const ny = t.x;

    leftPath[i] = {
      x: cp.x + nx * cp.halfWidth,
      y: cp.y + ny * cp.halfWidth,
    };
    rightPath[i] = {
      x: cp.x - nx * cp.halfWidth,
      y: cp.y - ny * cp.halfWidth,
    };
  }

  // --- 3.  Handle sharp corners (miter vs round) ----------------------

  // Check consecutive tangent angles.  When the dot product between
  // successive tangents is below `miterLimit` (i.e. the angle is very
  // sharp), insert a small rounded join by adding intermediate points.
  const leftFinal: Vec2[] = [];
  const rightFinal: Vec2[] = [];

  for (let i = 0; i < len; i++) {
    if (i > 0 && i < len - 1) {
      const dot = tangents[i - 1].x * tangents[i].x + tangents[i - 1].y * tangents[i].y;
      if (dot < miterLimit) {
        // Insert rounded join — add 3 intermediate arc points on the
        // outside of the bend.
        const cp = centerline[i];
        const hw = cp.halfWidth;

        const nPrev = { x: -tangents[i - 1].y, y: tangents[i - 1].x };
        const nNext = { x: -tangents[i].y, y: tangents[i].x };

        // Cross product determines which side is the outside.
        const cross = tangents[i - 1].x * tangents[i].y - tangents[i - 1].y * tangents[i].x;

        const arcSteps = 3;
        for (let s = 0; s <= arcSteps; s++) {
          const frac = s / arcSteps;
          // Slerp-approximate by normalising the linear interpolation of
          // the two normals.
          let mx: number;
          let my: number;
          if (cross > 0) {
            // Left side is outside
            mx = nPrev.x + (nNext.x - nPrev.x) * frac;
            my = nPrev.y + (nNext.y - nPrev.y) * frac;
          } else {
            mx = -(nPrev.x + (nNext.x - nPrev.x) * frac);
            my = -(nPrev.y + (nNext.y - nPrev.y) * frac);
          }
          const mag = Math.sqrt(mx * mx + my * my) || 1e-9;
          mx /= mag;
          my /= mag;

          if (cross > 0) {
            leftFinal.push({ x: cp.x + mx * hw, y: cp.y + my * hw });
          } else {
            rightFinal.push({ x: cp.x + mx * hw, y: cp.y + my * hw });
          }
        }

        // Push the standard offset point on the inside of the bend.
        if (cross > 0) {
          rightFinal.push(rightPath[i]);
        } else {
          leftFinal.push(leftPath[i]);
        }

        continue;
      }
    }

    leftFinal.push(leftPath[i]);
    rightFinal.push(rightPath[i]);
  }

  // --- 4.  Assemble closed outline ------------------------------------

  const commands: BezierCommand[] = [];

  // Start at the first point of the left path.
  commands.push({ type: "M", values: [leftFinal[0].x, leftFinal[0].y] });

  // Forward along left path.
  for (let i = 1; i < leftFinal.length; i++) {
    commands.push({ type: "L", values: [leftFinal[i].x, leftFinal[i].y] });
  }

  // End cap (left-end → right-end, i.e. the "tip" of the stroke).
  const endLeft = leftFinal[leftFinal.length - 1];
  const endRight = rightFinal[rightFinal.length - 1];
  addCap(commands, endLeft, endRight, tangents[len - 1], capStyle);

  // Backwards along right path.
  for (let i = rightFinal.length - 1; i >= 0; i--) {
    commands.push({ type: "L", values: [rightFinal[i].x, rightFinal[i].y] });
  }

  // Start cap (right-start → left-start).
  const startRight = rightFinal[0];
  const startLeft = leftFinal[0];
  addCap(commands, startRight, startLeft, { x: -tangents[0].x, y: -tangents[0].y }, capStyle);

  commands.push({ type: "Z", values: [] });

  return { id: contourId, closed: true, commands };
}

/**
 * Build a centerline from a `RawPoint[]`-like array where each point carries
 * a `pressure` field and a stroke's `baseWidth`.
 *
 * The per-point half-width is computed as `baseWidth × pressure / 2`.
 *
 * @param points     Points with `x`, `y`, `pressure` fields.
 * @param baseWidth  The stroke's nominal width.
 * @returns An array of `CenterlinePoint` ready for `expandCenterline`.
 */
export function buildCenterline(
  points: readonly { x: number; y: number; pressure: number }[],
  baseWidth: number,
): CenterlinePoint[] {
  return points.map((p) => ({
    x: p.x,
    y: p.y,
    halfWidth: (baseWidth * p.pressure) / 2,
  }));
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface Vec2 {
  x: number;
  y: number;
}

/**
 * Append commands for a cap connecting `from` to `to` at the given
 * tangent direction.
 */
function addCap(
  commands: BezierCommand[],
  from: Vec2,
  to: Vec2,
  tangent: Vec2,
  style: CapStyle,
): void {
  if (style === "flat") {
    commands.push({ type: "L", values: [to.x, to.y] });
    return;
  }

  // Round cap — approximate a semicircle with two cubic Bézier arcs.
  // The semicircle goes from `from` around the tangent direction to `to`.
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;

  // Radius = half the distance between from and to.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const radius = Math.sqrt(dx * dx + dy * dy) / 2;

  // The apex of the semicircle is offset along the tangent by `radius`.
  const apex: Vec2 = {
    x: mx + tangent.x * radius,
    y: my + tangent.y * radius,
  };

  // Magic number for circular arc approximation with cubics: κ ≈ 0.5523.
  const kappa = 0.5523;

  // Normal from from→to perpendicular (already captured by tangent).
  const cp1: Vec2 = {
    x: from.x + tangent.x * radius * kappa,
    y: from.y + tangent.y * radius * kappa,
  };
  const cp2: Vec2 = {
    x: apex.x - (to.x - from.x) * 0.5 * kappa,
    y: apex.y - (to.y - from.y) * 0.5 * kappa,
  };

  commands.push({
    type: "C",
    values: [cp1.x, cp1.y, cp2.x, cp2.y, apex.x, apex.y],
  });

  const cp3: Vec2 = {
    x: apex.x + (to.x - from.x) * 0.5 * kappa,
    y: apex.y + (to.y - from.y) * 0.5 * kappa,
  };
  const cp4: Vec2 = {
    x: to.x + tangent.x * radius * kappa,
    y: to.y + tangent.y * radius * kappa,
  };

  commands.push({
    type: "C",
    values: [cp3.x, cp3.y, cp4.x, cp4.y, to.x, to.y],
  });
}


// ============================================================
// DualGlyph Skeleton → Style-Aware Outline + Boolean Union
// ============================================================

/**
 * Compute full stroke width at tangent angle `theta` (radians):
 * `W(θ) = W_min + (W_max - W_min) * sin²(θ - stressAngle)`
 */
export function strokeWidthAtAngle(theta: number, styleDNA: StyleDNA): number {
  const stressRad = (styleDNA.stressAngle * Math.PI) / 180;
  const diff = theta - stressRad;
  const sinSq = Math.sin(diff) * Math.sin(diff);
  const wMax = Math.max(4, styleDNA.baseWeight);
  const contrast = Math.max(0.2, styleDNA.contrastRatio);
  const wMin = contrast >= 1 ? wMax / contrast : wMax * contrast;
  return Math.max(4, wMin + (wMax - wMin) * sinSq);
}

/**
 * Build endcap points transitioning from `leftEnd` to `rightEnd` along outward
 * unit `tangent` according to `styleDNA.terminalStyle`.
 */
function buildTerminalCap(
  leftEnd: Point,
  rightEnd: Point,
  tangent: Point,
  halfWidth: number,
  styleDNA: StyleDNA,
): Point[] {
  const mx = (leftEnd.x + rightEnd.x) * 0.5;
  const my = (leftEnd.y + rightEnd.y) * 0.5;
  const nx = -tangent.y; // points toward leftEnd
  const ny = tangent.x;

  switch (styleDNA.terminalStyle) {
    case "rounded": {
      const steps = 6;
      const pts: Point[] = [];
      const baseAngle = Math.atan2(ny, nx);
      // Sweep 180 deg from leftEnd (+normal) around +tangent to rightEnd (-normal)
      for (let i = 1; i < steps; i++) {
        const frac = i / steps;
        const a = baseAngle - Math.PI * frac;
        // Check sign of dot with tangent; ensure arc bulges outward (+tangent)
        const px = mx + Math.cos(a) * halfWidth;
        const py = my + Math.sin(a) * halfWidth;
        const dotT = (px - mx) * tangent.x + (py - my) * tangent.y;
        if (dotT >= -1e-4) {
          pts.push({ x: px, y: py });
        } else {
          const aFlip = baseAngle + Math.PI * frac;
          pts.push({
            x: mx + Math.cos(aFlip) * halfWidth,
            y: my + Math.sin(aFlip) * halfWidth,
          });
        }
      }
      return pts;
    }

    case "chiseled": {
      const bevel = halfWidth * 0.45;
      return [
        { x: leftEnd.x + tangent.x * bevel, y: leftEnd.y + tangent.y * bevel },
        { x: rightEnd.x - tangent.x * bevel, y: rightEnd.y - tangent.y * bevel },
      ];
    }

    case "flared": {
      const flare = halfWidth * 0.28;
      const tipExt = halfWidth * 0.18;
      return [
        {
          x: leftEnd.x + nx * flare + tangent.x * tipExt,
          y: leftEnd.y + ny * flare + tangent.y * tipExt,
        },
        {
          x: rightEnd.x - nx * flare + tangent.x * tipExt,
          y: rightEnd.y - ny * flare + tangent.y * tipExt,
        },
      ];
    }

    case "serif": {
      const sw = Math.max(halfWidth * 0.35, styleDNA.serifMetrics.width);
      const sh = Math.max(4, styleDNA.serifMetrics.height);
      return [
        { x: leftEnd.x - tangent.x * sh + nx * sw, y: leftEnd.y - tangent.y * sh + ny * sw },
        { x: leftEnd.x + nx * sw, y: leftEnd.y + ny * sw },
        { x: rightEnd.x - nx * sw, y: rightEnd.y - ny * sw },
        { x: rightEnd.x - tangent.x * sh - nx * sw, y: rightEnd.y - tangent.y * sh - ny * sw },
      ];
    }

    case "flat":
    default:
      return [];
  }
}

/**
 * Expand a single `SkeletonPath` into closed outline contour(s) using `StyleDNA`.
 *
 * - Computes local width `W(θ) = W_min + (W_max - W_min) * sin²(θ - stressAngle)`.
 * - Offsets left and right contours by `W(θ) / 2`.
 * - Attaches endcap geometry matching `styleDNA.terminalStyle`.
 * - If `styleDNA.logoFlags.isOutlineOnly` is true, offsets an inner ring to
 *   preserve the hollow-logo appearance.
 */
export function expandSkeletonToOutline(
  skeleton: SkeletonPath,
  styleDNA: StyleDNA,
): Point[][] {
  const pts = skeleton.points;
  if (pts.length === 0) return [];

  // Special case: dot role -> circle
  if (skeleton.role === "dot" || pts.length === 1) {
    const r = Math.max(6, (pts[0].width > 0 ? pts[0].width : styleDNA.baseWeight * 0.55));
    const steps = 14;
    const outer: Point[] = [];
    for (let i = 0; i < steps; i++) {
      // Clockwise in Y-up space
      const a = -(i / steps) * Math.PI * 2;
      outer.push({ x: pts[0].x + Math.cos(a) * r, y: pts[0].y + Math.sin(a) * r });
    }
    if (styleDNA.logoFlags.isOutlineOnly && r > 10) {
      const innerR = Math.max(2, r - Math.max(4, styleDNA.baseWeight * 0.2));
      const inner: Point[] = [];
      for (let i = 0; i < steps; i++) {
        // Counter-clockwise hole
        const a = (i / steps) * Math.PI * 2;
        inner.push({ x: pts[0].x + Math.cos(a) * innerR, y: pts[0].y + Math.sin(a) * innerR });
      }
      return [outer, inner];
    }
    return [outer];
  }

  const sampleWidthProfile = (
    profile: readonly number[] | undefined,
    t: number,
  ): number => {
    if (!profile || profile.length === 0) return 1.0;
    if (profile.length === 1) return Math.max(0.25, Math.min(2.0, profile[0]));
    const clamped = Math.max(0, Math.min(1, t));
    const scaled = clamped * (profile.length - 1);
    const idx = Math.floor(scaled);
    const frac = scaled - idx;
    const a = profile[idx];
    const b = profile[Math.min(profile.length - 1, idx + 1)];
    return Math.max(0.25, Math.min(2.0, a + (b - a) * frac));
  };

  // Explicit closed flag takes precedence so O/Q/0/o never split open.
  const firstLastDist = Math.hypot(
    pts[0].x - pts[pts.length - 1].x,
    pts[0].y - pts[pts.length - 1].y,
  );
  const nominalHalf = Math.max(4, styleDNA.baseWeight * 0.5);
  const isClosed =
    pts.length >= 6 &&
    (skeleton.closed === true ||
      firstLastDist < Math.max(12, nominalHalf * 1.2));

  // For closed loops, drop duplicate closing point so cyclic tangents stay smooth
  const workPts =
    isClosed && pts.length >= 7 && firstLastDist < 2.0
      ? pts.slice(0, -1)
      : pts;

  const len = workPts.length;
  const left: Point[] = new Array(len);
  const right: Point[] = new Array(len);
  const halfWidths: number[] = new Array(len);
  const tangents: Point[] = new Array(len);

  // Measure whether skeleton points carry intentional per-point width variation
  const validPtWidths = workPts.map((p) => p.width).filter((w) => w > 0 && Number.isFinite(w));
  const sortedPtWidths = [...validPtWidths].sort((a, b) => a - b);
  const medPtWidth =
    sortedPtWidths.length > 0 ? sortedPtWidths[Math.floor(sortedPtWidths.length / 2)] : 0;
  const hasPerPointVar =
    sortedPtWidths.length >= 3 &&
    medPtWidth > 1 &&
    (sortedPtWidths[sortedPtWidths.length - 1] - sortedPtWidths[0]) / medPtWidth > 0.08;

  // Cumulative arc length for normalized t in [0, 1] along open strokes
  const cumArc: number[] = new Array(len).fill(0);
  for (let i = 1; i < len; i++) {
    cumArc[i] =
      cumArc[i - 1] +
      Math.hypot(workPts[i].x - workPts[i - 1].x, workPts[i].y - workPts[i - 1].y);
  }
  const totalArc = Math.max(1e-3, cumArc[len - 1]);

  for (let i = 0; i < len; i++) {
    const lo = isClosed ? (i - 1 + len) % len : Math.max(0, i - 1);
    const hi = isClosed ? (i + 1) % len : Math.min(len - 1, i + 1);
    const dx = workPts[hi].x - workPts[lo].x;
    const dy = workPts[hi].y - workPts[lo].y;
    const mag = Math.hypot(dx, dy);
    const theta = mag > 1e-6 ? Math.atan2(dy, dx) : workPts[i].tangentAngle;
    const tx = Math.cos(theta);
    const ty = Math.sin(theta);
    tangents[i] = { x: tx, y: ty };

    let hw = strokeWidthAtAngle(theta, styleDNA) * 0.5;
    if (hasPerPointVar && workPts[i].width > 0) {
      // Preserve relative local thickness variation from harvested/modulated skeletons
      const rel = Math.max(0.35, Math.min(1.85, workPts[i].width / medPtWidth));
      hw *= rel;
    } else if (!isClosed && styleDNA.widthProfile && styleDNA.widthProfile.length > 0) {
      const t = cumArc[i] / totalArc;
      hw *= sampleWidthProfile(styleDNA.widthProfile, t);
    }
    hw = Math.max(2, hw);
    halfWidths[i] = hw;

    const nx = -ty;
    const ny = tx;
    left[i] = { x: workPts[i].x + nx * hw, y: workPts[i].y + ny * hw };
    right[i] = { x: workPts[i].x - nx * hw, y: workPts[i].y - ny * hw };
  }

  let ring: Point[];
  if (isClosed) {
    // Closed loop (e.g. 'O', 'o', bowl) -> outer contour + inner counter hole
    const outer = normalizeSingleWinding(left, true);
    const inner = normalizeSingleWinding([...right].reverse(), false);
    // Ensure outer has larger area than inner
    if (Math.abs(signedPolygonArea(inner)) > Math.abs(signedPolygonArea(outer))) {
      return [normalizeSingleWinding(inner, true), normalizeSingleWinding(outer, false)];
    }
    return [outer, inner];
  } else {
    const endCap = buildTerminalCap(
      left[len - 1],
      right[len - 1],
      tangents[len - 1],
      halfWidths[len - 1],
      styleDNA,
    );
    const startCap = buildTerminalCap(
      right[0],
      left[0],
      { x: -tangents[0].x, y: -tangents[0].y },
      halfWidths[0],
      styleDNA,
    );

    ring = [...left, ...endCap, ...right.reverse(), ...startCap];
  }

  const outerRing = normalizeSingleWinding(ring, true);

  if (styleDNA.logoFlags.isOutlineOnly) {
    const inset = Math.max(4, styleDNA.baseWeight * 0.22);
    const innerRing = insetPolygon(outerRing, inset);
    if (innerRing.length >= 3) {
      return [outerRing, normalizeSingleWinding(innerRing, false)];
    }
  }

  return [outerRing];
}

/**
 * Expand all `SkeletonPath`s of a glyph into outlines, perform 2D boolean union
 * across overlapping strokes, and normalize winding order (CW outer, CCW holes).
 */
export function expandSkeletonsToOutlines(
  skeletons: readonly SkeletonPath[],
  styleDNA: StyleDNA,
): Point[][] {
  const expandedGroups: Point[][] = [];
  const holes: Point[][] = [];

  for (const skel of skeletons) {
    const contours = expandSkeletonToOutline(skel, styleDNA);
    if (contours.length === 0) continue;
    expandedGroups.push(contours[0]);
    for (let i = 1; i < contours.length; i++) {
      holes.push(contours[i]);
    }
  }

  if (expandedGroups.length === 0) return [];

  const unioned =
    expandedGroups.length > 1
      ? booleanUnionPolygons(expandedGroups)
      : expandedGroups;

  const combined = [...unioned, ...holes];
  return normalizeContourWinding(combined);
}

// ---------------------------------------------------------------------------
// 2D Boolean Union & Winding Normalization
// ---------------------------------------------------------------------------

/** Signed area in Y-up coordinates (< 0 is clockwise, > 0 is counter-clockwise). */
export function signedPolygonArea(poly: readonly Point[]): number {
  let area = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function normalizeSingleWinding(poly: readonly Point[], clockwise: boolean): Point[] {
  if (poly.length < 3) return [...poly];
  const area = signedPolygonArea(poly);
  const isCW = area < 0;
  return isCW === clockwise ? [...poly] : [...poly].reverse();
}

function pointInPolygon(pt: Point, poly: readonly Point[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Normalize contour winding order:
 * - Outer contours (contained in an even number of other contours) → Clockwise (area < 0)
 * - Holes / counters (contained in an odd number of other contours) → Counter-Clockwise (area > 0)
 */
export function normalizeContourWinding(contours: readonly Point[][]): Point[][] {
  const valid = contours.filter((c) => c.length >= 3 && Math.abs(signedPolygonArea(c)) > 1);
  return valid.map((c, idx) => {
    const testPt = c[0];
    let depth = 0;
    for (let j = 0; j < valid.length; j++) {
      if (j === idx) continue;
      if (pointInPolygon(testPt, valid[j])) depth++;
    }
    const shouldBeCW = depth % 2 === 0;
    return normalizeSingleWinding(c, shouldBeCW);
  });
}

/** Simple inward polygon offset along vertex bisectors for `isOutlineOnly`. */
function insetPolygon(poly: readonly Point[], dist: number): Point[] {
  const n = poly.length;
  if (n < 3) return [];
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const e1x = curr.x - prev.x, e1y = curr.y - prev.y;
    const e2x = next.x - curr.x, e2y = next.y - curr.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    const l2 = Math.hypot(e2x, e2y) || 1;

    // For CW polygon in Y-up, inward normal is (-dy, dx) rotated? Wait:
    // CW walk: interior is to the RIGHT -> right normal of (dx, dy) is (dy, -dx).
    const n1x = e1y / l1, n1y = -e1x / l1;
    const n2x = e2y / l2, n2y = -e2x / l2;
    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-4) {
      out.push({ x: curr.x + n1x * dist, y: curr.y + n1y * dist });
    } else {
      bx /= bLen;
      by /= bLen;
      const cosHalf = Math.max(0.4, n1x * bx + n1y * by);
      const step = Math.min(dist * 2, dist / cosHalf);
      out.push({ x: curr.x + bx * step, y: curr.y + by * step });
    }
  }
  return out;
}

interface Seg2D {
  a: Point;
  b: Point;
}

/**
 * Exact 2D Boolean Union of multiple closed polygons via planar edge-splitting
 * and midpoint-normal occupancy testing. Removes internal self-intersections
 * and overlapping stroke junctions (such as in H, E, A, T).
 */
export function booleanUnionPolygons(polygons: readonly Point[][]): Point[][] {
  const cleanPolys = polygons
    .map((p) => deduplicateClosePoints(p, 0.25))
    .filter((p) => p.length >= 3 && Math.abs(signedPolygonArea(p)) > 1);

  if (cleanPolys.length <= 1) return cleanPolys;

  // Collect all edges
  const edges: Seg2D[] = [];
  for (const poly of cleanPolys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 0.1) {
        edges.push({ a, b });
      }
    }
  }

  // Compute all split parameters t in (0, 1) for each edge
  const splitParams: number[][] = edges.map(() => [0, 1]);

  for (let i = 0; i < edges.length; i++) {
    const e1 = edges[i];
    for (let j = i + 1; j < edges.length; j++) {
      const e2 = edges[j];
      const hits = intersectSegments(e1.a, e1.b, e2.a, e2.b);
      for (const [t1, t2] of hits) {
        if (t1 > 1e-4 && t1 < 1 - 1e-4) splitParams[i].push(t1);
        if (t2 > 1e-4 && t2 < 1 - 1e-4) splitParams[j].push(t2);
      }
    }
  }

  // Keep only boundary sub-edges (inside union on right, outside on left)
  const boundaryEdges: Seg2D[] = [];
  const seenKeys = new Set<string>();
  const eps = 0.08;

  for (let i = 0; i < edges.length; i++) {
    const { a, b } = edges[i];
    const ts = splitParams[i].sort((x, y) => x - y);

    for (let k = 0; k < ts.length - 1; k++) {
      if (ts[k + 1] - ts[k] < 1e-4) continue;
      const p0: Point = {
        x: a.x + (b.x - a.x) * ts[k],
        y: a.y + (b.y - a.y) * ts[k],
      };
      const p1: Point = {
        x: a.x + (b.x - a.x) * ts[k + 1],
        y: a.y + (b.y - a.y) * ts[k + 1],
      };
      const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (segLen < 0.2) continue;

      const mx = (p0.x + p1.x) * 0.5;
      const my = (p0.y + p1.y) * 0.5;
      const nx = -(p1.y - p0.y) / segLen;
      const ny = (p1.x - p0.x) / segLen;

      const leftPt: Point = { x: mx + nx * eps, y: my + ny * eps };
      const rightPt: Point = { x: mx - nx * eps, y: my - ny * eps };

      const inLeft = cleanPolys.some((poly) => pointInPolygon(leftPt, poly));
      const inRight = cleanPolys.some((poly) => pointInPolygon(rightPt, poly));

      if (inLeft === inRight) continue; // internal overlap or degenerate

      // Orient so interior is on the right (CW outer, CCW hole)
      const oriented: Seg2D = inRight ? { a: p0, b: p1 } : { a: p1, b: p0 };
      const key = `${Math.round(oriented.a.x * 10)},${Math.round(oriented.a.y * 10)}->${Math.round(oriented.b.x * 10)},${Math.round(oriented.b.y * 10)}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        boundaryEdges.push(oriented);
      }
    }
  }

  // Chain boundary edges into closed rings
  const rings = chainDirectedEdges(boundaryEdges, 0.5);
  return rings.length > 0 ? normalizeContourWinding(rings) : cleanPolys;
}

function intersectSegments(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): Array<[number, number]> {
  const rX = b.x - a.x, rY = b.y - a.y;
  const sX = d.x - c.x, sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  const qpX = c.x - a.x, qpY = c.y - a.y;

  if (Math.abs(denom) > 1e-7) {
    const t = (qpX * sY - qpY * sX) / denom;
    const u = (qpX * rY - qpY * rX) / denom;
    if (t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) {
      return [[Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))]];
    }
    return [];
  }

  // Collinear check
  const cross = qpX * rY - qpY * rX;
  const rLenSq = rX * rX + rY * rY;
  if (Math.abs(cross) > 1e-3 * Math.sqrt(rLenSq)) return [];
  if (rLenSq < 1e-7) return [];

  const tC = ((c.x - a.x) * rX + (c.y - a.y) * rY) / rLenSq;
  const tD = ((d.x - a.x) * rX + (d.y - a.y) * rY) / rLenSq;
  const hits: Array<[number, number]> = [];
  if (tC > 1e-4 && tC < 1 - 1e-4) hits.push([tC, 0]);
  if (tD > 1e-4 && tD < 1 - 1e-4) hits.push([tD, 1]);
  return hits;
}

function chainDirectedEdges(edges: readonly Seg2D[], snapTol: number): Point[][] {
  const used = new Uint8Array(edges.length);
  const rings: Point[][] = [];

  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ring: Point[] = [edges[i].a, edges[i].b];
    const start = edges[i].a;
    let curr = edges[i].b;

    for (let guard = 0; guard < edges.length; guard++) {
      if (Math.hypot(curr.x - start.x, curr.y - start.y) <= snapTol && ring.length >= 3) {
        break;
      }

      let bestIdx = -1;
      let bestDist = snapTol;
      for (let j = 0; j < edges.length; j++) {
        if (used[j]) continue;
        const d = Math.hypot(edges[j].a.x - curr.x, edges[j].a.y - curr.y);
        if (d <= bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }

      if (bestIdx < 0) break;
      used[bestIdx] = 1;
      curr = edges[bestIdx].b;
      ring.push(curr);
    }

    if (ring.length >= 3) {
      // Remove duplicate closing point if it coincides with start
      if (Math.hypot(ring[ring.length - 1].x - start.x, ring[ring.length - 1].y - start.y) <= snapTol) {
        ring.pop();
      }
      if (ring.length >= 3) rings.push(ring);
    }
  }

  return rings;
}

function deduplicateClosePoints(poly: readonly Point[], tol: number): Point[] {
  const out: Point[] = [];
  for (const p of poly) {
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > tol) {
      out.push(p);
    }
  }
  if (out.length >= 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= tol) {
    out.pop();
  }
  return out;
}
