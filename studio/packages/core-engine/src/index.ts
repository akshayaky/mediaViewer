// ============================================================
// @pfs/core-engine — Public API
// ============================================================

export {
  extractStyleDNA,
  extractDualStyleDNA,
  estimateSeedVerticalMetrics,
  computeContoursBBox,
} from "./style-dna.js";
export {
  decomposeGlyph,
  decomposeDualGlyph,
  buildComponentBank,
} from "./decomposer.js";
export {
  CONSTRUCTION_RULES,
  CATEGORY_UNICODES,
  GLYPH_BLUEPRINTS,
  getRulesForChar,
  getGlyphBlueprint,
  type ReconstructionCategory,
  type BlueprintAnchor,
  type BlueprintPrimitive,
  type GlyphBlueprint,
  type VerticalZone,
} from "./rules.js";
export {
  constructGlyph,
  constructDualGlyph,
  computeWidthAtAngle,
  skeletonsToContoursAndBBox,
} from "./constructor.js";
export {
  generateMissingGlyphs,
  selectBestCandidate,
  applyStyleDNAToGlyph,
  generateDualAlphabet,
  type ReconstructionResult,
} from "./generator.js";
export {
  generateGlyphVariants,
  buildLigatureFromGlyphs,
  generateStructuralVariants,
  propagateVariantChoice,
  type StructuralVariantId,
  type StructuralVariantOption,
} from "./variants.js";
