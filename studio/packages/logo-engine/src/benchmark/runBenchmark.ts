import { extractLogoFont } from "../index.js";
import { buildBenchmarkFixtures, type BenchmarkFixture } from "./fixtures.js";
import { runLegacyImporter } from "./legacyImporter.js";
import { runMouseDrawnRegression } from "./mouseDrawnRegression.js";

function bboxIoU(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function evaluateAssignments(
  expected: BenchmarkFixture["expectedRegions"],
  predicted: Array<{ char: string; bbox: { x: number; y: number; width: number; height: number } }>,
): { precision: number; recall: number; matched: number; totalPred: number; totalGt: number } {
  const gtUsed = new Set<number>();
  let matched = 0;

  for (const p of predicted) {
    let bestGt = -1;
    let bestIoU = 0.25;
    for (let i = 0; i < expected.length; i++) {
      if (gtUsed.has(i)) continue;
      if (expected[i].char === p.char) {
        const iou = bboxIoU(p.bbox, expected[i].bbox);
        if (iou > bestIoU) {
          bestIoU = iou;
          bestGt = i;
        }
      }
    }
    if (bestGt >= 0) {
      gtUsed.add(bestGt);
      matched++;
    }
  }

  return {
    precision: predicted.length > 0 ? matched / predicted.length : 0,
    recall: expected.length > 0 ? matched / expected.length : 0,
    matched,
    totalPred: predicted.length,
    totalGt: expected.length,
  };
}

function main() {
  const fixtures = buildBenchmarkFixtures();
  console.log("=== Veyview / Studio Logo-to-Font Baseline Benchmark ===");
  console.log(`Fixtures: ${fixtures.length} (tune=${fixtures.filter((f) => f.split === "tune").length}, holdout=${fixtures.filter((f) => f.split === "holdout").length})\n`);

  let legacyMatchedSum = 0;
  let legacyPredSum = 0;
  let legacyGtSum = 0;
  let newMatchedSum = 0;
  let newPredSum = 0;
  let newGtSum = 0;
  const allIoUs: number[] = [];

  for (const fx of fixtures) {
    const legacy = runLegacyImporter(fx.rgba, fx.width, fx.height, fx.titleCandidates[0] ?? "");
    const legacyEval = evaluateAssignments(fx.expectedRegions, legacy.assignedChars);

    const t0 = performance.now();
    const engineOut = extractLogoFont({
      rgba: fx.rgba,
      width: fx.width,
      height: fx.height,
      titleCandidates: fx.titleCandidates,
      locale: "en",
      requestedCharacters: "Overview & Synopsis Top Cast Members Seasons Episode Guide (0123456789) é",
      options: { variant: "heading" },
    });
    const engineMs = performance.now() - t0;

    const newPreds = engineOut.sourceRegions
      .filter((r) => r.status === "accepted" && r.assignedChar)
      .map((r) => ({ char: r.assignedChar, bbox: r.bbox }));
    const newEval = evaluateAssignments(fx.expectedRegions, newPreds);

    legacyMatchedSum += legacyEval.matched;
    legacyPredSum += legacyEval.totalPred;
    legacyGtSum += legacyEval.totalGt;

    newMatchedSum += newEval.matched;
    newPredSum += newEval.totalPred;
    newGtSum += newEval.totalGt;
    for (const g of engineOut.acceptedGlyphs) {
      if (typeof g.silhouetteIoU === "number") allIoUs.push(g.silhouetteIoU);
    }

    const headingOk = engineOut.headingRecommendation.eligible === fx.expectHeadingEligible;
    const route = engineOut.completion?.routeReport.winningRoute ?? "none";
    const unsup = engineOut.completion?.unsupportedChars.length ?? 0;
    console.log(
      `[${fx.split.toUpperCase()}] ${fx.id.padEnd(26)} | ` +
        `Legacy: ${(legacyEval.precision * 100).toFixed(0)}%P/${(legacyEval.recall * 100).toFixed(0)}%R (${legacy.durationMs.toFixed(1)}ms) | ` +
        `Engine: ${(newEval.precision * 100).toFixed(0)}%P/${(newEval.recall * 100).toFixed(0)}%R (${engineMs.toFixed(1)}ms, ${engineOut.maskStrategy}, route=${route}, unsup=${unsup}, head=${headingOk ? "OK" : "MISMATCH"})`,
    );
  }

  console.log("\n--- Summary ---");
  console.log(
    `Legacy Importer : Precision=${((legacyMatchedSum / Math.max(1, legacyPredSum)) * 100).toFixed(1)}%  Recall=${((legacyMatchedSum / Math.max(1, legacyGtSum)) * 100).toFixed(1)}%`,
  );
  allIoUs.sort((a, b) => a - b);
  const medIoU = allIoUs.length > 0 ? allIoUs[Math.floor(allIoUs.length / 2)] : 0;
  console.log(
    `New Logo Engine : Precision=${((newMatchedSum / Math.max(1, newPredSum)) * 100).toFixed(1)}%  Recall=${((newMatchedSum / Math.max(1, newGtSum)) * 100).toFixed(1)}%  Median Silhouette IoU=${medIoU.toFixed(3)}`,
  );

  const mouseReg = runMouseDrawnRegression();
  console.log(`\nMouse-Drawn Regression Fixture: ${mouseReg.details}`);
  if (!mouseReg.passed) process.exitCode = 1;
}

main();
