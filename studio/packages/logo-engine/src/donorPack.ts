import type {
  ComponentBank,
  FontMetricsGlobal,
  Point,
  StyleDNA,
  VectorContour,
} from "@pfs/schema";
import { applyStyleDNAToGlyph, constructDualGlyph, GLYPH_BLUEPRINTS } from "@pfs/core-engine";

export type DonorFamilyId = "sans" | "serif" | "condensed" | "geometric";

export interface DonorAttribution {
  id: DonorFamilyId;
  name: string;
  license: "SIL Open Font License 1.1";
  copyright: string;
  derivativePrefix: string;
}

export const DONOR_ATTRIBUTIONS: Record<DonorFamilyId, DonorAttribution> = {
  sans: {
    id: "sans",
    name: "Veyview Sans Donor",
    license: "SIL Open Font License 1.1",
    copyright: "Copyright 2026 Veyview / PFS Contributors (SIL OFL 1.1)",
    derivativePrefix: "Veyview Companion",
  },
  serif: {
    id: "serif",
    name: "Veyview Serif Donor",
    license: "SIL Open Font License 1.1",
    copyright: "Copyright 2026 Veyview / PFS Contributors (SIL OFL 1.1)",
    derivativePrefix: "Veyview Companion",
  },
  condensed: {
    id: "condensed",
    name: "Veyview Condensed Donor",
    license: "SIL Open Font License 1.1",
    copyright: "Copyright 2026 Veyview / PFS Contributors (SIL OFL 1.1)",
    derivativePrefix: "Veyview Companion",
  },
  geometric: {
    id: "geometric",
    name: "Veyview Geometric Donor",
    license: "SIL Open Font License 1.1",
    copyright: "Copyright 2026 Veyview / PFS Contributors (SIL OFL 1.1)",
    derivativePrefix: "Veyview Companion",
  },
};

export interface DonorStyleParams {
  widthScale: number;
  stemWidth: number;
  contrast: number;
  serifSize: number;
  roundness: number;
  terminalStyle: StyleDNA["terminalStyle"];
  squircleFactor: number;
}

export const DONOR_PROFILES: Record<DonorFamilyId, DonorStyleParams> = {
  sans: {
    widthScale: 0.96,
    stemWidth: 92,
    contrast: 0.88,
    serifSize: 0,
    roundness: 0.35,
    terminalStyle: "flat",
    squircleFactor: 2.8,
  },
  serif: {
    widthScale: 1.0,
    stemWidth: 96,
    contrast: 0.52,
    serifSize: 48,
    roundness: 0.45,
    terminalStyle: "serif",
    squircleFactor: 2.3,
  },
  condensed: {
    widthScale: 0.72,
    stemWidth: 88,
    contrast: 0.85,
    serifSize: 0,
    roundness: 0.2,
    terminalStyle: "chiseled",
    squircleFactor: 3.4,
  },
  geometric: {
    widthScale: 1.04,
    stemWidth: 90,
    contrast: 0.96,
    serifSize: 0,
    roundness: 0.85,
    terminalStyle: "rounded",
    squircleFactor: 2.0,
  },
};

const EMPTY_BANK: ComponentBank = {
  stems: [],
  bowls: [],
  arches: [],
  terminals: [],
};

function pointsToContour(id: string, ring: readonly Point[]): VectorContour {
  return {
    id,
    closed: true,
    commands: [
      { type: "M", values: [Math.round(ring[0].x), Math.round(ring[0].y)] },
      ...ring.slice(1).map((p) => ({
        type: "L" as const,
        values: [Math.round(p.x), Math.round(p.y)],
      })),
      { type: "Z", values: [] },
    ],
  };
}

export interface ObservedDonorTraits {
  contrastRatio?: number;
  stressAngle?: number;
  hasSerif?: boolean;
  terminalStyle?: StyleDNA["terminalStyle"];
  serifWidth?: number;
  serifHeight?: number;
  squircleFactor?: number;
  barHeight?: number;
  roundWidthScale?: number;
  sideBearing?: number;
  isOutlineOnly?: boolean;
  isStencil?: boolean;
  stencilGapWidth?: number;
  bank?: ComponentBank;
}

/**
 * Generate a clean, valid open-font donor glyph for any supported Latin character,
 * digit, or section-heading punctuation mark using full structural blueprints
 * parameterized by the donor's StyleDNA and fitted to observed logo proportions.
 */
export function buildDonorGlyphContours(
  ch: string,
  donorId: DonorFamilyId,
  metrics: FontMetricsGlobal,
  fitWidthScale: number = 1.0,
  fitWeightScale: number = 1.0,
  slantDeg: number = 0,
  observed?: ObservedDonorTraits,
): { contours: VectorContour[]; advanceWidth: number } {
  const p = DONOR_PROFILES[donorId];
  const wScale = p.widthScale * Math.max(0.55, Math.min(1.6, fitWidthScale));
  if (ch === " ") {
    return { contours: [], advanceWidth: Math.round(260 * wScale) };
  }

  const blueprintChar = GLYPH_BLUEPRINTS[ch]
    ? ch
    : GLYPH_BLUEPRINTS[ch.toUpperCase()]
      ? ch.toUpperCase()
      : null;

  if (!blueprintChar) {
    return { contours: [], advanceWidth: Math.round(400 * wScale) };
  }

  const baseWeight = Math.max(
    14,
    Math.min(metrics.capHeight * 0.42, Math.round(p.stemWidth * fitWeightScale)),
  );
  const xHeightRatio = Math.max(0.45, Math.min(0.88, metrics.xHeight / Math.max(1, metrics.capHeight)));

  const profileContrast = p.contrast < 1 ? 1 / Math.max(0.25, p.contrast) : p.contrast;
  const obsContrast = observed?.contrastRatio
    ? Math.max(0.65, Math.min(4.2, observed.contrastRatio))
    : profileContrast;
  const contrastRatio = observed?.contrastRatio
    ? Math.max(0.65, Math.min(4.2, profileContrast * 0.2 + obsContrast * 0.8))
    : profileContrast;

  const terminalStyle: StyleDNA["terminalStyle"] =
    observed?.terminalStyle ??
    (observed?.hasSerif || p.serifSize > 0 ? "serif" : p.terminalStyle);
  const useSerif = terminalStyle === "serif" || p.serifSize > 0 || Boolean(observed?.hasSerif);
  const serifWidth = useSerif
    ? Math.max(10, Math.round(observed?.serifWidth ?? (p.serifSize > 0 ? p.serifSize : baseWeight * 0.45)))
    : 0;
  const serifHeight = useSerif
    ? Math.max(10, Math.round(observed?.serifHeight ?? (serifWidth > 0 ? Math.max(16, baseWeight * 0.34) : 0)))
    : 0;

  const squircleFactor =
    typeof observed?.squircleFactor === "number"
      ? Math.max(1.5, Math.min(4.5, p.squircleFactor * 0.25 + observed.squircleFactor * 0.75))
      : p.squircleFactor;

  const donorDna: StyleDNA = {
    baseWeight,
    contrastRatio,
    stressAngle: observed?.stressAngle ?? 0,
    slantAngle: Math.max(-22, Math.min(22, slantDeg)),
    aspectRatio: Math.max(0.42, Math.min(1.25, 0.72 * wScale)),
    xHeightRatio,
    barHeight:
      typeof observed?.barHeight === "number"
        ? Math.max(0.28, Math.min(0.72, observed.barHeight))
        : 0.52,
    squircleFactor,
    roundWidthScale:
      typeof observed?.roundWidthScale === "number"
        ? Math.max(0.84, Math.min(1.24, observed.roundWidthScale))
        : undefined,
    terminalStyle: useSerif && terminalStyle !== "serif" && p.serifSize > 0 ? "serif" : terminalStyle,
    serifMetrics: {
      width: serifWidth,
      height: serifHeight,
    },
    organicMetrics: {
      baselineJitter: 0,
      strokeWobble: 0,
      cornerRadius: p.terminalStyle === "rounded" && terminalStyle === "rounded" ? 2.5 : 0,
    },
    logoFlags: {
      isOutlineOnly: Boolean(observed?.isOutlineOnly),
      isStencil: Boolean(observed?.isStencil),
      stencilGapWidth: observed?.stencilGapWidth ?? 0,
      caseMode: "standard",
    },
  };

  const bank = observed?.bank ?? EMPTY_BANK;
  const raw = constructDualGlyph(blueprintChar, donorDna, bank, metrics);
  const styled = applyStyleDNAToGlyph(raw, donorDna);
  const contours = styled.contours
    .filter((ring) => ring.length >= 3)
    .map((ring, idx) => pointsToContour(`d_${donorId}_${ch.codePointAt(0) ?? 0}_${idx}`, ring));

  const sb = observed?.sideBearing ?? Math.round(45 * wScale);
  const glyphW = Math.max(60, Math.round(styled.bbox.width));

  return {
    contours,
    advanceWidth: Math.max(120, glyphW + sb * 2),
  };
}
