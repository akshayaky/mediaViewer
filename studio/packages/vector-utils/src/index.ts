// ============================================================
// @pfs/vector-utils — Public API
// ============================================================

// --- Smoothing ---
export {
  rdpSimplify,
  chaikinSmooth,
  movingAverageSmooth,
  mouseStrokesToDualGlyph,
} from "./smoothing.js";

// --- Bézier ---
export {
  pointOnCubicBezier,
  cubicBezierArcLength,
  splitCubicBezier,
  catmullRomToCubicBezier,
  pointsToBezierCommands,
} from "./bezier.js";
export type { Vec2, CubicSegment } from "./bezier.js";

// --- Outline expansion ---
export {
  expandCenterline,
  buildCenterline,
  strokeWidthAtAngle,
  expandSkeletonToOutline,
  expandSkeletonsToOutlines,
  booleanUnionPolygons,
  normalizeContourWinding,
  signedPolygonArea,
} from "./outline.js";
export type { CapStyle, CenterlinePoint } from "./outline.js";

// --- UPM normalization ---
export {
  normalizePoints,
  normalizeBezierCommand,
  normalizeContour,
  normalizeX,
  normalizeY,
  getScaleFactor,
  normalizeDualGlyph,
  normalizeDualGlyphsToMetrics,
} from "./normalize.js";
export type { CanvasBounds } from "./normalize.js";

// --- Pipeline ---
export {
  processStrokesToContours,
  processStrokesToDualGlyph,
  fontYToCanvasY,
} from "./pipeline.js";
export type { ProcessStrokesOptions, DualGlyphPipelineOptions } from "./pipeline.js";
