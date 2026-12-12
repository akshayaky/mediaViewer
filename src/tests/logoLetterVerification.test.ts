import { describe, expect, it } from "vitest";
import { compileFont, extractLogoFont } from "@pfs/logo-engine";
import { createDefaultProject } from "@pfs/schema";
import {
  assignmentInkIoU, flattenTtfContours, isInsideNonZero, parseTtfBuffer,
} from "../../studio/packages/logo-engine/src/benchmark/independentEval";

// Independent thick block lettering. No system fonts, network or engine
// blueprints are used to generate the evidence.
function blockWord(text: string, outline = false, small = "") {
  const width = 36 + 100 * text.length, height = 136;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (const [i, ch] of Array.from(text).entries()) {
    const scale = small.includes(ch) ? 0.31 : 1;
    const inside = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= 80 || y >= 100) return false;
      switch (ch) {
        case "H": return x < 21 || x >= 59 || Math.abs(y - 50) < 10;
        case "A": return Math.abs(x - 40) <= 12 + 0.28 * y &&
          (Math.abs(x - 40) >= 0.28 * y - 9 || (y >= 60 && y <= 76));
        case "N": return x < 21 || x >= 59 || Math.abs(x - 10 - y * 0.6) <= 12;
        case "E": return x < 22 || y < 20 || y >= 80 || (x < 66 && Math.abs(y - 50) < 10);
        case "L": return x < 22 || y >= 80;
        case "T": return Math.abs(x - 40) < 12 || y < 20;
        case "B": return x < 20 || x >= 60 || y < 18 || y >= 82 || Math.abs(y - 50) < 9;
        case "O": return x < 20 || x >= 60 || y < 20 || y >= 80;
        case "D": return (x < 21 || x >= 59 || y < 20 || y >= 80) && x + Math.abs(y - 50) < 116;
        case "R": return x < 20 || y < 19 || (y < 55 && x >= 60) ||
          (y >= 42 && y < 60) || (y >= 52 && Math.abs(x - y + 29) < 11);
        default: throw new Error("Missing test glyph " + ch);
      }
    };
    for (let py = 0; py < 100; py++) {
      for (let px = 0; px < 80; px++) {
        const x = px / scale, y = 100 - (100 - py) / scale;
        if (!inside(x, y)) continue;
        if (outline && inside(x - 4, y) && inside(x + 4, y) &&
            inside(x, y - 4) && inside(x, y + 4)) continue;
        const pos = 4 * ((py + 18) * width + 18 + i * 100 + px);
        rgba.fill(255, pos, pos + 4);
      }
    }
  }
  return {
    width, height, rgba, titleCandidates: [text], requestedCharacters: "HELLO Q0",
    options: { variant: "heading" as const },
  };
}

describe("Logo verification before heading generation", () => {
  it("uses ink to choose between titles with identical bounding box priors", () => {
    const input = blockWord("HAND");
    for (const titleCandidates of [["HNAD", "HAND"], ["HAND", "HNAD"]]) {
      const result = extractLogoFont({ ...input, titleCandidates });
      expect(result.titleUsed).toBe("HAND");
      expect(result.headingRecommendation.eligible).toBe(true);
    }
    const swapped = extractLogoFont({ ...input, titleCandidates: ["HNAD"] });
    expect(swapped.rejectionReasons).toContain("TITLE_MISMATCH");
    expect(swapped.acceptedGlyphs.map(g => g.char)).toEqual(["H", "D"]);
    const wrong = extractLogoFont({ ...input, titleCandidates: ["SURE"] });
    expect(wrong.headingRecommendation.eligible).toBe(false);
    expect(wrong.acceptedGlyphs).toHaveLength(0);
  });

  it("prefers repeated clean strokes over a damaged first copy", () => {
    const input = blockWord("HEHDLH");
    // Partially fill the top of the first H without changing its bounds.
    for (let y = 18; y < 52; y++) {
      const start = (y * input.width + 18) * 4;
      input.rgba.fill(255, start, start + 80 * 4);
    }
    const out = extractLogoFont(input);
    const h = out.acceptedGlyphs.find(g => g.char === "H")!;
    expect(h.evidenceCount).toBe(3);
    expect(h.sourceRegion.bbox.x).toBeGreaterThan(100);
  });

  it("rebuilds ambiguous letters when enough verified evidence remains", () => {
    const result = extractLogoFont({ ...blockWord("HANDEL"), titleCandidates: ["HNADEL"], requestedCharacters: "HANDEL" });
    expect(result.headingRecommendation.eligible).toBe(true);
    for (const ch of "AN") {
      expect(result.provenanceByChar[ch]).toMatch(/^(adapted|procedural)$/);
    }
    for (const ch of "HDEL") expect(result.provenanceByChar[ch]).toBe("traced");
  });

  it("accepts a small initial independently of the completion route", () => {
    const input = blockWord("HANDLE", false, "H");
    for (const requestedCharacters of [undefined, "TOP CAST"]) {
      const result = extractLogoFont({ ...input, requestedCharacters });
      expect(result.headingRecommendation.eligible).toBe(true);
      const heights = result.acceptedGlyphs.map(g => g.sourceRegion.bbox.height);
      expect(Math.max(...heights) / Math.min(...heights)).toBeGreaterThan(2.8);
    }
  });

  it.each([["HELT", true], ["BORD", true], ["BORD", false]] as const)(
    "preserves stroke fill in compiled %s (outline %s)", async (text, outline) => {
      const result = extractLogoFont(blockWord(text, outline));
      expect(result.headingRecommendation.eligible).toBe(true);
      const project = createDefaultProject("FillTest");
      project.metrics = result.estimatedMetrics;
      project.glyphs = result.completion!.glyphs;
      const font = parseTtfBuffer((await compileFont(project, "ttf")).bytes);
      for (const ch of "HLOQ0") {
        const glyph = font.byUnicode.get(ch.charCodeAt(0))!;
        const polygons = flattenTtfContours(glyph.contours);
        const y = glyph.yMin + (glyph.yMax - glyph.yMin) * 0.72;
        let runs = 0, inside = false;
        for (let x = glyph.xMin; x <= glyph.xMax; x++) {
          const next = isInsideNonZero(x, y, polygons);
          if (next && !inside) runs++;
          inside = next;
        }
        expect(runs, ch).toBe((ch === "L" ? 1 : 2) * (outline ? 2 : 1));
      }
    },
  );

  it("distinguishes different owned pixels inside identical bounds", () => {
    const box = { x: 1, y: 1, width: 2, height: 2 };
    const truth = Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0, 1);
    expect(assignmentInkIoU(Uint8Array.of(1, 0, 0, 1), box, truth, 3)).toBe(1);
    expect(assignmentInkIoU(Uint8Array.of(0, 1, 1, 0), box, truth, 3)).toBe(0);
    const input = blockWord("HAND");
    const out = extractLogoFont({ ...input, options: { ...input.options, includeRegionInk: true } });
    const h = out.acceptedGlyphs.find(g => g.char === "H")!.sourceRegion;
    expect(out.regionInk![h.id].length).toBe(h.bbox.width * h.bbox.height);
    expect(out.regionInk![h.id][40]).toBe(0);
  });
});
