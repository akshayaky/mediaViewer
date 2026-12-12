import { describe, expect, it } from "vitest";
import { compileFont, extractLogoFont } from "@pfs/logo-engine";
import { Font } from "fonteditor-core";
import { buildBenchmarkFixtures } from "../../studio/packages/logo-engine/src/benchmark/fixtures";
import { createDefaultProject } from "@pfs/schema";
import {
  buildCompanionCacheKey,
  getCompanionFontCache,
  putCompanionFontCache,
} from "../services/CompanionFontCache";
import {
  buildTmdbHiResUrl,
  COMPANION_HEADING_FONT_FLAG_KEY,
  isCompanionHeadingFontEnabled,
  setCompanionHeadingFontEnabled,
} from "../hooks/useCompanionHeadingFont";
import {
  adjustCompanionHeadingColor,
  needsLightBackdropShadow,
} from "../helper/mediaDetailTheme";

function makeLogoRgba(
  word: string,
  width = 560,
  height = 140,
  letterColors?: Array<[number, number, number]>,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const glyphs: Record<string, string[]> = {
    D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
    U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
    E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
    T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  };
  let curX = 40;
  const cell = 12;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const [r, g, b] = letterColors?.[i] ?? [255, 255, 255];
    const bm = glyphs[ch] ?? glyphs.D;
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (bm[gy][gx] !== "#") continue;
        for (let py = 0; py < cell; py++) {
          for (let px = 0; px < cell; px++) {
            const x = curX + gx * cell + px;
            const y = 28 + gy * cell + py;
            if (x < width && y < height) {
              const idx = (y * width + x) * 4;
              rgba[idx] = r;
              rgba[idx + 1] = g;
              rgba[idx + 2] = b;
              rgba[idx + 3] = 255;
            }
          }
        }
      }
    }
    curX += 5 * cell + 24;
  }
  return rgba;
}

describe("Veyview companion logo-to-font integration", () => {
  it("extracts, completes, and compiles a valid TTF for section headings", async () => {
    const rgba = makeLogoRgba("DUNE");
    const out = extractLogoFont({
      rgba,
      width: 560,
      height: 140,
      titleCandidates: ["DUNE"],
      locale: "en",
      requestedCharacters: "Overview & Synopsis Top Cast Members (0123456789)",
      options: { variant: "heading" },
    });

    expect(out.headingRecommendation.eligible).toBe(true);
    expect(out.acceptedGlyphs.length).toBe(4);
    expect(out.completion).toBeDefined();

    const project = createDefaultProject("DuneCompanion");
    project.metrics = out.estimatedMetrics;
    project.glyphs = out.completion!.glyphs;

    const compiled = await compileFont(project, "ttf");
    expect(compiled.validation.valid).toBe(true);
    expect(compiled.bytes.byteLength).toBeGreaterThan(500);
    expect(compiled.validation.glyphCount).toBeGreaterThanOrEqual(20);
  });

  it("recommends fallback on sparse 2-letter monogram", () => {
    const rgba = makeLogoRgba("IT", 360, 140);
    const out = extractLogoFont({
      rgba,
      width: 360,
      height: 140,
      titleCandidates: ["IT"],
      locale: "en",
    });
    expect(out.acceptedGlyphs.length).toBe(2);
    expect(out.headingRecommendation.eligible).toBe(false);
    expect(out.headingRecommendation.variant).toBe("fallback");
    expect(out.rejectionReasons).toContain("SPARSE_MONOGRAM");
  });

  it("caches eligible and low-confidence results in CompanionFontCache", async () => {
    const key = buildCompanionCacheKey({
      artworkUrl: "https://image.tmdb.org/t/p/w500/test.png",
      titleCandidates: ["DUNE"],
      locale: "en-US",
      requestedCharacters: "Overview & Synopsis",
    });

    await putCompanionFontCache({
      key,
      eligible: false,
      ttfBytes: null,
      unsupportedChars: [],
      reason: "SPARSE_MONOGRAM",
      updatedAt: Date.now(),
    });

    const hit = await getCompanionFontCache(key);
    expect(hit).not.toBeNull();
    expect(hit?.eligible).toBe(false);
    expect(hit?.reason).toBe("SPARSE_MONOGRAM");
  });

  it("upgrades TMDB w500 URLs to original only when needed", () => {
    expect(buildTmdbHiResUrl("https://image.tmdb.org/t/p/w500/abc.png")).toBe(
      "https://image.tmdb.org/t/p/original/abc.png",
    );
    expect(buildTmdbHiResUrl("https://image.tmdb.org/t/p/original/abc.png")).toBeNull();
  });

  it("supports toggling companion heading fonts via feature flag", () => {
    const store = new Map<string, string>();
    const prev = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    try {
      expect(isCompanionHeadingFontEnabled()).toBe(true);
      setCompanionHeadingFontEnabled(false);
      expect(store.get(COMPANION_HEADING_FONT_FLAG_KEY)).toBe("0");
      expect(isCompanionHeadingFontEnabled()).toBe(false);
      setCompanionHeadingFontEnabled(true);
      expect(isCompanionHeadingFontEnabled()).toBe(true);
    } finally {
      if (prev === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        (globalThis as Record<string, unknown>).localStorage = prev;
      }
    }
  });

  it("preserves vivid red brightness and detects multi-color letters", () => {
    const redRgba = makeLogoRgba("DUNE", 560, 140, [
      [229, 9, 20],
      [229, 9, 20],
      [229, 9, 20],
      [229, 9, 20],
    ]);
    const redOut = extractLogoFont({
      rgba: redRgba,
      width: 560,
      height: 140,
      titleCandidates: ["Dune"],
      locale: "en",
      options: { variant: "heading" },
    });
    expect(redOut.logoColor).toBe("#e50914");
    expect(redOut.logoCaseStyle).toBe("uppercase");
    expect(redOut.acceptedGlyphs.map((g) => g.char).sort()).toEqual(["D", "E", "N", "U"]);

    const multiRgba = makeLogoRgba("DUNE", 560, 140, [
      [229, 9, 20],
      [40, 140, 255],
      [245, 197, 24],
      [60, 210, 120],
    ]);
    const multiOut = extractLogoFont({
      rgba: multiRgba,
      width: 560,
      height: 140,
      titleCandidates: ["DUNE"],
      locale: "en",
      options: { variant: "heading" },
    });
    expect(multiOut.logoColors).toEqual(["#e50914", "#288cff", "#f5c518", "#3cd278"]);
    expect(multiOut.logoColorMode).toBe("per-letter");
    expect(multiOut.letterColors).toEqual({ D: "#e50914", U: "#288cff", N: "#f5c518", E: "#3cd278" });
  });

  it("handles multi-line logos without shifting letter baselines", () => {
    const width = 400;
    const height = 240;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const drawWord = (word: string, startY: number) => {
      const sub = makeLogoRgba(word, width, 110);
      for (let y = 0; y < 110; y++) {
        for (let x = 0; x < width; x++) {
          const sIdx = (y * width + x) * 4;
          if (sub[sIdx + 3] > 0) {
            const dIdx = ((startY + y) * width + x) * 4;
            rgba[dIdx] = sub[sIdx];
            rgba[dIdx + 1] = sub[sIdx + 1];
            rgba[dIdx + 2] = sub[sIdx + 2];
            rgba[dIdx + 3] = sub[sIdx + 3];
          }
        }
      }
    };
    drawWord("DU", 5);
    drawWord("NE", 120);

    const out = extractLogoFont({
      rgba,
      width,
      height,
      titleCandidates: ["DU NE"],
      locale: "en",
      options: { variant: "heading" },
    });
    expect(out.rowMetrics.length).toBe(2);
    expect(out.acceptedGlyphs.length).toBe(4);
  });
  it("keeps dark red ink and follows word boundaries even with uniform tracking", () => {
    const out = extractLogoFont({
      rgba: makeLogoRgba("DUNE", 560, 140, [[96, 8, 16], [96, 8, 16], [255, 255, 255], [255, 255, 255]]),
      width: 560, height: 140, titleCandidates: ["Du Ne"],
    });
    expect(out.logoColorMode).toBe("per-word");
    expect(out.logoColors).toEqual(["#600810", "#ffffff"]);
  });

  it("traces the cream ink on an opaque red badge, including the D counter", () => {
    const fixture = buildBenchmarkFixtures().find(f => f.id === "opaque_badge_drive")!;
    const out = extractLogoFont({ ...fixture, options: { variant: "heading" } });
    expect(out.headingRecommendation.eligible).toBe(true);
    expect(out.logoColor).toBe("#faf5eb");
    expect(out.acceptedGlyphs.find(g => g.char === "D")?.glyph.contours.length).toBeGreaterThan(1);
  });

  it("keeps differently colored ink together on a solid background", () => {
    const rgb: Array<[number, number, number]> = [[220, 12, 24], [245, 200, 40], [220, 12, 24], [50, 170, 245]];
    const rgba = makeLogoRgba("DUNE", 560, 140, rgb);
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) rgba.set([65, 65, 65, 255], i);
    }
    const out = extractLogoFont({ rgba, width: 560, height: 140, titleCandidates: ["Dune"] });
    expect(out.logoColors).toEqual(["#dc0c18", "#f5c828", "#dc0c18", "#32aaf5"]);
    expect(out.acceptedGlyphs).toHaveLength(4);
  });

  it("keeps the two halves of a stencil letter on one line", () => {
    const fixture = buildBenchmarkFixtures().find(f => f.id === "stencil_mash")!;
    const out = extractLogoFont({ ...fixture, options: { variant: "heading" } });
    expect(out.rowMetrics).toHaveLength(1);
    expect(out.acceptedGlyphs.map(g => g.char)).toEqual(Array.from("MASH"));
    for (const g of out.acceptedGlyphs) {
      const expected = fixture.expectedRegions.find(r => r.char === g.char)!;
      expect(Math.abs(g.sourceRegion.bbox.width - expected.bbox.width)).toBeLessThan(3);
      expect(Math.abs(g.sourceRegion.bbox.height - expected.bbox.height)).toBeLessThan(3);
    }
  });

  it("distinguishes lowercase and mixed artwork when the catalog uses title case", () => {
    for (const [id, title, style] of [
      ["detached_dots_alien", "Alien", "lowercase"],
      ["mixed_case_breaking", "Breaking", "mixed"],
    ]) {
      const fixture = buildBenchmarkFixtures().find(f => f.id === id)!;
      const out = extractLogoFont({ ...fixture, titleCandidates: [title], options: { variant: "heading" } });
      expect(out.logoCaseStyle).toBe(style);
      expect(out.titleUsed).toBe(fixture.visibleText);
    }
  });

  it("fits generated stems to thin and heavy ink and aligns both rows in the compiled font", async () => {
    // The smaller second line starts immediately beneath the first and shares its x coordinates.
    // Each outlined letter has a known stem width, including the deliberately undersized second letter.
    const generatedStems: number[] = [];
    for (const thickness of [3, 17]) {
      const width = 220, height = 160;
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (const [i, ch] of Array.from("DEUN").entries()) {
        const h = [80, 64, 30, 30][i], w = Math.round(h * 0.7);
        const stem = Math.max(1, Math.round(thickness * h / 80));
        const x0 = 18 + (i % 2) * 73, y0 = i < 2 ? 90 - h : 94;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const top = ch !== "U" && y < stem;
            const right = ch !== "E" && x >= w - stem;
            if (x < stem || right || top || y >= h - stem || (ch === "E" && Math.abs(y - h / 2) < stem / 2)) {
              rgba[((y0 + y) * width + x0 + x) * 4 + 3] = 255;
            }
          }
        }
      }
      const out = extractLogoFont({ rgba, width, height, titleCandidates: ["De Un"],
        requestedCharacters: "DEUNH", options: { variant: "heading" } });
      expect(out.rowMetrics).toHaveLength(2);
      expect(out.logoCaseStyle).toBe("uppercase");
      const project = createDefaultProject("StemTest");
      project.metrics = out.estimatedMetrics;
      project.glyphs = out.completion!.glyphs;
      const compiled = await compileFont(project, "ttf");
      const font = Font.create(compiled.bytes.slice().buffer, { type: "ttf" }).get();
      for (const ch of "DEUNH") {
        const g = font.glyf.find(g => g.unicode?.includes(ch.charCodeAt(0)))!;
        // Half an edge pixel on the 30px source row is about 12 font units.
        expect(Math.abs(g.yMin ?? Infinity)).toBeLessThanOrEqual(12);
        expect(Math.abs((g.yMax ?? 0) - project.metrics.capHeight)).toBeLessThanOrEqual(12);
      }
      // Intersect a horizontal scanline below H's crossbar in the serialized TTF.
      const h = font.glyf.find(g => g.unicode?.includes(72))!;
      const edges: number[] = [];
      for (const contour of h.contours ?? []) {
        contour.forEach((p, i) => {
          const q = contour[(i + 1) % contour.length];
          if ((p.y < 175) !== (q.y < 175)) edges.push(p.x + (q.x - p.x) * (175 - p.y) / (q.y - p.y));
        });
      }
      edges.sort((a, b) => a - b);
      expect(edges).toHaveLength(4);
      const stem = edges[1] - edges[0];
      expect(stem).toBeGreaterThan(0.65 * thickness * 700 / 80);
      expect(stem).toBeLessThan(1.4 * thickness * 700 / 80);
      generatedStems.push(stem);
    }
    expect(generatedStems[1] / generatedStems[0]).toBeGreaterThan(4);
  });

  it("detects horizontal yellow-to-white color gradients without random per-letter stops", () => {
    const gradColors: Array<[number, number, number]> = [
      [254, 254, 1],
      [254, 254, 65],
      [254, 254, 130],
      [254, 254, 195],
      [255, 255, 240],
      [255, 255, 253],
    ];
    const rgba = makeLogoRgba("DUNEIT", 640, 140, gradColors);
    const out = extractLogoFont({
      rgba,
      width: 640,
      height: 140,
      titleCandidates: ["DUNEIT"],
      requestedCharacters: "DUNEIT",
      options: { variant: "heading" },
    });
    expect(out.headingRecommendation.eligible).toBe(true);
    expect(out.logoColorMode).toBe("gradient");
    expect(out.logoGradient?.direction).toBe("horizontal");
    expect(out.logoGradient?.stops[0]).toBe("#fefe01");
    expect(out.logoGradient?.stops[1]).toBe("#fffffd");
  });

  it("extracts white foreground faces instead of semi-transparent dark drop shadows", () => {
    const width = 560;
    const height = 140;
    const rgba = makeLogoRgba("DUNE", width, height, [
      [255, 255, 255],
      [255, 255, 255],
      [255, 255, 255],
      [255, 255, 255],
    ]);
    // Add dark (#020202) semi-transparent drop shadow halos around opaque white strokes
    const copy = new Uint8ClampedArray(rgba);
    for (let y = 3; y < height; y++) {
      for (let x = 3; x < width; x++) {
        const dst = (y * width + x) * 4;
        if (rgba[dst + 3] === 0 && rgba[((y - 3) * width + (x - 3)) * 4 + 3] === 255) {
          copy[dst] = 2;
          copy[dst + 1] = 2;
          copy[dst + 2] = 2;
          copy[dst + 3] = 85;
        }
      }
    }
    const out = extractLogoFont({
      rgba: copy,
      width,
      height,
      titleCandidates: ["DUNE"],
      options: { variant: "heading" },
    });
    expect(out.headingRecommendation.eligible).toBe(true);
    expect(out.logoColor).toBe("#ffffff");
  });

  it("consolidates silver highlights and isolated edge background bleed into uniform color", () => {
    const metallicColors: Array<[number, number, number]> = [
      [253, 253, 254],
      [154, 187, 200],
      [253, 253, 254],
      [244, 105, 37], // isolated orange globe grazing one letter
      [154, 187, 200],
      [253, 253, 254],
    ];
    const rgba = makeLogoRgba("DUNEIT", 640, 140, metallicColors);
    const out = extractLogoFont({
      rgba,
      width: 640,
      height: 140,
      titleCandidates: ["DUN EIT"],
      options: { variant: "heading" },
    });
    expect(out.logoColorMode).toBe("uniform");
    expect(out.logoColors).toHaveLength(1);
  });

  it("preserves wide tracking via adaptive heading sidebearings", () => {
    const buildTracked = (gap: number) => {
      const width = 900;
      const height = 140;
      const rgba = new Uint8ClampedArray(width * height * 4);
      const cell = 12;
      const bmD = ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."];
      let curX = 20;
      for (let i = 0; i < 4; i++) {
        for (let gy = 0; gy < 7; gy++) {
          for (let gx = 0; gx < 5; gx++) {
            if (bmD[gy][gx] !== "#") continue;
            for (let py = 0; py < cell; py++) {
              for (let px = 0; px < cell; px++) {
                const idx = ((28 + gy * cell + py) * width + (curX + gx * cell + px)) * 4;
                rgba[idx] = rgba[idx + 1] = rgba[idx + 2] = rgba[idx + 3] = 255;
              }
            }
          }
        }
        curX += 5 * cell + gap;
      }
      return rgba;
    };

    const tightOut = extractLogoFont({
      rgba: buildTracked(8),
      width: 900,
      height: 140,
      titleCandidates: ["DDDD"],
      requestedCharacters: "DO",
      options: { variant: "heading" },
    });
    const wideOut = extractLogoFont({
      rgba: buildTracked(90),
      width: 900,
      height: 140,
      titleCandidates: ["DDDD"],
      requestedCharacters: "DO",
      options: { variant: "heading" },
    });
    const tightLsb = tightOut.completion?.glyphs["68"]?.metrics.leftSideBearing ?? 0;
    const wideLsb = wideOut.completion?.glyphs["68"]?.metrics.leftSideBearing ?? 0;
    expect(wideLsb).toBeGreaterThan(tightLsb + 40);
  });

  it("isolates overlapping orbital extensions without stealing enclosed letters or floating dots", () => {
    const width = 560;
    const height = 160;
    const rgba = makeLogoRgba("DUNE", width, height);
    // Shift "DUNE" down by 16px, paint a floating 9x9 planet dot at top (x=210, y=4),
    // and draw a thin orbital bar connected to 'D' that arches over 'U'.
    const shifted = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < 140; y++) {
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 4;
        if (rgba[s + 3] === 0) continue;
        const d = ((y + 16) * width + x) * 4;
        shifted[d] = shifted[d + 1] = shifted[d + 2] = shifted[d + 3] = 255;
      }
    }
    const fillRect = (x0: number, y0: number, rw: number, rh: number) => {
      for (let y = y0; y < y0 + rh; y++) {
        for (let x = x0; x < x0 + rw; x++) {
          const i = (y * width + x) * 4;
          shifted[i] = shifted[i + 1] = shifted[i + 2] = shifted[i + 3] = 255;
        }
      }
    };
    // Floating dot at top + vertical riser on D connecting to an orbital arc above U
    fillRect(210, 4, 9, 9);
    fillRect(92, 16, 8, 28);
    fillRect(92, 16, 130, 6);

    const out = extractLogoFont({
      rgba: shifted,
      width,
      height,
      titleCandidates: ["DUNE"],
      requestedCharacters: "DUNE",
      options: { variant: "heading" },
    });
    expect(out.acceptedGlyphs.map((g) => g.char)).toEqual(["D", "U", "N", "E"]);
    const uRegion = out.acceptedGlyphs.find((g) => g.char === "U")!.sourceRegion;
    expect(uRegion.bbox.y).toBeGreaterThanOrEqual(40);
    // Non-rectangular ownership keeps U's contour pixels clean (not overwritten by D's orbital bar)
    const dGlyph = out.acceptedGlyphs.find((g) => g.char === "D")!.glyph;
    expect(dGlyph.contours.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps companion heading colors readable without altering brand reds and upgrades TMDB w500 URLs", () => {
    expect(adjustCompanionHeadingColor("#870c24", "dark")).toBe("#870c24");
    expect(adjustCompanionHeadingColor("#221f1f", "dark")).not.toBe("#221f1f");
    expect(needsLightBackdropShadow("#ffffff", "light")).toBe(true);
    expect(needsLightBackdropShadow("#ffffff", "dark")).toBe(false);
    expect(buildTmdbHiResUrl("https://image.tmdb.org/t/p/w500/abc123.png")).toBe(
      "https://image.tmdb.org/t/p/original/abc123.png",
    );
    expect(buildTmdbHiResUrl("https://image.tmdb.org/t/p/original/abc123.png")).toBeNull();
  });
});
