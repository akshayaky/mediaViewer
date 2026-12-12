import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PNG } from "pngjs";
import { createDefaultProject } from "@pfs/schema";
import { compileFont, extractLogoFont } from "../index.js";
import {
  BENCHMARK_SEED,
  DEFAULT_HEADING_CHARSET,
  HEADING_PHRASES,
  measureWarmLatencyMs,
  parseTtfBuffer,
  REFERENCE_FONTS,
  renderTtfPhraseStrip,
  renderTtfWordToRgba,
  runIndependentEvaluation,
  runInternalDiagnostics,
} from "./independentEval.js";

function loadLocalFontBuffers(fontDir: string): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  for (const spec of REFERENCE_FONTS) {
    const fullPath = path.join(fontDir, spec.file);
    if (fs.existsSync(fullPath)) {
      map.set(spec.file, new Uint8Array(fs.readFileSync(fullPath)));
    }
  }
  return map;
}

function writePngRgba(filePath: string, rgba: Uint8ClampedArray | Uint8Array, width: number, height: number) {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

function compositeVerticalStack(
  strips: Array<{ rgba: Uint8ClampedArray; width: number; height: number }>,
  bgRgba: [number, number, number, number] = [18, 20, 26, 255],
  gapY: number = 8,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const width = Math.max(1, ...strips.map((s) => s.width));
  const height = strips.reduce((s, x) => s + x.height, 0) + Math.max(0, strips.length - 1) * gapY;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = bgRgba[0];
    rgba[i * 4 + 1] = bgRgba[1];
    rgba[i * 4 + 2] = bgRgba[2];
    rgba[i * 4 + 3] = bgRgba[3];
  }
  let curY = 0;
  for (const st of strips) {
    for (let y = 0; y < st.height; y++) {
      for (let x = 0; x < st.width; x++) {
        const sIdx = (y * st.width + x) * 4;
        const dIdx = ((curY + y) * width + x) * 4;
        const a = st.rgba[sIdx + 3] / 255;
        if (a <= 0) continue;
        rgba[dIdx] = Math.round(rgba[dIdx] * (1 - a) + st.rgba[sIdx] * a);
        rgba[dIdx + 1] = Math.round(rgba[dIdx + 1] * (1 - a) + st.rgba[sIdx + 1] * a);
        rgba[dIdx + 2] = Math.round(rgba[dIdx + 2] * (1 - a) + st.rgba[sIdx + 2] * a);
        rgba[dIdx + 3] = 255;
      }
    }
    curY += st.height + gapY;
  }
  return { rgba, width, height };
}

export async function generateComparisonSheet(
  fontBuffers: Map<string, Uint8Array>,
  outDir: string,
  split: "tune" | "reserved" | "all",
  label: string,
): Promise<string> {
  fs.mkdirSync(outDir, { recursive: true });
  const specs = REFERENCE_FONTS.filter((f) => split === "all" || f.split === split);
  const rowsHtml: string[] = [];

  for (const spec of specs) {
    const buf = fontBuffers.get(spec.file);
    if (!buf) continue;
    const refFace = parseTtfBuffer(buf);
    const sourceWord = spec.id === "bodoni_mt" ? "MOTOR" : spec.id === "times_italic" ? "Silver" : "HAND";
    const unseenWord = spec.id === "bodoni_mt" ? "CLASH" : spec.id === "times_italic" ? "Gotham" : "VEX SPOT";
    const rendered = renderTtfWordToRgba(refFace, sourceWord, 96);
    const out = extractLogoFont({
      rgba: rendered.rgba,
      width: rendered.width,
      height: rendered.height,
      titleCandidates: [sourceWord],
      locale: "en",
      requestedCharacters: DEFAULT_HEADING_CHARSET,
      options: { variant: "heading" },
    });

    const srcFile = `${label}_${spec.id}_src.png`;
    writePngRgba(path.join(outDir, srcFile), rendered.rgba, rendered.width, rendered.height);

    let compImgFile = "";
    let refImgFile = "";
    let themeImgFile = "";
    if (out.headingRecommendation.eligible && out.completion) {
      const project = createDefaultProject(`Sheet_${spec.id}`);
      project.metrics = out.estimatedMetrics;
      project.glyphs = out.completion.glyphs;
      const compiled = await compileFont(project, "ttf");
      if (compiled.validation.valid) {
        const compFace = parseTtfBuffer(compiled.bytes);
        const applyCase = (s: string) =>
          out.logoCaseStyle === "uppercase"
            ? s.toUpperCase()
            : out.logoCaseStyle === "lowercase"
              ? s.toLowerCase()
              : s;

        const stripsRef = [
          renderTtfPhraseStrip(refFace, applyCase(unseenWord), 28, [255, 255, 255, 255], [18, 20, 26, 255], 54),
          ...HEADING_PHRASES.slice(0, 3).map((p) =>
            renderTtfPhraseStrip(refFace, applyCase(p), 22, [225, 230, 240, 255], [18, 20, 26, 255], 44),
          ),
        ];
        const refStack = compositeVerticalStack(stripsRef);
        refImgFile = `${label}_${spec.id}_ref.png`;
        writePngRgba(path.join(outDir, refImgFile), refStack.rgba, refStack.width, refStack.height);

        const stripsComp = [
          renderTtfPhraseStrip(compFace, applyCase(unseenWord), 28, [255, 255, 255, 255], [18, 20, 26, 255], 54),
          ...HEADING_PHRASES.slice(0, 3).map((p) =>
            renderTtfPhraseStrip(compFace, applyCase(p), 22, [225, 230, 240, 255], [18, 20, 26, 255], 44),
          ),
        ];
        const compStack = compositeVerticalStack(stripsComp);
        compImgFile = `${label}_${spec.id}_comp.png`;
        writePngRgba(path.join(outDir, compImgFile), compStack.rgba, compStack.width, compStack.height);

        // Theme-colored enlarged inspection strip
        const themeStrip = renderTtfPhraseStrip(
          compFace,
          applyCase("Overview & Synopsis"),
          24,
          [245, 197, 24, 255],
          [26, 22, 32, 255],
          48,
        );
        themeImgFile = `${label}_${spec.id}_theme.png`;
        writePngRgba(path.join(outDir, themeImgFile), themeStrip.rgba, themeStrip.width, themeStrip.height);
      }
    }

    const tracedChars = out.acceptedGlyphs.map((g) => g.char).join("");
    const route = out.completion?.routeReport.winningRoute ?? "fallback";
    rowsHtml.push(`
      <div style="border:1px solid #334;padding:12px;margin:12px 0;background:#111318;color:#eee;font-family:sans-serif">
        <h3>${spec.label} (${spec.style}) — source="${sourceWord}" → unseen="${unseenWord}" | route=${route} | traced=[${tracedChars}]</h3>
        <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start">
          <div><div>Source Logo</div><img src="${srcFile}" style="background:#000;max-height:90px"/></div>
          <div><div>Reference TTF</div>${refImgFile ? `<img src="${refImgFile}"/>` : "N/A"}</div>
          <div><div>Compiled TTF (${label})</div>${compImgFile ? `<img src="${compImgFile}"/>` : "FALLBACK"}</div>
          <div><div>Theme Accent</div>${themeImgFile ? `<img src="${themeImgFile}"/>` : "N/A"}</div>
        </div>
      </div>
    `);
  }

  const htmlPath = path.join(outDir, `comparison_${label}.html`);
  fs.writeFileSync(
    htmlPath,
    `<!doctype html><html><body style="background:#0a0b0e;color:#eee;margin:20px"><h1>Veyview Companion Font Sheet (${label})</h1>${rowsHtml.join("\n")}</body></html>`,
  );
  return htmlPath;
}

async function main() {
  const split = (process.env.EVAL_SPLIT as "tune" | "reserved" | "all" | undefined) ?? "tune";
  const fontDir = process.env.FONT_DIR ?? "C:/Windows/Fonts";
  const savePath = process.env.SAVE_BASELINE_JSON;
  const sheetDir = process.env.SHEET_DIR;
  const sheetLabel = process.env.SHEET_LABEL ?? "run";
  const quiet = process.env.QUIET_RESERVED === "1";

  const fontBuffers = loadLocalFontBuffers(fontDir);
  const report = await runIndependentEvaluation(fontBuffers, split);
  const diag = split === "tune" || split === "all" ? runInternalDiagnostics(fontBuffers) : null;
  const latency = split === "tune" || split === "all" ? measureWarmLatencyMs(fontBuffers, 12) : null;

  const envInfo = {
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    node: process.version,
    fontDir,
    timestamp: new Date().toISOString(),
    seed: BENCHMARK_SEED,
    rerunCommand:
      `node --input-type=module -e "import {createServer} from 'vite'; const server = await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}}); try {await server.ssrLoadModule('/studio/packages/logo-engine/src/benchmark/runIndependentEval.ts')} finally {await server.close()}"`,
  };

  if (savePath) {
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, JSON.stringify({ envInfo, report, diag, latency }, null, 2));
  }

  if (sheetDir) {
    const htmlPath = await generateComparisonSheet(fontBuffers, sheetDir, split, sheetLabel);
    console.log(`Comparison sheet written: ${htmlPath}`);
  }

  if (quiet) {
    console.log(
      `Saved ${split} baseline to ${savePath} (families=${report.familySummaries.length}, cases=${report.cases.length})`,
    );
    return;
  }

  console.log(`=== Veyview Independent Typography Evaluation (split=${split}, engine=${report.engineVersion}) ===`);
  console.log(`Environment: ${envInfo.platform} (${envInfo.arch}), Node ${envInfo.node}, Seed=${BENCHMARK_SEED}`);
  if (report.missingFonts.length > 0) {
    console.log(`Missing fonts: ${report.missingFonts.join(", ")}`);
  }
  console.log("");

  for (const f of report.familySummaries) {
    console.log(
      `[${f.split.toUpperCase()}] ${f.label.padEnd(24)} (${f.style.padEnd(20)}) | ` +
        `UnseenIoU=${f.medianUnseenIoU.toFixed(3)} (shape=${f.medianUnseenShapeIoU.toFixed(3)}) | ` +
        `ContourDist=${f.medianContourDist.toFixed(3)} | AdvErr=${f.medianAdvErr.toFixed(3)} | ` +
        `ObsIoU=${f.medianObservedIoU.toFixed(3)} | Assign=${(f.assignmentPrecision * 100).toFixed(0)}%P/${(f.assignmentRecall * 100).toFixed(0)}%R | ` +
        `FB=${f.fallbackCount} Miss=${f.missingCount} lsbErr=${f.lsbMismatchCount}` +
        (f.worstCase ? ` | worst=${f.worstCase.caseId}:${f.worstCase.char}(${f.worstCase.iou.toFixed(3)})` : ""),
    );
  }

  console.log("\n--- Independent Summary ---");
  console.log(`Mean Family-Median Unseen Ink IoU : ${report.meanFamilyMedianUnseenIoU.toFixed(4)}`);
  console.log(`Mean Family-Median Shape-Only IoU : ${report.meanFamilyMedianShapeIoU.toFixed(4)}`);
  console.log(`Mean Family-Median Contour Dist   : ${report.meanFamilyMedianContourDist.toFixed(4)} capH`);
  console.log(`Mean Family-Median Advance Error  : ${report.meanFamilyMedianAdvErr.toFixed(4)} capH`);
  console.log(`Fallbacks=${report.totalFallbacks}/${report.cases.length}  MissingGlyphs=${report.totalMissingGlyphs}  FalseAcceptances=${report.falseAcceptances}/${report.negativeControls.length}`);

  if (diag) {
    console.log("\n--- Separate Internal Diagnostics ---");
    console.log(`Permutation instability : ${diag.permutationChangedCount}/${diag.permutationTotalCases} fixtures changed under cyclic rotation`);
    for (const p of diag.permutationDetails.filter((d) => d.changed)) {
      console.log(`  - ${p.id}: routes=[${Array.from(new Set(p.routes)).join(",")}] widths=[${Array.from(new Set(p.widths)).join(",")}]`);
    }
    console.log(`Empty ComponentBanks    : ${diag.emptyComponentBanks}/${diag.permutationTotalCases} (total harvested parts=${diag.totalComponentBankParts})`);
    console.log(`Internal LOO mean IoU   : ${diag.internalLooMeanIoU.toFixed(4)} (n=${diag.internalLooCount})`);
    console.log(`Ink-owned 'i' IoU       : ${diag.inkOwnedAssignmentRate.toFixed(4)}`);
  }

  if (latency) {
    console.log(`\nWarmed Latency (n=${latency.sampleCount}, DEFAULT_HEADING_CHARSET): median=${latency.medianMs.toFixed(1)}ms, p95=${latency.p95Ms.toFixed(1)}ms`);
  }
}

await main();
