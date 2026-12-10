export interface BenchmarkRegionAnnotation {
  char: string;
  bbox: { x: number; y: number; width: number; height: number };
  ambiguous?: boolean;
  criticalFeature?: "counter" | "stencil_gap" | "detached_dot" | "descender";
}

export interface BenchmarkFixture {
  id: string;
  category: string;
  split: "tune" | "holdout";
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  groundTruthMask: Uint8Array;
  titleCandidates: string[];
  visibleText: string;
  expectedRegions: BenchmarkRegionAnnotation[];
  expectHeadingEligible: boolean;
}

// Simple deterministic 5x7 bitmap glyphs scaled up smoothly for reproducible fixtures
const BITMAP_5X7: Record<string, string[]> = {
  A: ["..#..", ".#.#.", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".####", "#....", "#....", "#..##", "#...#", "#...#", ".####"],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", ".#.#.", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", ".#.#.", "..#..", "..#..", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", ".#.#.", "..#..", "..#..", "..#..", "..#..", "..#.."],
  a: [".....", ".....", ".###.", "....#", ".####", "#...#", ".####"],
  b: ["#....", "#....", "####.", "#...#", "#...#", "#...#", "####."],
  d: ["....#", "....#", ".####", "#...#", "#...#", "#...#", ".####"],
  e: [".....", ".....", ".###.", "#...#", "#####", "#....", ".####"],
  g: [".....", ".....", ".####", "#...#", ".####", "....#", ".###."],
  i: ["..#..", ".....", "..#..", "..#..", "..#..", "..#..", "..#.."],
  k: ["#....", "#....", "#..#.", "#.#..", "##...", "#.#..", "#..#."],
  n: [".....", ".....", "####.", "#...#", "#...#", "#...#", "#...#"],
  r: [".....", ".....", "#.##.", "##...", "#....", "#....", "#...."],
  p: [".....", ".....", "####.", "#...#", "####.", "#....", "#...."],
};

interface DrawOpts {
  fgColor: [number, number, number, number];
  bgColor?: [number, number, number, number];
  badgeRect?: { x: number; y: number; w: number; h: number; color: [number, number, number, number] };
  outlineOnly?: boolean;
  stencilGapRow?: number;
  gradient?: boolean;
  distressSeed?: number;
  touching?: boolean;
}

function renderBitmapWord(
  width: number,
  height: number,
  rows: Array<{ text: string; startX: number; startY: number; cellW: number; cellH: number; gapX: number }>,
  opts: DrawOpts,
): { rgba: Uint8ClampedArray; gtMask: Uint8Array; regions: BenchmarkRegionAnnotation[] } {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const gtMask = new Uint8Array(width * height);

  if (opts.bgColor) {
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = opts.bgColor[0];
      rgba[i * 4 + 1] = opts.bgColor[1];
      rgba[i * 4 + 2] = opts.bgColor[2];
      rgba[i * 4 + 3] = opts.bgColor[3];
    }
  }

  if (opts.badgeRect) {
    const b = opts.badgeRect;
    for (let y = b.y; y < Math.min(height, b.y + b.h); y++) {
      for (let x = b.x; x < Math.min(width, b.x + b.w); x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = b.color[0];
        rgba[idx + 1] = b.color[1];
        rgba[idx + 2] = b.color[2];
        rgba[idx + 3] = b.color[3];
      }
    }
  }

  const regions: BenchmarkRegionAnnotation[] = [];

  for (const row of rows) {
    let curX = row.startX;
    for (const ch of Array.from(row.text)) {
      if (ch === " ") {
        curX += row.cellW * 3 + row.gapX;
        continue;
      }
      const bm = BITMAP_5X7[ch] ?? BITMAP_5X7[ch.toUpperCase()] ?? BITMAP_5X7.O;
      const charW = 5 * row.cellW;
      const charH = 7 * row.cellH;
      const isDesc = ch === "g" || ch === "p" || ch === "y";
      const yOffset = isDesc ? Math.round(row.cellH * 1.5) : 0;

      const isCellOn = (gx: number, gy: number) => {
        if (gy < 0 || gy >= 7 || gx < 0 || gx >= 5) return false;
        if (opts.stencilGapRow !== undefined && gy === opts.stencilGapRow) return false;
        return bm[gy][gx] === "#";
      };

      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (!isCellOn(gx, gy)) continue;
          const x0 = curX + gx * row.cellW;
          const y0 = row.startY + yOffset + gy * row.cellH;

          for (let py = 0; py < row.cellH; py++) {
            for (let px = 0; px < row.cellW; px++) {
              const x = x0 + px;
              const y = y0 + py;
              if (x < 0 || y < 0 || x >= width || y >= height) continue;

              if (opts.outlineOnly) {
                const onEdge =
                  px < 2 || py < 2 || px >= row.cellW - 2 || py >= row.cellH - 2;
                if (!onEdge) continue;
              }
              if (opts.distressSeed !== undefined) {
                const h = ((x * 73856093) ^ (y * 19349663) ^ opts.distressSeed) >>> 0;
                if (h % 11 === 0) continue;
              }

              const pIdx = y * width + x;
              gtMask[pIdx] = 1;
              const idx = pIdx * 4;
              const gradT = opts.gradient ? gy / 6 : 0;
              rgba[idx] = Math.round(opts.fgColor[0] * (1 - gradT * 0.4));
              rgba[idx + 1] = Math.round(opts.fgColor[1] * (1 - gradT * 0.25));
              rgba[idx + 2] = Math.min(255, Math.round(opts.fgColor[2] + gradT * 90));
              rgba[idx + 3] = opts.fgColor[3];
            }
          }
        }
      }

      regions.push({
        char: ch,
        bbox: { x: curX, y: row.startY + yOffset, width: charW, height: charH },
        criticalFeature:
          ch === "i"
            ? "detached_dot"
            : ch === "O" || ch === "B" || ch === "A"
              ? "counter"
              : isDesc
                ? "descender"
                : opts.stencilGapRow !== undefined
                  ? "stencil_gap"
                  : undefined,
      });

      curX += charW + (opts.touching ? -2 : row.gapX);
    }
  }

  return { rgba, gtMask, regions };
}

export function buildBenchmarkFixtures(): BenchmarkFixture[] {
  const fixtures: BenchmarkFixture[] = [];

  // 1. Transparent white text (clean TMDB-style)
  {
    const r = renderBitmapWord(
      720,
      200,
      [{ text: "DUNE", startX: 80, startY: 45, cellW: 18, cellH: 18, gapX: 28 }],
      { fgColor: [255, 255, 255, 255] },
    );
    fixtures.push({
      id: "transparent_white_dune",
      category: "transparent_white_text",
      split: "tune",
      width: 720,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["DUNE"],
      visibleText: "DUNE",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 2. Opaque badge with transparent outer margin
  {
    const r = renderBitmapWord(
      760,
      240,
      [{ text: "DRIVE", startX: 110, startY: 60, cellW: 16, cellH: 16, gapX: 22 }],
      {
        fgColor: [250, 245, 235, 255],
        badgeRect: { x: 60, y: 30, w: 640, h: 180, color: [185, 28, 45, 255] },
      },
    );
    fixtures.push({
      id: "opaque_badge_drive",
      category: "opaque_badge",
      split: "tune",
      width: 760,
      height: 240,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["DRIVE"],
      visibleText: "DRIVE",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 3. Outlined lettering
  {
    const r = renderBitmapWord(
      740,
      200,
      [{ text: "TRON", startX: 90, startY: 45, cellW: 18, cellH: 18, gapX: 28 }],
      { fgColor: [80, 220, 255, 255], outlineOnly: true },
    );
    fixtures.push({
      id: "outlined_tron",
      category: "outlined_lettering",
      split: "tune",
      width: 740,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["TRON"],
      visibleText: "TRON",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 4. Touching letters
  {
    const r = renderBitmapWord(
      680,
      200,
      [{ text: "HEAT", startX: 100, startY: 45, cellW: 16, cellH: 16, gapX: 0 }],
      { fgColor: [255, 255, 255, 255], touching: true },
    );
    fixtures.push({
      id: "touching_heat",
      category: "touching_letters",
      split: "tune",
      width: 680,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["HEAT"],
      visibleText: "HEAT",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 5. Detached dots (lowercase i)
  {
    const r = renderBitmapWord(
      740,
      200,
      [{ text: "alien", startX: 80, startY: 45, cellW: 16, cellH: 16, gapX: 22 }],
      { fgColor: [230, 255, 230, 255] },
    );
    fixtures.push({
      id: "detached_dots_alien",
      category: "detached_dots",
      split: "tune",
      width: 740,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["alien"],
      visibleText: "alien",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 6. Stencil breaks
  {
    const r = renderBitmapWord(
      740,
      200,
      [{ text: "MASH", startX: 80, startY: 45, cellW: 18, cellH: 18, gapX: 26 }],
      { fgColor: [240, 230, 140, 255], stencilGapRow: 3 },
    );
    fixtures.push({
      id: "stencil_mash",
      category: "stencil_breaks",
      split: "tune",
      width: 740,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["MASH"],
      visibleText: "MASH",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 7. Distress & gradients
  {
    const r = renderBitmapWord(
      760,
      200,
      [{ text: "LOGAN", startX: 70, startY: 45, cellW: 16, cellH: 16, gapX: 22 }],
      { fgColor: [240, 180, 90, 255], gradient: true, distressSeed: 42 },
    );
    fixtures.push({
      id: "distress_gradient_logan",
      category: "distress_and_gradients",
      split: "tune",
      width: 760,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["LOGAN"],
      visibleText: "LOGAN",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 8. Stacked titles + tiny subtitle
  {
    const r = renderBitmapWord(
      780,
      320,
      [
        { text: "DARK", startX: 160, startY: 40, cellW: 16, cellH: 16, gapX: 24 },
        { text: "KNIGHT", startX: 90, startY: 185, cellW: 14, cellH: 14, gapX: 20 },
      ],
      { fgColor: [245, 245, 250, 255] },
    );
    fixtures.push({
      id: "stacked_dark_knight",
      category: "stacked_titles",
      split: "tune",
      width: 780,
      height: 320,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["DARK KNIGHT"],
      visibleText: "DARK KNIGHT",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 9. Mixed case with descenders
  {
    const r = renderBitmapWord(
      820,
      240,
      [{ text: "Breaking", startX: 50, startY: 45, cellW: 14, cellH: 14, gapX: 16 }],
      { fgColor: [220, 255, 220, 255] },
    );
    fixtures.push({
      id: "mixed_case_breaking",
      category: "mixed_case",
      split: "tune",
      width: 820,
      height: 240,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["Breaking"],
      visibleText: "Breaking",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  // 10. Incorrect primary metadata + localized fallback candidate
  {
    const r = renderBitmapWord(
      760,
      200,
      [{ text: "HER", startX: 140, startY: 45, cellW: 18, cellH: 18, gapX: 30 }],
      { fgColor: [255, 255, 255, 255] },
    );
    fixtures.push({
      id: "metadata_mismatch_her",
      category: "incorrect_title_metadata",
      split: "tune",
      width: 760,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["ELLA", "HER"],
      visibleText: "HER",
      expectedRegions: r.regions,
      expectHeadingEligible: false, // Only 3 distinct letters
    });
  }

  // 11. Sparse 2-letter monogram (should trace 2 glyphs, but recommend fallback heading!)
  {
    const r = renderBitmapWord(
      500,
      200,
      [{ text: "UP", startX: 120, startY: 45, cellW: 18, cellH: 18, gapX: 30 }],
      { fgColor: [255, 220, 80, 255] },
    );
    fixtures.push({
      id: "sparse_monogram_up",
      category: "sparse_monogram",
      split: "tune",
      width: 500,
      height: 200,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["UP"],
      visibleText: "UP",
      expectedRegions: r.regions,
      expectHeadingEligible: false,
    });
  }

  // 12. Held-out fixture (never used for tuning)
  {
    const r = renderBitmapWord(
      820,
      220,
      [{ text: "ARRIVAL", startX: 60, startY: 45, cellW: 15, cellH: 15, gapX: 20 }],
      { fgColor: [240, 240, 245, 255] },
    );
    fixtures.push({
      id: "holdout_arrival",
      category: "heldout_design",
      split: "holdout",
      width: 820,
      height: 220,
      rgba: r.rgba,
      groundTruthMask: r.gtMask,
      titleCandidates: ["ARRIVAL"],
      visibleText: "ARRIVAL",
      expectedRegions: r.regions,
      expectHeadingEligible: true,
    });
  }

  return fixtures;
}
