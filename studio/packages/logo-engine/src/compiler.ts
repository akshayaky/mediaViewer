import type { BezierCommand, PFSProject, VectorContour } from "@pfs/schema";

export type BrowserFontFormat = "ttf" | "woff2" | "woff" | "svg";

export interface FontCompilerValidation {
  valid: boolean;
  glyphCount: number;
  warnings: string[];
  unsupportedFeatures: string[];
}

export interface CompiledFontResult {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  format: BrowserFontFormat;
  validation: FontCompilerValidation;
}

interface TtfPoint {
  x: number;
  y: number;
  onCurve: boolean;
}

/**
 * Convert a single cubic Bézier (p0, c1, c2, p3) to quadratic Bézier segments
 * within explicit geometric error tolerance `maxErr` (in font units).
 */
function cubicSegmentToQuadratics(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  maxErr: number = 1.5,
  depth: number = 0,
): Array<{ cx: number; cy: number; ex: number; ey: number }> {
  // Distance between cubic midpoint and best quadratic approximation midpoint:
  // For cubic P(0.5) = (p0 + 3*c1 + 3*c2 + p3)/8,
  // optimal single quad control point Q = (3*(c1+c2) - (p0+p3)) / 4,
  // error vector = (p3 - 3*c2 + 3*c1 - p0) / 8 (scaled by 1/4 for max bound).
  const exVec = x3 - 3 * x2 + 3 * x1 - x0;
  const eyVec = y3 - 3 * y2 + 3 * y1 - y0;
  const err = Math.hypot(exVec, eyVec) / 18.0;

  if (err <= maxErr || depth >= 5) {
    const qx = (3 * (x1 + x2) - (x0 + x3)) * 0.25;
    const qy = (3 * (y1 + y2) - (y0 + y3)) * 0.25;
    return [{ cx: Math.round(qx), cy: Math.round(qy), ex: Math.round(x3), ey: Math.round(y3) }];
  }

  // De Casteljau split at t = 0.5
  const m01x = (x0 + x1) * 0.5;
  const m01y = (y0 + y1) * 0.5;
  const m12x = (x1 + x2) * 0.5;
  const m12y = (y1 + y2) * 0.5;
  const m23x = (x2 + x3) * 0.5;
  const m23y = (y2 + y3) * 0.5;
  const m012x = (m01x + m12x) * 0.5;
  const m012y = (m01y + m12y) * 0.5;
  const m123x = (m12x + m23x) * 0.5;
  const m123y = (m12y + m23y) * 0.5;
  const mx = (m012x + m123x) * 0.5;
  const my = (m012y + m123y) * 0.5;

  return [
    ...cubicSegmentToQuadratics(x0, y0, m01x, m01y, m012x, m012y, mx, my, maxErr, depth + 1),
    ...cubicSegmentToQuadratics(mx, my, m123x, m123y, m23x, m23y, x3, y3, maxErr, depth + 1),
  ];
}

/**
 * Convert VectorContour[] (M/L/C/Q/Z) into TrueType quadratic point rings.
 */
export function contoursToTtfPoints(
  contours: readonly VectorContour[],
  maxCubicError: number = 1.5,
): TtfPoint[][] {
  const result: TtfPoint[][] = [];

  for (const contour of contours) {
    const pts: TtfPoint[] = [];
    let cx = 0;
    let cy = 0;

    for (const cmd of contour.commands as readonly BezierCommand[]) {
      if (cmd.type === "M") {
        cx = Math.round(cmd.values[0]);
        cy = Math.round(cmd.values[1]);
        pts.push({ x: cx, y: cy, onCurve: true });
      } else if (cmd.type === "L") {
        cx = Math.round(cmd.values[0]);
        cy = Math.round(cmd.values[1]);
        pts.push({ x: cx, y: cy, onCurve: true });
      } else if (cmd.type === "Q") {
        const qx = Math.round(cmd.values[0]);
        const qy = Math.round(cmd.values[1]);
        const ex = Math.round(cmd.values[2]);
        const ey = Math.round(cmd.values[3]);
        pts.push({ x: qx, y: qy, onCurve: false });
        pts.push({ x: ex, y: ey, onCurve: true });
        cx = ex;
        cy = ey;
      } else if (cmd.type === "C") {
        const quads = cubicSegmentToQuadratics(
          cx,
          cy,
          cmd.values[0],
          cmd.values[1],
          cmd.values[2],
          cmd.values[3],
          cmd.values[4],
          cmd.values[5],
          maxCubicError,
        );
        for (const q of quads) {
          pts.push({ x: q.cx, y: q.cy, onCurve: false });
          pts.push({ x: q.ex, y: q.ey, onCurve: true });
        }
        cx = Math.round(cmd.values[4]);
        cy = Math.round(cmd.values[5]);
      }
    }

    // Remove duplicate closing point if identical to start
    if (
      pts.length >= 2 &&
      pts[0].onCurve &&
      pts[pts.length - 1].onCurve &&
      pts[0].x === pts[pts.length - 1].x &&
      pts[0].y === pts[pts.length - 1].y
    ) {
      pts.pop();
    }

    if (pts.length >= 3) {
      result.push(pts);
    }
  }

  return result;
}

/**
 * Inspect a PFSProject before browser compilation to surface unsupported features.
 */
export function detectUnsupportedFeatures(
  project: PFSProject,
  _format: BrowserFontFormat,
): string[] {
  const unsupported: string[] = [];
  if (project.opentype?.enableLigatures && (project.opentype.ligatures?.length ?? 0) > 0) {
    unsupported.push("GSUB ligature substitution tables are omitted in browser SFNT export");
  }
  if (project.opentype?.enableContextualAlternates) {
    unsupported.push("GSUB contextual alternates (calt) are omitted in browser SFNT export");
  }
  return unsupported;
}

let woff2InitPromise: Promise<void> | null = null;

/**
 * Shared browser font compiler adapter using fonteditor-core.
 * Lazy-loads fonteditor-core (and WOFF2 WASM only when `format === "woff2"`).
 */
export async function compileFont(
  project: PFSProject,
  format: BrowserFontFormat = "ttf",
): Promise<CompiledFontResult> {
  const fe = await import("fonteditor-core");
  const { Font } = fe;

  if (format === "woff2") {
    if (!woff2InitPromise) {
      woff2InitPromise = (async () => {
        const w2 = (fe as unknown as { woff2?: { init?: () => Promise<void> } }).woff2;
        if (w2 && typeof w2.init === "function") {
          await w2.init();
        }
      })();
    }
    await woff2InitPromise;
  }

  const m = project.metrics;
  const font = Font.create();
  const ttfObj = font.get();

  ttfObj.head.unitsPerEm = m.unitsPerEm || 1000;
  ttfObj.head.yMin = m.descender ?? -200;
  ttfObj.head.yMax = m.ascender ?? 800;

  ttfObj.hhea.ascent = m.ascender ?? 800;
  ttfObj.hhea.descent = m.descender ?? -200;
  ttfObj.hhea.lineGap = 0;

  if (ttfObj["OS/2"]) {
    ttfObj["OS/2"].sTypoAscender = m.ascender ?? 800;
    ttfObj["OS/2"].sTypoDescender = m.descender ?? -200;
    ttfObj["OS/2"].sCapHeight = m.capHeight ?? 700;
    ttfObj["OS/2"].sxHeight = m.xHeight ?? 500;
    ttfObj["OS/2"].usWinAscent = Math.max(800, m.ascender ?? 800);
    ttfObj["OS/2"].usWinDescent = Math.abs(Math.min(-200, m.descender ?? -200));
  }

  const familyName = project.metadata.familyName || "VeyviewCompanion";
  const styleName = project.metadata.styleName || "Regular";
  ttfObj.name = {
    fontFamily: familyName,
    fontSubFamily: styleName,
    uniqueSubFamily: `${familyName}-${styleName}`,
    fullName: `${familyName} ${styleName}`,
    version: `Version ${project.metadata.version || "1.0"}`,
    postScriptName: `${familyName.replace(/[^A-Za-z0-9]/g, "")}-${styleName.replace(/[^A-Za-z0-9]/g, "")}`,
    copyright: project.metadata.copyright || "Generated by Veyview / PFS (SIL OFL 1.1)",
    designer: project.metadata.designer || "Veyview Logo Engine",
  };

  const warnings: string[] = [];
  const glyfList: Array<{
    name: string;
    unicode: number[];
    advanceWidth: number;
    leftSideBearing: number;
    contours: TtfPoint[][];
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
  }> = [
    // .notdef glyph (index 0)
    {
      name: ".notdef",
      unicode: [],
      advanceWidth: 500,
      leftSideBearing: 50,
      xMin: 50,
      xMax: 450,
      yMin: 0,
      yMax: 700,
      contours: [
        [
          { x: 50, y: 0, onCurve: true },
          { x: 450, y: 0, onCurve: true },
          { x: 450, y: 700, onCurve: true },
          { x: 50, y: 700, onCurve: true },
        ],
        [
          { x: 100, y: 50, onCurve: true },
          { x: 100, y: 650, onCurve: true },
          { x: 400, y: 650, onCurve: true },
          { x: 400, y: 50, onCurve: true },
        ],
      ],
    },
  ];

  // Ensure space glyph exists
  if (!project.glyphs["32"]) {
    glyfList.push({
      name: "space",
      unicode: [32],
      advanceWidth: Math.round((m.unitsPerEm || 1000) * 0.28),
      leftSideBearing: 0,
      xMin: 0,
      xMax: 0,
      yMin: 0,
      yMax: 0,
      contours: [],
    });
  }

  for (const glyph of Object.values(project.glyphs)) {
    const ttfContours = contoursToTtfPoints(glyph.contours, 1.5);
    if (glyph.unicode !== 32 && ttfContours.length === 0) {
      warnings.push(`Skipped empty glyph U+${glyph.unicode.toString(16)} (${glyph.char})`);
      continue;
    }

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const c of ttfContours) {
      for (const p of c) {
        if (p.x < xMin) xMin = p.x;
        if (p.x > xMax) xMax = p.x;
        if (p.y < yMin) yMin = p.y;
        if (p.y > yMax) yMax = p.y;
      }
    }

    glyfList.push({
      name: glyph.unicode === 32 ? "space" : `uni${glyph.unicode.toString(16).toUpperCase().padStart(4, "0")}`,
      unicode: [glyph.unicode],
      advanceWidth: Math.max(80, Math.round(glyph.metrics.advanceWidth)),
      leftSideBearing: Math.round(glyph.metrics.leftSideBearing ?? (Number.isFinite(xMin) ? xMin : 0)),
      contours: ttfContours,
      xMin: Number.isFinite(xMin) ? xMin : 0,
      xMax: Number.isFinite(xMax) ? xMax : 0,
      yMin: Number.isFinite(yMin) ? yMin : 0,
      yMax: Number.isFinite(yMax) ? yMax : 0,
    });
  }

  ttfObj.glyf = glyfList;
  font.set(ttfObj);

  const outData = font.write({ type: format, toBuffer: true }) as ArrayBuffer | Uint8Array | string;
  const bytes =
    typeof outData === "string"
      ? new TextEncoder().encode(outData)
      : outData instanceof Uint8Array
        ? outData
        : new Uint8Array(outData);

  const mimeMap: Record<BrowserFontFormat, string> = {
    ttf: "font/ttf",
    woff2: "font/woff2",
    woff: "font/woff",
    svg: "image/svg+xml",
  };

  const safeFamily = familyName.replace(/[^A-Za-z0-9_-]+/g, "_") || "font";
  const unsupportedFeatures = detectUnsupportedFeatures(project, format);

  return {
    bytes,
    filename: `${safeFamily}.${format}`,
    mimeType: mimeMap[format],
    format,
    validation: {
      valid: bytes.byteLength > 100 && glyfList.length > 1,
      glyphCount: glyfList.length - 1,
      warnings,
      unsupportedFeatures,
    },
  };
}
