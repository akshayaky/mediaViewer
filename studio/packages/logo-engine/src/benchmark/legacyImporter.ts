// Headless reproduction of the legacy studio importer (pre-@pfs/logo-engine)
// for Milestone A baseline comparison on identical RGBA inputs.

export interface LegacyBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  assignedChar: string;
  pixelCount: number;
  ignored?: boolean;
}

export interface LegacyRunResult {
  assignedChars: Array<{ char: string; bbox: { x: number; y: number; width: number; height: number } }>;
  durationMs: number;
  detectedMode: "alpha" | "luminance";
}

export function runLegacyImporter(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  title: string,
): LegacyRunResult {
  const t0 = performance.now();
  const maxDim = 800;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const width = Math.max(10, Math.round(srcW * scale));
  const height = Math.max(10, Math.round(srcH * scale));

  // Nearest/box downsample to maxDim=800
  const dsRgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(srcH - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(srcW - 1, Math.floor(x / scale));
      const sIdx = (sy * srcW + sx) * 4;
      const dIdx = (y * width + x) * 4;
      dsRgba[dIdx] = rgba[sIdx];
      dsRgba[dIdx + 1] = rgba[sIdx + 1];
      dsRgba[dIdx + 2] = rgba[sIdx + 2];
      dsRgba[dIdx + 3] = rgba[sIdx + 3];
    }
  }

  const totalPx = width * height;
  const threshold = 155;
  const contrast = 20;
  const minArea = 40;
  const mask = new Uint8Array(totalPx);

  let transparentCount = 0;
  let opaqueCount = 0;
  for (let i = 0; i < totalPx; i++) {
    const a = dsRgba[i * 4 + 3];
    if (a < 20) transparentCount++;
    if (a >= threshold) opaqueCount++;
  }
  const hasTransparency = transparentCount / Math.max(1, totalPx) > 0.05;
  const opaqueRatio = opaqueCount / Math.max(1, totalPx);
  const useAlpha = hasTransparency && opaqueRatio <= 0.62;
  const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));

  for (let i = 0; i < totalPx; i++) {
    const idx = i * 4;
    const a = dsRgba[idx + 3];
    let isFg: boolean;
    if (useAlpha) {
      isFg = a >= threshold;
    } else {
      const af = a / 255;
      const r = dsRgba[idx] * af + 255 * (1 - af);
      const g = dsRgba[idx + 1] * af + 255 * (1 - af);
      const b = dsRgba[idx + 2] * af + 255 * (1 - af);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const adjusted = Math.max(0, Math.min(255, contrastFactor * (lum - 128) + 128));
      isFg = adjusted < threshold;
    }
    mask[i] = isFg ? 1 : 0;
  }

  // Connected components
  const visited = new Uint8Array(totalPx);
  const queue = new Int32Array(totalPx);
  let boxes: LegacyBox[] = [];
  const dx = [-1, 0, 1, -1, 1, -1, 0, 1];
  const dy = [-1, -1, -1, 0, 0, 1, 1, 1];
  let idxCounter = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (mask[start] === 0 || visited[start] === 1) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = x, maxX = x, minY = y, maxY = y, count = 0;
      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % width;
        const cy = (curr - cx) / width;
        count++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let k = 0; k < 8; k++) {
          const nx = cx + dx[k], ny = cy + dy[k];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (mask[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
      if (count >= minArea) {
        boxes.push({
          id: `seg_${idxCounter++}`,
          x: Math.max(0, minX - 2),
          y: Math.max(0, minY - 2),
          width: Math.min(width - minX, maxX - minX + 5),
          height: Math.min(height - minY, maxY - minY + 5),
          assignedChar: "",
          pixelCount: count,
        });
      }
    }
  }

  const sortReading = (arr: LegacyBox[]): LegacyBox[] => {
    if (arr.length === 0) return [];
    const byY = [...arr].sort((a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5));
    const rows: LegacyBox[][] = [];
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
    const ordered: LegacyBox[] = [];
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      ordered.push(...row);
    }
    return ordered;
  };

  boxes = sortReading(boxes);

  // Filter graphic outliers
  if (boxes.length >= 3) {
    const heights = boxes.map((b) => b.height).sort((a, b) => a - b);
    const medH = heights[Math.floor(heights.length / 2)] || 40;
    boxes = boxes.map((b) => {
      const aspect = b.width / Math.max(1, b.height);
      const isUnderline = b.height < medH * 0.28 && aspect > 3.5;
      const isHuge = b.height > medH * 2.4 || b.width > medH * 3.8;
      const isTiny = b.height < medH * 0.22 && b.width < medH * 0.22;
      return { ...b, ignored: isUnderline || isHuge || isTiny };
    });
  }

  // Count-driven assignment
  const chars = Array.from(title.replace(/\s+/g, ""));
  let charIdx = 0;
  const assignedChars: LegacyRunResult["assignedChars"] = [];
  for (const b of boxes) {
    if (b.ignored) continue;
    const ch = chars[charIdx++] ?? "";
    if (!ch) continue;
    assignedChars.push({
      char: ch,
      bbox: {
        x: Math.round(b.x / scale),
        y: Math.round(b.y / scale),
        width: Math.round(b.width / scale),
        height: Math.round(b.height / scale),
      },
    });
  }

  return {
    assignedChars,
    durationMs: performance.now() - t0,
    detectedMode: useAlpha ? "alpha" : "luminance",
  };
}
