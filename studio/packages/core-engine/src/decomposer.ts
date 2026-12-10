// ============================================================
// @pfs/core-engine — Stroke Decomposer
// ============================================================

import type {
  GlyphRecord,
  DecomposedGlyph,
  StrokePrimitive,
  StrokePrimitiveType,
  RawPoint,
  DualGlyph,
  SkeletonPath,
  SkeletonPoint,
  SkeletonPathRole,
  ComponentBank,
  ComponentPrimitive,
  Point,
  BBox,
} from "@pfs/schema";

function classifySegment(
  start: RawPoint,
  end: RawPoint,
  points: readonly RawPoint[],
  baseWidth: number,
): StrokePrimitive {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chordLen = Math.hypot(dx, dy);
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const absAngle = Math.abs(angleDeg);

  // Measure max perpendicular deviation from chord to detect curves / loops
  let maxDev = 0;
  let midPoint = points[Math.floor(points.length / 2)] ?? start;
  if (chordLen > 1e-3) {
    for (const p of points) {
      const dev =
        Math.abs((end.x - start.x) * (start.y - p.y) - (start.x - p.x) * (end.y - start.y)) /
        chordLen;
      if (dev > maxDev) {
        maxDev = dev;
        midPoint = p;
      }
    }
  }

  let type: StrokePrimitiveType;
  const closedDist = chordLen;

  if (points.length >= 6 && closedDist < baseWidth * 2.5 && maxDev > baseWidth) {
    type = "loop";
  } else if (maxDev > Math.max(12, chordLen * 0.16)) {
    type = maxDev > chordLen * 0.3 ? "arc" : "curve";
  } else if (absAngle < 20 || absAngle > 160) {
    type = "horizontal";
  } else if (absAngle > 70 && absAngle < 110) {
    type = "vertical";
  } else {
    type = "diagonal";
  }

  return {
    type,
    startX: start.x,
    startY: start.y,
    endX: end.x,
    endY: end.y,
    controlPoints:
      type === "arc" || type === "curve" || type === "loop"
        ? [{ x: midPoint.x, y: midPoint.y }]
        : [],
    thickness: baseWidth,
    angle: angleDeg,
  };
}

/**
 * Decompose a glyph's raw strokes (or contours if raw strokes are unavailable)
 * into reusable `StrokePrimitive` descriptors.
 */
export function decomposeGlyph(glyph: GlyphRecord): DecomposedGlyph {
  const primitives: StrokePrimitive[] = [];

  if (glyph.rawStrokes.length > 0) {
    for (const stroke of glyph.rawStrokes) {
      if (stroke.points.length < 2) continue;
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      primitives.push(
        classifySegment(start, end, stroke.points, stroke.baseWidth),
      );
    }
  } else if (glyph.contours.length > 0) {
    // Fallback: summarize each contour's bounding span as a primitive
    for (const contour of glyph.contours) {
      const pts: RawPoint[] = [];
      for (const cmd of contour.commands) {
        for (let i = 0; i + 1 < cmd.values.length; i += 2) {
          pts.push({
            x: cmd.values[i],
            y: cmd.values[i + 1],
            pressure: 0.5,
            timestamp: 0,
          });
        }
      }
      if (pts.length >= 2) {
        primitives.push(
          classifySegment(pts[0], pts[pts.length - 1], pts, 50),
        );
      }
    }
  }

  return {
    unicode: glyph.unicode,
    primitives,
  };
}


// ============================================================
// DualGlyph Decomposition & ComponentBank Harvesting
// ============================================================

type ComponentCategory = keyof ComponentBank;

function computePointsBBox(pts: readonly Point[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  if (!Number.isFinite(minX)) {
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

/** Expand a SkeletonPoint chain into an approximate closed contour ring. */
function skeletonToContourRing(
  points: readonly SkeletonPoint[],
  source: DualGlyph["source"],
): Point[] {
  if (points.length < 2) return [];
  const left: Point[] = [];
  const right: Point[] = [];

  for (const pt of points) {
    const hw = source === "mouse" ? pt.width : pt.width * 0.5;
    const nx = -Math.sin(pt.tangentAngle);
    const ny = Math.cos(pt.tangentAngle);
    left.push({ x: pt.x + nx * hw, y: pt.y + ny * hw });
    right.push({ x: pt.x - nx * hw, y: pt.y - ny * hw });
  }

  return [...left, ...right.reverse()];
}

/**
 * Find split indices along each skeleton path at:
 * 1. T-junctions (where another skeleton's endpoint lands near an interior point)
 * 2. L-corners (sharp turn angles > 50 deg)
 * 3. High-curvature inflection points (sign change in signed turning angle)
 */
function findSplitIndices(skeletons: readonly SkeletonPath[]): number[][] {
  const splitSets: Set<number>[] = skeletons.map(() => new Set<number>());

  // 1. T-junctions between different skeleton paths
  for (let a = 0; a < skeletons.length; a++) {
    const ptsA = skeletons[a].points;
    if (ptsA.length < 2) continue;
    const endpointsA = [ptsA[0], ptsA[ptsA.length - 1]];

    for (let b = 0; b < skeletons.length; b++) {
      if (a === b) continue;
      const ptsB = skeletons[b].points;
      if (ptsB.length < 3) continue;

      for (const ep of endpointsA) {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = 1; i < ptsB.length - 1; i++) {
          const d = Math.hypot(ptsB[i].x - ep.x, ptsB[i].y - ep.y);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx > 0) {
          const thresh = Math.max(18, ptsB[bestIdx].width * 1.1, ep.width * 1.1);
          if (bestDist <= thresh) {
            splitSets[b].add(bestIdx);
          }
        }
      }
    }
  }

  // 2. L-corners and 3. High-curvature inflection points within each path
  const cornerThreshRad = (50 * Math.PI) / 180;
  const inflectionCurvatureThresh = 0.35; // radians

  for (let s = 0; s < skeletons.length; s++) {
    const pts = skeletons[s].points;
    if (pts.length < 4) continue;

    const step = pts.length >= 8 ? 2 : 1;
    let prevSignedTurn = 0;

    for (let i = step; i < pts.length - step; i++) {
      const v1x = pts[i].x - pts[i - step].x;
      const v1y = pts[i].y - pts[i - step].y;
      const v2x = pts[i + step].x - pts[i].x;
      const v2y = pts[i + step].y - pts[i].y;

      const m1 = Math.hypot(v1x, v1y);
      const m2 = Math.hypot(v2x, v2y);
      if (m1 < 2 || m2 < 2) continue;

      const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
      const cross = (v1x * v2y - v1y * v2x) / (m1 * m2);
      const turn = Math.acos(dot);
      const signedTurn = cross >= 0 ? turn : -turn;

      // L-corner
      if (turn > cornerThreshRad) {
        splitSets[s].add(i);
      } else if (
        prevSignedTurn !== 0 &&
        Math.sign(signedTurn) !== Math.sign(prevSignedTurn) &&
        Math.abs(signedTurn) + Math.abs(prevSignedTurn) > inflectionCurvatureThresh
      ) {
        // High-curvature inflection point (S-curve transition)
        splitSets[s].add(i);
      }

      if (Math.abs(signedTurn) > 0.08) {
        prevSignedTurn = signedTurn;
      }
    }
  }

  // Convert sets to sorted arrays with minimum segment spacing (>= 2 points)
  return splitSets.map((set, idx) => {
    const len = skeletons[idx].points.length;
    const sorted = Array.from(set)
      .filter((i) => i >= 2 && i <= len - 3)
      .sort((a, b) => a - b);

    const filtered: number[] = [];
    let last = 0;
    for (const i of sorted) {
      if (i - last >= 2) {
        filtered.push(i);
        last = i;
      }
    }
    return filtered;
  });
}

/**
 * Classify a skeleton sub-segment into a `SkeletonPathRole` and `ComponentBank` category.
 */
function classifySkeletonSegment(
  points: readonly SkeletonPoint[],
  source: DualGlyph["source"],
): { role: SkeletonPathRole; category: ComponentCategory } {
  const first = points[0];
  const last = points[points.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const chordLen = Math.hypot(dx, dy);

  let arcLen = 0;
  let totalTurn = 0;
  let avgWidth = 0;

  for (let i = 0; i < points.length; i++) {
    const w = source === "mouse" ? points[i].width * 2 : points[i].width;
    avgWidth += w;
    if (i > 0) {
      arcLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
      let d = Math.abs(points[i].tangentAngle - points[i - 1].tangentAngle);
      if (d > Math.PI) d = 2 * Math.PI - d;
      totalTurn += d;
    }
  }
  avgWidth /= points.length;

  let maxDev = 0;
  if (chordLen > 1e-3) {
    for (const p of points) {
      const dev =
        Math.abs(dy * p.x - dx * p.y + last.x * first.y - last.y * first.x) / chordLen;
      if (dev > maxDev) maxDev = dev;
    }
  } else {
    // Closed loop (first === last): measure loop diameter from start point
    for (const p of points) {
      const dev = Math.hypot(p.x - first.x, p.y - first.y);
      if (dev > maxDev) maxDev = dev;
    }
  }

  // Very short segments or dots
  if (arcLen < Math.max(25, avgWidth * 1.4)) {
    return { role: arcLen < avgWidth * 0.9 ? "dot" : "tail", category: "terminals" };
  }

  // Closed or nearly-closed curved loop -> bowl
  if (
    points.length >= 6 &&
    (chordLen < arcLen * 0.45 || totalTurn > (210 * Math.PI) / 180) &&
    maxDev > Math.max(12, avgWidth * 0.4)
  ) {
    return { role: "bowl", category: "bowls" };
  }

  // Open curved segment -> arch
  if (totalTurn > (60 * Math.PI) / 180 || maxDev > Math.max(14, chordLen * 0.16)) {
    return { role: "arch", category: "arches" };
  }

  // Straight / near-straight strokes
  const absAngleDeg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
  if (absAngleDeg < 22 || absAngleDeg > 158) {
    return { role: "bar", category: "stems" };
  }
  if (absAngleDeg > 68 && absAngleDeg < 112) {
    return { role: "stem", category: "stems" };
  }

  return { role: "diagonal", category: "stems" };
}

/** Normalize a skeleton segment and its contour so bbox.minX = 0 and bbox.minY = 0. */
function createNormalizedComponent(
  id: string,
  sourceChar: string,
  points: readonly SkeletonPoint[],
  role: SkeletonPathRole,
  source: DualGlyph["source"],
): ComponentPrimitive {
  const rawContour = skeletonToContourRing(points, source);
  const rawBBox = computePointsBBox(
    rawContour.length >= 3 ? rawContour : points.map((p) => ({ x: p.x, y: p.y })),
  );

  const ox = rawBBox.minX;
  const oy = rawBBox.minY;

  const normPoints: SkeletonPoint[] = points.map((p) => ({
    ...p,
    x: p.x - ox,
    y: p.y - oy,
  }));

  const normContour: Point[] = rawContour.map((p) => ({
    x: p.x - ox,
    y: p.y - oy,
  }));

  const normBBox: BBox = {
    minX: 0,
    minY: 0,
    maxX: rawBBox.width,
    maxY: rawBBox.height,
    width: rawBBox.width,
    height: rawBBox.height,
  };

  return {
    id,
    sourceChar,
    contour: normContour,
    skeleton: {
      id,
      points: normPoints,
      role,
    },
    bbox: normBBox,
  };
}

/**
 * Split a `DualGlyph`'s skeletons at T-junctions, L-corners, and inflection
 * points, classify each segment, and return categorized `ComponentPrimitive`s.
 */
export function decomposeDualGlyph(glyph: DualGlyph): {
  category: ComponentCategory;
  primitive: ComponentPrimitive;
}[] {
  if (glyph.skeletons.length === 0) return [];

  const splitLists = findSplitIndices(glyph.skeletons);
  const results: { category: ComponentCategory; primitive: ComponentPrimitive }[] = [];

  for (let s = 0; s < glyph.skeletons.length; s++) {
    const pts = glyph.skeletons[s].points;
    if (pts.length < 2) continue;

    const splits = splitLists[s];
    const bounds = [0, ...splits, pts.length - 1];

    for (let b = 0; b < bounds.length - 1; b++) {
      const startIdx = bounds[b];
      const endIdx = bounds[b + 1];
      const slice = pts.slice(startIdx, endIdx + 1);
      if (slice.length < 2) continue;

      const { role, category } = classifySkeletonSegment(slice, glyph.source);
      const id = `${glyph.char}_${s}_${b}_${role}`;
      const primitive = createNormalizedComponent(
        id,
        glyph.char,
        slice,
        role,
        glyph.source,
      );

      results.push({ category, primitive });
    }
  }

  return results;
}

/**
 * Harvest and normalize reusable vector primitives (`stems`, `bowls`, `arches`,
 * `terminals`) from a collection of normalized `DualGlyph` seed letters.
 */
export function buildComponentBank(glyphs: readonly DualGlyph[]): ComponentBank {
  const bank: ComponentBank = {
    stems: [],
    bowls: [],
    arches: [],
    terminals: [],
  };

  for (const glyph of glyphs) {
    const parts = decomposeDualGlyph(glyph);
    for (const { category, primitive } of parts) {
      bank[category].push(primitive);
    }
  }

  return bank;
}
