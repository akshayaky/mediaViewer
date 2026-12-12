import type { BezierCommand, FontMetricsGlobal, Point, VectorContour } from "@pfs/schema";
import { pointsToBezierCommands, rdpSimplify } from "@pfs/vector-utils";
import type { MaskCandidate, MaskStrategyId } from "./types.js";

export interface SourceCropCoverage {
  width: number;
  height: number;
  coverage: Float32Array;
  mask: Uint8Array;
}

export interface CropOwnershipFilter {
  region: {
    x: number;
    y: number;
    width: number;
    height: number;
    sourceLabelIds?: number[];
    ownerMask?: Uint8Array;
  };
  scaleX: number;
  scaleY: number;
}

/**
 * Extract high-resolution coverage and binary mask for a single region crop
 * directly from the original untouched RGBA buffer, optionally clipped to
 * non-rectangular component pixel ownership.
 */
export function extractSourceCropCoverage(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
  strategy: MaskStrategyId,
  detection?: MaskCandidate,
  ownership?: CropOwnershipFilter,
): SourceCropCoverage {
  const x0 = Math.max(0, Math.floor(cropX));
  const y0 = Math.max(0, Math.floor(cropY));
  const x1 = Math.min(srcW, Math.ceil(cropX + cropW));
  const y1 = Math.min(srcH, Math.ceil(cropY + cropH));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);

  const coverage = new Float32Array(w * h);
  const mask = new Uint8Array(w * h);

  // Detect whether source image actually has transparency
  let hasTransparency = false;
  if (detection) {
    let trans = 0;
    const step = Math.max(1, Math.floor((srcW * srcH) / 512));
    let samp = 0;
    for (let i = 0; i < srcW * srcH; i += step) {
      samp++;
      if (rgba[i * 4 + 3] < 20) trans++;
    }
    hasTransparency = samp > 0 && trans / samp > 0.03;
  }

  // Compute local luminance threshold if needed
  let lumThresh = 128;
  if (detection?.luminanceThreshold !== undefined) {
    lumThresh = detection.luminanceThreshold;
  } else if (strategy === "lum_dark_on_light" || strategy === "lum_light_on_dark") {
    let minL = 255;
    let maxL = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = ((y0 + y) * srcW + (x0 + x)) * 4;
        const af = rgba[idx + 3] / 255;
        if (hasTransparency && af < 0.5) continue;
        const r = hasTransparency ? rgba[idx] : rgba[idx] * af + 255 * (1 - af);
        const g = hasTransparency ? rgba[idx + 1] : rgba[idx + 1] * af + 255 * (1 - af);
        const b = hasTransparency ? rgba[idx + 2] : rgba[idx + 2] * af + 255 * (1 - af);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < minL) minL = lum;
        if (lum > maxL) maxL = lum;
      }
    }
    lumThresh = (minL + maxL) * 0.5;
  }

  const cluster = Number(strategy.slice("color_cluster_".length));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = ((y0 + y) * srcW + (x0 + x)) * 4;
      const a = rgba[idx + 3];
      const af = a / 255;
      const dIdx = y * w + x;

      if (strategy === "alpha") {
        coverage[dIdx] = af;
        mask[dIdx] = af >= 0.45 ? 1 : 0;
      } else if (strategy === "alpha_core") {
        coverage[dIdx] = Math.max(0, Math.min(1, (a - 150) / 85));
        mask[dIdx] = a >= 210 ? 1 : 0;
      } else if (strategy === "achromatic_light") {
        if (a < 96) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
        } else {
          const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
          const chroma = Math.max(r, g, b) - Math.min(r, g, b);
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const lumCov = Math.max(0, Math.min(1, (lum - 96) / 36));
          const chromaCov = Math.max(0, Math.min(1, (72 - chroma) / 24));
          coverage[dIdx] = Math.min(lumCov, chromaCov) * af;
          mask[dIdx] = a >= 150 && chroma <= 58 && lum >= 108 ? 1 : 0;
        }
      } else if (strategy === "lum_dark_on_light") {
        if (hasTransparency ? a < 48 : af < 0.15) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
        } else {
          const r = hasTransparency ? rgba[idx] : rgba[idx] * af + 255 * (1 - af);
          const g = hasTransparency ? rgba[idx + 1] : rgba[idx + 1] * af + 255 * (1 - af);
          const b = hasTransparency ? rgba[idx + 2] : rgba[idx + 2] * af + 255 * (1 - af);
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const cov = Math.max(0, Math.min(1, (lumThresh + 20 - lum) / 40));
          coverage[dIdx] = cov * af;
          mask[dIdx] = cov >= 0.5 && (!hasTransparency || a >= 128) ? 1 : 0;
        }
      } else if (strategy === "lum_light_on_dark") {
        if (hasTransparency ? a < 48 : af < 0.15) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
        } else {
          const r = hasTransparency ? rgba[idx] : rgba[idx] * af + 255 * (1 - af);
          const g = hasTransparency ? rgba[idx + 1] : rgba[idx + 1] * af + 255 * (1 - af);
          const b = hasTransparency ? rgba[idx + 2] : rgba[idx + 2] * af + 255 * (1 - af);
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const cov = Math.max(0, Math.min(1, (lum - (lumThresh - 20)) / 40));
          coverage[dIdx] = cov * af;
          mask[dIdx] = cov >= 0.5 && (!hasTransparency || a >= 128) ? 1 : 0;
        }
      } else if (detection?.vividHue) {
        const { targetHue, maxDist, minChroma } = detection.vividHue;
        if (a < 96) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
        } else {
          const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const d = max - min;
          const l = (max + min) / 510;
          if (d < minChroma - 12 || max < 65 || l < 0.15 || l > 0.86) {
            coverage[dIdx] = 0;
            mask[dIdx] = 0;
          } else {
            let hVal = 0;
            if (max === r) hVal = ((g - b) / d + (g < b ? 6 : 0)) * 60;
            else if (max === g) hVal = ((b - r) / d + 2) * 60;
            else hVal = ((r - g) / d + 4) * 60;
            const hd = Math.min(Math.abs(hVal - targetHue), 360 - Math.abs(hVal - targetHue));
            const hueCov = Math.max(0, Math.min(1, (maxDist + 6 - hd) / 10));
            const satCov = Math.max(0, Math.min(1, (d - (minChroma - 12)) / 24));
            coverage[dIdx] = Math.min(hueCov, satCov) * af;
            mask[dIdx] = a >= 150 && hd <= maxDist && d >= minChroma ? 1 : 0;
          }
        }
      } else if (detection?.centroids) {
        if (a < 128) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
          continue;
        }
        let nearest = -1;
        let distance = Infinity;
        detection.centroids.forEach(([r, g, b], index) => {
          const d = (rgba[idx] - r) ** 2 + (rgba[idx + 1] - g) ** 2 + (rgba[idx + 2] - b) ** 2;
          if (d < distance) {
            distance = d;
            nearest = index;
          }
        });
        const ink =
          detection.backgroundCluster === undefined
            ? nearest === cluster
            : nearest !== detection.backgroundCluster;
        coverage[dIdx] = ink ? af : 0;
        mask[dIdx] = coverage[dIdx] >= 0.5 ? 1 : 0;
      } else {
        // Color cluster fallback: use alpha + local contrast
        coverage[dIdx] = af;
        mask[dIdx] = af >= 0.45 ? 1 : 0;
      }
    }
  }

  // Apply non-rectangular component pixel ownership mask so overlapping/slanted/interlocking
  // neighbor letters (e.g. Avenue 5 orbital arc over E, Johnny English italic letters, Lucifer L)
  // are never traced into this glyph's crop.
  if (ownership && detection?.labelMap) {
    const { region, scaleX, scaleY } = ownership;
    const detW = detection.width;
    const detH = detection.height;
    const labelMap = detection.labelMap;
    const allowed = region.sourceLabelIds?.length ? new Set(region.sourceLabelIds) : null;
    const oMask = region.ownerMask;

    for (let y = 0; y < h; y++) {
      const sy = y0 + y;
      const dy = (sy + 0.5) / scaleY - 0.5;
      const iy = Math.max(0, Math.min(detH - 1, Math.round(dy)));
      const iy0 = Math.max(0, Math.min(detH - 1, Math.floor(dy)));
      const iy1 = Math.max(0, Math.min(detH - 1, Math.ceil(dy)));

      for (let x = 0; x < w; x++) {
        const dIdx = y * w + x;
        if (coverage[dIdx] <= 0 && mask[dIdx] === 0) continue;

        const sx = x0 + x;
        const dx = (sx + 0.5) / scaleX - 0.5;
        const ix = Math.max(0, Math.min(detW - 1, Math.round(dx)));
        const ix0 = Math.max(0, Math.min(detW - 1, Math.floor(dx)));
        const ix1 = Math.max(0, Math.min(detW - 1, Math.ceil(dx)));

        let keep = true;
        if (oMask) {
          const rx = ix - region.x;
          const ry = iy - region.y;
          if (rx < 0 || ry < 0 || rx >= region.width || ry >= region.height) {
            // Allow 1-px AA halo just outside the split sub-box only if touching an owned pixel
            let nearOwned = false;
            for (const ny of [iy0, iy1]) {
              for (const nx of [ix0, ix1]) {
                const nrx = nx - region.x;
                const nry = ny - region.y;
                if (nrx >= 0 && nry >= 0 && nrx < region.width && nry < region.height) {
                  if (oMask[nry * region.width + nrx] === 1) nearOwned = true;
                }
              }
            }
            keep = nearOwned;
          } else if (oMask[ry * region.width + rx] === 0) {
            // Inside bbox, allow 1px AA halo if adjacent to owned pixel AND not inside a foreign label
            let nearOwned = false;
            for (const ny of [iy0, iy1]) {
              for (const nx of [ix0, ix1]) {
                const nrx = nx - region.x;
                const nry = ny - region.y;
                if (nrx >= 0 && nry >= 0 && nrx < region.width && nry < region.height) {
                  if (oMask[nry * region.width + nrx] === 1) nearOwned = true;
                }
              }
            }
            const lbl = labelMap[iy * detW + ix];
            const foreign = allowed ? lbl > 0 && !allowed.has(lbl) : false;
            keep = nearOwned && !foreign;
          }
        } else if (allowed) {
          const lbl = labelMap[iy * detW + ix];
          if (lbl > 0 && !allowed.has(lbl)) {
            keep = false;
          } else if (lbl === 0) {
            let hasAllowed = false;
            let hasForeign = false;
            for (const ny of [iy0, iy1]) {
              for (const nx of [ix0, ix1]) {
                const nLbl = labelMap[ny * detW + nx];
                if (nLbl > 0) {
                  if (allowed.has(nLbl)) hasAllowed = true;
                  else hasForeign = true;
                }
              }
            }
            if (hasForeign && !hasAllowed) keep = false;
          }
        }

        if (!keep) {
          coverage[dIdx] = 0;
          mask[dIdx] = 0;
        }
      }
    }
  }

  return { width: w, height: h, coverage, mask };
}

interface Seg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function interp(v1: number, v2: number, level: number): number {
  const denom = v2 - v1;
  if (Math.abs(denom) < 1e-6) return 0.5;
  return Math.max(0, Math.min(1, (level - v1) / denom));
}

/**
 * Interpolated Marching Squares on a continuous coverage field [0, 1] with 1px zero padding.
 * Produces closed, subpixel-accurate polygon rings in crop-local pixel coordinates.
 */
export function marchingSquaresContours(
  coverage: Float32Array,
  w: number,
  h: number,
  level: number = 0.5,
): Point[][] {
  const pw = w + 2;
  const ph = h + 2;
  const pad = new Float32Array(pw * ph);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      pad[(y + 1) * pw + (x + 1)] = coverage[y * w + x];
    }
  }

  const segments: Seg[] = [];

  for (let y = 0; y < ph - 1; y++) {
    for (let x = 0; x < pw - 1; x++) {
      const tl = pad[y * pw + x];
      const tr = pad[y * pw + (x + 1)];
      const br = pad[(y + 1) * pw + (x + 1)];
      const bl = pad[(y + 1) * pw + x];

      const b0 = tl >= level ? 8 : 0;
      const b1 = tr >= level ? 4 : 0;
      const b2 = br >= level ? 2 : 0;
      const b3 = bl >= level ? 1 : 0;
      const idx = b0 | b1 | b2 | b3;
      if (idx === 0 || idx === 15) continue;

      // Edge midpoints: top(0), right(1), bottom(2), left(3)
      const top = { x: x + interp(tl, tr, level), y };
      const right = { x: x + 1, y: y + interp(tr, br, level) };
      const bottom = { x: x + interp(bl, br, level), y: y + 1 };
      const left = { x, y: y + interp(tl, bl, level) };

      const push = (a: Point, b: Point) => {
        if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-4) {
          segments.push({ x1: a.x - 0.5, y1: a.y - 0.5, x2: b.x - 0.5, y2: b.y - 0.5 });
        }
      };

      switch (idx) {
        case 1: push(left, bottom); break;
        case 2: push(bottom, right); break;
        case 3: push(left, right); break;
        case 4: push(top, right); break;
        case 5: {
          const center = (tl + tr + br + bl) * 0.25;
          if (center >= level) {
            push(left, top);
            push(bottom, right);
          } else {
            push(left, bottom);
            push(top, right);
          }
          break;
        }
        case 6: push(top, bottom); break;
        case 7: push(left, top); break;
        case 8: push(top, left); break;
        case 9: push(top, bottom); break;
        case 10: {
          const center = (tl + tr + br + bl) * 0.25;
          if (center >= level) {
            push(top, right);
            push(left, bottom);
          } else {
            push(top, left);
            push(bottom, right);
          }
          break;
        }
        case 11: push(top, right); break;
        case 12: push(right, left); break;
        case 13: push(bottom, right); break;
        case 14: push(left, bottom); break;
      }
    }
  }

  // Chain segments into closed loops using quantized endpoint map
  const key = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  const adj = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    if (!adj.has(k1)) adj.set(k1, []);
    if (!adj.has(k2)) adj.set(k2, []);
    adj.get(k1)!.push(i);
    adj.get(k2)!.push(i);
  }

  const used = new Uint8Array(segments.length);
  const loops: Point[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s0 = segments[i];
    const ring: Point[] = [{ x: s0.x1, y: s0.y1 }, { x: s0.x2, y: s0.y2 }];

    let guard = 0;
    while (guard++ < segments.length + 4) {
      const tail = ring[ring.length - 1];
      const tk = key(tail.x, tail.y);
      const candidates = adj.get(tk);
      if (!candidates) break;
      let nextIdx = -1;
      for (const ci of candidates) {
        if (!used[ci]) {
          nextIdx = ci;
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      const ns = segments[nextIdx];
      if (key(ns.x1, ns.y1) === tk) {
        ring.push({ x: ns.x2, y: ns.y2 });
      } else {
        ring.push({ x: ns.x1, y: ns.y1 });
      }
      if (key(ring[ring.length - 1].x, ring[ring.length - 1].y) === key(ring[0].x, ring[0].y)) {
        ring.pop();
        break;
      }
    }

    if (ring.length >= 4) {
      loops.push(ring);
    }
  }

  return loops;
}

function signedArea(pts: readonly Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function pointInPolygon(pt: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Corner-preserving RDP simplification + cubic Bézier fitting.
 * Detects sharp corners (> 42 deg turn) and splits chains at corners before curve fitting.
 */
function fitCornerAwareBeziers(ring: readonly Point[], tolerance: number, polygon: boolean): BezierCommand[] {
  const rawPts = ring.map((p) => ({ x: p.x, y: p.y, pressure: 0.5, timestamp: 0 }));
  const simplified = rdpSimplify(rawPts, tolerance);
  if (simplified.length < 3) return [];

  // Detect sharp corners so terminals and serifs stay crisp
  const n = simplified.length;
  const isCorner = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const prev = simplified[(i - 1 + n) % n];
    const curr = simplified[i];
    const next = simplified[(i + 1) % n];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 1e-4 && l2 > 1e-4) {
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cos < 0.72) {
        isCorner[i] = 1;
      }
    }
  }

  // If mostly straight corners, emit crisp polygon L commands or smooth runs between corners
  let cornerCount = 0;
  for (let i = 0; i < n; i++) if (isCorner[i]) cornerCount++;

  if (polygon || cornerCount >= n * 0.65 || n <= 6) {
    const cmds: BezierCommand[] = [{ type: "M", values: [simplified[0].x, simplified[0].y] }];
    for (let i = 1; i < n; i++) {
      cmds.push({ type: "L", values: [simplified[i].x, simplified[i].y] });
    }
    cmds.push({ type: "Z", values: [] });
    return cmds;
  }

  const cmds = pointsToBezierCommands([...simplified, simplified[0]]);
  if (cmds.length > 0 && cmds[cmds.length - 1].type !== "Z") {
    cmds.push({ type: "Z", values: [] });
  }
  return cmds;
}

/**
 * Flatten a VectorContour back to crop-local pixel polygon points for rasterization verification.
 */
function contourToCropPixels(
  contour: VectorContour,
  scale: number,
  lsb: number,
  minPxX: number,
  rowBaselineY: number,
  cropOriginY: number,
  targetBaseline: number,
): Point[] {
  const pts: Point[] = [];
  let cx = 0;
  let cy = 0;
  const toCrop = (fx: number, fy: number): Point => ({
    x: (fx - lsb) / scale + minPxX,
    y: rowBaselineY - (fy - targetBaseline) / scale - cropOriginY,
  });

  for (const cmd of contour.commands) {
    if (cmd.type === "M" || cmd.type === "L") {
      cx = cmd.values[0];
      cy = cmd.values[1];
      pts.push(toCrop(cx, cy));
    } else if (cmd.type === "C") {
      const [x1, y1, x2, y2, x3, y3] = cmd.values;
      for (let s = 1; s <= 4; s++) {
        const t = s / 4;
        const mt = 1 - t;
        const bx = mt ** 3 * cx + 3 * mt ** 2 * t * x1 + 3 * mt * t ** 2 * x2 + t ** 3 * x3;
        const by = mt ** 3 * cy + 3 * mt ** 2 * t * y1 + 3 * mt * t ** 2 * y2 + t ** 3 * y3;
        pts.push(toCrop(bx, by));
      }
      cx = x3;
      cy = y3;
    } else if (cmd.type === "Q") {
      const [x1, y1, x2, y2] = cmd.values;
      for (let s = 1; s <= 4; s++) {
        const t = s / 4;
        const mt = 1 - t;
        const bx = mt ** 2 * cx + 2 * mt * t * x1 + t ** 2 * x2;
        const by = mt ** 2 * cy + 2 * mt * t * y1 + t ** 2 * y2;
        pts.push(toCrop(bx, by));
      }
      cx = x2;
      cy = y2;
    }
  }
  return pts;
}

/**
 * Compute silhouette IoU between rasterized VectorContours (even-odd fill) and crop.mask.
 */
export function computeContourCropIoU(
  contours: readonly VectorContour[],
  cropMask: Uint8Array,
  w: number,
  h: number,
  scale: number,
  lsb: number,
  minPxX: number,
  rowBaselineY: number,
  cropOriginY: number,
  targetBaseline: number,
): number {
  const polys = contours.map((c) =>
    contourToCropPixels(c, scale, lsb, minPxX, rowBaselineY, cropOriginY, targetBaseline),
  );
  let inter = 0;
  let union = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pt = { x: x + 0.5, y: y + 0.5 };
      let insideCount = 0;
      for (const poly of polys) {
        if (poly.length >= 3 && pointInPolygon(pt, poly)) insideCount++;
      }
      const pred = insideCount % 2 === 1 ? 1 : 0;
      const gt = cropMask[y * w + x] ? 1 : 0;
      if (pred && gt) inter++;
      if (pred || gt) union++;
    }
  }
  return union > 0 ? inter / union : 0;
}

/**
 * Trace a source-resolution coverage crop into UPM-normalized VectorContours,
 * preserving nested winding (outer CCW in font Y-up, holes CW) and scaling
 * simplification tolerance to local stroke width.
 */
export function traceCropToFontContours(
  crop: SourceCropCoverage,
  _cropOriginX: number,
  cropOriginY: number,
  rowBaselineY: number,
  rowCapHeightPx: number,
  strokeWidthPx: number,
  targetMetrics: FontMetricsGlobal,
  glyphIdPrefix: string,
  sideBearingUnits?: number,
): {
  contours: VectorContour[];
  advanceWidth: number;
  leftSideBearing: number;
  rightSideBearing: number;
  silhouetteIoU: number;
} {
  const rawLoops = marchingSquaresContours(crop.coverage, crop.width, crop.height, 0.5);
  // Filter tiny noise loops (< 2 px^2 area)
  const validLoops = rawLoops.filter((loop) => Math.abs(signedArea(loop)) >= 2.0);
  if (validLoops.length === 0) {
    const sb = sideBearingUnits ?? 40;
    return {
      contours: [],
      advanceWidth: Math.round(targetMetrics.unitsPerEm * 0.5),
      leftSideBearing: sb,
      rightSideBearing: sb,
      silhouetteIoU: 0,
    };
  }

  // Scale factor from source pixels to font units (1000 UPM)
  const scale = targetMetrics.capHeight / Math.max(1, rowCapHeightPx);
  // Tolerance scaled to stroke width (tight enough to preserve counters & stencil gaps)
  const baseTol = Math.max(0.3, Math.min(1.4, strokeWidthPx * 0.12));

  // Determine nesting depth for each loop in pixel space
  const depths = validLoops.map((loop, idx) => {
    let depth = 0;
    const probe = loop[0];
    for (let j = 0; j < validLoops.length; j++) {
      if (idx === j) continue;
      if (Math.abs(signedArea(validLoops[j])) > Math.abs(signedArea(loop))) {
        if (pointInPolygon(probe, validLoops[j])) depth++;
      }
    }
    return depth;
  });

  // Compute global horizontal bounds in crop space
  let minPxX = Infinity;
  let maxPxX = -Infinity;
  for (const loop of validLoops) {
    for (const p of loop) {
      if (p.x < minPxX) minPxX = p.x;
      if (p.x > maxPxX) maxPxX = p.x;
    }
  }

  const lsb = sideBearingUnits ?? Math.round(targetMetrics.capHeight * 0.06);
  const rsb = sideBearingUnits ?? Math.round(targetMetrics.capHeight * 0.06);
  const buildWithTol = (tolPx: number, polygon = false): VectorContour[] => {
    const out: VectorContour[] = [];
    for (let i = 0; i < validLoops.length; i++) {
      const isHole = depths[i] % 2 === 1;
      const fontPts: Point[] = validLoops[i].map((p) => {
        const srcY = cropOriginY + p.y;
        return {
          x: Math.round((p.x - minPxX) * scale + lsb),
          y: Math.round((rowBaselineY - srcY) * scale + targetMetrics.baseline),
        };
      });

      const area = signedArea(fontPts);
      if ((!isHole && area < 0) || (isHole && area > 0)) {
        fontPts.reverse();
      }

      const commands = fitCornerAwareBeziers(fontPts, tolPx * scale, polygon);
      if (commands.length >= 3) {
        out.push({
          id: `${glyphIdPrefix}_${i}`,
          closed: true,
          commands,
        });
      }
    }
    return out;
  };

  let contours = buildWithTol(baseTol);
  let silhouetteIoU = computeContourCropIoU(
    contours,
    crop.mask,
    crop.width,
    crop.height,
    scale,
    lsb,
    minPxX,
    rowBaselineY,
    cropOriginY,
    targetMetrics.baseline,
  );

  // Rasterize-and-tighten: if simplification degraded a counter, terminal, or stencil gap,
  // tighten tolerance and refit.
  if (silhouetteIoU < 0.94 && baseTol > 0.25) {
    const tightContours = buildWithTol(baseTol * 0.4, true);
    const tightIoU = computeContourCropIoU(
      tightContours,
      crop.mask,
      crop.width,
      crop.height,
      scale,
      lsb,
      minPxX,
      rowBaselineY,
      cropOriginY,
      targetMetrics.baseline,
    );
    if (tightIoU > silhouetteIoU) {
      contours = tightContours;
      silhouetteIoU = tightIoU;
    }
  }

  const glyphWidthUnits = Math.round((maxPxX - minPxX) * scale);
  const advanceWidth = Math.max(120, glyphWidthUnits + lsb + rsb);

  return {
    contours,
    advanceWidth,
    leftSideBearing: lsb,
    rightSideBearing: rsb,
    silhouetteIoU,
  };
}
