// ============================================================
// Procedural Font Studio — Core Data Contracts
// ============================================================

// --- Glyph Origin ---

export type GlyphOrigin =
  | "user_drawn"
  | "user_imported"
  | "reconstructed_geometric"
  | "reconstructed_interpolated"
  | "reconstructed_extrapolated"
  | "user_corrected";

export type GlyphProvenance = "traced" | "procedural" | "adapted";

export type LogoRegionStatus = "accepted" | "rejected" | "uncertain" | "ignored";

export type LogoRejectionReason =
  | "EMPTY_IMAGE"
  | "PIXEL_LIMIT_EXCEEDED"
  | "NO_FOREGROUND_MASK"
  | "NO_COMPONENTS"
  | "NO_TITLE_CANDIDATES"
  | "TITLE_MISMATCH"
  | "INSUFFICIENT_EVIDENCE"
  | "LOW_ALIGNMENT_MARGIN"
  | "AMBIGUOUS_LIGATURE"
  | "NON_LETTER_ARTWORK"
  | "STROKE_COLLAPSE"
  | "SPARSE_MONOGRAM"
  | "GEOMETRY_INVALID";

export interface LogoEvidenceRegion {
  id: string;
  bbox: { x: number; y: number; width: number; height: number };
  assignedChar: string;
  status: LogoRegionStatus;
  confidence: number;
  maskStrategy: string;
  rowIndex: number;
  rejectionReason?: LogoRejectionReason;
  evidenceCount?: number;
}

export interface RowTypographyMetrics {
  rowIndex: number;
  baselineY: number;
  capHeightPx: number;
  xHeightPx: number;
  ascenderPx: number;
  descenderPx: number;
  typicalSpacingPx: number;
  medianStrokeWidthPx: number;
}

export interface HeadingRecommendation {
  eligible: boolean;
  variant: "companion" | "fallback";
  confidence: number;
  distinctAcceptedCount: number;
  reason: string;
  rejectionReasons: LogoRejectionReason[];
}

export interface LogoEvidenceRecord {
  engineVersion: string;
  sourceWidth: number;
  sourceHeight: number;
  titleUsed: string;
  titleCandidates: string[];
  locale: string;
  maskStrategy: string;
  rowMetrics: RowTypographyMetrics[];
  regions: LogoEvidenceRegion[];
  headingRecommendation: HeadingRecommendation;
  rejectionReasons: LogoRejectionReason[];
  extractedAt: string;
}

// --- Raw Drawing Data (preserved exactly as drawn) ---

export interface RawPoint {
  x: number;
  y: number;
  pressure: number; // 0.0 – 1.0 (defaults 0.5 for mouse)
  timestamp: number;
}

export interface RawStroke {
  id: string;
  points: RawPoint[];
  baseWidth: number;
}

// --- Vector Representation (normalized to font units) ---

export type BezierCommandType = "M" | "L" | "C" | "Q" | "Z";

export interface BezierCommand {
  type: BezierCommandType;
  values: number[]; // Coordinates in font units (e.g. 1000 UPM)
}

export interface VectorContour {
  id: string;
  closed: boolean;
  commands: BezierCommand[];
}

// --- Glyph Record ---

export interface GlyphMetrics {
  advanceWidth: number;
  leftSideBearing: number;
  rightSideBearing: number;
}

export interface GlyphVariant {
  id: string;
  label: string; // e.g. "alt1", "alt2"
  rawStrokes: RawStroke[];
  contours: VectorContour[];
  metrics: GlyphMetrics;
}

export interface GlyphRecord {
  unicode: number;
  char: string;
  origin: GlyphOrigin;
  provenance?: GlyphProvenance;
  sourceRegionId?: string;
  locked: boolean;
  confidence: number; // 0.0 – 1.0
  rulesApplied: string[];
  rawStrokes: RawStroke[];
  contours: VectorContour[];
  metrics: GlyphMetrics;
  variants?: GlyphVariant[];
}

export interface LigatureRule {
  id: string;
  sequence: string; // e.g. "fi", "fl", "Th"
  contours: VectorContour[];
  advanceWidth: number;
}

export interface OpenTypeFeaturesConfig {
  enableStylisticAlternates: boolean;
  enableContextualAlternates: boolean;
  enableLigatures: boolean;
  variationIntensity: number; // 0.0 - 1.0
  ligatures: LigatureRule[];
}

// --- Font Style DNA ---

export type TerminalStyle = "flat" | "round" | "tapered";

export interface FontStyleDNA {
  avgStrokeWidth: number;
  strokeWidthVariance: number;
  slantAngleDeg: number;
  xHeightRatio: number;     // relative to capHeight
  avgWidthRatio: number;    // width / capHeight
  cornerRoundness: number;  // 0 (sharp) – 1 (round)
  baselineJitter: number;
  strokeIrregularity: number;
  terminalStyle: TerminalStyle;
}

// --- Font Metrics (global) ---

export interface FontMetricsGlobal {
  unitsPerEm: number;
  ascender: number;
  capHeight: number;
  xHeight: number;
  baseline: number;
  descender: number;
}

// --- Project Metadata ---

export interface ProjectMetadata {
  familyName: string;
  styleName: string;
  version: string;
  designer: string;
  copyright: string;
}

// --- Kerning ---

export type KerningPairs = Record<string, number>; // "A,V" → -40

// --- Export History ---

export interface ExportRecord {
  timestamp: string;
  formats: string[];
  outputDir: string;
  glyphCount: number;
}

// --- Full Project File (.pfs.json) ---

export interface PFSProject {
  schemaVersion: string;
  projectId: string;
  metadata: ProjectMetadata;
  metrics: FontMetricsGlobal;
  styleDNA: Partial<FontStyleDNA>;
  glyphs: Record<string, GlyphRecord>; // unicode code point string → GlyphRecord
  kerningPairs: KerningPairs;
  exportHistory: ExportRecord[];
  opentype?: OpenTypeFeaturesConfig;
  logoEvidence?: LogoEvidenceRecord;
}

// --- Font Compiler Interface ---

export interface ExportConfig {
  formats: ("ttf" | "otf" | "woff" | "woff2" | "svg")[];
  outputDir: string;
}

export interface CompilerRequest {
  project: PFSProject;
  exportConfig: ExportConfig;
}

export interface CompilerValidation {
  valid: boolean;
  glyphCount: number;
  warnings: string[];
}

export interface CompilerResponse {
  status: "ok" | "error";
  outputs?: Record<string, string>;
  validation?: CompilerValidation;
  error?: string;
}

// --- Helpers ---

export function createDefaultProject(familyName: string = "Untitled"): PFSProject {
  return {
    schemaVersion: "1.0.0",
    projectId: crypto.randomUUID(),
    metadata: {
      familyName,
      styleName: "Regular",
      version: "0.1",
      designer: "",
      copyright: "",
    },
    metrics: {
      unitsPerEm: 1000,
      ascender: 800,
      capHeight: 700,
      xHeight: 500,
      baseline: 0,
      descender: -200,
    },
    styleDNA: {},
    glyphs: {},
    kerningPairs: {},
    exportHistory: [],
  };
}

export function createGlyphRecord(
  unicode: number,
  origin: GlyphOrigin = "user_drawn"
): GlyphRecord {
  return {
    unicode,
    char: String.fromCodePoint(unicode),
    origin,
    locked: false,
    confidence: origin === "user_drawn" ? 1.0 : 0.0,
    rulesApplied: [],
    rawStrokes: [],
    contours: [],
    metrics: {
      advanceWidth: 500,
      leftSideBearing: 50,
      rightSideBearing: 50,
    },
  };
}

// --- Stroke Primitives for the Core Engine ---

export type StrokePrimitiveType =
  | "vertical"
  | "horizontal"
  | "diagonal"
  | "arc"
  | "curve"
  | "loop";

export interface StrokePrimitive {
  type: StrokePrimitiveType;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  controlPoints: Array<{ x: number; y: number }>;
  thickness: number;
  angle: number; // degrees
}

export interface DecomposedGlyph {
  unicode: number;
  primitives: StrokePrimitive[];
}

// --- Construction Rule ---

export interface ConstructionRule {
  targetUnicode: number;
  targetChar: string;
  description: string;
  /** Source unicodes this rule needs to exist */
  requiredSources: number[];
  /** Priority (lower = try first) */
  priority: number;
  /** Build function is external; this just describes the rule */
  ruleId: string;
}

// ============================================================
// DualGlyph System — Skeleton + Width Profile + Closed Contours
// ============================================================

// --- Geometry Primitives ---

/** Simple 2-D point (font-unit space). */
export interface Point {
  x: number;
  y: number;
}

/** Axis-aligned bounding box (font-unit space). */
export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

// --- Skeleton Representation ---

/** A single sample along a glyph skeleton with width envelope. */
export interface SkeletonPoint {
  x: number;
  y: number;
  /** Half-width of the stroke at this sample (font units). */
  width: number;
  /** Direction of the skeleton tangent at this point (radians). */
  tangentAngle: number;
  /** Original pen pressure (0–1), if captured. */
  pressure?: number;
}

/** Semantic role a skeleton path plays within a glyph. */
export type SkeletonPathRole =
  | "stem"
  | "bar"
  | "bowl"
  | "arch"
  | "diagonal"
  | "tail"
  | "dot";

/** An ordered polyline running along the medial axis of one stroke. */
export interface SkeletonPath {
  id: string;
  points: SkeletonPoint[];
  /** Optional semantic tag describing the structural role of this path. */
  role?: SkeletonPathRole;
  /** True when this skeleton path forms a closed loop (e.g. O, Q, 0, o). */
  closed?: boolean;
}

// --- DualGlyph ---

/** How the glyph was originally acquired. */
export type DualGlyphSource = "mouse" | "logo-image" | "generated";

/**
 * Unified glyph representation that pairs a medial-axis skeleton
 * (with per-sample width) and closed outlines derived from it.
 */
export interface DualGlyph {
  /** The character this glyph represents (e.g. "A"). */
  char: string;
  /** Provenance of the glyph data. */
  source: DualGlyphSource;
  /** Medial-axis skeleton paths that define the stroke structure. */
  skeletons: SkeletonPath[];
  /** Closed outline contours (each contour is a ring of points). */
  contours: Point[][];
  /** Axis-aligned bounding box encompassing all contours. */
  bbox: BBox;
  /** Whether a human has reviewed and approved this glyph. */
  approved: boolean;
}

// ============================================================
// Expanded StyleDNA — unified style model for hand-drawn &
// logo-import pipelines
// ============================================================

/** Terminal (stroke-ending) shape. */
export type StyleTerminalStyle =
  | "flat"
  | "rounded"
  | "chiseled"
  | "flared"
  | "serif";

/** Serif size parameters (only meaningful when terminalStyle is "serif"). */
export interface SerifMetrics {
  /** Serif projection along the baseline (font units). */
  width: number;
  /** Serif thickness perpendicular to baseline (font units). */
  height: number;
}

/** Parameters that quantify hand-drawn / organic irregularity. */
export interface OrganicMetrics {
  /** Maximum random vertical shift of glyph baselines (font units). */
  baselineJitter: number;
  /** Amplitude of random perturbation along stroke paths (0–1). */
  strokeWobble: number;
  /** Fillet radius applied to joins and corners (font units). */
  cornerRadius: number;
}

/** Flags specific to glyphs imported from movie / TV logo artwork. */
export interface LogoFlags {
  /** True when the logo uses only outlines (no filled shapes). */
  isOutlineOnly: boolean;
  /** True when the letterforms contain stencil-style gaps. */
  isStencil: boolean;
  /** Width of stencil bridge gaps (font units, 0 when !isStencil). */
  stencilGapWidth: number;
  /** Letter casing convention detected in the logo. */
  caseMode: "standard" | "unicase" | "allcaps";
}

/**
 * Comprehensive style fingerprint that drives glyph generation,
 * covering both mouse-drawn seed letters and logo image imports.
 */
export interface StyleDNA {
  /** Overall stroke weight at the thickest point (font units). */
  baseWeight: number;
  /** Ratio of thinnest / thickest stroke (0–1; 1 = monoline). */
  contrastRatio: number;
  /** Angle of the thinnest part of the stroke (degrees, 0 = vertical stress). */
  stressAngle: number;
  /** Forward lean of verticals (degrees; positive = right). */
  slantAngle: number;
  /** Width / height of a typical letter (like 'n'). */
  aspectRatio: number;
  /** x-height relative to cap-height (0–1). */
  xHeightRatio: number;
  /** Vertical position of the crossbar relative to x-height (0 = baseline, 1 = x-height). */
  barHeight: number;
  /** Super-ellipse exponent controlling corner shape (2 = circle, ∞ = rectangle). */
  squircleFactor: number;
  /** Shape of stroke endings. */
  terminalStyle: StyleTerminalStyle;
  /** Serif sizing (meaningful only when terminalStyle is "serif"). */
  serifMetrics: SerifMetrics;
  /** Hand-drawn irregularity parameters. */
  organicMetrics: OrganicMetrics;
  /** Flags derived from logo image analysis. */
  logoFlags: LogoFlags;
  /** Normalized 5-sample width taper profile along open strokes [start..end], 1.0 = nominal. */
  widthProfile?: number[];
  /** Coefficient of variation (0–1) of stroke thickness along drawn strokes. */
  widthVariance?: number;
  /** Width / height ratio multiplier specifically for round glyphs (O, C, G, Q, D, o, c, e). */
  roundWidthScale?: number;
  /** Median sidebearing ratio relative to capHeight (e.g. 0.08). */
  sideBearingRatio?: number;
}

// ============================================================
// ComponentBank — harvested primitive vectors from seed letters
// ============================================================

/** A single harvested vector primitive (normalized to font units). */
export interface ComponentPrimitive {
  /** Unique identifier for this primitive. */
  id: string;
  /** Source character this primitive was extracted from. */
  sourceChar: string;
  /** Closed outline of the component (ring of points). */
  contour: Point[];
  /** Skeleton representation of the component. */
  skeleton: SkeletonPath;
  /** Bounding box of the component. */
  bbox: BBox;
}

/**
 * A categorised bank of reusable glyph primitives harvested from
 * the user's seed letters, used to assemble new characters.
 */
export interface ComponentBank {
  /** Vertical strokes (l, I, d-stem, …). */
  stems: ComponentPrimitive[];
  /** Round closed forms (o, d-bowl, p-bowl, …). */
  bowls: ComponentPrimitive[];
  /** Curved connectors (n-arch, h-arch, …). */
  arches: ComponentPrimitive[];
  /** Stroke endings, serifs, and tails. */
  terminals: ComponentPrimitive[];
}
