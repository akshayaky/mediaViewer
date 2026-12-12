import type {
  DualGlyph,
  FontMetricsGlobal,
  GlyphProvenance,
  GlyphRecord,
  HeadingRecommendation,
  LogoEvidenceRecord,
  LogoEvidenceRegion,
  LogoRejectionReason,
  RowTypographyMetrics,
} from "@pfs/schema";

export const LOGO_ENGINE_VERSION = "0.6.0";

export interface LogoEngineOptions {
  /** Maximum allowed decoded pixels (width * height) before rejecting. Default 16_000_000. */
  maxDecodedPixels?: number;
  /** Longest edge for low-res row/component detection. Default 640. */
  detectionMaxEdge?: number;
  /** Minimum acceptance confidence (0..1). Default 0.45. */
  minConfidence?: number;
  /** Output variant: studio preserves fine detail; heading optimizes for 1rem-1.125rem legibility. */
  variant?: "studio" | "heading";
  /** Minimum distinct accepted letters to recommend a companion heading font. Default 4. */
  minCompanionDistinctLetters?: number;
  /** Evaluation only. Include owned foreground masks in local source-region coordinates. */
  includeRegionInk?: boolean;
}

export interface LogoEngineInput {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  titleCandidates: string[];
  locale?: string;
  requestedCharacters?: string | string[];
  svgText?: string;
  targetMetrics?: FontMetricsGlobal;
  options?: LogoEngineOptions;
}

export interface TracedGlyphOutput {
  unicode: number;
  char: string;
  provenance: GlyphProvenance;
  confidence: number;
  sourceRegion: LogoEvidenceRegion;
  glyph: GlyphRecord;
  dualGlyph: DualGlyph | null;
  evidenceCount: number;
  silhouetteIoU?: number;
  stemWidthUnits?: number;
  horizStrokeUnits?: number;
  slantDeg?: number;
  slantQuality?: number;
  hasSerif?: boolean;
  terminalStyle?: "flat" | "rounded" | "flared" | "serif";
  serifWidthUnits?: number;
  serifHeightUnits?: number;
  barHeightNorm?: number;
  unslantedWidthUnits?: number;
}

import type { CompletedAlphabetResult } from "./completion.js";

export interface LogoGradient {
  direction: "horizontal" | "vertical";
  stops: string[];
}

export interface LogoEngineOutput {
  engineVersion: string;
  acceptedGlyphs: TracedGlyphOutput[];
  sourceRegions: LogoEvidenceRegion[];
  regionInk?: Record<string, Uint8Array>;
  estimatedMetrics: FontMetricsGlobal;
  rowMetrics: RowTypographyMetrics[];
  provenanceByChar: Record<string, GlyphProvenance>;
  headingRecommendation: HeadingRecommendation;
  rejectionReasons: LogoRejectionReason[];
  logoEvidence: LogoEvidenceRecord;
  maskStrategy: string;
  titleUsed: string;
  /** Dominant foreground color of accepted logo letters as CSS hex (e.g. "#f5c518") */
  logoColor?: string;
  /** Ordered palette of letter/word colors when different letters have different colors */
  logoColors?: string[];
  letterColors?: Record<string, string>;
  /** How multi-color logos distribute colors across letters/words */
  logoColorMode?: "uniform" | "per-word" | "per-letter" | "gradient";
  /** Detected linear color gradient across logo letters */
  logoGradient?: LogoGradient;
  /** Detected casing style of the original logo */
  logoCaseStyle?: "uppercase" | "lowercase" | "mixed";
  completion?: CompletedAlphabetResult;
}

export interface DownsampledImage {
  width: number;
  height: number;
  scaleX: number; // sourceWidth / width
  scaleY: number; // sourceHeight / height
  rgba: Uint8ClampedArray;
}

export type MaskStrategyId =
  | "alpha"
  | "alpha_core"
  | "lum_dark_on_light"
  | "lum_light_on_dark"
  | "achromatic_light"
  | "color_foreground"
  | "color_cluster_0"
  | "color_cluster_1"
  | "color_cluster_2"
  | "color_cluster_3"
  | "color_cluster_4";

export interface MaskCandidate {
  strategy: MaskStrategyId;
  centroids?: number[][];
  backgroundCluster?: number;
  luminanceThreshold?: number;
  vividHue?: { targetHue: number; maxDist: number; minChroma: number };
  width: number;
  height: number;
  /** Binary foreground mask (0 or 1) */
  mask: Uint8Array;
  /** Continuous coverage field in [0, 1] for subpixel marching squares */
  coverage: Float32Array;
  /** 1-based connected component label map on detection grid */
  labelMap?: Int32Array;
  score: number;
  components: RawComponent[];
}

export interface RawComponent {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pixelCount: number;
  /** Component label in the labelMap (1-based) */
  labelId: number;
  /** Estimated median stroke width in detection-image pixels */
  strokeWidthPx: number;
  /** Touches outer frame border */
  touchesBorder: boolean;
}
