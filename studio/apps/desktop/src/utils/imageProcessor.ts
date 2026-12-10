// ============================================================
// Image & Logo Processing Pipeline (Local, Deterministic)
// Supports PNG, JPG, JPEG, SVG -> Grayscale -> Threshold ->
// Connected-Component Segmentation -> Contour Vectorization
// ============================================================

import type {
  RawPoint,
  VectorContour,
  FontMetricsGlobal,
  GlyphRecord,
  DualGlyph,
  SkeletonPoint,
  SkeletonPath,
  Point,
  BBox,
} from "@pfs/schema";
import { createGlyphRecord } from "@pfs/schema";
import { rdpSimplify, pointsToBezierCommands } from "@pfs/vector-utils";

export type BinaryMaskMode = "auto" | "alpha" | "luminance";

export interface ImageProcessOptions {
  threshold: number; // 0-255
  contrast: number; // -100 to +100
  invert: boolean; // true for light text on dark background
  minArea: number; // minimum pixel area for noise removal
  maskMode?: BinaryMaskMode;
  crop: {
    left: number; // 0..1 normalized
    top: number;
    right: number;
    bottom: number;
  };
}

export interface SegmentedBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  assignedChar: string;
  pixelCount: number;
  /** True when flagged as a non-letter graphic/icon or excluded by the user. */
  ignored?: boolean;
}

export interface BinaryImageResult {
  width: number;
  height: number;
  mask: Uint8Array; // 1 = foreground, 0 = background
  previewImageData: ImageData;
  detectedMode: "alpha" | "luminance";
}

export async function loadImageFile(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

/**
 * Render cropped image to a working canvas (max 900px) and apply
 * grayscale, contrast, background removal, and binary thresholding.
 */
export function processImageToBinary(
  img: HTMLImageElement,
  opts: ImageProcessOptions,
): BinaryImageResult {
  const maxDim = 800;
  const sx = Math.floor(opts.crop.left * img.naturalWidth);
  const sy = Math.floor(opts.crop.top * img.naturalHeight);
  const sw = Math.max(10, Math.floor((opts.crop.right - opts.crop.left) * img.naturalWidth));
  const sh = Math.max(10, Math.floor((opts.crop.bottom - opts.crop.top) * img.naturalHeight));

  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const width = Math.max(10, Math.round(sw * scale));
  const height = Math.max(10, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  // Draw raw RGBA without white fill first so transparent PNG logos (e.g. TMDB
  // white/light/gradient wordmarks) preserve their alpha channel!
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const totalPx = width * height;
  const mask = new Uint8Array(totalPx);

  let transparentCount = 0;
  let opaqueCount = 0;
  for (let i = 0; i < totalPx; i++) {
    const a = data[i * 4 + 3];
    if (a < 20) transparentCount++;
    if (a >= opts.threshold) opaqueCount++;
  }
  const hasTransparency = transparentCount / Math.max(1, totalPx) > 0.05;
  const opaqueRatio = opaqueCount / Math.max(1, totalPx);

  // Choose alpha mode for transparent PNG logos unless the opaque area is a
  // solid badge/emblem (>62% of frame) where letters sit inside the shape.
  const requestedMode = opts.maskMode ?? "auto";
  const useAlpha =
    requestedMode === "alpha" ||
    (requestedMode === "auto" && hasTransparency && opaqueRatio <= 0.62);

  const contrastFactor = (259 * (opts.contrast + 255)) / (255 * (259 - opts.contrast));

  for (let i = 0; i < totalPx; i++) {
    const idx = i * 4;
    const a = data[idx + 3];
    let isFg: boolean;
    if (useAlpha) {
      isFg = opts.invert ? a < opts.threshold : a >= opts.threshold;
    } else {
      // Composite onto white for opaque / badge luminance thresholding
      const af = a / 255;
      const r = data[idx] * af + 255 * (1 - af);
      const g = data[idx + 1] * af + 255 * (1 - af);
      const b = data[idx + 2] * af + 255 * (1 - af);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const adjusted = Math.max(0, Math.min(255, contrastFactor * (lum - 128) + 128));
      isFg = opts.invert ? adjusted > opts.threshold : adjusted < opts.threshold;
    }
    mask[i] = isFg ? 1 : 0;

    const vis = isFg ? 245 : 26;
    data[idx] = vis;
    data[idx + 1] = vis;
    data[idx + 2] = vis;
    data[idx + 3] = 255;
  }

  return {
    width,
    height,
    mask,
    previewImageData: imgData,
    detectedMode: useAlpha ? "alpha" : "luminance",
  };
}

/**
 * Connected-component labeling (8-connected BFS) to detect individual character
 * bounding boxes, filtering out noise below `minArea`.
 */
export function segmentConnectedComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number = 35,
): SegmentedBox[] {
  const visited = new Uint8Array(width * height);
  const boxes: SegmentedBox[] = [];
  const queue = new Int32Array(width * height);

  const dx = [-1, 0, 1, -1, 1, -1, 0, 1];
  const dy = [-1, -1, -1, 0, 0, 1, 1, 1];

  let idxCounter = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (mask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % width;
        const cy = Math.floor(curr / width);
        count++;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let k = 0; k < 8; k++) {
          const nx = cx + dx[k];
          const ny = cy + dy[k];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (mask[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }

      if (count >= minArea) {
        const defaultChar = String.fromCodePoint(0x41 + (idxCounter % 26));
        boxes.push({
          id: `seg_${idxCounter}`,
          x: Math.max(0, minX - 2),
          y: Math.max(0, minY - 2),
          width: Math.min(width - minX, maxX - minX + 5),
          height: Math.min(height - minY, maxY - minY + 5),
          assignedChar: defaultChar,
          pixelCount: count,
        });
        idxCounter++;
      }
    }
  }

  return sortBoxesReadingOrder(boxes);
}

/**
 * Group boxes into horizontal text rows by vertical overlap, then sort
 * rows top-to-bottom and boxes left-to-right within each row.
 */
export function sortBoxesReadingOrder(boxes: readonly SegmentedBox[]): SegmentedBox[] {
  if (boxes.length === 0) return [];
  const byY = [...boxes].sort((a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5));
  const rows: SegmentedBox[][] = [];

  for (const box of byY) {
    const cy = box.y + box.height * 0.5;
    let placed = false;
    for (const row of rows) {
      const rowTop = Math.min(...row.map((r) => r.y));
      const rowBot = Math.max(...row.map((r) => r.y + r.height));
      const rowH = Math.max(1, rowBot - rowTop);
      const overlap = Math.min(rowBot, box.y + box.height) - Math.max(rowTop, box.y);
      if (overlap > Math.min(rowH, box.height) * 0.25 || (cy >= rowTop && cy <= rowBot)) {
        row.push(box);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([box]);
  }

  rows.sort((ra, rb) => Math.min(...ra.map((r) => r.y)) - Math.min(...rb.map((r) => r.y)));
  const ordered: SegmentedBox[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    ordered.push(...row);
  }
  return ordered;
}

/**
 * Merge vertically stacked components sharing horizontal overlap (e.g., i/j dots,
 * colons, exclamation marks, or split stencil fragments).
 */
export function mergeStackedParts(boxes: readonly SegmentedBox[]): SegmentedBox[] {
  if (boxes.length < 2) return [...boxes];
  const heights = boxes.map((b) => b.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 40;
  const working = boxes.map((b) => ({ ...b }));
  const merged: SegmentedBox[] = [];
  const used = new Set<number>();

  for (let i = 0; i < working.length; i++) {
    if (used.has(i)) continue;
    let acc = { ...working[i] };
    used.add(i);

    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < working.length; j++) {
        if (used.has(j)) continue;
        const other = working[j];
        const xOverlap =
          Math.min(acc.x + acc.width, other.x + other.width) - Math.max(acc.x, other.x);
        const minW = Math.max(1, Math.min(acc.width, other.width));
        const vGap = Math.max(
          0,
          Math.max(other.y - (acc.y + acc.height), acc.y - (other.y + other.height)),
        );
        const smallerH = Math.min(acc.height, other.height);
        // Merge if strong X-overlap and small vertical gap (dot/accent/split stem)
        if (xOverlap / minW >= 0.45 && vGap <= medH * 0.45 && smallerH <= medH * 0.65) {
          const minX = Math.min(acc.x, other.x);
          const minY = Math.min(acc.y, other.y);
          const maxX = Math.max(acc.x + acc.width, other.x + other.width);
          const maxY = Math.max(acc.y + acc.height, other.y + other.height);
          acc = {
            ...acc,
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            pixelCount: acc.pixelCount + other.pixelCount,
          };
          used.add(j);
          changed = true;
        }
      }
    }
    merged.push(acc);
  }
  return sortBoxesReadingOrder(merged);
}

/**
 * Flag non-letter logo graphics (underlines, wide banners, huge emblems, tiny noise)
 * as `ignored: true` by comparing each box against the median character height.
 */
export function filterGraphicOutliers(boxes: readonly SegmentedBox[]): SegmentedBox[] {
  if (boxes.length < 3) return boxes.map((b) => ({ ...b, ignored: false }));
  const heights = boxes.map((b) => b.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 40;

  return boxes.map((b) => {
    const aspect = b.width / Math.max(1, b.height);
    const isUnderlineBar = b.height < medH * 0.28 && aspect > 3.5;
    const isHugeEmblem = b.height > medH * 2.4 || b.width > medH * 3.8;
    const isTinySpeck = b.height < medH * 0.22 && b.width < medH * 0.22;
    return {
      ...b,
      ignored: isUnderlineBar || isHugeEmblem || isTinySpeck,
    };
  });
}

/**
 * Split a single box vertically at its minimum foreground pixel-projection valley.
 */
export function splitBoxAtValley(
  mask: Uint8Array,
  imgWidth: number,
  box: SegmentedBox,
): [SegmentedBox, SegmentedBox] | null {
  if (box.width < 12) return null;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(imgWidth - 1, Math.ceil(box.x + box.width));
  const y1 = Math.ceil(box.y + box.height);
  const bw = x1 - x0;
  if (bw < 12) return null;

  // Search middle 50% of box width for the column with fewest foreground pixels
  const lo = Math.floor(bw * 0.25);
  const hi = Math.ceil(bw * 0.75);
  let bestCol = Math.floor(bw * 0.5);
  let bestCount = Infinity;

  for (let c = lo; c <= hi; c++) {
    let colSum = 0;
    const gx = x0 + c;
    for (let y = y0; y < y1; y++) {
      if (mask[y * imgWidth + gx] === 1) colSum++;
    }
    if (colSum < bestCount) {
      bestCount = colSum;
      bestCol = c;
    }
  }

  const leftW = Math.max(4, bestCol);
  const rightW = Math.max(4, box.width - bestCol);
  return [
    {
      ...box,
      id: `${box.id}_L`,
      width: leftW,
      pixelCount: Math.round(box.pixelCount * (leftW / box.width)),
    },
    {
      ...box,
      id: `${box.id}_R`,
      x: box.x + bestCol,
      width: rightW,
      pixelCount: Math.round(box.pixelCount * (rightW / box.width)),
    },
  ];
}

/**
 * Automatically split overly wide touching-letter boxes until active box count
 * reaches `targetCount` (or no wide boxes remain).
 */
export function splitWideBoxesToMatchCount(
  mask: Uint8Array,
  imgWidth: number,
  boxes: readonly SegmentedBox[],
  targetCount: number,
): SegmentedBox[] {
  const result = boxes.map((b) => ({ ...b }));
  for (let iter = 0; iter < 12; iter++) {
    const active = result.filter((b) => !b.ignored);
    if (active.length >= targetCount || active.length === 0) break;
    const widths = active.map((b) => b.width).sort((a, b) => a - b);
    const medW = widths[Math.floor(widths.length / 2)] || 20;

    let widestIdx = -1;
    let widestW = medW * 1.45;
    for (let i = 0; i < result.length; i++) {
      if (!result[i].ignored && result[i].width > widestW) {
        widestW = result[i].width;
        widestIdx = i;
      }
    }
    if (widestIdx < 0) break;
    const split = splitBoxAtValley(mask, imgWidth, result[widestIdx]);
    if (!split) break;
    result.splice(widestIdx, 1, split[0], split[1]);
  }
  return sortBoxesReadingOrder(result);
}

/**
 * Map a known media/logo title string (spaces ignored) onto active boxes in
 * reading order. When `title` is empty, leaves `assignedChar` blank instead of
 * fabricating fake A, B, C, D labels.
 */
export function applyTitleToBoxes(
  boxes: readonly SegmentedBox[],
  title: string,
): SegmentedBox[] {
  const chars = Array.from(title.replace(/\s+/g, ""));
  let charIdx = 0;
  return boxes.map((b) => {
    if (b.ignored) {
      return { ...b, assignedChar: "" };
    }
    const ch = chars[charIdx] ?? "";
    charIdx++;
    return { ...b, assignedChar: ch };
  });
}

/**
 * Trace boundary pixels inside a segmented box using Moore-neighbor tracing,
 * simplify with RDP, convert to cubic Bézier commands, and normalize to font units.
 */
function signedArea2D(pts: ReadonlyArray<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

/**
 * Trace ALL outer foreground contours AND ALL genuine interior hole contours
 * (e.g. counters in O, Q, R, A, B, D, P, 0, 8, 9) inside a segmented box.
 */
export function traceAllContoursInBox(
  mask: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { outers: Array<Array<{ x: number; y: number }>>; holes: Array<Array<{ x: number; y: number }>> } {
  const bw = Math.max(1, x1 - x0 + 1);
  const bh = Math.max(1, y1 - y0 + 1);
  const pw = bw + 2;
  const ph = bh + 2;

  // Build 1px zero-padded local mask
  const pad = new Uint8Array(pw * ph);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      pad[(y + 1) * pw + (x + 1)] = mask[(y0 + y) * imgWidth + (x0 + x)] ? 1 : 0;
    }
  }

  const outers: Array<Array<{ x: number; y: number }>> = [];
  const holes: Array<Array<{ x: number; y: number }>> = [];

  // 1. Find every foreground connected component (>= 12px) and trace its outer boundary
  const fgVis = new Uint8Array(pw * ph);
  const q = new Int32Array(pw * ph);
  const d8x = [-1, 0, 1, -1, 1, -1, 0, 1];
  const d8y = [-1, -1, -1, 0, 0, 1, 1, 1];

  for (let y = 1; y <= bh; y++) {
    for (let x = 1; x <= bw; x++) {
      const start = y * pw + x;
      if (pad[start] !== 1 || fgVis[start]) continue;
      let head = 0, tail = 0;
      q[tail++] = start;
      fgVis[start] = 1;
      const compMask = new Uint8Array(pw * ph);
      let count = 0;
      let cMinX = x, cMaxX = x, cMinY = y, cMaxY = y;
      while (head < tail) {
        const curr = q[head++];
        compMask[curr] = 1;
        count++;
        const cx = curr % pw;
        const cy = (curr - cx) / pw;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;
        for (let k = 0; k < 8; k++) {
          const nx = cx + d8x[k], ny = cy + d8y[k];
          if (nx < 1 || ny < 1 || nx > bw || ny > bh) continue;
          const ni = ny * pw + nx;
          if (pad[ni] === 1 && !fgVis[ni]) {
            fgVis[ni] = 1;
            q[tail++] = ni;
          }
        }
      }
      if (count >= 12) {
        const ring = traceOuterBoundary(compMask, pw, cMinX, cMinY, cMaxX, cMaxY);
        if (ring.length >= 4) {
          outers.push(ring.map((p) => ({ x: x0 + p.x - 1, y: y0 + p.y - 1 })));
        }
      }
    }
  }

  // 2. Flood-fill exterior background from (0, 0) using 4-connectivity
  const bgVis = new Uint8Array(pw * ph);
  let head = 0, tail = 0;
  q[tail++] = 0;
  bgVis[0] = 1;
  const d4x = [-1, 1, 0, 0];
  const d4y = [0, 0, -1, 1];
  while (head < tail) {
    const curr = q[head++];
    const cx = curr % pw;
    const cy = (curr - cx) / pw;
    for (let k = 0; k < 4; k++) {
      const nx = cx + d4x[k], ny = cy + d4y[k];
      if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) continue;
      const ni = ny * pw + nx;
      if (pad[ni] === 0 && !bgVis[ni]) {
        bgVis[ni] = 1;
        q[tail++] = ni;
      }
    }
  }

  // 3. Any unvisited 0-pixel is an interior hole (O, Q, R, A, B, D, P, 0, 8, 9)
  const minHoleArea = Math.max(6, Math.round(bw * bh * 0.003));
  const holeVis = new Uint8Array(pw * ph);

  for (let y = 1; y <= bh; y++) {
    for (let x = 1; x <= bw; x++) {
      const start = y * pw + x;
      if (pad[start] !== 0 || bgVis[start] || holeVis[start]) continue;
      let hHead = 0, hTail = 0;
      q[hTail++] = start;
      holeVis[start] = 1;
      const holeMask = new Uint8Array(pw * ph);
      let hCount = 0;
      let hMinX = x, hMaxX = x, hMinY = y, hMaxY = y;
      while (hHead < hTail) {
        const curr = q[hHead++];
        holeMask[curr] = 1;
        hCount++;
        const cx = curr % pw;
        const cy = (curr - cx) / pw;
        if (cx < hMinX) hMinX = cx;
        if (cx > hMaxX) hMaxX = cx;
        if (cy < hMinY) hMinY = cy;
        if (cy > hMaxY) hMaxY = cy;
        for (let k = 0; k < 4; k++) {
          const nx = cx + d4x[k], ny = cy + d4y[k];
          if (nx < 1 || ny < 1 || nx > bw || ny > bh) continue;
          const ni = ny * pw + nx;
          if (pad[ni] === 0 && !bgVis[ni] && !holeVis[ni]) {
            holeVis[ni] = 1;
            q[hTail++] = ni;
          }
        }
      }
      if (hCount >= minHoleArea) {
        const ring = traceOuterBoundary(holeMask, pw, hMinX, hMinY, hMaxX, hMaxY);
        if (ring.length >= 4) {
          holes.push(ring.map((p) => ({ x: x0 + p.x - 1, y: y0 + p.y - 1 })));
        }
      }
    }
  }

  return { outers, holes };
}

/**
 * Vectorize a segmented box into BOTH a multi-contour `GlyphRecord` (with inner
 * holes preserved for O/Q/R/A/B/D/P) AND a skeleton-backed `DualGlyph` (via
 * EDT + Zhang-Suen thinning) so `extractDualStyleDNA` gets accurate stroke
 * weight, contrast, slant, and terminals from logo images.
 */
export function vectorizeBoxToGlyphAndDual(
  mask: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  box: SegmentedBox,
  metrics: FontMetricsGlobal,
): { glyph: GlyphRecord; dualGlyph: DualGlyph | null } {
  const unicode = box.assignedChar.codePointAt(0) ?? 0x41;
  const ch = box.assignedChar || String.fromCodePoint(unicode);
  const glyph = createGlyphRecord(unicode, "user_imported");

  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(imgWidth - 1, Math.ceil(box.x + box.width));
  const y1 = Math.min(imgHeight - 1, Math.ceil(box.y + box.height));
  const bw = Math.max(1, x1 - x0 + 1);
  const bh = Math.max(1, y1 - y0 + 1);

  const { outers, holes } = traceAllContoursInBox(mask, imgWidth, x0, y0, x1, y1);
  if (outers.length === 0) {
    return { glyph, dualGlyph: null };
  }

  const capH = metrics.capHeight > 0 ? metrics.capHeight : 700;
  const scale = capH / Math.max(1, bh);
  const lsb = 55;

  const vectorContours: VectorContour[] = [];
  const dualPointContours: Point[][] = [];

  const appendRing = (
    ring: Array<{ x: number; y: number }>,
    isHole: boolean,
    idx: number,
  ) => {
    // Convert to Y-up font coordinates
    let fontPts: Point[] = ring.map((pt) => ({
      x: lsb + (pt.x - x0) * scale,
      y: (y1 - pt.y) * scale,
    }));

    // Enforce CW (< 0) for outer contours and CCW (> 0) for holes in Y-up space
    const area = signedArea2D(fontPts);
    if ((!isHole && area > 0) || (isHole && area < 0)) {
      fontPts = fontPts.reverse();
    }

    const rawPts: RawPoint[] = fontPts.map((pt, i) => ({
      x: pt.x,
      y: pt.y,
      pressure: 0.5,
      timestamp: i,
    }));

    const simplified = rdpSimplify(rawPts, 2.2);
    if (simplified.length < 3) return;

    const commands = pointsToBezierCommands(simplified, 0.45);
    if (commands.length > 0 && commands[commands.length - 1].type !== "Z") {
      commands.push({ type: "Z", values: [] });
    }

    vectorContours.push({
      id: `imported_${unicode}_${isHole ? "hole" : "outer"}_${idx}_${Date.now()}`,
      closed: true,
      commands,
    });
    dualPointContours.push(simplified.map((p) => ({ x: p.x, y: p.y })));
  };

  outers.forEach((ring, i) => appendRing(ring, false, i));
  holes.forEach((ring, i) => appendRing(ring, true, i));

  if (vectorContours.length === 0) {
    return { glyph, dualGlyph: null };
  }

  glyph.contours = vectorContours;
  glyph.confidence = 1.0;
  glyph.rulesApplied = ["image_contour_extraction", ...(holes.length > 0 ? ["hole_preservation"] : [])];
  glyph.metrics = {
    advanceWidth: Math.round(lsb * 2 + bw * scale),
    leftSideBearing: lsb,
    rightSideBearing: lsb,
  };

  // Extract medial-axis skeleton via 1px-padded EDT + Zhang-Suen thinning for StyleDNA
  const pw = bw + 2;
  const ph = bh + 2;
  const subMask = new Uint8Array(pw * ph);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      subMask[(y + 1) * pw + (x + 1)] = mask[(y0 + y) * imgWidth + (x0 + x)] ? 1 : 0;
    }
  }
  const edt = euclideanDistanceTransform(subMask, pw, ph);
  const thinned = zhangSuenThin(subMask, pw, ph);
  const rawChains = traceSkeletonChains(thinned, edt, pw, ph, -1, -1, ch);

  const skeletons: SkeletonPath[] = rawChains
    .filter((chain) => chain.points.length >= 2)
    .map((chain, idx) => {
      const pts: SkeletonPoint[] = chain.points.map((p) => ({
        x: lsb + p.x * scale,
        y: (bh - 1 - p.y) * scale,
        // EDT returns radius (half-width in px); keep full-width convention for logo-image
        width: Math.max(4, p.width * scale),
        tangentAngle: -p.tangentAngle, // flip Y-down angle to Y-up font space
      }));
      return {
        id: `${ch}_logo_skel_${idx}`,
        points: pts,
        role: chain.role,
      };
    });

  const bbox = computeBBoxFromPoints(dualPointContours);
  const dualGlyph: DualGlyph = {
    char: ch,
    source: "logo-image",
    skeletons,
    contours: dualPointContours,
    bbox,
    approved: true,
  };

  return { glyph, dualGlyph };
}

export function vectorizeBoxToGlyph(
  mask: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  box: SegmentedBox,
  metrics: FontMetricsGlobal,
): GlyphRecord {
  return vectorizeBoxToGlyphAndDual(mask, imgWidth, imgHeight, box, metrics).glyph;
}

function traceOuterBoundary(
  mask: Uint8Array,
  stride: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<{ x: number; y: number }> {
  // Find first foreground pixel (top-leftmost)
  let startX = -1;
  let startY = -1;
  outer: for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (mask[y * stride + x] === 1) {
        startX = x;
        startY = y;
        break outer;
      }
    }
  }
  if (startX < 0) return [];

  // 8-neighbors clockwise starting from West
  const dirs = [
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
  ];

  const isFg = (x: number, y: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1 && mask[y * stride + x] === 1;

  const pts: Array<{ x: number; y: number }> = [{ x: startX, y: startY }];
  let cx = startX;
  let cy = startY;
  let backDir = 0; // came from West
  const maxSteps = (x1 - x0 + 2) * (y1 - y0 + 2) * 2;

  for (let step = 0; step < maxSteps; step++) {
    let found = false;
    for (let i = 0; i < 8; i++) {
      const d = (backDir + i) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (isFg(nx, ny)) {
        if (nx === startX && ny === startY && pts.length > 2) {
          return pts;
        }
        pts.push({ x: nx, y: ny });
        cx = nx;
        cy = ny;
        // Next backtrack direction is opposite of entry + 1
        backDir = (d + 5) % 8;
        found = true;
        break;
      }
    }
    if (!found) break;
  }

  return pts;
}


// ============================================================
// Logo Image → DualGlyph Pipeline
// ============================================================
//
// High-level flow:
// 1. Otsu adaptive thresholding (+ optional color-key mask).
// 2. Connected Component Labeling (CCL, 8-connected) → bounding boxes.
// 3. Per-component:
//    a. Euclidean Distance Transform (EDT).
//    b. Zhang-Suen thinning → 1 px medial-axis skeleton.
//    c. Trace skeleton pixels into ordered SkeletonPath[] chains,
//       setting width = 2 × EDT(x, y).
//    d. Trace outer/inner boundary contours (Moore neighbor).
//    e. Detect isOutlineOnly (hollow) and isStencil (gaps).
// 4. Return DualGlyph[] (one per component, in reading order).
// ============================================================

/** Result returned by `logoImageToDualGlyphs`. */
export interface LogoImportResult {
  /** One DualGlyph per detected component (reading order). */
  glyphs: DualGlyph[];
  /** Bounding boxes for each component — useful for the UI merge step. */
  boxes: SegmentedBox[];
  /** True when the logo uses only outlines (hollow letterforms). */
  isOutlineOnly: boolean;
  /** True when stencil-style gaps were detected. */
  isStencil: boolean;
}

export interface LogoProcessOptions {
  /** Fixed threshold (0–255). When omitted, Otsu is used automatically. */
  threshold?: number;
  /** Whether to invert (light text on dark bg). Default false. */
  invert?: boolean;
  /** Minimum foreground pixel area to keep a component. Default 35. */
  minArea?: number;
  /**
   * Optional dominant-colour key: pixels within `colorTolerance` of this
   * [R,G,B] triple are forced to foreground regardless of luminance, so
   * coloured logos on white backgrounds threshold cleanly.
   */
  colorKey?: [number, number, number];
  /** Tolerance for `colorKey` matching (Euclidean distance). Default 80. */
  colorTolerance?: number;
}

/**
 * Process a raster logo image (via its `ImageData`) into an array of
 * `DualGlyph` objects, each carrying a medial-axis skeleton, boundary
 * contours, and bbox.
 *
 * @param imageData  RGBA pixel data (from a `<canvas>.getImageData()`).
 * @param options    Optional processing knobs.
 * @returns A `LogoImportResult` with glyphs in left-to-right reading order.
 */
export function logoImageToDualGlyphs(
  imageData: ImageData,
  options: LogoProcessOptions = {},
): LogoImportResult {
  const {
    invert = false,
    minArea = 35,
    colorKey,
    colorTolerance = 80,
  } = options;

  const { width, height, data } = imageData;

  // ----- 1. Luminance array + Otsu threshold --------------------------------
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    lum[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  const thresh = options.threshold ?? otsuThreshold(lum);

  // ----- 2. Binary mask (with optional colour-key) --------------------------
  const mask = new Uint8Array(width * height);
  const colorTolSq = colorTolerance * colorTolerance;

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    let isFg: boolean;

    // Colour-key override: if pixel is close to the key colour, it's FG.
    if (colorKey) {
      const dr = data[idx] - colorKey[0];
      const dg = data[idx + 1] - colorKey[1];
      const db = data[idx + 2] - colorKey[2];
      if (dr * dr + dg * dg + db * db <= colorTolSq) {
        mask[i] = 1;
        continue;
      }
    }

    isFg = invert ? lum[i] > thresh : lum[i] < thresh;
    mask[i] = isFg ? 1 : 0;
  }

  // ----- 3. CCL (8-connected) → bounding boxes ------------------------------
  const boxes = segmentConnectedComponents(mask, width, height, minArea);

  // ----- 4. Per-component: EDT + thinning + skeleton + contour --------------
  const glyphs: DualGlyph[] = [];
  let globalOutlineVotes = 0;
  let globalFilledVotes = 0;
  let stencilDetected = false;

  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor(box.x));
    const y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(width - 1, Math.ceil(box.x + box.width));
    const y1 = Math.min(height - 1, Math.ceil(box.y + box.height));
    const bw = Math.max(1, x1 - x0 + 1);
    const bh = Math.max(1, y1 - y0 + 1);

    // Extract local mask patch.
    const patch = new Uint8Array(bw * bh);
    for (let py = 0; py < bh; py++) {
      for (let px = 0; px < bw; px++) {
        patch[py * bw + px] = mask[(y0 + py) * width + (x0 + px)];
      }
    }

    // --- 4a. EDT ------------------------------------------------------------
    const edt = euclideanDistanceTransform(patch, bw, bh);

    // --- 4b. Zhang-Suen thinning -------------------------------------------
    const thinned = zhangSuenThin(patch, bw, bh);

    // --- 4c. Trace skeleton chains ------------------------------------------
    const skeletons = traceSkeletonChains(thinned, edt, bw, bh, x0, y0, box.assignedChar);

    // --- 4d. Trace boundary contours ----------------------------------------
    const outerContour = traceBoundaryRing(patch, bw, bh, x0, y0);
    const innerContours = traceInnerBoundaries(patch, bw, bh, x0, y0);

    const contours: Point[][] = [];
    if (outerContour.length >= 3) contours.push(outerContour);
    for (const ic of innerContours) {
      if (ic.length >= 3) contours.push(ic);
    }

    // --- 4e. Outline / stencil detection ------------------------------------
    const { isOutline, hasStencilGaps } = detectOutlineAndStencil(
      patch, edt, bw, bh,
    );
    if (isOutline) globalOutlineVotes++;
    else globalFilledVotes++;
    if (hasStencilGaps) stencilDetected = true;

    // --- Build bbox ---------------------------------------------------------
    const bbox = computeBBoxFromPoints(contours);

    glyphs.push({
      char: box.assignedChar,
      source: "logo-image",
      skeletons,
      contours,
      bbox,
      approved: false,
    });
  }

  return {
    glyphs,
    boxes,
    isOutlineOnly: globalOutlineVotes > globalFilledVotes && globalOutlineVotes > 0,
    isStencil: stencilDetected,
  };
}

// ============================================================
// Internal algorithms
// ============================================================

// ---------------------------------------------------------------------------
// Otsu's method — automatic threshold selection
// ---------------------------------------------------------------------------

function otsuThreshold(lum: Float32Array): number {
  const bins = 256;
  const hist = new Float64Array(bins);
  for (let i = 0; i < lum.length; i++) {
    hist[Math.min(255, Math.max(0, Math.round(lum[i])))]++;
  }

  const total = lum.length;
  let sumAll = 0;
  for (let t = 0; t < bins; t++) sumAll += t * hist[t];

  let sumBg = 0;
  let wBg = 0;
  let maxVar = 0;
  let bestT = 128;

  for (let t = 0; t < bins; t++) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;

    sumBg += t * hist[t];
    const meanBg = sumBg / wBg;
    const meanFg = (sumAll - sumBg) / wFg;
    const diff = meanBg - meanFg;
    const variance = wBg * wFg * diff * diff;

    if (variance > maxVar) {
      maxVar = variance;
      bestT = t;
    }
  }

  return bestT;
}

// ---------------------------------------------------------------------------
// Euclidean Distance Transform (Meijster et al., 2003 — separable)
// ---------------------------------------------------------------------------

function euclideanDistanceTransform(
  mask: Uint8Array,
  w: number,
  h: number,
): Float32Array {
  const INF = w + h;
  const dt = new Float32Array(w * h);

  // Phase 1 — column-wise pass (1-D EDT along Y for each column).
  const colBuf = new Float32Array(h);
  for (let x = 0; x < w; x++) {
    // Forward — distance from foreground (1) to nearest background (0)
    colBuf[0] = mask[x] === 0 ? 0 : INF;
    for (let y = 1; y < h; y++) {
      colBuf[y] = mask[y * w + x] === 0 ? 0 : colBuf[y - 1] + 1;
    }
    // Backward
    for (let y = h - 2; y >= 0; y--) {
      if (colBuf[y + 1] + 1 < colBuf[y]) colBuf[y] = colBuf[y + 1] + 1;
    }
    for (let y = 0; y < h; y++) {
      dt[y * w + x] = colBuf[y] * colBuf[y]; // store squared distance
    }
  }

  // Phase 2 — row-wise pass (1-D EDT along X using squared Euclidean).
  const s = new Int32Array(w);
  const t2 = new Int32Array(w);
  const rowBuf = new Float32Array(w);

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;

    // Lower envelope of parabolas
    let q = 0;
    s[0] = 0;
    t2[0] = 0;

    for (let u = 1; u < w; u++) {
      while (
        q >= 0 &&
        f(t2[q], s[q], dt[rowOff + s[q]]) >= f(t2[q], u, dt[rowOff + u])
      ) {
        q--;
      }
      if (q < 0) {
        q = 0;
        s[0] = u;
      } else {
        const sep = 1 + sep2(s[q], u, dt[rowOff + s[q]], dt[rowOff + u]);
        if (sep < w) {
          q++;
          s[q] = u;
          t2[q] = sep;
        }
      }
    }

    for (let u = w - 1; u >= 0; u--) {
      rowBuf[u] = f(u, s[q], dt[rowOff + s[q]]);
      if (u === t2[q]) q--;
    }
    for (let u = 0; u < w; u++) {
      dt[rowOff + u] = Math.sqrt(Math.max(0, rowBuf[u]));
    }
  }

  return dt;
}

/** Parabola evaluation for 1-D EDT. */
function f(x: number, i: number, gi: number): number {
  return (x - i) * (x - i) + gi;
}

/** Intersection point of two parabolas (integer ceil). */
function sep2(i: number, u: number, gi: number, gu: number): number {
  return Math.floor((u * u - i * i + gu - gi) / (2 * (u - i)));
}

// ---------------------------------------------------------------------------
// Zhang-Suen thinning
// ---------------------------------------------------------------------------

function zhangSuenThin(
  mask: Uint8Array,
  w: number,
  h: number,
): Uint8Array {
  // Work on a copy so we don't mutate the original.
  const img = new Uint8Array(mask);

  let changed = true;
  while (changed) {
    changed = false;

    // Sub-iteration 1
    const toRemove1: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (img[idx] === 0) continue;
        const n = neighbours(img, w, x, y);
        const nCount = n[0] + n[1] + n[2] + n[3] + n[4] + n[5] + n[6] + n[7];
        if (nCount < 2 || nCount > 6) continue;
        if (transitions(n) !== 1) continue;
        // P2 * P4 * P6 == 0
        if (n[0] * n[2] * n[4] !== 0) continue;
        // P4 * P6 * P8 == 0
        if (n[2] * n[4] * n[6] !== 0) continue;
        toRemove1.push(idx);
      }
    }
    for (const idx of toRemove1) { img[idx] = 0; changed = true; }

    // Sub-iteration 2
    const toRemove2: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (img[idx] === 0) continue;
        const n = neighbours(img, w, x, y);
        const nCount = n[0] + n[1] + n[2] + n[3] + n[4] + n[5] + n[6] + n[7];
        if (nCount < 2 || nCount > 6) continue;
        if (transitions(n) !== 1) continue;
        // P2 * P4 * P8 == 0
        if (n[0] * n[2] * n[6] !== 0) continue;
        // P2 * P6 * P8 == 0
        if (n[0] * n[4] * n[6] !== 0) continue;
        toRemove2.push(idx);
      }
    }
    for (const idx of toRemove2) { img[idx] = 0; changed = true; }
  }

  return img;
}

/**
 * 8-neighbours in Zhang-Suen order:
 * P2(N), P3(NE), P4(E), P5(SE), P6(S), P7(SW), P8(W), P9(NW).
 */
function neighbours(img: Uint8Array, w: number, x: number, y: number): number[] {
  return [
    img[(y - 1) * w + x],     // P2 — N
    img[(y - 1) * w + x + 1], // P3 — NE
    img[y * w + x + 1],       // P4 — E
    img[(y + 1) * w + x + 1], // P5 — SE
    img[(y + 1) * w + x],     // P6 — S
    img[(y + 1) * w + x - 1], // P7 — SW
    img[y * w + x - 1],       // P8 — W
    img[(y - 1) * w + x - 1], // P9 — NW
  ];
}

/** Count 0→1 transitions in the ordered P2..P9..P2 ring. */
function transitions(n: number[]): number {
  let count = 0;
  for (let i = 0; i < 8; i++) {
    if (n[i] === 0 && n[(i + 1) % 8] === 1) count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Skeleton chain tracing
// ---------------------------------------------------------------------------

/**
 * Walk the thinned image and collect connected chains of skeleton pixels.
 * Each chain becomes a `SkeletonPath` whose per-point `width` comes from
 * the EDT (width = 2 × EDT distance = full stroke width).
 */
function traceSkeletonChains(
  thinned: Uint8Array,
  edt: Float32Array,
  w: number,
  h: number,
  offX: number,
  offY: number,
  charLabel: string,
): SkeletonPath[] {
  const visited = new Uint8Array(w * h);
  const paths: SkeletonPath[] = [];

  // Find endpoints and junctions first to seed chain walks.
  // An endpoint has exactly 1 neighbour; a junction has ≥ 3.
  const seeds: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (thinned[idx] === 0) continue;
      const nc = countNeighbours8(thinned, w, x, y);
      if (nc === 1 || nc >= 3) seeds.push(idx);
    }
  }

  // Also seed any skeleton pixel that hasn't been visited when we
  // exhaust the endpoint list (handles closed loops).
  const walkFrom = (startIdx: number): SkeletonPoint[] => {
    const chain: SkeletonPoint[] = [];
    let ci = startIdx;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const cx = ci % w;
      const cy = (ci - cx) / w;
      visited[ci] = 1;

      const dist = edt[ci];
      // Tangent: direction toward next unvisited neighbour (or last step).
      let tx = 0;
      let ty = 0;
      let nextIdx = -1;

      const n8 = neighbours8Indices(w, h, cx, cy);
      for (const ni of n8) {
        if (thinned[ni] === 1 && visited[ni] === 0) {
          nextIdx = ni;
          tx = (ni % w) - cx;
          ty = ((ni - (ni % w)) / w) - cy;
          break;
        }
      }

      chain.push({
        x: offX + cx,
        y: offY + cy,
        width: 2 * dist,
        tangentAngle: Math.atan2(ty, tx),
        pressure: undefined,
      });

      if (nextIdx < 0) break;
      ci = nextIdx;
    }
    return chain;
  };

  for (const seed of seeds) {
    if (visited[seed] === 1) continue;
    const chain = walkFrom(seed);
    if (chain.length >= 2) {
      // Recompute tangents using central differences for a smoother result.
      for (let i = 0; i < chain.length; i++) {
        const lo = Math.max(0, i - 1);
        const hi = Math.min(chain.length - 1, i + 1);
        chain[i].tangentAngle = Math.atan2(
          chain[hi].y - chain[lo].y,
          chain[hi].x - chain[lo].x,
        );
      }
      paths.push({
        id: `skel_${charLabel}_${paths.length}`,
        points: chain,
      });
    }
  }

  // Catch any remaining unvisited skeleton pixels (closed loops).
  for (let idx = 0; idx < w * h; idx++) {
    if (thinned[idx] === 1 && visited[idx] === 0) {
      const chain = walkFrom(idx);
      if (chain.length >= 2) {
        for (let i = 0; i < chain.length; i++) {
          const lo = Math.max(0, i - 1);
          const hi = Math.min(chain.length - 1, i + 1);
          chain[i].tangentAngle = Math.atan2(
            chain[hi].y - chain[lo].y,
            chain[hi].x - chain[lo].x,
          );
        }
        paths.push({
          id: `skel_${charLabel}_${paths.length}`,
          points: chain,
        });
      }
    }
  }

  return paths;
}

function countNeighbours8(img: Uint8Array, w: number, x: number, y: number): number {
  let c = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (img[(y + dy) * w + (x + dx)] === 1) c++;
    }
  }
  return c;
}

function neighbours8Indices(w: number, h: number, x: number, y: number): number[] {
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) {
        out.push(ny * w + nx);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Boundary contour tracing (Moore neighbour)
// ---------------------------------------------------------------------------

/** Trace the outer boundary of a binary patch → Point[] ring. */
function traceBoundaryRing(
  patch: Uint8Array,
  w: number,
  h: number,
  offX: number,
  offY: number,
): Point[] {
  const raw = traceOuterBoundary(patch, w, 0, 0, w - 1, h - 1);
  return raw.map((p) => ({ x: p.x + offX, y: p.y + offY }));
}

/**
 * Trace inner (hole) boundaries.  Strategy: flood-fill background from
 * edges, then find any remaining background components (they're holes)
 * and trace their boundary.
 */
function traceInnerBoundaries(
  patch: Uint8Array,
  w: number,
  h: number,
  offX: number,
  offY: number,
): Point[][] {
  // Build a "filled" copy where outer background is 2, FG is 1, holes are 0.
  const work = new Uint8Array(patch);

  // Flood-fill outer background (from all border pixels) with label 2.
  const queue: number[] = [];
  for (let x = 0; x < w; x++) {
    if (work[x] === 0) { work[x] = 2; queue.push(x); }
    const bot = (h - 1) * w + x;
    if (work[bot] === 0) { work[bot] = 2; queue.push(bot); }
  }
  for (let y = 1; y < h - 1; y++) {
    const left = y * w;
    if (work[left] === 0) { work[left] = 2; queue.push(left); }
    const right = y * w + w - 1;
    if (work[right] === 0) { work[right] = 2; queue.push(right); }
  }

  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const cx = idx % w;
    const cy = (idx - cx) / w;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (work[ni] === 0) {
          work[ni] = 2;
          queue.push(ni);
        }
      }
    }
  }

  // Any remaining 0-pixels are interior holes.  Find connected components of
  // 0-pixels and trace each boundary.
  const holeVisited = new Uint8Array(w * h);
  const holes: Point[][] = [];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (work[idx] !== 0 || holeVisited[idx] === 1) continue;

      // Flood-fill to mark this hole visited.
      const hq: number[] = [idx];
      holeVisited[idx] = 1;
      let hi = 0;
      while (hi < hq.length) {
        const ci = hq[hi++];
        const cx2 = ci % w;
        const cy2 = (ci - cx2) / w;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx2 = cx2 + dx;
            const ny2 = cy2 + dy;
            if (nx2 < 0 || ny2 < 0 || nx2 >= w || ny2 >= h) continue;
            const ni2 = ny2 * w + nx2;
            if (work[ni2] === 0 && holeVisited[ni2] === 0) {
              holeVisited[ni2] = 1;
              hq.push(ni2);
            }
          }
        }
      }

      // Build a temporary mask where this hole = 1, everything else = 0,
      // then trace its boundary.
      // Instead, invert: treat the FOREGROUND adjacent to the hole as a
      // boundary.  We trace boundary of the *inverted* hole region.
      // Simpler: use the existing traceOuterBoundary on an inverted patch
      // that shows only the hole region.
      const holeMask = new Uint8Array(w * h);
      for (const hIdx of hq) holeMask[hIdx] = 1;

      const raw = traceOuterBoundary(holeMask, w, 0, 0, w - 1, h - 1);
      if (raw.length >= 3) {
        holes.push(raw.map((p) => ({ x: p.x + offX, y: p.y + offY })));
      }
    }
  }

  return holes;
}

// ---------------------------------------------------------------------------
// Outline / stencil detection
// ---------------------------------------------------------------------------

interface ShapeAnalysis {
  isOutline: boolean;
  hasStencilGaps: boolean;
}

/**
 * Detect whether a glyph mask is outline-only (hollow) or stencil (gaps).
 *
 * - **Outline-only**: the interior of the shape (pixels far from the
 *   boundary, EDT > some fraction of max EDT) are mostly background.
 * - **Stencil**: foreground regions split into more than one connected
 *   component that are close together.
 */
function detectOutlineAndStencil(
  patch: Uint8Array,
  edt: Float32Array,
  w: number,
  h: number,
): ShapeAnalysis {
  // --- Outline detection ---
  // Find max EDT distance.
  let maxDist = 0;
  for (let i = 0; i < w * h; i++) {
    if (patch[i] === 1 && edt[i] > maxDist) maxDist = edt[i];
  }

  let coreTotal = 0;
  let coreFg = 0;
  const coreThreshold = maxDist * 0.4;
  if (maxDist > 2) {
    for (let i = 0; i < w * h; i++) {
      if (edt[i] >= coreThreshold) {
        coreTotal++;
        if (patch[i] === 1) coreFg++;
      }
    }
  }

  // If less than 30 % of the "core" region is foreground, it's outline-only.
  const isOutline = coreTotal > 0 && coreFg / coreTotal < 0.3;

  // --- Stencil detection ---
  // Count connected components of the foreground.
  const compVisited = new Uint8Array(w * h);
  let compCount = 0;

  for (let i = 0; i < w * h; i++) {
    if (patch[i] === 0 || compVisited[i] === 1) continue;
    compCount++;
    // BFS
    const q: number[] = [i];
    compVisited[i] = 1;
    let qi = 0;
    while (qi < q.length) {
      const ci = q[qi++];
      const cx = ci % w;
      const cy = (ci - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (patch[ni] === 1 && compVisited[ni] === 0) {
            compVisited[ni] = 1;
            q.push(ni);
          }
        }
      }
    }
  }

  // Stencil typically has ≥ 2 foreground components for a single character.
  const hasStencilGaps = compCount >= 2;

  return { isOutline, hasStencilGaps };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function computeBBoxFromPoints(contours: readonly Point[][]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const ring of contours) {
    for (const pt of ring) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}
