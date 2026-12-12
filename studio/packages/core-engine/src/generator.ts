// ============================================================
// @pfs/core-engine — Full Alphabet Candidate Generator
// ============================================================

import type {
  PFSProject,
  GlyphRecord,
  FontStyleDNA,
  DualGlyph,
  StyleDNA,
  ComponentBank,
  FontMetricsGlobal,
  SkeletonPath,
  SkeletonPoint,
} from "@pfs/schema";
import { extractStyleDNA } from "./style-dna.js";
import {
  getRulesForChar,
  getGlyphBlueprint,
  CATEGORY_UNICODES,
  type ReconstructionCategory,
} from "./rules.js";
import {
  constructGlyph,
  constructDualGlyph,
  computeWidthAtAngle,
} from "./constructor.js";
import { expandSkeletonsToOutlines } from "@pfs/vector-utils";

export interface ReconstructionResult {
  generated: GlyphRecord[];
  candidatesByUnicode: Record<string, GlyphRecord[]>;
  styleDNA: FontStyleDNA;
  skipped: number[];
  errors: string[];
}

/**
 * Pick the highest-confidence candidate from a non-empty list.
 */
export function selectBestCandidate(candidates: readonly GlyphRecord[]): GlyphRecord {
  if (candidates.length === 0) {
    throw new Error("Cannot select best candidate from empty list");
  }
  return candidates.reduce((best, curr) =>
    curr.confidence > best.confidence ? curr : best,
  );
}

/**
 * Generate missing glyphs for the requested categories (default: `["upper"]`).
 * Respects `user_drawn`, `user_corrected`, and `locked` glyphs.
 */
export function generateMissingGlyphs(
  project: PFSProject,
  categories: readonly ReconstructionCategory[] = ["upper"],
): ReconstructionResult {
  const sourceGlyphs = new Map<number, GlyphRecord>();
  const availableUnicodes = new Set<number>();

  for (const [key, glyph] of Object.entries(project.glyphs)) {
    const code = Number(key);
    if (
      glyph.origin === "user_drawn" ||
      glyph.origin === "user_imported" ||
      glyph.origin === "user_corrected" ||
      glyph.locked
    ) {
      sourceGlyphs.set(code, glyph);
      availableUnicodes.add(code);
    }
  }

  const extractedDNA = extractStyleDNA(
    Array.from(sourceGlyphs.values()),
    project.metrics,
  );
  const styleDNA: FontStyleDNA =
    sourceGlyphs.size > 0
      ? extractedDNA
      : {
          ...extractedDNA,
          ...project.styleDNA,
        };

  const result: ReconstructionResult = {
    generated: [],
    candidatesByUnicode: {},
    styleDNA,
    skipped: [],
    errors: [],
  };

  const targetUnicodes: number[] = [];
  for (const cat of categories) {
    targetUnicodes.push(...CATEGORY_UNICODES[cat]);
  }

  for (const code of targetUnicodes) {
    const existing = project.glyphs[code.toString()];
    if (
      existing &&
      (existing.origin === "user_drawn" ||
        existing.origin === "user_corrected" ||
        existing.locked)
    ) {
      result.skipped.push(code);
      continue;
    }

    try {
      const rules = getRulesForChar(code, availableUnicodes);
      const candidates: GlyphRecord[] = [];

      const primary = constructGlyph(code, rules[0], sourceGlyphs, styleDNA, project.metrics, 0);
      candidates.push(primary);

      const secondaryRule = rules[1] ?? rules[0];
      const secondary = constructGlyph(code, secondaryRule, sourceGlyphs, styleDNA, project.metrics, 1);
      candidates.push(secondary);

      result.candidatesByUnicode[code.toString()] = candidates;
      result.generated.push(selectBestCandidate(candidates));
    } catch (err) {
      result.errors.push(`Failed to generate ${String.fromCodePoint(code)}: ${String(err)}`);
    }
  }

  return result;
}


// ============================================================
// DualGlyph Procedural Synthesis Engine (StyleDNA + ComponentBank)
// ============================================================

/** Deterministic 1-D gradient noise in [-1, 1] for organic stroke wobble. */
function deterministicNoise1D(x: number, seed: number): number {
  const hash = (n: number): number => {
    const h = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453123;
    return (h - Math.floor(h)) * 2 - 1;
  };
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
}

/**
 * Step 2: Warp curved skeleton paths (`bowl`, `arch`) using `squircleFactor` (n).
 * n = 2.0 is circular, n > 3.0 is boxy/sci-fi, n < 1.8 is angular/diamond.
 * Anchors half-bowls (D, B, P, R) on their stem side so stem attachments stay flat,
 * and avoids distorting S-shaped inflection curves around a single global center.
 */
function warpSquircle(pts: SkeletonPoint[], n: number, char?: string): SkeletonPoint[] {
  if (pts.length < 3 || Math.abs(n - 2.0) < 0.05) return pts;

  // S-curves and ampersands have inflections that collapse toward a rectangle under single-center warping
  if (char && /^[Ss$23&]$/.test(char)) return pts;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX < 10 || spanY < 10) return pts;

  const first = pts[0];
  const last = pts[pts.length - 1];
  const isRightHalfBowl =
    Math.abs(first.x - minX) < spanX * 0.14 &&
    Math.abs(last.x - minX) < spanX * 0.14 &&
    Math.abs(first.y - last.y) > spanY * 0.5;
  const isLeftHalfBowl =
    Math.abs(first.x - maxX) < spanX * 0.14 &&
    Math.abs(last.x - maxX) < spanX * 0.14 &&
    Math.abs(first.y - last.y) > spanY * 0.5;
  const isBottomU =
    Math.abs(first.y - maxY) < spanY * 0.15 &&
    Math.abs(last.y - maxY) < spanY * 0.15 &&
    Math.abs(first.x - last.x) > spanX * 0.5;

  const cx = isRightHalfBowl ? minX : isLeftHalfBowl ? maxX : (minX + maxX) * 0.5;
  const cy = isBottomU ? maxY : (minY + maxY) * 0.5;
  const rx = isRightHalfBowl || isLeftHalfBowl ? spanX : spanX * 0.5;
  const ry = isBottomU ? spanY : spanY * 0.5;
  if (rx < 5 || ry < 5) return pts;

  const exp = Math.max(1.1, Math.min(8.0, n));

  return pts.map((p) => {
    const nx = (p.x - cx) / rx;
    const ny = (p.y - cy) / ry;
    const r = Math.hypot(nx, ny);
    if (r < 1e-4) return p;

    const cosA = Math.abs(nx / r);
    const sinA = Math.abs(ny / r);
    const rSuper = Math.pow(Math.pow(cosA, exp) + Math.pow(sinA, exp), -1 / exp);

    return {
      ...p,
      x: cx + nx * rSuper * rx,
      y: cy + ny * rSuper * ry,
    };
  });
}

/**
 * Step 5: Inject stencil breaks of `gapWidth` where `bar`/`arch`/`bowl` paths
 * meet `stem`/`diagonal` paths.
 */
function injectStencilBreaks(
  skeletons: SkeletonPath[],
  gapWidth: number,
): SkeletonPath[] {
  const stems = skeletons.filter(
    (s) => s.role === "stem" || s.role === "diagonal",
  );
  if (stems.length === 0) return skeletons;

  const gap = Math.max(12, gapWidth);
  const out: SkeletonPath[] = [];

  for (const skel of skeletons) {
    if (
      skel.role !== "bar" &&
      skel.role !== "arch" &&
      skel.role !== "bowl"
    ) {
      out.push(skel);
      continue;
    }

    const pts = skel.points;
    if (pts.length < 2) {
      out.push(skel);
      continue;
    }

    const nearStem = (p: SkeletonPoint): boolean => {
      for (const st of stems) {
        for (const sp of st.points) {
          const hitDist = sp.width + p.width * 0.4 + 8;
          if (Math.hypot(p.x - sp.x, p.y - sp.y) <= hitDist) {
            return true;
          }
        }
      }
      return false;
    };

    const trimStart = nearStem(pts[0]);
    const trimEnd = nearStem(pts[pts.length - 1]);

    if (!trimStart && !trimEnd) {
      out.push(skel);
      continue;
    }

    // Compute cumulative arc length to trim cleanly by `gap`
    const arc: number[] = [0];
    for (let i = 1; i < pts.length; i++) {
      arc.push(arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    }
    const totalLen = arc[arc.length - 1];
    if (totalLen <= gap * (trimStart && trimEnd ? 2.4 : 1.3)) {
      out.push(skel);
      continue;
    }

    const loArc = trimStart ? gap : 0;
    const hiArc = trimEnd ? totalLen - gap : totalLen;

    const trimmed: SkeletonPoint[] = [];
    for (let i = 0; i < pts.length; i++) {
      if (arc[i] >= loArc && arc[i] <= hiArc) {
        trimmed.push(pts[i]);
      } else if (
        i > 0 &&
        arc[i - 1] < loArc &&
        arc[i] >= loArc
      ) {
        const t = (loArc - arc[i - 1]) / Math.max(1e-5, arc[i] - arc[i - 1]);
        trimmed.push({
          ...pts[i],
          x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
          y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        });
      } else if (
        i > 0 &&
        arc[i - 1] <= hiArc &&
        arc[i] > hiArc
      ) {
        const t = (hiArc - arc[i - 1]) / Math.max(1e-5, arc[i] - arc[i - 1]);
        trimmed.push({
          ...pts[i],
          x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
          y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        });
      }
    }

    out.push({
      ...skel,
      points: trimmed.length >= 2 ? trimmed : pts,
    });
  }

  return out;
}

/**
 * Apply the 5-stage `StyleDNA` transformation pipeline to a constructed `DualGlyph`:
 * 1. Scale X by `aspectRatio` (with per-glyph optical multiplier).
 * 2. Warp curved control/skeleton points using `squircleFactor`.
 * 3. Apply horizontal shear matrix for `slantAngle`: `x' = x + y * tan(slantAngle)`.
 * 4. Apply deterministic noise along skeleton normals (`strokeWobble`) & `baselineJitter`.
 * 5. Inject stencil breaks of `stencilGapWidth` when `logoFlags.isStencil` is true.
 */
export function applyStyleDNAToGlyph(
  glyph: DualGlyph,
  styleDNA: StyleDNA,
  widthMultiplier?: number,
): DualGlyph {
  const blueprint = getGlyphBlueprint(glyph.char);
  const roundGlyph = /^[OCGQDoce0689]$/.test(glyph.char);
  const roundMult = roundGlyph && styleDNA.roundWidthScale ? styleDNA.roundWidthScale : 1.0;
  const opticalMult = (widthMultiplier ?? blueprint?.widthMultiplier ?? 1.0) * roundMult;
  const xScale = Math.max(0.25, styleDNA.aspectRatio * opticalMult);
  const shearTan = Math.tan((styleDNA.slantAngle * Math.PI) / 180);
  const charSeed = glyph.char.codePointAt(0) ?? 65;

  const baselineOffset =
    styleDNA.organicMetrics.baselineJitter > 0
      ? deterministicNoise1D(charSeed * 0.73, 17) *
        styleDNA.organicMetrics.baselineJitter
      : 0;

  const sampleProfile = (profile: readonly number[] | undefined, t: number): number => {
    if (!profile || profile.length === 0) return 1.0;
    if (profile.length === 1) return Math.max(0.3, Math.min(1.9, profile[0]));
    const clamped = Math.max(0, Math.min(1, t));
    const scaled = clamped * (profile.length - 1);
    const idx = Math.floor(scaled);
    const frac = scaled - idx;
    const a = profile[idx];
    const b = profile[Math.min(profile.length - 1, idx + 1)];
    return Math.max(0.3, Math.min(1.9, a + (b - a) * frac));
  };

  const filletCorners = (
    input: SkeletonPoint[],
    radius: number,
    isClosed: boolean,
  ): SkeletonPoint[] => {
    if (radius <= 2 || input.length < 3) return input;
    const out: SkeletonPoint[] = [];
    const n = input.length;
    for (let i = 0; i < n; i++) {
      if (!isClosed && (i === 0 || i === n - 1)) {
        out.push(input[i]);
        continue;
      }
      const prev = input[(i - 1 + n) % n];
      const curr = input[i];
      const next = input[(i + 1) % n];
      const v1x = prev.x - curr.x, v1y = prev.y - curr.y;
      const v2x = next.x - curr.x, v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 6 || l2 < 6) {
        out.push(curr);
        continue;
      }
      const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      const angle = Math.acos(cosA);
      // Only fillet genuine corners (< 145 deg)
      if (angle > 2.53) {
        out.push(curr);
        continue;
      }
      const cut = Math.min(radius, l1 * 0.35, l2 * 0.35);
      const pA = {
        ...curr,
        x: curr.x + (v1x / l1) * cut,
        y: curr.y + (v1y / l1) * cut,
      };
      const pB = {
        ...curr,
        x: curr.x + (v2x / l2) * cut,
        y: curr.y + (v2y / l2) * cut,
      };
      const mid = {
        ...curr,
        x: 0.25 * pA.x + 0.5 * curr.x + 0.25 * pB.x,
        y: 0.25 * pA.y + 0.5 * curr.y + 0.25 * pB.y,
      };
      out.push(pA, mid, pB);
    }
    return out;
  };

  let transformed: SkeletonPath[] = glyph.skeletons.map((skel, sIdx) => {
    const isClosed =
      skel.closed === true ||
      (skel.role === "bowl" &&
        skel.points.length >= 6 &&
        Math.hypot(
          skel.points[0].x - skel.points[skel.points.length - 1].x,
          skel.points[0].y - skel.points[skel.points.length - 1].y,
        ) < Math.max(16, styleDNA.baseWeight));

    // Preserve any relative per-point thickness ratios already on the skeleton
    const origWidths = skel.points.map((p) => p.width).filter((w) => w > 0);
    const sortedOrig = [...origWidths].sort((a, b) => a - b);
    const medOrigW =
      sortedOrig.length > 0 ? sortedOrig[Math.floor(sortedOrig.length / 2)] : 0;

    // 1. Scale X by aspectRatio * opticalMult
    let pts: SkeletonPoint[] = skel.points.map((p) => ({
      ...p,
      x: p.x * xScale,
    }));

    // 2. Warp curved paths using squircleFactor
    if (skel.role === "bowl" || skel.role === "arch") {
      pts = warpSquircle(pts, styleDNA.squircleFactor, glyph.char);
    }

    // 2b. Apply corner filleting from organicMetrics.cornerRadius on angular strokes only
    if (
      styleDNA.organicMetrics.cornerRadius > 2 &&
      skel.role !== "dot" &&
      skel.role !== "bowl" &&
      skel.role !== "arch" &&
      skel.role !== "tail"
    ) {
      pts = filletCorners(pts, styleDNA.organicMetrics.cornerRadius, isClosed);
    }

    // 3. Apply horizontal shear for slantAngle: x' = x + y * tan(slantAngle)
    if (Math.abs(shearTan) > 1e-4) {
      pts = pts.map((p) => ({
        ...p,
        x: p.x + p.y * shearTan,
      }));
    }

    // 4. Deterministic organic strokeWobble along skeleton normals + baselineJitter
    //    For closed loops, use periodic phase so start and end stay locked together.
    const wobbleAmp =
      styleDNA.organicMetrics.strokeWobble * styleDNA.baseWeight * 0.25;
    if (wobbleAmp > 0.1 || Math.abs(baselineOffset) > 0.05) {
      const n = pts.length;
      pts = pts.map((p, i) => {
        const lo = isClosed ? (i - 1 + n) % n : Math.max(0, i - 1);
        const hi = isClosed ? (i + 1) % n : Math.min(n - 1, i + 1);
        const ang = Math.atan2(pts[hi].y - pts[lo].y, pts[hi].x - pts[lo].x);
        const nx = -Math.sin(ang);
        const ny = Math.cos(ang);
        let noise = 0;
        if (wobbleAmp > 0.1) {
          if (isClosed) {
            const frac = i / Math.max(1, n - 1);
            const theta = frac * Math.PI * 2;
            const periodic =
              0.6 * Math.sin(theta * 2 + charSeed * 0.7 + sIdx) +
              0.4 * Math.cos(theta * 3 + charSeed * 1.3);
            noise = periodic * wobbleAmp;
          } else {
            noise = deterministicNoise1D(i * 0.45 + sIdx * 7.1, charSeed) * wobbleAmp;
          }
        }
        return {
          ...p,
          x: p.x + nx * noise,
          y: p.y + ny * noise + baselineOffset,
        };
      });
      if (isClosed && pts.length >= 2) {
        pts[pts.length - 1] = { ...pts[pts.length - 1], x: pts[0].x, y: pts[0].y };
      }
    }

    // Recompute tangentAngle & stroke width (angle contrast + widthProfile + organic variance)
    const nPts = pts.length;
    const widthVar = styleDNA.widthVariance ?? 0;
    pts = pts.map((p, i) => {
      const lo = isClosed ? (i - 1 + nPts) % nPts : Math.max(0, i - 1);
      const hi = isClosed ? (i + 1) % nPts : Math.min(nPts - 1, i + 1);
      const tangentAngle = Math.atan2(
        pts[hi].y - pts[lo].y,
        pts[hi].x - pts[lo].x,
      );
      let w = computeWidthAtAngle(tangentAngle, styleDNA);
      // Preserve relative harvested width variation if present; otherwise apply
      // the extracted along-stroke taper profile (avoiding double-tapering).
      let appliedRel = false;
      if (medOrigW > 1 && p.width > 0) {
        const rel = Math.max(0.4, Math.min(1.8, p.width / medOrigW));
        if (Math.abs(rel - 1) > 0.04) {
          w *= rel;
          appliedRel = true;
        }
      }
      if (!appliedRel && !isClosed && styleDNA.widthProfile && styleDNA.widthProfile.length > 0) {
        const t = nPts > 1 ? i / (nPts - 1) : 0.5;
        w *= sampleProfile(styleDNA.widthProfile, t);
      }
      // Subtle deterministic width variation when seed strokes had variable thickness
      if (widthVar > 0.05) {
        const wNoise = isClosed
          ? Math.sin((i / Math.max(1, nPts - 1)) * Math.PI * 2 + charSeed + sIdx)
          : deterministicNoise1D(i * 0.35 + sIdx * 5.3, charSeed + 97);
        w *= Math.max(0.5, 1 + wNoise * Math.min(0.35, widthVar * 0.6));
      }
      return {
        ...p,
        tangentAngle,
        width: Math.max(2, w),
      };
    });

    return { ...skel, points: pts, ...(isClosed ? { closed: true } : {}) };
  });

  // 5. Inject stencil breaks at crossbar/stem junctions if flagged
  if (styleDNA.logoFlags.isStencil) {
    transformed = injectStencilBreaks(
      transformed,
      styleDNA.logoFlags.stencilGapWidth,
    );
  }

  const contours = expandSkeletonsToOutlines(transformed, styleDNA);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const ring of contours) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const bbox = Number.isFinite(minX)
    ? { minX, minY, maxX, maxY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

  return {
    ...glyph,
    skeletons: transformed,
    contours,
    bbox,
  };
}

/**
 * Generate the full A–Z, a–z, 0–9, and basic punctuation `DualGlyph[]` set
 * from `StyleDNA` + `ComponentBank`. Any matching seed/approved glyphs in
 * `seedGlyphs` are preserved directly.
 */
export function generateDualAlphabet(
  styleDNA: StyleDNA,
  bank: ComponentBank,
  seedGlyphs: readonly DualGlyph[] = [],
  metrics?: FontMetricsGlobal,
  categories: readonly ReconstructionCategory[] = ["upper", "lower", "digits", "punct"],
): DualGlyph[] {
  const seedByChar = new Map<string, DualGlyph>();
  for (const g of seedGlyphs) {
    if (g.approved || g.source === "mouse" || g.source === "logo-image") {
      seedByChar.set(g.char, g);
    }
  }

  const results: DualGlyph[] = [];
  for (const cat of categories) {
    for (const code of CATEGORY_UNICODES[cat]) {
      const ch = String.fromCodePoint(code);
      const existing = seedByChar.get(ch);
      if (existing) {
        results.push(existing);
        continue;
      }

      const rawGlyph = constructDualGlyph(ch, styleDNA, bank, metrics);
      const styledGlyph = applyStyleDNAToGlyph(rawGlyph, styleDNA);
      results.push(styledGlyph);
    }
  }

  return results;
}
