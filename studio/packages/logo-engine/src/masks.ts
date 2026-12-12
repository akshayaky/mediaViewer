import type { DownsampledImage, MaskCandidate, MaskStrategyId, RawComponent } from "./types.js";

/**
 * Downsample RGBA image using area/bilinear box averaging so the longest edge
 * is at most `maxEdge` pixels. Preserves alpha and antialiased edges.
 */
export function downsampleRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  maxEdge: number = 640,
): DownsampledImage {
  const longest = Math.max(srcW, srcH);
  if (longest <= maxEdge) {
    return {
      width: srcW,
      height: srcH,
      scaleX: 1,
      scaleY: 1,
      rgba: rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba),
    };
  }

  const scale = maxEdge / longest;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  const rx = srcW / dstW;
  const ry = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * ry);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((y + 1) * ry)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * rx);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((x + 1) * rx)));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * srcW * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = rowOff + sx * 4;
          rSum += rgba[idx] * rgba[idx + 3];
          gSum += rgba[idx + 1] * rgba[idx + 3];
          bSum += rgba[idx + 2] * rgba[idx + 3];
          aSum += rgba[idx + 3];
          count++;
        }
      }

      const dIdx = (y * dstW + x) * 4;
      out[dIdx] = Math.round(rSum / Math.max(1, aSum));
      out[dIdx + 1] = Math.round(gSum / Math.max(1, aSum));
      out[dIdx + 2] = Math.round(bSum / Math.max(1, aSum));
      out[dIdx + 3] = Math.round(aSum / count);
    }
  }

  return {
    width: dstW,
    height: dstH,
    scaleX: srcW / dstW,
    scaleY: srcH / dstH,
    rgba: out,
  };
}

/**
 * Compute Otsu's threshold on a 0..255 scalar histogram.
 */
function computeOtsuThreshold(values: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < values.length; i++) {
    hist[values[i]]++;
  }
  const total = values.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];

  let sumBg = 0;
  let weightBg = 0;
  let maxVar = -1;
  let bestThresh = 128;

  for (let t = 0; t < 256; t++) {
    weightBg += hist[t];
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;

    sumBg += t * hist[t];
    const meanBg = sumBg / weightBg;
    const meanFg = (sumAll - sumBg) / weightFg;
    const between = weightBg * weightFg * (meanBg - meanFg) * (meanBg - meanFg);
    if (between > maxVar) {
      maxVar = between;
      bestThresh = t;
    }
  }
  return bestThresh;
}

/**
 * Estimate median stroke width of a binary component using horizontal + vertical run-lengths.
 */
function estimateComponentStrokeWidth(
  mask: Uint8Array,
  imgW: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
): number {
  const runs: number[] = [];
  const stepY = Math.max(1, Math.floor(h / 12));
  for (let y = y0; y < y0 + h; y += stepY) {
    let run = 0;
    for (let x = x0; x < x0 + w; x++) {
      if (mask[y * imgW + x]) {
        run++;
      } else if (run > 0) {
        runs.push(run);
        run = 0;
      }
    }
    if (run > 0) runs.push(run);
  }
  const stepX = Math.max(1, Math.floor(w / 12));
  for (let x = x0; x < x0 + w; x += stepX) {
    let run = 0;
    for (let y = y0; y < y0 + h; y++) {
      if (mask[y * imgW + x]) {
        run++;
      } else if (run > 0) {
        runs.push(run);
        run = 0;
      }
    }
    if (run > 0) runs.push(run);
  }
  if (runs.length === 0) return 1;
  runs.sort((a, b) => a - b);
  return runs[Math.floor(runs.length * 0.4)] || 1;
}

/**
 * Extract 8-connected components from a binary mask.
 * Uses relative minimum area so small dots (i/j) and punctuation survive on high-res or low-res logos.
 */
export function extractRawComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number = 6,
): { components: RawComponent[]; labelMap: Int32Array } {
  const total = width * height;
  const labelMap = new Int32Array(total);
  const queue = new Int32Array(total);
  const components: RawComponent[] = [];
  const dx = [-1, 0, 1, -1, 1, -1, 0, 1];
  const dy = [-1, -1, -1, 0, 0, 1, 1, 1];
  let nextLabel = 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (mask[start] === 0 || labelMap[start] !== 0) continue;

      const labelId = nextLabel++;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      labelMap[start] = labelId;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;
      let touchesBorder = false;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % width;
        const cy = (curr - cx) / width;
        count++;
        if (cx === 0 || cy === 0 || cx === width - 1 || cy === height - 1) {
          touchesBorder = true;
        }
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let k = 0; k < 8; k++) {
          const nx = cx + dx[k];
          const ny = cy + dy[k];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (mask[nIdx] === 1 && labelMap[nIdx] === 0) {
            labelMap[nIdx] = labelId;
            queue[tail++] = nIdx;
          }
        }
      }

      if (count >= minArea) {
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        components.push({
          id: `comp_${labelId}`,
          x: minX,
          y: minY,
          width: bw,
          height: bh,
          pixelCount: count,
          labelId,
          strokeWidthPx: estimateComponentStrokeWidth(mask, width, minX, minY, bw, bh),
          touchesBorder,
        });
      }
    }
  }

  return { components, labelMap };
}

/**
 * Deterministic k-means (k=4) on RGB pixels (seeded by farthest-point / quantiles)
 * to separate colored lettering inside opaque badges or outlined logos.
 */
function buildColorClusterMasks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sourceRgba: Uint8Array | Uint8ClampedArray,
): Array<Pick<MaskCandidate, "strategy" | "mask" | "coverage" | "centroids" | "backgroundCluster" | "luminanceThreshold" | "vividHue">> {
  const total = width * height;
  const k = 5;
  // Deterministic stride sampling for fast centroid initialization (prefer crisp opaque core)
  const sourcePixels = sourceRgba.length / 4;
  const stride = Math.max(1, Math.floor(sourcePixels / 8192));
  const samples: Array<[number, number, number]> = [];
  for (let i = 0; i < sourcePixels; i += stride) {
    const idx = i * 4;
    if (sourceRgba[idx + 3] < 160) continue;
    samples.push([sourceRgba[idx], sourceRgba[idx + 1], sourceRgba[idx + 2]]);
  }
  if (samples.length < k) {
    samples.length = 0;
    for (let i = 0; i < sourcePixels; i += stride) {
      const idx = i * 4;
      if (sourceRgba[idx + 3] < 128) continue;
      samples.push([sourceRgba[idx], sourceRgba[idx + 1], sourceRgba[idx + 2]]);
    }
  }
  if (samples.length < k) return [];

  // Farthest-point deterministic initialization
  const centroids: Array<[number, number, number]> = [samples[0]];
  while (centroids.length < k) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      let minD = Infinity;
      for (const c of centroids) {
        const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2;
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    centroids.push([...samples[bestIdx]]);
  }

  // 6 Lloyd iterations on sampled points
  const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
  for (let iter = 0; iter < 6; iter++) {
    for (let c = 0; c < k; c++) {
      sums[c][0] = 0;
      sums[c][1] = 0;
      sums[c][2] = 0;
      sums[c][3] = 0;
    }
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const cc = centroids[c];
        const d = (s[0] - cc[0]) ** 2 + (s[1] - cc[1]) ** 2 + (s[2] - cc[2]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      sums[bestC][0] += s[0];
      sums[bestC][1] += s[1];
      sums[bestC][2] += s[2];
      sums[bestC][3] += 1;
    }
    for (let c = 0; c < k; c++) {
      if (sums[c][3] > 0) {
        centroids[c][0] = sums[c][0] / sums[c][3];
        centroids[c][1] = sums[c][1] / sums[c][3];
        centroids[c][2] = sums[c][2] / sums[c][3];
      }
    }
  }

  // Merge centroids that are visually identical (color distance < 30) so 2-color badges
  // don't get split into core + antialiased edge clusters.
  const mergedCentroids: Array<[number, number, number]> = [];
  for (const c of centroids) {
    const existing = mergedCentroids.find(
      (m) => Math.hypot(m[0] - c[0], m[1] - c[1], m[2] - c[2]) < 30,
    );
    if (!existing) mergedCentroids.push(c);
  }
  const activeK = mergedCentroids.length;

  // Assign every opaque pixel to nearest cluster and track border-touching counts
  const assign = new Int8Array(total).fill(-1);
  const clusterCounts = new Int32Array(activeK);
  const borderCounts = new Int32Array(activeK);

  for (let y = 0; y < height; y++) {
    const isBorderY = y === 0 || y === height - 1;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const idx = i * 4;
      if (rgba[idx + 3] < 128) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < activeK; c++) {
        const cc = mergedCentroids[c];
        const d = (r - cc[0]) ** 2 + (g - cc[1]) ** 2 + (b - cc[2]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      assign[i] = bestC;
      clusterCounts[bestC]++;
      if (isBorderY || x === 0 || x === width - 1) {
        borderCounts[bestC]++;
      }
    }
  }

  const results: Array<Pick<MaskCandidate, "strategy" | "mask" | "coverage" | "centroids" | "backgroundCluster" | "luminanceThreshold" | "vividHue">> = [];
  for (let c = 0; c < activeK; c++) {
    const cnt = clusterCounts[c];
    if (cnt < 20 || cnt > total * 0.65) continue;
    // Skip cluster if >45% of border pixels belong to it (likely background)
    const borderRatio = borderCounts[c] / Math.max(1, 2 * (width + height));
    if (borderRatio > 0.45) continue;

    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (assign[i] === c) {
        mask[i] = 1;
        coverage[i] = rgba[i * 4 + 3] / 255;
      }
    }
    results.push({
      strategy: `color_cluster_${c}` as MaskStrategyId,
      centroids: mergedCentroids,
      mask,
      coverage,
    });
  }
  // A solid background may surround several differently colored letters.
  // Keep them together so the aligner can see the full title in one mask.
  const borderLength = Math.max(1, 2 * (width + height) - 4);
  const background = borderCounts.findIndex(count => count > borderLength * 0.65);
  if (background >= 0 && activeK > 2) {
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (assign[i] >= 0 && assign[i] !== background) {
        mask[i] = 1;
        coverage[i] = rgba[i * 4 + 3] / 255;
      }
    }
    results.push({ strategy: "color_foreground", mask, coverage, centroids: mergedCentroids, backgroundCluster: background });
  }

  // Merge vivid chromatic clusters sharing the dominant hue (e.g. Captain Marvel dark+bright crimson
  // letter faces separated from gold bevels, white/orange flares, and black 3D shadows).
  const vividBins = new Int32Array(36); // 10-deg hue buckets for sharp red vs orange/gold separation
  const binSin = new Float64Array(36);
  const binCos = new Float64Array(36);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    if (rgba[idx + 3] < 160) continue;
    const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const d = max - min;
    if (d < 45 || max < 70) continue;
    const l = (max + min) / 510;
    if (l < 0.16 || l > 0.86) continue;
    let h = 0;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    const bi = Math.floor((h % 360) / 10);
    vividBins[bi]++;
    const rad = (h * Math.PI) / 180;
    binSin[bi] += Math.sin(rad);
    binCos[bi] += Math.cos(rad);
  }
  let bestHueBin = -1;
  let bestHueCnt = 0;
  for (let b = 0; b < 36; b++) {
    if (vividBins[b] > bestHueCnt) {
      bestHueCnt = vividBins[b];
      bestHueBin = b;
    }
  }
  if (bestHueBin >= 0 && bestHueCnt >= Math.max(30, total * 0.006)) {
    let sumSin = 0;
    let sumCos = 0;
    for (const off of [-1, 0, 1]) {
      const nb = (bestHueBin + off + 36) % 36;
      sumSin += binSin[nb];
      sumCos += binCos[nb];
    }
    const targetHue = ((Math.atan2(sumSin, sumCos) * 180) / Math.PI + 360) % 360;
    const maxDist = 14;
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    let fg = 0;
    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const a = rgba[idx + 3];
      if (a < 96) continue;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const d = max - min;
      if (d < 38 || max < 65) continue;
      const l = (max + min) / 510;
      if (l < 0.15 || l > 0.86) continue;
      let h = 0;
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
      const hd = Math.min(Math.abs(h - targetHue), 360 - Math.abs(h - targetHue));
      if (hd <= maxDist + 4) {
        const hueCov = Math.max(0, Math.min(1, (maxDist + 4 - hd) / 8));
        const satCov = Math.max(0, Math.min(1, (d - 32) / 24));
        coverage[i] = Math.min(hueCov, satCov) * (a / 255);
        if (a >= 150 && hd <= maxDist && d >= 44) {
          mask[i] = 1;
          fg++;
        }
      }
    }
    if (fg >= 30 && fg <= total * 0.65) {
      results.push({
        strategy: "color_foreground",
        mask,
        coverage,
        vividHue: { targetHue, maxDist, minChroma: 44 },
      });
    }
  }
  return results;
}

function isEnclosingFrameComponent(c: RawComponent, all: readonly RawComponent[], imgW: number, imgH: number): boolean {
  if (c.width < imgW * 0.5 && c.height < imgH * 0.45) return false;
  const fill = c.pixelCount / Math.max(1, c.width * c.height);
  if (c.width > imgW * 0.55 && c.height > imgH * 0.45 && fill < 0.52) {
    let enclosed = 0;
    for (const o of all) {
      if (o === c) continue;
      if (o.width < c.width * 0.6 && o.height < c.height * 0.7 &&
          o.x >= c.x && o.y >= c.y && o.x + o.width <= c.x + c.width && o.y + o.height <= c.y + c.height) {
        enclosed++;
      }
    }
    if (enclosed >= 3) return true;
  }
  return false;
}

/**
 * Score a mask candidate by row consistency, plausible stroke widths,
 * background separation, and agreement with expected character count.
 */
function scoreMaskCandidate(
  components: RawComponent[],
  width: number,
  height: number,
  expectedCharCount: number,
): number {
  if (components.length === 0) return -1;
  const totalArea = width * height;

  let enclosingFrames = 0;
  // Filter out huge solid-badge frames (>55% of image), enclosing border frames, or tiny specks
  const plausible = components.filter((c) => {
    const areaFrac = (c.width * c.height) / totalArea;
    if (areaFrac > 0.55 && c.pixelCount / Math.max(1, c.width * c.height) > 0.65) return false;
    if (isEnclosingFrameComponent(c, components, width, height)) {
      enclosingFrames++;
      return false;
    }
    if (c.height < 4 && c.width < 4) return false;
    return true;
  });

  if (plausible.length === 0) return -0.5;

  // Compute median height of non-tiny components
  const nonTiny = plausible.filter((c) => c.height >= Math.max(6, height * 0.04));
  const ref = nonTiny.length > 0 ? nonTiny : plausible;
  const heights = ref.map((c) => c.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 10;

  // 1. Height consistency (IQR / median)
  const q1 = heights[Math.floor(heights.length * 0.25)];
  const q3 = heights[Math.floor(heights.length * 0.75)];
  const heightConsistency = Math.max(0, 1 - (q3 - q1) / Math.max(1, medH * 1.5));

  // 2. Stroke width plausibility (stroke width should be 6% to 45% of letter height on solid fills)
  const strokes = ref.map((c) => c.strokeWidthPx).sort((a, b) => a - b);
  const medStroke = strokes[Math.floor(strokes.length / 2)] || 1;
  const strokeRatio = medStroke / Math.max(1, medH);
  const minStrokeRatio = medH >= 32 ? 0.06 : 0.045;
  const strokeScore =
    strokeRatio >= minStrokeRatio && strokeRatio <= 0.45 ? 1 : Math.max(0, 1 - Math.abs(strokeRatio - 0.2) * 2.2);

  // 3. Agreement with expected character count
  let countScore = 0.5;
  if (expectedCharCount > 0) {
    const ratio = ref.length / expectedCharCount;
    // Allow 0.5x (touching) to 2.0x (split/stencil/dots)
    countScore = Math.max(0, 1 - Math.abs(Math.log2(Math.max(0.25, ratio))) * 0.45);
  }

  // 4. Penalize excessive noise components
  const noiseCount = components.length - plausible.length - enclosingFrames;
  const noisePenalty = Math.min(0.4, noiseCount * 0.025) + enclosingFrames * 0.08;

  // 5. Penalize single giant blob covering almost the entire canvas (opaque badge trap)
  const maxCoverage = Math.max(...plausible.map((c) => c.pixelCount / totalArea));
  const badgePenalty = maxCoverage > 0.45 ? (maxCoverage - 0.45) * 1.5 : 0;

  return heightConsistency * 0.3 + strokeScore * 0.25 + countScore * 0.45 - noisePenalty - badgePenalty;
}

/**
 * Generate and rank a bounded set of mask candidates on the downsampled image.
 * Returns up to top 6 distinct candidates sorted descending by score.
 */
export function generateMaskCandidates(
  img: DownsampledImage,
  expectedCharCount: number,
  sourceRgba: Uint8Array | Uint8ClampedArray = img.rgba,
): MaskCandidate[] {
  const { width, height, rgba } = img;
  const total = width * height;

  let transparentCount = 0;
  let semiTransparentCount = 0;
  let opaqueCount = 0;
  const lumBytes = new Uint8Array(total);
  const rawLumBytes = new Uint8Array(total);
  const alphaBytes = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const a = rgba[idx + 3];
    alphaBytes[i] = a;
    if (a < 20) transparentCount++;
    else if (a < 240) semiTransparentCount++;
    if (a >= 128) opaqueCount++;

    const rawLum = Math.round(0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]);
    rawLumBytes[i] = rawLum;

    const af = a / 255;
    const r = rgba[idx] * af + 255 * (1 - af);
    const g = rgba[idx + 1] * af + 255 * (1 - af);
    const b = rgba[idx + 2] * af + 255 * (1 - af);
    lumBytes[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }

  const candidates: Array<Pick<MaskCandidate, "strategy" | "mask" | "coverage" | "centroids" | "backgroundCluster" | "luminanceThreshold" | "vividHue">> = [];

  // 1. Alpha coverage masks if image has meaningful transparency
  const hasTransparency = transparentCount / Math.max(1, total) > 0.03;
  const opaqueRatio = opaqueCount / Math.max(1, total);
  if (hasTransparency) {
    const alphaThresh = Math.max(64, Math.min(180, computeOtsuThreshold(alphaBytes)));
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const a = alphaBytes[i];
      coverage[i] = a / 255;
      mask[i] = a >= alphaThresh ? 1 : 0;
    }
    candidates.push({ strategy: "alpha", mask, coverage });

    // Core alpha mask excludes soft drop shadows and outer glows (20 <= alpha < 210)
    if (semiTransparentCount / Math.max(1, total) > 0.025) {
      const coreMask = new Uint8Array(total);
      const coreCov = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        const a = alphaBytes[i];
        coreMask[i] = a >= 210 ? 1 : 0;
        coreCov[i] = Math.max(0, Math.min(1, (a - 150) / 85));
      }
      candidates.push({ strategy: "alpha_core", mask: coreMask, coverage: coreCov });
    }
  }

  // 2. Luminance Otsu in both polarities (computed strictly over opaque pixels when transparent margins exist)
  let otsuLum: number;
  if (hasTransparency && opaqueCount >= 32) {
    const opaqueLums = new Uint8Array(opaqueCount);
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (alphaBytes[i] >= 128) opaqueLums[p++] = rawLumBytes[i];
    }
    otsuLum = computeOtsuThreshold(opaqueLums);
  } else {
    otsuLum = computeOtsuThreshold(lumBytes);
  }

  // Dark text on light background
  {
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (hasTransparency && alphaBytes[i] < 128) {
        if (alphaBytes[i] >= 48) {
          const lum = rawLumBytes[i];
          const cov = Math.max(0, Math.min(1, (otsuLum + 20 - lum) / 40));
          coverage[i] = cov * (alphaBytes[i] / 255);
        }
        continue;
      }
      const lum = hasTransparency ? rawLumBytes[i] : lumBytes[i];
      mask[i] = lum <= otsuLum ? 1 : 0;
      coverage[i] = Math.max(0, Math.min(1, (otsuLum + 20 - lum) / 40)) * (alphaBytes[i] / 255);
    }
    candidates.push({ strategy: "lum_dark_on_light", mask, coverage, luminanceThreshold: otsuLum + 0.5 });
  }
  // Light text on dark background
  {
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (hasTransparency && alphaBytes[i] < 128) {
        if (alphaBytes[i] >= 48) {
          const lum = rawLumBytes[i];
          const cov = Math.max(0, Math.min(1, (lum - (otsuLum - 20)) / 40));
          coverage[i] = cov * (alphaBytes[i] / 255);
        }
        continue;
      }
      const lum = hasTransparency ? rawLumBytes[i] : lumBytes[i];
      mask[i] = lum > otsuLum ? 1 : 0;
      coverage[i] = Math.max(0, Math.min(1, (lum - (otsuLum - 20)) / 40)) * (alphaBytes[i] / 255);
    }
    candidates.push({ strategy: "lum_light_on_dark", luminanceThreshold: otsuLum + 0.5, mask, coverage });
  }

  // 3. Achromatic bright metallic/white text mask (separates silver/white lettering from colored shields/globes)
  if (hasTransparency || opaqueRatio > 0.06) {
    const mask = new Uint8Array(total);
    const coverage = new Float32Array(total);
    let fgCount = 0;
    for (let i = 0; i < total; i++) {
      const a = alphaBytes[i];
      if (a < 96) continue;
      const idx = i * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = rawLumBytes[i];
      const lumCov = Math.max(0, Math.min(1, (lum - 96) / 36));
      const chromaCov = Math.max(0, Math.min(1, (72 - chroma) / 24));
      const cov = Math.min(lumCov, chromaCov) * (a / 255);
      coverage[i] = cov;
      if (a >= 150 && chroma <= 58 && lum >= 108) {
        mask[i] = 1;
        fgCount++;
      }
    }
    if (fgCount >= 20 && fgCount <= total * 0.65) {
      candidates.push({ strategy: "achromatic_light", mask, coverage });
    }
  }

  // 4. Deterministic 5-cluster color masks for colored badges/outlines/flares
  if (!hasTransparency || opaqueRatio > 0.06) {
    const colorMasks = buildColorClusterMasks(rgba, width, height, sourceRgba);
    candidates.push(...colorMasks);
  }

  const minCompArea = Math.max(4, Math.round(total * 0.00004));
  const scored: MaskCandidate[] = [];

  for (const cand of candidates) {
    const { components, labelMap } = extractRawComponents(cand.mask, width, height, minCompArea);
    let score = scoreMaskCandidate(components, width, height, expectedCharCount);
    if (cand.strategy === "alpha" && opaqueRatio > 0.55 && components.length <= 2) {
      score -= 0.8;
    }
    if (cand.strategy === "alpha" || cand.strategy === "alpha_core") {
      score += 0.025;
    }
    scored.push({
      ...cand,
      width,
      height,
      score,
      labelMap,
      components,
    });
  }

  scored.sort((a, b) => b.score - a.score);

  // Deduplicate candidates whose binary masks overlap >97% with identical component counts
  const distinct: MaskCandidate[] = [];
  for (const cand of scored) {
    if (cand.components.length === 0) continue;
    const isDup = distinct.some((prev) => {
      if (Math.abs(prev.components.length - cand.components.length) > 0) return false;
      let inter = 0, union = 0;
      const step = Math.max(1, Math.floor(total / 4096));
      for (let i = 0; i < total; i += step) {
        const a = prev.mask[i], b = cand.mask[i];
        if (a && b) inter++;
        if (a || b) union++;
      }
      return union > 0 && inter / union > 0.97;
    });
    if (!isDup) distinct.push(cand);
    if (distinct.length >= 6) break;
  }
  return distinct;
}
