import { describe, expect, it } from "vitest";
import { buildComponentBank, extractDualStyleDNA } from "@pfs/core-engine";
import {
  completeAlphabet,
  extractLogoFont,
  glyphRecordToDualGlyph,
  LOGO_ENGINE_VERSION,
  type TracedGlyphOutput,
} from "@pfs/logo-engine";
import { buildCompanionCacheKey } from "../services/CompanionFontCache";
import { type FontMetricsGlobal, type GlyphRecord, type VectorContour } from "@pfs/schema";

const TEST_METRICS: FontMetricsGlobal = {
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  capHeight: 700,
  xHeight: 500,
  baseline: 0,
};

function rectContour(id: string, x0: number, y0: number, x1: number, y1: number): VectorContour {
  return {
    id,
    closed: true,
    commands: [
      { type: "M", values: [x0, y0] },
      { type: "L", values: [x0, y1] },
      { type: "L", values: [x1, y1] },
      { type: "L", values: [x1, y0] },
      { type: "Z", values: [] },
    ],
  };
}

function superellipseRing(
  id: string,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  exp: number,
  cw: boolean,
  steps = 28,
): VectorContour {
  const cmds: VectorContour["commands"] = [];
  for (let i = 0; i < steps; i++) {
    const t = ((cw ? -i : i) / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = Math.round(cx + Math.sign(c) * Math.pow(Math.abs(c), 2 / exp) * rx);
    const y = Math.round(cy + Math.sign(s) * Math.pow(Math.abs(s), 2 / exp) * ry);
    cmds.push({ type: i === 0 ? "M" : "L", values: [x, y] });
  }
  cmds.push({ type: "Z", values: [] });
  return { id, closed: true, commands: cmds };
}

function shearContours(contours: VectorContour[], deg: number): VectorContour[] {
  const tan = Math.tan((deg * Math.PI) / 180);
  return contours.map((c) => ({
    ...c,
    commands: c.commands.map((cmd) => ({
      ...cmd,
      values: cmd.values.map((v, idx) =>
        idx % 2 === 0 ? Math.round(v + cmd.values[idx + 1] * tan) : v,
      ),
    })),
  }));
}

function makeTracedGlyph(
  ch: string,
  contours: VectorContour[],
  adv: number,
  opts?: Partial<TracedGlyphOutput>,
): TracedGlyphOutput {
  const glyph: GlyphRecord = {
    unicode: ch.codePointAt(0)!,
    char: ch,
    origin: "user_imported",
    provenance: "traced",
    locked: true,
    confidence: 0.96,
    rulesApplied: [],
    rawStrokes: [],
    contours,
    metrics: { advanceWidth: adv, leftSideBearing: 40, rightSideBearing: 40 },
  };
  return {
    char: ch,
    unicode: ch.codePointAt(0)!,
    provenance: "traced",
    confidence: 0.96,
    evidenceCount: 1,
    sourceRegion: {
      id: `reg_${ch}`,
      bbox: { x: 0, y: 0, width: adv, height: 700 },
      assignedChar: ch,
      status: "accepted",
      confidence: 0.96,
      maskStrategy: "alpha",
      rowIndex: 0,
    },
    glyph,
    dualGlyph: glyphRecordToDualGlyph(glyph, TEST_METRICS),
    stemWidthUnits: opts?.stemWidthUnits ?? 90,
    horizStrokeUnits: opts?.horizStrokeUnits ?? 90,
    slantDeg: opts?.slantDeg ?? 0,
    slantQuality: opts?.slantQuality ?? 4.0,
    hasSerif: opts?.hasSerif ?? false,
    terminalStyle: opts?.terminalStyle ?? "flat",
    serifWidthUnits: opts?.serifWidthUnits ?? 0,
    serifHeightUnits: opts?.serifHeightUnits ?? 0,
    barHeightNorm: opts?.barHeightNorm ?? 0.5,
  };
}

function buildSyntheticSeedSet(opts?: {
  stemW?: number;
  horizW?: number;
  slantDeg?: number;
  serifW?: number;
  serifH?: number;
  squircleExp?: number;
}): TracedGlyphOutput[] {
  const w = opts?.stemW ?? 90;
  const hBar = opts?.horizW ?? w;
  const slant = opts?.slantDeg ?? 0;
  const sw = opts?.serifW ?? 0;
  const sh = opts?.serifH ?? 0;
  const exp = opts?.squircleExp ?? 2.0;
  const serifOpts = {
    stemWidthUnits: w,
    horizStrokeUnits: hBar,
    slantDeg: slant,
    slantQuality: 4.5,
    hasSerif: sw > 0,
    terminalStyle: (sw > 0 ? "serif" : "flat") as "serif" | "flat",
    serifWidthUnits: sw,
    serifHeightUnits: sh,
  };

  const withSerif = (base: VectorContour[], xs: Array<[number, number, number]>) => {
    const out = [...base];
    if (sw > 0 && sh > 0) {
      xs.forEach(([x0, x1, y], idx) => {
        out.push(rectContour(`s_${idx}_${y}`, x0 - sw, Math.max(0, y), x1 + sw, Math.min(700, y + sh)));
      });
    }
    return slant !== 0 ? shearContours(out, slant) : out;
  };

  const glyphH = makeTracedGlyph(
    "H",
    withSerif(
      [
        rectContour("h1", 40, 0, 40 + w, 700),
        rectContour("h2", 420 - w, 0, 420, 700),
        rectContour("h3", 40, 350 - Math.round(hBar / 2), 420, 350 + Math.round(hBar / 2)),
      ],
      [
        [40, 40 + w, 0],
        [40, 40 + w, 700 - sh],
        [420 - w, 420, 0],
        [420 - w, 420, 700 - sh],
      ],
    ),
    460,
    serifOpts,
  );

  const glyphT = makeTracedGlyph(
    "T",
    withSerif(
      [
        rectContour("t1", 210 - Math.round(w / 2), 0, 210 + Math.round(w / 2), 700),
        rectContour("t2", 40, 700 - hBar, 380, 700),
      ],
      [[210 - Math.round(w / 2), 210 + Math.round(w / 2), 0]],
    ),
    420,
    serifOpts,
  );

  const glyphI = makeTracedGlyph(
    "I",
    withSerif(
      [rectContour("i1", 40, 0, 40 + w, 700)],
      [
        [40, 40 + w, 0],
        [40, 40 + w, 700 - sh],
      ],
    ),
    170 + w,
    serifOpts,
  );

  const glyphO = makeTracedGlyph(
    "O",
    (slant !== 0
      ? (c: VectorContour[]) => shearContours(c, slant)
      : (c: VectorContour[]) => c)([
      superellipseRing("o_out", 270, 350, 230, 350, exp, true),
      superellipseRing("o_in", 270, 350, Math.max(40, 230 - w), Math.max(40, 350 - hBar), exp, false),
    ]),
    540,
    serifOpts,
  );

  const glyphL = makeTracedGlyph(
    "L",
    withSerif(
      [
        rectContour("l1", 40, 0, 40 + w, 700),
        rectContour("l2", 40, 0, 360, hBar),
      ],
      [[40, 40 + w, 700 - sh]],
    ),
    400,
    serifOpts,
  );

  return [glyphH, glyphT, glyphI, glyphO, glyphL];
}

function measureContoursBBox(contours: readonly VectorContour[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of contours) {
    for (const cmd of c.commands) {
      for (let i = 0; i + 1 < cmd.values.length; i += 2) {
        minX = Math.min(minX, cmd.values[i]);
        maxX = Math.max(maxX, cmd.values[i]);
        minY = Math.min(minY, cmd.values[i + 1]);
        maxY = Math.max(maxY, cmd.values[i + 1]);
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

function fillBitmapRect(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 250;
      rgba[i + 1] = 250;
      rgba[i + 2] = 250;
      rgba[i + 3] = 255;
    }
  }
}

describe("Logo-to-font generalizable reconstruction & paired controls", () => {
  it("is strictly invariant to cyclic permutations and reversals of acceptedGlyphs", () => {
    const base = buildSyntheticSeedSet({ stemW: 90, horizW: 45, serifW: 45, serifH: 22 });
    const req = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const ref = completeAlphabet(base, TEST_METRICS, req, "heading");
    const refZ = Object.values(ref.glyphs).find((g) => g.char === "Z")!;

    for (let shift = 1; shift < base.length; shift++) {
      const rotated = [...base.slice(shift), ...base.slice(0, shift)];
      const run = completeAlphabet(rotated, TEST_METRICS, req, "heading");
      const runZ = Object.values(run.glyphs).find((g) => g.char === "Z")!;
      expect(run.routeReport.winningRoute).toBe(ref.routeReport.winningRoute);
      expect(runZ.metrics.advanceWidth).toBe(refZ.metrics.advanceWidth);
      expect(runZ.metrics.leftSideBearing).toBe(refZ.metrics.leftSideBearing);
      expect(runZ.contours).toEqual(refZ.contours);
    }

    const reversed = [...base].reverse();
    const revRun = completeAlphabet(reversed, TEST_METRICS, req, "heading");
    const revZ = Object.values(revRun.glyphs).find((g) => g.char === "Z")!;
    expect(revRun.routeReport.winningRoute).toBe(ref.routeReport.winningRoute);
    expect(revZ.contours).toEqual(refZ.contours);
  });

  it("extracts non-empty ComponentBank and transfers contrast, slant, and serifs to unseen glyphs", () => {
    const req = "HVXZSEO";
    const uprightFlat = buildSyntheticSeedSet({ stemW: 90, horizW: 90, slantDeg: 0, serifW: 0 });
    const slantedSerifContrast = buildSyntheticSeedSet({
      stemW: 112,
      horizW: 30,
      slantDeg: 14,
      serifW: 52,
      serifH: 24,
    });

    const resUpright = completeAlphabet(uprightFlat, TEST_METRICS, req, "heading");
    const resSlanted = completeAlphabet(slantedSerifContrast, TEST_METRICS, req, "heading");

    const duals = slantedSerifContrast.map((g) => g.dualGlyph!);
    const bank = buildComponentBank(duals);
    const partCount =
      bank.stems.length + bank.bowls.length + bank.arches.length + bank.terminals.length;
    expect(partCount).toBeGreaterThan(0);

    // Oblique source transfers positive top-to-bottom horizontal shear onto generated 'Z'
    const meanXAtBand = (contours: readonly VectorContour[], yLo: number, yHi: number) => {
      let sum = 0;
      let count = 0;
      for (const c of contours) {
        for (const cmd of c.commands) {
          for (let i = 0; i + 1 < cmd.values.length; i += 2) {
            if (cmd.values[i + 1] >= yLo && cmd.values[i + 1] <= yHi) {
              sum += cmd.values[i];
              count++;
            }
          }
        }
      }
      return count > 0 ? sum / count : 0;
    };

    const upZ = Object.values(resUpright.glyphs).find((g) => g.char === "Z")!;
    const slZ = Object.values(resSlanted.glyphs).find((g) => g.char === "Z")!;
    const upSkew = meanXAtBand(upZ.contours, 550, 720) - meanXAtBand(upZ.contours, 0, 150);
    const slSkew = meanXAtBand(slZ.contours, 550, 720) - meanXAtBand(slZ.contours, 0, 150);
    expect(slSkew - upSkew).toBeGreaterThan(60);

    // Serif source transfers serif vertices to reconstructed 'E' and 'Z'
    const upE = Object.values(resUpright.glyphs).find((g) => g.char === "E")!;
    const slE = Object.values(resSlanted.glyphs).find((g) => g.char === "E")!;
    const slZBox = measureContoursBBox(slZ.contours);
    expect(slZBox.maxX - slZBox.minX).toBeGreaterThan(200);
    const slEVertices = slE.contours.reduce((s, c) => s + c.commands.length, 0);
    const upEVertices = upE.contours.reduce((s, c) => s + c.commands.length, 0);
    expect(slEVertices).toBeGreaterThan(upEVertices);
  });

  it("transfers bowl squareness (squircleFactor) when reconstructing curved unseen glyphs", () => {
    const req = "C";
    const circular = buildSyntheticSeedSet({ stemW: 85, horizW: 85, squircleExp: 2.0 });
    const boxy = buildSyntheticSeedSet({ stemW: 85, horizW: 85, squircleExp: 4.0 });

    const dnaCirc = extractDualStyleDNA(circular.map((g) => g.dualGlyph!), TEST_METRICS);
    const dnaBoxy = extractDualStyleDNA(boxy.map((g) => g.dualGlyph!), TEST_METRICS);
    expect(dnaBoxy.squircleFactor).toBeGreaterThan(dnaCirc.squircleFactor + 0.3);

    const resCirc = completeAlphabet(circular, TEST_METRICS, req, "heading");
    const resBoxy = completeAlphabet(boxy, TEST_METRICS, req, "heading");
    const circC = Object.values(resCirc.glyphs).find((g) => g.char === "C")!;
    const boxyC = Object.values(resBoxy.glyphs).find((g) => g.char === "C")!;
    expect(boxyC.contours.length).toBeGreaterThan(0);
    expect(circC.contours.length).toBeGreaterThan(0);
    // Boxy superellipse C pushes its outer curve further toward the corners than circular C
    const cornerDiagReach = (contours: readonly VectorContour[]) => {
      const bb = measureContoursBBox(contours);
      const cx = (bb.minX + bb.maxX) * 0.5;
      const cy = (bb.minY + bb.maxY) * 0.5;
      const rx = Math.max(1, (bb.maxX - bb.minX) * 0.5);
      const ry = Math.max(1, (bb.maxY - bb.minY) * 0.5);
      let maxCorner = 0;
      for (const c of contours) {
        for (const cmd of c.commands) {
          for (let i = 0; i + 1 < cmd.values.length; i += 2) {
            const nx = Math.abs(cmd.values[i] - cx) / rx;
            const ny = Math.abs(cmd.values[i + 1] - cy) / ry;
            if (nx > 0.45 && ny > 0.45) {
              maxCorner = Math.max(maxCorner, Math.hypot(nx, ny));
            }
          }
        }
      }
      return maxCorner;
    };
    expect(cornerDiagReach(boxyC.contours)).toBeGreaterThan(cornerDiagReach(circC.contours));
  });

  it("reassembles horizontal-split stencil glyphs while keeping adjacent narrow lowercase letters separate", () => {
    // Positive control: synthetic horizontally split stencil letters "HAED"
    const w = 520;
    const h = 150;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const y0 = 20, y1 = 130;
    // H split vertically into left stem (24) + 6px gap + right stem (24)
    fillBitmapRect(rgba, w, h, 30, y0, 54, y1);
    fillBitmapRect(rgba, w, h, 60, y0, 96, y1);
    // A split into two pieces overlapping in middle gap
    fillBitmapRect(rgba, w, h, 140, y0, 166, y1);
    fillBitmapRect(rgba, w, h, 172, y0, 212, y1);
    // E: stem + compact top/bottom right arms separated horizontally by 6px
    fillBitmapRect(rgba, w, h, 250, y0, 276, y1);
    fillBitmapRect(rgba, w, h, 282, y0, 326, y0 + 28);
    fillBitmapRect(rgba, w, h, 282, y1 - 28, 326, y1);
    // D split into left stem + right arc
    fillBitmapRect(rgba, w, h, 370, y0, 394, y1);
    fillBitmapRect(rgba, w, h, 400, y0, 444, y1);

    const stencilOut = extractLogoFont({
      rgba,
      width: w,
      height: h,
      titleCandidates: ["HAED"],
      requestedCharacters: "HAEDOVX",
      options: { variant: "heading" },
    });
    expect(stencilOut.acceptedGlyphs.map((g) => g.char)).toEqual(["H", "A", "E", "D"]);

    // Paired negative control: condensed lowercase "Sil" should keep narrow 'i' and 'l' unmerged
    const w2 = 340;
    const h2 = 140;
    const rgba2 = new Uint8ClampedArray(w2 * h2 * 4);
    // S
    fillBitmapRect(rgba2, w2, h2, 40, 20, 94, 40);
    fillBitmapRect(rgba2, w2, h2, 40, 20, 62, 78);
    fillBitmapRect(rgba2, w2, h2, 40, 62, 94, 80);
    fillBitmapRect(rgba2, w2, h2, 72, 62, 94, 120);
    fillBitmapRect(rgba2, w2, h2, 40, 100, 94, 120);
    // i (with dot) and l separated by tight 10px tracking
    fillBitmapRect(rgba2, w2, h2, 108, 22, 124, 38);
    fillBitmapRect(rgba2, w2, h2, 108, 50, 124, 120);
    fillBitmapRect(rgba2, w2, h2, 136, 20, 152, 120);
    // e
    fillBitmapRect(rgba2, w2, h2, 166, 50, 222, 120);

    const lowerOut = extractLogoFont({
      rgba: rgba2,
      width: w2,
      height: h2,
      titleCandidates: ["Sile"],
      requestedCharacters: "SileGoth",
      options: { variant: "heading" },
    });
    expect(lowerOut.acceptedGlyphs.map((g) => g.char)).toEqual(["S", "i", "l", "e"]);
  });

  it("rejects scattered multi-scale splatter artwork in both studio and heading modes", () => {
    const w = 480;
    const h = 160;
    const rgba = new Uint8ClampedArray(w * h * 4);
    let s = 20261212;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0xffffffff;
    };
    for (let b = 0; b < 42; b++) {
      const cx = Math.floor(20 + rand() * (w - 40));
      const cy = Math.floor(15 + rand() * (h - 30));
      const rx = Math.floor(3 + rand() * 14);
      const ry = Math.floor(3 + rand() * 18);
      for (let y = Math.max(0, cy - ry); y < Math.min(h, cy + ry); y++) {
        for (let x = Math.max(0, cx - rx); x < Math.min(w, cx + rx); x++) {
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) {
            const idx = (y * w + x) * 4;
            rgba[idx] = 220;
            rgba[idx + 1] = 40;
            rgba[idx + 2] = 40;
            rgba[idx + 3] = 255;
          }
        }
      }
    }

    const outStudio = extractLogoFont({
      rgba,
      width: w,
      height: h,
      titleCandidates: ["SPLASH"],
      requestedCharacters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    });
    const outHeading = extractLogoFont({
      rgba,
      width: w,
      height: h,
      titleCandidates: ["SPLASH"],
      requestedCharacters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      options: { variant: "heading" },
    });
    expect(outStudio.headingRecommendation.eligible).toBe(false);
    expect(outStudio.rejectionReasons).toContain("NON_LETTER_ARTWORK");
    expect(outHeading.headingRecommendation.eligible).toBe(false);
    expect(outHeading.rejectionReasons).toContain("NON_LETTER_ARTWORK");
  });

  it("includes bumped LOGO_ENGINE_VERSION in companion font cache keys", () => {
    const key = buildCompanionCacheKey({
      artworkUrl: "https://example.org/logo.png",
      titleCandidates: ["TEST"],
      locale: "en",
      requestedCharacters: "ABC",
    });
    expect(LOGO_ENGINE_VERSION).toBe("0.6.0");
    expect(key.startsWith(`${LOGO_ENGINE_VERSION}::`)).toBe(true);
  });
});
