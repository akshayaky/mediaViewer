import { createDefaultProject, type PFSProject } from "@pfs/schema";
import { processStrokesToDualGlyph } from "@pfs/vector-utils";
import { extractDualStyleDNA, buildComponentBank, generateDualAlphabet } from "@pfs/core-engine";

/**
 * Saved mouse-drawn .pfs.json regression fixture.
 * Ensures Milestone A-D changes never break mouse-drawn project loading or reconstruction.
 */
export function runMouseDrawnRegression(): {
  passed: boolean;
  details: string;
} {
  const project: PFSProject = createDefaultProject("MouseRegressionFixture");
  const now = Date.now();

  const strokesA = [
    {
      id: "s1",
      baseWidth: 28,
      points: [
        { x: 120, y: 520, pressure: 0.5, timestamp: now },
        { x: 250, y: 120, pressure: 0.5, timestamp: now + 20 },
        { x: 380, y: 520, pressure: 0.5, timestamp: now + 40 },
      ],
    },
    {
      id: "s2",
      baseWidth: 26,
      points: [
        { x: 170, y: 360, pressure: 0.5, timestamp: now + 60 },
        { x: 330, y: 360, pressure: 0.5, timestamp: now + 80 },
      ],
    },
  ];

  const dualA = processStrokesToDualGlyph(
    strokesA,
    600,
    600,
    project.metrics.ascender,
    project.metrics.descender,
    { char: "A", brushSize: 28 },
  );

  project.glyphs["65"] = {
    unicode: 65,
    char: "A",
    origin: "user_drawn",
    locked: true,
    confidence: 1.0,
    rulesApplied: [],
    rawStrokes: strokesA,
    contours: [],
    metrics: { advanceWidth: 620, leftSideBearing: 40, rightSideBearing: 40 },
  };

  // Serialize & deserialize to verify .pfs.json round-trip
  const roundTripped = JSON.parse(JSON.stringify(project)) as PFSProject;
  const dna = extractDualStyleDNA([dualA], roundTripped.metrics);
  const bank = buildComponentBank([dualA]);
  const generated = generateDualAlphabet(dna, bank, [dualA], roundTripped.metrics, ["upper"]);

  const ok =
    roundTripped.glyphs["65"]?.origin === "user_drawn" &&
    roundTripped.glyphs["65"]?.rawStrokes.length === 2 &&
    generated.length === 26 &&
    generated.every((g) => g.contours.length > 0);

  return {
    passed: ok,
    details: ok
      ? `OK (preserved user_drawn 'A' with ${roundTripped.glyphs["65"].rawStrokes.length} rawStrokes, reconstructed ${generated.length} glyphs)`
      : "FAILED mouse-drawn regression check",
  };
}
