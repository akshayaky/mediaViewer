// ============================================================
// @pfs/core-engine — Full Procedural Construction Rules
// ============================================================

import type { ConstructionRule, SkeletonPathRole } from "@pfs/schema";

export type ReconstructionCategory = "upper" | "lower" | "digits" | "punct";

export const CATEGORY_UNICODES: Record<ReconstructionCategory, number[]> = {
  upper: Array.from({ length: 26 }, (_, i) => 0x41 + i),
  lower: Array.from({ length: 26 }, (_, i) => 0x61 + i),
  digits: Array.from({ length: 10 }, (_, i) => 0x30 + i),
  punct: Array.from(".,!?;:-_'\"()[]{}/@#$%&*+=").map((c) => c.codePointAt(0)!),
};

/**
 * Structural construction rules for uppercase, lowercase, numerals, and punctuation.
 * Lower priority number = preferred rule when required source glyphs exist.
 */
export const CONSTRUCTION_RULES: ConstructionRule[] = [
  // === UPPERCASE (A–Z) ===
  { targetUnicode: 0x49, targetChar: "I", description: "I from vertical stem of H/E/L/T", requiredSources: [0x48, 0x45, 0x4c, 0x54], priority: 1, ruleId: "I_from_stem" },
  { targetUnicode: 0x4c, targetChar: "L", description: "L from vertical stem (I/E/H) + bottom horizontal bar", requiredSources: [0x45, 0x49, 0x48], priority: 1, ruleId: "L_from_E_or_I" },
  { targetUnicode: 0x54, targetChar: "T", description: "T from centered vertical stem + top horizontal bar", requiredSources: [0x49, 0x45, 0x48], priority: 1, ruleId: "T_from_I_top_bar" },
  { targetUnicode: 0x46, targetChar: "F", description: "F from E by dropping bottom horizontal bar", requiredSources: [0x45], priority: 1, ruleId: "F_from_E_drop_bottom_bar" },
  { targetUnicode: 0x46, targetChar: "F", description: "F from vertical stem (L/I/H) + top and middle bars", requiredSources: [0x4c, 0x49, 0x48], priority: 2, ruleId: "F_from_stem_and_bars" },
  { targetUnicode: 0x45, targetChar: "E", description: "E from F + bottom horizontal bar", requiredSources: [0x46], priority: 1, ruleId: "E_from_F_add_bottom_bar" },
  { targetUnicode: 0x45, targetChar: "E", description: "E from L + top and middle horizontal bars", requiredSources: [0x4c, 0x48], priority: 2, ruleId: "E_from_L_or_H" },
  { targetUnicode: 0x48, targetChar: "H", description: "H from two vertical stems + crossbar", requiredSources: [0x49, 0x45, 0x4c], priority: 1, ruleId: "H_from_stems_and_crossbar" },
  { targetUnicode: 0x43, targetChar: "C", description: "C from O by opening right-side arc", requiredSources: [0x4f], priority: 1, ruleId: "C_from_O_open_right" },
  { targetUnicode: 0x47, targetChar: "G", description: "G from C/O + inward horizontal spur", requiredSources: [0x43, 0x4f], priority: 1, ruleId: "G_from_C_add_spur" },
  { targetUnicode: 0x51, targetChar: "Q", description: "Q from O + diagonal tail", requiredSources: [0x4f], priority: 1, ruleId: "Q_from_O_add_tail" },
  { targetUnicode: 0x4f, targetChar: "O", description: "O from C/D/Q closed oval", requiredSources: [0x43, 0x51, 0x44], priority: 1, ruleId: "O_from_C_or_D" },
  { targetUnicode: 0x44, targetChar: "D", description: "D from vertical stem + right bowl from O/B", requiredSources: [0x42, 0x4f, 0x48], priority: 1, ruleId: "D_from_stem_and_bowl" },
  { targetUnicode: 0x50, targetChar: "P", description: "P from R by removing diagonal leg", requiredSources: [0x52], priority: 1, ruleId: "P_from_R_drop_leg" },
  { targetUnicode: 0x50, targetChar: "P", description: "P from B upper bowl + stem", requiredSources: [0x42, 0x44], priority: 2, ruleId: "P_from_B_or_D" },
  { targetUnicode: 0x52, targetChar: "R", description: "R from P + diagonal leg", requiredSources: [0x50], priority: 1, ruleId: "R_from_P_add_leg" },
  { targetUnicode: 0x52, targetChar: "R", description: "R from B upper bowl + diagonal leg", requiredSources: [0x42], priority: 2, ruleId: "R_from_B" },
  { targetUnicode: 0x42, targetChar: "B", description: "B from P + lower bowl", requiredSources: [0x50, 0x52, 0x44], priority: 1, ruleId: "B_from_P_or_R" },
  { targetUnicode: 0x55, targetChar: "U", description: "U from two vertical stems + bottom arc from O/J", requiredSources: [0x4f, 0x4a, 0x48], priority: 1, ruleId: "U_from_stems_and_arc" },
  { targetUnicode: 0x4a, targetChar: "J", description: "J from vertical stem + bottom hook", requiredSources: [0x55, 0x49, 0x4f], priority: 1, ruleId: "J_from_U_or_I" },
  { targetUnicode: 0x53, targetChar: "S", description: "S from dual counter-curves scaled by Style DNA", requiredSources: [0x43, 0x4f, 0x42], priority: 1, ruleId: "S_from_dual_curves" },
  { targetUnicode: 0x56, targetChar: "V", description: "V from A diagonals inverted", requiredSources: [0x41, 0x57], priority: 1, ruleId: "V_from_A_or_W" },
  { targetUnicode: 0x41, targetChar: "A", description: "A from inverted V + crossbar", requiredSources: [0x56, 0x48], priority: 1, ruleId: "A_from_V_and_crossbar" },
  { targetUnicode: 0x57, targetChar: "W", description: "W from doubled V diagonals", requiredSources: [0x56, 0x4d], priority: 1, ruleId: "W_from_double_V" },
  { targetUnicode: 0x4d, targetChar: "M", description: "M from vertical stems (H/N) + inner V", requiredSources: [0x4e, 0x57, 0x48], priority: 1, ruleId: "M_from_N_or_W" },
  { targetUnicode: 0x4e, targetChar: "N", description: "N from two vertical stems + diagonal connector", requiredSources: [0x4d, 0x48, 0x5a], priority: 1, ruleId: "N_from_stems_and_diagonal" },
  { targetUnicode: 0x5a, targetChar: "Z", description: "Z from top/bottom bars + diagonal from N", requiredSources: [0x4e, 0x45, 0x4c], priority: 1, ruleId: "Z_from_N_or_bars" },
  { targetUnicode: 0x58, targetChar: "X", description: "X from crossed diagonals (V/A/N)", requiredSources: [0x56, 0x41, 0x4e], priority: 1, ruleId: "X_from_crossed_diagonals" },
  { targetUnicode: 0x59, targetChar: "Y", description: "Y from upper V + lower vertical stem", requiredSources: [0x56, 0x58, 0x49], priority: 1, ruleId: "Y_from_V_and_stem" },
  { targetUnicode: 0x4b, targetChar: "K", description: "K from vertical stem + angled arm and leg", requiredSources: [0x48, 0x52, 0x56], priority: 1, ruleId: "K_from_stem_and_diagonals" },

  // === LOWERCASE (a–z) ===
  { targetUnicode: 0x6f, targetChar: "o", description: "o from O scaled to xHeight", requiredSources: [0x4f, 0x63, 0x61], priority: 1, ruleId: "lower_o_from_O" },
  { targetUnicode: 0x63, targetChar: "c", description: "c from C/o open xHeight arc", requiredSources: [0x43, 0x6f, 0x4f], priority: 1, ruleId: "lower_c_from_C_or_o" },
  { targetUnicode: 0x65, targetChar: "e", description: "e from c + horizontal eye bar", requiredSources: [0x63, 0x6f, 0x4f], priority: 1, ruleId: "lower_e_from_c" },
  { targetUnicode: 0x61, targetChar: "a", description: "a from xHeight bowl + right stem", requiredSources: [0x6f, 0x64, 0x41], priority: 1, ruleId: "lower_a_from_bowl" },
  { targetUnicode: 0x62, targetChar: "b", description: "b from ascender stem + right xHeight bowl", requiredSources: [0x64, 0x70, 0x68, 0x42], priority: 1, ruleId: "lower_b_from_stem_bowl" },
  { targetUnicode: 0x64, targetChar: "d", description: "d from mirrored b (left bowl + ascender stem)", requiredSources: [0x62, 0x71, 0x61, 0x44], priority: 1, ruleId: "lower_d_from_b_mirror" },
  { targetUnicode: 0x70, targetChar: "p", description: "p from descender stem + right xHeight bowl", requiredSources: [0x62, 0x71, 0x50], priority: 1, ruleId: "lower_p_from_b_shift" },
  { targetUnicode: 0x71, targetChar: "q", description: "q from mirrored p (left bowl + descender stem)", requiredSources: [0x70, 0x64, 0x67], priority: 1, ruleId: "lower_q_from_p_mirror" },
  { targetUnicode: 0x67, targetChar: "g", description: "g from q/o bowl + descender hook", requiredSources: [0x71, 0x6f, 0x61], priority: 1, ruleId: "lower_g_from_bowl_descender" },
  { targetUnicode: 0x6e, targetChar: "n", description: "n from xHeight stem + arch shoulder", requiredSources: [0x68, 0x6d, 0x75, 0x4e], priority: 1, ruleId: "lower_n_from_arch" },
  { targetUnicode: 0x68, targetChar: "h", description: "h from ascender stem + n arch", requiredSources: [0x6e, 0x6c, 0x48], priority: 1, ruleId: "lower_h_from_n_ascender" },
  { targetUnicode: 0x6d, targetChar: "m", description: "m from doubled n arches", requiredSources: [0x6e, 0x68, 0x4d], priority: 1, ruleId: "lower_m_from_double_n" },
  { targetUnicode: 0x75, targetChar: "u", description: "u from inverted n arch", requiredSources: [0x6e, 0x55], priority: 1, ruleId: "lower_u_from_n_invert" },
  { targetUnicode: 0x72, targetChar: "r", description: "r from n stem + partial shoulder", requiredSources: [0x6e, 0x69, 0x52], priority: 1, ruleId: "lower_r_from_n" },
  { targetUnicode: 0x69, targetChar: "i", description: "i from xHeight stem + tittle dot", requiredSources: [0x6c, 0x6a, 0x49], priority: 1, ruleId: "lower_i_from_stem_dot" },
  { targetUnicode: 0x6a, targetChar: "j", description: "j from i + descender hook", requiredSources: [0x69, 0x4a], priority: 1, ruleId: "lower_j_from_i_hook" },
  { targetUnicode: 0x6c, targetChar: "l", description: "l from ascender vertical stem", requiredSources: [0x69, 0x68, 0x49], priority: 1, ruleId: "lower_l_from_stem" },
  { targetUnicode: 0x74, targetChar: "t", description: "t from ascender stem + xHeight crossbar", requiredSources: [0x6c, 0x66, 0x54], priority: 1, ruleId: "lower_t_from_l_cross" },
  { targetUnicode: 0x66, targetChar: "f", description: "f from t + top hook", requiredSources: [0x74, 0x6c, 0x46], priority: 1, ruleId: "lower_f_from_t_hook" },
  { targetUnicode: 0x6b, targetChar: "k", description: "k from ascender stem + xHeight diagonals", requiredSources: [0x68, 0x6c, 0x4b], priority: 1, ruleId: "lower_k_from_stem_diags" },
  { targetUnicode: 0x73, targetChar: "s", description: "s from S scaled to xHeight", requiredSources: [0x53, 0x63], priority: 1, ruleId: "lower_s_from_S" },
  { targetUnicode: 0x76, targetChar: "v", description: "v from V scaled to xHeight", requiredSources: [0x56, 0x77], priority: 1, ruleId: "lower_v_from_V" },
  { targetUnicode: 0x77, targetChar: "w", description: "w from W / doubled v", requiredSources: [0x57, 0x76], priority: 1, ruleId: "lower_w_from_W_or_v" },
  { targetUnicode: 0x78, targetChar: "x", description: "x from X scaled to xHeight", requiredSources: [0x58, 0x76], priority: 1, ruleId: "lower_x_from_X" },
  { targetUnicode: 0x79, targetChar: "y", description: "y from v + descender tail", requiredSources: [0x76, 0x59], priority: 1, ruleId: "lower_y_from_v_descender" },
  { targetUnicode: 0x7a, targetChar: "z", description: "z from Z scaled to xHeight", requiredSources: [0x5a], priority: 1, ruleId: "lower_z_from_Z" },

  // === NUMERALS (0–9) ===
  { targetUnicode: 0x30, targetChar: "0", description: "0 from narrow O oval", requiredSources: [0x4f, 0x6f], priority: 1, ruleId: "digit_0_from_O" },
  { targetUnicode: 0x31, targetChar: "1", description: "1 from vertical stem + flag", requiredSources: [0x49, 0x6c], priority: 1, ruleId: "digit_1_from_stem" },
  { targetUnicode: 0x32, targetChar: "2", description: "2 from top arch + diagonal + base bar", requiredSources: [0x5a, 0x53], priority: 1, ruleId: "digit_2_from_arch_base" },
  { targetUnicode: 0x33, targetChar: "3", description: "3 from B right bowls", requiredSources: [0x42, 0x38], priority: 1, ruleId: "digit_3_from_B_bowls" },
  { targetUnicode: 0x34, targetChar: "4", description: "4 from vertical stem + diagonal + crossbar", requiredSources: [0x48, 0x41], priority: 1, ruleId: "digit_4_from_stems" },
  { targetUnicode: 0x35, targetChar: "5", description: "5 from top bar + stem + lower bowl", requiredSources: [0x53, 0x33], priority: 1, ruleId: "digit_5_from_bar_bowl" },
  { targetUnicode: 0x36, targetChar: "6", description: "6 from C curve + lower loop", requiredSources: [0x43, 0x39, 0x4f], priority: 1, ruleId: "digit_6_from_loop" },
  { targetUnicode: 0x37, targetChar: "7", description: "7 from top bar + diagonal stem", requiredSources: [0x5a, 0x54], priority: 1, ruleId: "digit_7_from_bar_diag" },
  { targetUnicode: 0x38, targetChar: "8", description: "8 from stacked upper and lower loops", requiredSources: [0x4f, 0x42, 0x33], priority: 1, ruleId: "digit_8_from_loops" },
  { targetUnicode: 0x39, targetChar: "9", description: "9 from inverted 6", requiredSources: [0x36, 0x4f], priority: 1, ruleId: "digit_9_from_6_invert" },
];

/**
 * Return applicable construction rules for `unicode` given the set of
 * currently available glyph unicodes, sorted by priority (ascending).
 */
export function getRulesForChar(
  unicode: number,
  availableGlyphs: Set<number>,
): ConstructionRule[] {
  const matching = CONSTRUCTION_RULES.filter(
    (r) =>
      r.targetUnicode === unicode &&
      r.requiredSources.some((src) => availableGlyphs.has(src)),
  ).sort((a, b) => a.priority - b.priority);

  if (matching.length > 0) {
    return matching;
  }

  const ch = String.fromCodePoint(unicode);
  return [
    {
      targetUnicode: unicode,
      targetChar: ch,
      description: `${ch} from parameterized Style DNA skeleton`,
      requiredSources: [],
      priority: 99,
      ruleId: `dna_skeleton_${unicode}`,
    },
  ];
}


// ============================================================
// Topological Skeleton Blueprints (Normalized [0..1] Space)
// ============================================================

export interface BlueprintAnchor {
  /** Normalized X coordinate in [0..1]. */
  x: number;
  /** Normalized Y coordinate in [0..1], or "barHeight" to track StyleDNA.barHeight. */
  y: number | "barHeight";
}

export interface BlueprintPrimitive {
  role: SkeletonPathRole;
  start: BlueprintAnchor;
  end: BlueprintAnchor;
  /** Optional cubic/quadratic control anchors for curved primitives. */
  controls?: BlueprintAnchor[];
  /** Optional multi-segment cubic spline (all anchors in [0..1] space). */
  segments?: Array<{ c1: BlueprintAnchor; c2: BlueprintAnchor; end: BlueprintAnchor }>;
  /** Optional elliptical arc specification in [0..1] space. */
  arc?: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    startRad: number;
    endRad: number;
  };
  /** True if this primitive meets a stem/frame at a junction suitable for stencil breaks. */
  stencilBreak?: boolean;
}

export type VerticalZone =
  | "cap"
  | "xHeight"
  | "ascender"
  | "descender"
  | "full"
  | "punct_low"
  | "punct_mid";

export interface GlyphBlueprint {
  char: string;
  verticalZone: VerticalZone;
  /** Optical width multiplier relative to StyleDNA.aspectRatio. */
  widthMultiplier: number;
  primitives: BlueprintPrimitive[];
}

const pt = (x: number, y: number | "barHeight"): BlueprintAnchor => ({ x, y });

const stem = (x1: number, y1: number | "barHeight", x2: number, y2: number | "barHeight"): BlueprintPrimitive => ({
  role: "stem",
  start: pt(x1, y1),
  end: pt(x2, y2),
});

const bar = (x1: number, y1: number | "barHeight", x2: number, y2: number | "barHeight", stencilBreak = true): BlueprintPrimitive => ({
  role: "bar",
  start: pt(x1, y1),
  end: pt(x2, y2),
  stencilBreak,
});

const diag = (x1: number, y1: number | "barHeight", x2: number, y2: number | "barHeight"): BlueprintPrimitive => ({
  role: "diagonal",
  start: pt(x1, y1),
  end: pt(x2, y2),
});

const bowl = (
  x1: number, y1: number, x2: number, y2: number,
  cx: number, cy: number, rx: number, ry: number,
  startRad: number, endRad: number,
  stencilBreak = false,
): BlueprintPrimitive => ({
  role: "bowl",
  start: pt(x1, y1),
  end: pt(x2, y2),
  arc: { cx, cy, rx, ry, startRad, endRad },
  stencilBreak,
});

const arch = (
  x1: number, y1: number | "barHeight", x2: number, y2: number | "barHeight",
  c1x: number, c1y: number, c2x: number, c2y: number,
  stencilBreak = false,
): BlueprintPrimitive => ({
  role: "arch",
  start: pt(x1, y1),
  end: pt(x2, y2),
  controls: [pt(c1x, c1y), pt(c2x, c2y)],
  stencilBreak,
});

const tail = (
  x1: number, y1: number, x2: number, y2: number,
  c1x?: number, c1y?: number,
): BlueprintPrimitive => ({
  role: "tail",
  start: pt(x1, y1),
  end: pt(x2, y2),
  ...(c1x !== undefined && c1y !== undefined ? { controls: [pt(c1x, c1y)] } : {}),
});

const dot = (x: number, y: number): BlueprintPrimitive => ({
  role: "dot",
  start: pt(x, y),
  end: pt(x, y),
});

const spline = (
  x0: number,
  y0: number | "barHeight",
  segments: Array<[number, number | "barHeight", number, number | "barHeight", number, number | "barHeight"]>,
  stencilBreak = false,
): BlueprintPrimitive => {
  const last = segments[segments.length - 1];
  return {
    role: "arch",
    start: pt(x0, y0),
    end: pt(last[4], last[5]),
    segments: segments.map(([c1x, c1y, c2x, c2y, ex, ey]) => ({
      c1: pt(c1x, c1y),
      c2: pt(c2x, c2y),
      end: pt(ex, ey),
    })),
    stencilBreak,
  };
};

/**
 * Topological skeleton blueprints for A–Z, a–z, 0–9, and basic punctuation
 * in normalized [0..1] space.
 */
export const GLYPH_BLUEPRINTS: Record<string, GlyphBlueprint> = {
  // === UPPERCASE (A–Z) ===
  A: {
    char: "A", verticalZone: "cap", widthMultiplier: 1.05,
    primitives: [diag(0, 0, 0.5, 1), diag(0.5, 1, 1, 0), bar(0.18, "barHeight", 0.82, "barHeight")],
  },
  B: {
    char: "B", verticalZone: "cap", widthMultiplier: 0.94,
    primitives: [
      stem(0, 0, 0, 1),
      spline(0, 1, [
        [0.58, 1, 0.94, 0.92, 0.94, 0.76],
        [0.94, 0.60, 0.58, "barHeight", 0, "barHeight"],
      ], true),
      spline(0, "barHeight", [
        [0.64, "barHeight", 1.0, 0.44, 1.0, 0.25],
        [1.0, 0.06, 0.64, 0, 0, 0],
      ], true),
    ],
  },
  C: {
    char: "C", verticalZone: "cap", widthMultiplier: 0.98,
    primitives: [bowl(0.95, 0.8, 0.95, 0.2, 0.52, 0.5, 0.5, 0.5, Math.PI * 0.2, Math.PI * 1.8)],
  },
  D: {
    char: "D", verticalZone: "cap", widthMultiplier: 1.0,
    primitives: [
      stem(0, 0, 0, 1),
      spline(0, 1, [
        [0.60, 1, 1.0, 0.85, 1.0, 0.5],
        [1.0, 0.15, 0.60, 0, 0, 0],
      ], true),
    ],
  },
  E: {
    char: "E", verticalZone: "cap", widthMultiplier: 0.88,
    primitives: [stem(0, 0, 0, 1), bar(0, 1, 0.92, 1), bar(0, "barHeight", 0.78, "barHeight"), bar(0, 0, 0.95, 0)],
  },
  F: {
    char: "F", verticalZone: "cap", widthMultiplier: 0.84,
    primitives: [stem(0, 0, 0, 1), bar(0, 1, 0.92, 1), bar(0, "barHeight", 0.76, "barHeight")],
  },
  G: {
    char: "G", verticalZone: "cap", widthMultiplier: 1.0,
    primitives: [
      bowl(0.95, 0.8, 0.98, 0.15, 0.52, 0.5, 0.5, 0.5, Math.PI * 0.2, Math.PI * 1.88),
      bar(0.55, "barHeight", 1, "barHeight"),
      stem(1, 0, 1, "barHeight"),
    ],
  },
  H: {
    char: "H", verticalZone: "cap", widthMultiplier: 1.0,
    primitives: [stem(0, 0, 0, 1), stem(1, 0, 1, 1), bar(0, "barHeight", 1, "barHeight")],
  },
  I: {
    char: "I", verticalZone: "cap", widthMultiplier: 0.38,
    primitives: [stem(0.5, 0, 0.5, 1)],
  },
  J: {
    char: "J", verticalZone: "cap", widthMultiplier: 0.74,
    primitives: [stem(0.85, 0.3, 0.85, 1), arch(0.85, 0.3, 0.08, 0.18, 0.85, 0, 0.15, 0)],
  },
  K: {
    char: "K", verticalZone: "cap", widthMultiplier: 0.95,
    primitives: [stem(0, 0, 0, 1), diag(0.95, 1, 0, 0.45), diag(0.18, 0.54, 1, 0)],
  },
  L: {
    char: "L", verticalZone: "cap", widthMultiplier: 0.82,
    primitives: [stem(0, 0, 0, 1), bar(0, 0, 0.95, 0)],
  },
  M: {
    char: "M", verticalZone: "cap", widthMultiplier: 1.25,
    primitives: [stem(0, 0, 0, 1), diag(0, 1, 0.5, 0.25), diag(0.5, 0.25, 1, 1), stem(1, 1, 1, 0)],
  },
  N: {
    char: "N", verticalZone: "cap", widthMultiplier: 1.02,
    primitives: [stem(0, 0, 0, 1), diag(0, 1, 1, 0), stem(1, 0, 1, 1)],
  },
  O: {
    char: "O", verticalZone: "cap", widthMultiplier: 1.05,
    primitives: [bowl(1, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0, Math.PI * 2, true)],
  },
  P: {
    char: "P", verticalZone: "cap", widthMultiplier: 0.9,
    primitives: [
      stem(0, 0, 0, 1),
      spline(0, 1, [
        [0.62, 1, 1.0, 0.90, 1.0, 0.72],
        [1.0, 0.54, 0.62, "barHeight", 0, "barHeight"],
      ], true),
    ],
  },
  Q: {
    char: "Q", verticalZone: "cap", widthMultiplier: 1.05,
    primitives: [bowl(1, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0, Math.PI * 2, true), tail(0.62, 0.22, 1.02, -0.08)],
  },
  R: {
    char: "R", verticalZone: "cap", widthMultiplier: 0.95,
    primitives: [
      stem(0, 0, 0, 1),
      spline(0, 1, [
        [0.62, 1, 1.0, 0.90, 1.0, 0.72],
        [1.0, 0.54, 0.62, "barHeight", 0, "barHeight"],
      ], true),
      diag(0.45, "barHeight", 1, 0),
    ],
  },
  S: {
    char: "S", verticalZone: "cap", widthMultiplier: 0.88,
    primitives: [
      spline(0.88, 0.85, [
        [0.74, 1.02, 0.12, 1.02, 0.12, 0.76],
        [0.12, 0.57, 0.28, 0.54, 0.50, 0.50],
        [0.72, 0.46, 0.90, 0.43, 0.90, 0.24],
        [0.90, -0.02, 0.22, -0.02, 0.08, 0.15],
      ]),
    ],
  },
  T: {
    char: "T", verticalZone: "cap", widthMultiplier: 0.95,
    primitives: [stem(0.5, 0, 0.5, 1), bar(0, 1, 1, 1)],
  },
  U: {
    char: "U", verticalZone: "cap", widthMultiplier: 1.0,
    primitives: [stem(0, 0.35, 0, 1), arch(0, 0.35, 1, 0.35, 0, 0, 1, 0), stem(1, 0.35, 1, 1)],
  },
  V: {
    char: "V", verticalZone: "cap", widthMultiplier: 1.02,
    primitives: [diag(0, 1, 0.5, 0), diag(0.5, 0, 1, 1)],
  },
  W: {
    char: "W", verticalZone: "cap", widthMultiplier: 1.32,
    primitives: [diag(0, 1, 0.25, 0), diag(0.25, 0, 0.5, 0.75), diag(0.5, 0.75, 0.75, 0), diag(0.75, 0, 1, 1)],
  },
  X: {
    char: "X", verticalZone: "cap", widthMultiplier: 0.98,
    primitives: [diag(0, 1, 1, 0), diag(0, 0, 1, 1)],
  },
  Y: {
    char: "Y", verticalZone: "cap", widthMultiplier: 0.96,
    primitives: [diag(0, 1, 0.5, 0.48), diag(1, 1, 0.5, 0.48), stem(0.5, 0.48, 0.5, 0)],
  },
  Z: {
    char: "Z", verticalZone: "cap", widthMultiplier: 0.94,
    primitives: [bar(0, 1, 1, 1), diag(1, 1, 0, 0), bar(0, 0, 1, 0)],
  },

  // === LOWERCASE (a–z) ===
  a: {
    char: "a", verticalZone: "xHeight", widthMultiplier: 0.86,
    primitives: [
      arch(0.12, 0.85, 0.92, 0.65, 0.45, 1.05, 0.92, 0.95),
      stem(0.92, 0, 0.92, 0.65),
      bowl(0.92, 0.3, 0.92, 0.3, 0.48, 0.3, 0.46, 0.3, 0, Math.PI * 2),
    ],
  },
  b: {
    char: "b", verticalZone: "ascender", widthMultiplier: 0.88,
    primitives: [stem(0, 0, 0, 1), bowl(0, 0.35, 0, 0.35, 0.5, 0.35, 0.5, 0.35, Math.PI, Math.PI * 3, true)],
  },
  c: {
    char: "c", verticalZone: "xHeight", widthMultiplier: 0.82,
    primitives: [bowl(0.95, 0.78, 0.95, 0.22, 0.52, 0.5, 0.5, 0.5, Math.PI * 0.2, Math.PI * 1.8)],
  },
  d: {
    char: "d", verticalZone: "ascender", widthMultiplier: 0.88,
    primitives: [stem(1, 0, 1, 1), bowl(1, 0.35, 1, 0.35, 0.5, 0.35, 0.5, 0.35, 0, Math.PI * 2, true)],
  },
  e: {
    char: "e", verticalZone: "xHeight", widthMultiplier: 0.85,
    primitives: [
      bowl(0.95, 0.55, 0.9, 0.16, 0.5, 0.5, 0.5, 0.5, 0.05, Math.PI * 1.82),
      bar(0.05, "barHeight", 0.95, "barHeight"),
    ],
  },
  f: {
    char: "f", verticalZone: "ascender", widthMultiplier: 0.55,
    primitives: [
      stem(0.42, 0, 0.42, 0.78),
      arch(0.42, 0.78, 0.98, 0.94, 0.42, 1.0, 0.75, 1.0),
      bar(0.05, "barHeight", 0.85, "barHeight"),
    ],
  },
  g: {
    char: "g", verticalZone: "descender", widthMultiplier: 0.88,
    primitives: [
      bowl(0.95, 0.65, 0.95, 0.65, 0.48, 0.65, 0.48, 0.35, 0, Math.PI * 2),
      stem(0.95, 0.25, 0.95, 0.98),
      tail(0.95, 0.25, 0.1, 0.06, 0.85, 0),
    ],
  },
  h: {
    char: "h", verticalZone: "ascender", widthMultiplier: 0.88,
    primitives: [stem(0, 0, 0, 1), arch(0, 0.52, 0.95, 0.52, 0.18, 0.76, 0.95, 0.74, true), stem(0.95, 0, 0.95, 0.52)],
  },
  i: {
    char: "i", verticalZone: "ascender", widthMultiplier: 0.36,
    primitives: [stem(0.5, 0, 0.5, 0.68), dot(0.5, 0.92)],
  },
  j: {
    char: "j", verticalZone: "full", widthMultiplier: 0.45,
    primitives: [stem(0.75, 0.2, 0.75, 0.7), tail(0.75, 0.2, 0.1, 0.04, 0.7, 0), dot(0.75, 0.92)],
  },
  k: {
    char: "k", verticalZone: "ascender", widthMultiplier: 0.84,
    primitives: [stem(0, 0, 0, 1), diag(0.9, 0.68, 0, 0.3), diag(0.18, 0.38, 0.96, 0)],
  },
  l: {
    char: "l", verticalZone: "ascender", widthMultiplier: 0.36,
    primitives: [stem(0.5, 0, 0.5, 1)],
  },
  m: {
    char: "m", verticalZone: "xHeight", widthMultiplier: 1.28,
    primitives: [
      stem(0, 0, 0, 1),
      arch(0, 0.7, 0.5, 0.7, 0.1, 1.02, 0.5, 1.02),
      stem(0.5, 0, 0.5, 0.7),
      arch(0.5, 0.7, 1, 0.7, 0.6, 1.02, 1, 1.02),
      stem(1, 0, 1, 0.7),
    ],
  },
  n: {
    char: "n", verticalZone: "xHeight", widthMultiplier: 0.88,
    primitives: [stem(0, 0, 0, 1), arch(0, 0.7, 1, 0.7, 0.18, 1.02, 1, 1.02, true), stem(1, 0, 1, 0.7)],
  },
  o: {
    char: "o", verticalZone: "xHeight", widthMultiplier: 0.88,
    primitives: [bowl(1, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0, Math.PI * 2, true)],
  },
  p: {
    char: "p", verticalZone: "descender", widthMultiplier: 0.88,
    primitives: [stem(0, 0, 0, 1), bowl(0, 0.65, 0, 0.65, 0.5, 0.65, 0.5, 0.35, Math.PI, Math.PI * 3, true)],
  },
  q: {
    char: "q", verticalZone: "descender", widthMultiplier: 0.88,
    primitives: [stem(1, 0, 1, 1), bowl(1, 0.65, 1, 0.65, 0.5, 0.65, 0.5, 0.35, 0, Math.PI * 2, true)],
  },
  r: {
    char: "r", verticalZone: "xHeight", widthMultiplier: 0.62,
    primitives: [stem(0, 0, 0, 1), arch(0, 0.72, 0.95, 0.88, 0.25, 1.02, 0.65, 1.02)],
  },
  s: {
    char: "s", verticalZone: "xHeight", widthMultiplier: 0.76,
    primitives: [
      spline(0.88, 0.84, [
        [0.74, 1.02, 0.12, 1.02, 0.12, 0.76],
        [0.12, 0.57, 0.28, 0.54, 0.50, 0.50],
        [0.72, 0.46, 0.90, 0.43, 0.90, 0.24],
        [0.90, -0.02, 0.22, -0.02, 0.08, 0.15],
      ]),
    ],
  },
  t: {
    char: "t", verticalZone: "ascender", widthMultiplier: 0.55,
    primitives: [stem(0.45, 0.16, 0.45, 0.95), tail(0.45, 0.16, 0.9, 0.06, 0.48, 0), bar(0.05, "barHeight", 0.85, "barHeight")],
  },
  u: {
    char: "u", verticalZone: "xHeight", widthMultiplier: 0.88,
    primitives: [stem(0, 0.3, 0, 1), arch(0, 0.3, 1, 0.3, 0, 0, 1, 0), stem(1, 0, 1, 1)],
  },
  v: {
    char: "v", verticalZone: "xHeight", widthMultiplier: 0.84,
    primitives: [diag(0, 1, 0.5, 0), diag(0.5, 0, 1, 1)],
  },
  w: {
    char: "w", verticalZone: "xHeight", widthMultiplier: 1.18,
    primitives: [diag(0, 1, 0.25, 0), diag(0.25, 0, 0.5, 0.75), diag(0.5, 0.75, 0.75, 0), diag(0.75, 0, 1, 1)],
  },
  x: {
    char: "x", verticalZone: "xHeight", widthMultiplier: 0.84,
    primitives: [diag(0, 1, 1, 0), diag(0, 0, 1, 1)],
  },
  y: {
    char: "y", verticalZone: "descender", widthMultiplier: 0.84,
    primitives: [diag(0, 1, 0.5, 0.32), diag(1, 1, 0.5, 0.32), tail(0.5, 0.32, 0.15, 0.02, 0.35, 0.05)],
  },
  z: {
    char: "z", verticalZone: "xHeight", widthMultiplier: 0.78,
    primitives: [bar(0, 1, 1, 1), diag(1, 1, 0, 0), bar(0, 0, 1, 0)],
  },

  // === NUMERALS (0–9) ===
  "0": {
    char: "0", verticalZone: "cap", widthMultiplier: 0.92,
    primitives: [bowl(1, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0, Math.PI * 2, true)],
  },
  "1": {
    char: "1", verticalZone: "cap", widthMultiplier: 0.6,
    primitives: [stem(0.6, 0, 0.6, 1), diag(0.15, 0.78, 0.6, 1), bar(0.15, 0, 0.95, 0)],
  },
  "2": {
    char: "2", verticalZone: "cap", widthMultiplier: 0.88,
    primitives: [
      spline(0.08, 0.76, [
        [0.16, 1.02, 0.92, 1.02, 0.92, 0.72],
        [0.92, 0.48, 0.42, 0.26, 0.04, 0],
      ]),
      bar(0.04, 0, 0.98, 0),
    ],
  },
  "3": {
    char: "3", verticalZone: "cap", widthMultiplier: 0.88,
    primitives: [
      spline(0.10, 0.82, [
        [0.32, 1.02, 0.92, 0.98, 0.92, 0.74],
        [0.92, 0.56, 0.66, 0.52, 0.38, 0.52],
      ]),
      spline(0.38, 0.52, [
        [0.70, 0.52, 0.96, 0.44, 0.96, 0.24],
        [0.96, 0.02, 0.30, -0.02, 0.08, 0.16],
      ]),
    ],
  },
  "4": {
    char: "4", verticalZone: "cap", widthMultiplier: 0.92,
    primitives: [stem(0.75, 0, 0.75, 1), diag(0.75, 1, 0, "barHeight"), bar(0, "barHeight", 1, "barHeight")],
  },
  "5": {
    char: "5", verticalZone: "cap", widthMultiplier: 0.88,
    primitives: [
      bar(0.1, 1, 0.9, 1),
      stem(0.1, 0.55, 0.1, 1),
      arch(0.1, 0.55, 0.08, 0.14, 1.02, 0.64, 1.02, -0.04),
    ],
  },
  "6": {
    char: "6", verticalZone: "cap", widthMultiplier: 0.9,
    primitives: [
      arch(0.88, 0.86, 0.04, 0.35, 0.4, 1.05, 0.04, 0.7),
      bowl(0.96, 0.32, 0.96, 0.32, 0.5, 0.32, 0.48, 0.32, 0, Math.PI * 2),
    ],
  },
  "7": {
    char: "7", verticalZone: "cap", widthMultiplier: 0.86,
    primitives: [bar(0, 1, 1, 1), diag(1, 1, 0.28, 0)],
  },
  "8": {
    char: "8", verticalZone: "cap", widthMultiplier: 0.9,
    primitives: [
      bowl(0.94, 0.76, 0.94, 0.76, 0.5, 0.76, 0.44, 0.24, 0, Math.PI * 2),
      bowl(0.98, 0.26, 0.98, 0.26, 0.5, 0.26, 0.48, 0.26, 0, Math.PI * 2),
    ],
  },
  "9": {
    char: "9", verticalZone: "cap", widthMultiplier: 0.9,
    primitives: [
      bowl(0.96, 0.68, 0.96, 0.68, 0.5, 0.68, 0.48, 0.32, 0, Math.PI * 2),
      arch(0.96, 0.65, 0.12, 0.12, 0.96, 0.2, 0.55, -0.04),
    ],
  },

  // === BASIC PUNCTUATION ===
  ".": { char: ".", verticalZone: "punct_low", widthMultiplier: 0.26, primitives: [dot(0.5, 0.5)] },
  ",": { char: ",", verticalZone: "punct_low", widthMultiplier: 0.28, primitives: [dot(0.55, 0.65), tail(0.55, 0.65, 0.25, -0.5)] },
  "!": { char: "!", verticalZone: "cap", widthMultiplier: 0.32, primitives: [stem(0.5, 0.28, 0.5, 1), dot(0.5, 0.06)] },
  "?": {
    char: "?", verticalZone: "cap", widthMultiplier: 0.76,
    primitives: [arch(0.1, 0.78, 0.5, 0.32, 0.25, 1.05, 0.95, 0.82), stem(0.5, 0.26, 0.5, 0.32), dot(0.5, 0.06)],
  },
  ";": { char: ";", verticalZone: "xHeight", widthMultiplier: 0.3, primitives: [dot(0.5, 0.72), dot(0.5, 0.16), tail(0.5, 0.16, 0.22, -0.15)] },
  ":": { char: ":", verticalZone: "xHeight", widthMultiplier: 0.28, primitives: [dot(0.5, 0.72), dot(0.5, 0.12)] },
  "-": { char: "-", verticalZone: "punct_mid", widthMultiplier: 0.55, primitives: [bar(0, 0.5, 1, 0.5)] },
  "_": { char: "_", verticalZone: "punct_low", widthMultiplier: 0.75, primitives: [bar(0, 0, 1, 0)] },
  "'": { char: "'", verticalZone: "ascender", widthMultiplier: 0.25, primitives: [stem(0.5, 0.76, 0.5, 1)] },
  '"': { char: '"', verticalZone: "ascender", widthMultiplier: 0.45, primitives: [stem(0.28, 0.76, 0.28, 1), stem(0.72, 0.76, 0.72, 1)] },
  "(": { char: "(", verticalZone: "full", widthMultiplier: 0.42, primitives: [arch(0.82, 1, 0.82, 0, 0.15, 0.75, 0.15, 0.25)] },
  ")": { char: ")", verticalZone: "full", widthMultiplier: 0.42, primitives: [arch(0.18, 1, 0.18, 0, 0.85, 0.75, 0.85, 0.25)] },
  "[": { char: "[", verticalZone: "full", widthMultiplier: 0.42, primitives: [bar(0.85, 1, 0.25, 1), stem(0.25, 0, 0.25, 1), bar(0.25, 0, 0.85, 0)] },
  "]": { char: "]", verticalZone: "full", widthMultiplier: 0.42, primitives: [bar(0.15, 1, 0.75, 1), stem(0.75, 0, 0.75, 1), bar(0.15, 0, 0.75, 0)] },
  "{": {
    char: "{", verticalZone: "full", widthMultiplier: 0.45,
    primitives: [arch(0.82, 1, 0.18, 0.5, 0.35, 0.92, 0.65, 0.58), arch(0.18, 0.5, 0.82, 0, 0.65, 0.42, 0.35, 0.08)],
  },
  "}": {
    char: "}", verticalZone: "full", widthMultiplier: 0.45,
    primitives: [arch(0.18, 1, 0.82, 0.5, 0.65, 0.92, 0.35, 0.58), arch(0.82, 0.5, 0.18, 0, 0.35, 0.42, 0.65, 0.08)],
  },
  "/": { char: "/", verticalZone: "full", widthMultiplier: 0.62, primitives: [diag(0.1, 0, 0.9, 1)] },
  "@": {
    char: "@", verticalZone: "cap", widthMultiplier: 1.08,
    primitives: [
      bowl(0.72, 0.5, 0.72, 0.5, 0.5, 0.5, 0.22, 0.22, 0, Math.PI * 2),
      bowl(0.92, 0.25, 0.85, 0.12, 0.5, 0.5, 0.48, 0.48, 0, Math.PI * 1.8),
    ],
  },
  "#": {
    char: "#", verticalZone: "cap", widthMultiplier: 0.95,
    primitives: [diag(0.32, 0.05, 0.42, 0.95), diag(0.62, 0.05, 0.72, 0.95), bar(0.08, 0.65, 0.95, 0.65), bar(0.05, 0.35, 0.92, 0.35)],
  },
  "$": {
    char: "$", verticalZone: "cap", widthMultiplier: 0.92,
    primitives: [
      spline(0.86, 0.82, [
        [0.72, 0.96, 0.14, 0.96, 0.14, 0.72],
        [0.14, 0.55, 0.30, 0.52, 0.50, 0.49],
        [0.70, 0.46, 0.88, 0.43, 0.88, 0.25],
        [0.88, 0.02, 0.24, 0.02, 0.10, 0.18],
      ]),
      stem(0.5, -0.06, 0.5, 1.06),
    ],
  },
  "%": {
    char: "%", verticalZone: "cap", widthMultiplier: 1.0,
    primitives: [
      diag(0.12, 0, 0.88, 1),
      bowl(0.38, 0.8, 0.38, 0.8, 0.22, 0.8, 0.16, 0.16, 0, Math.PI * 2),
      bowl(0.94, 0.2, 0.94, 0.2, 0.78, 0.2, 0.16, 0.16, 0, Math.PI * 2),
    ],
  },
  "&": {
    char: "&", verticalZone: "cap", widthMultiplier: 0.98,
    primitives: [
      spline(0.56, 0.56, [
        [0.72, 0.70, 0.70, 0.98, 0.44, 0.98],
        [0.18, 0.98, 0.20, 0.72, 0.36, 0.54],
        [0.54, 0.34, 0.76, 0.16, 0.94, 0],
      ]),
      spline(0.46, 0.54, [
        [0.20, 0.44, 0.06, 0.34, 0.06, 0.19],
        [0.06, 0.0, 0.58, -0.02, 0.92, 0.36],
      ]),
    ],
  },
  "*": {
    char: "*", verticalZone: "cap", widthMultiplier: 0.62,
    primitives: [stem(0.5, 0.48, 0.5, 0.96), diag(0.15, 0.6, 0.85, 0.84), diag(0.15, 0.84, 0.85, 0.6)],
  },
  "+": { char: "+", verticalZone: "punct_mid", widthMultiplier: 0.75, primitives: [bar(0.05, 0.5, 0.95, 0.5), stem(0.5, 0.05, 0.5, 0.95)] },
  "=": { char: "=", verticalZone: "punct_mid", widthMultiplier: 0.75, primitives: [bar(0.05, 0.68, 0.95, 0.68), bar(0.05, 0.32, 0.95, 0.32)] },
};

/** Look up a normalized topological blueprint for `char`. */
export function getGlyphBlueprint(char: string): GlyphBlueprint | undefined {
  return GLYPH_BLUEPRINTS[char];
}
