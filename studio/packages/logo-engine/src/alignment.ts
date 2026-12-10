import type { LogoRejectionReason } from "@pfs/schema";
import { median } from "./metrics.js";
import type { MaskCandidate, RawComponent } from "./types.js";

export interface RowCluster {
  rowIndex: number;
  components: RawComponent[];
  medianHeight: number;
  minY: number;
  maxY: number;
}

export interface AlignedRegion {
  id: string;
  /** Bounding box in detection-image coordinates */
  x: number;
  y: number;
  width: number;
  height: number;
  rowIndex: number;
  assignedChar: string;
  status: "accepted" | "rejected" | "uncertain" | "ignored";
  confidence: number;
  rejectionReason?: LogoRejectionReason;
  /** Component IDs merged into this region, or split sub-box info */
  sourceComponentIds: string[];
  /** Pixel count of foreground ink */
  pixelCount: number;
  /** Estimated median stroke width in detection-image pixels */
  strokeWidthPx?: number;
  /** Whether this region was produced by splitting a touching component */
  wasSplit?: boolean;
  /** Owned horizontal/vertical sub-mask slice when split or overlapping */
  ownerMask?: Uint8Array;
}

export interface AlignmentResult {
  titleUsed: string;
  regions: AlignedRegion[];
  score: number;
  margin: number;
  rowClusters: RowCluster[];
}

/**
 * Group components into horizontal text rows by vertical overlap and center-Y proximity.
 */
export function groupComponentsIntoRows(components: readonly RawComponent[]): RowCluster[] {
  if (components.length === 0) return [];

  // Filter out huge solid-badge background frames before row grouping
  const sorted = [...components].sort((a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5));
  const clusters: RowCluster[] = [];

  for (const comp of sorted) {
    const cy = comp.y + comp.height * 0.5;
    let bestRow: RowCluster | null = null;
    let bestOverlap = -1;

    for (const row of clusters) {
      const overlap = Math.min(row.maxY, comp.y + comp.height) - Math.max(row.minY, comp.y);
      const minH = Math.max(1, Math.min(row.medianHeight, comp.height));
      const rowCy = (row.minY + row.maxY) * 0.5;
      const dist = Math.abs(cy - rowCy);

      if (
        dist <= Math.max(row.medianHeight, comp.height) * 0.55 ||
        (overlap > minH * 0.45 && dist <= Math.max(row.medianHeight, comp.height) * 0.85)
      ) {
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestRow = row;
        }
      }
    }

    if (bestRow) {
      bestRow.components.push(comp);
      bestRow.minY = Math.min(bestRow.minY, comp.y);
      bestRow.maxY = Math.max(bestRow.maxY, comp.y + comp.height);
      const hs = bestRow.components.map((c) => c.height).sort((a, b) => a - b);
      bestRow.medianHeight = hs[Math.floor(hs.length / 2)];
    } else {
      clusters.push({
        rowIndex: clusters.length,
        components: [comp],
        medianHeight: comp.height,
        minY: comp.y,
        maxY: comp.y + comp.height,
      });
    }
  }

  // Sort rows top-to-bottom, components left-to-right within each row
  clusters.sort((a, b) => a.minY - b.minY);
  clusters.forEach((row, idx) => {
    row.rowIndex = idx;
    row.components.sort((a, b) => a.x - b.x);
  });

  return clusters;
}

/**
 * Merge vertically stacked fragments within a row or adjacent small dots/accents
 * (e.g., i/j dots, stencil halves) before DP, while keeping track of constituent IDs.
 */
function preMergeStackedFragments(
  rows: RowCluster[],
  stencilBands: boolean,
): Array<{ comp: RawComponent; rowIndex: number; sourceIds: string[] }> {
  const all: Array<{ comp: RawComponent; rowIndex: number; sourceIds: string[] }> = [];
  for (const row of rows) {
    for (const c of row.components) {
      all.push({ comp: c, rowIndex: row.rowIndex, sourceIds: [c.id] });
    }
  }
  if (all.length < 2) return all;

  const heights = all.map((a) => a.comp.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 24;

  const used = new Set<number>();
  const merged: Array<{ comp: RawComponent; rowIndex: number; sourceIds: string[] }> = [];

  for (let i = 0; i < all.length; i++) {
    if (used.has(i)) continue;
    let acc = { ...all[i].comp };
    let rowIdx = all[i].rowIndex;
    const ids = [...all[i].sourceIds];
    used.add(i);

    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < all.length; j++) {
        if (used.has(j)) continue;
        const other = all[j].comp;
        const xOverlap =
          Math.min(acc.x + acc.width, other.x + other.width) - Math.max(acc.x, other.x);
        const minW = Math.max(1, Math.min(acc.width, other.width));
        const vGap = Math.max(
          0,
          Math.max(other.y - (acc.y + acc.height), acc.y - (other.y + other.height)),
        );
        const smallerH = Math.min(acc.height, other.height);
        const largerH = Math.max(acc.height, other.height);

        // Merge detached dots (i, j, !, ?, :) or vertical stencil halves
        const isDotOrAccent =
          (rowIdx === all[j].rowIndex || (smallerH <= largerH * 0.38 &&
            Math.min(acc.width, other.width) <= largerH * 0.45 && vGap <= largerH * 0.32 &&
            (rows[rowIdx].components.length === 1 || rows[all[j].rowIndex].components.length === 1 ||
              smallerH <= largerH * 0.2))) &&
          xOverlap / minW >= 0.35 && vGap <= medH * 0.45 && smallerH <= medH * 0.5 && largerH <= medH * 1.4;
        const isStencilSplit =
          rowIdx === all[j].rowIndex &&
          xOverlap / minW >= 0.55 &&
          vGap <= medH * 0.35 &&
          (stencilBands || acc.height < acc.width * 0.95 ||
            other.height < other.width * 0.95 ||
            (Math.abs(acc.width - other.width) <= 2 && xOverlap / minW >= 0.9)) &&
          Math.max(acc.y + acc.height, other.y + other.height) - Math.min(acc.y, other.y) <=
            medH * 2.6;

        if (isDotOrAccent || isStencilSplit) {
          const minX = Math.min(acc.x, other.x);
          const minY = Math.min(acc.y, other.y);
          const maxX = Math.max(acc.x + acc.width, other.x + other.width);
          const maxY = Math.max(acc.y + acc.height, other.y + other.height);
          if (other.height > acc.height) rowIdx = all[j].rowIndex;
          acc = {
            ...acc,
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            pixelCount: acc.pixelCount + other.pixelCount,
            strokeWidthPx: Math.max(acc.strokeWidthPx, other.strokeWidthPx),
          };
          ids.push(...all[j].sourceIds);
          used.add(j);
          changed = true;
        }
      }
    }
    merged.push({ comp: acc, rowIndex: rowIdx, sourceIds: ids });
  }

  // Re-sort by rowIndex then X
  merged.sort((a, b) => (a.rowIndex !== b.rowIndex ? a.rowIndex - b.rowIndex : a.comp.x - b.comp.x));
  return merged;
}

/**
 * Compute expected aspect ratio range [minAspect, maxAspect] for a character.
 */
function charAspectBounds(ch: string): { min: number; max: number; ideal: number; isNarrow: boolean } {
  const upper = ch.toUpperCase();
  if (ch === "i" || ch === "I" || ch === "1" || ch === "!" || ch === "|" || ch === ":" || ch === ".") {
    return { min: 0.08, max: 0.65, ideal: 0.25, isNarrow: true };
  }
  if (ch === "l") {
    return { min: 0.08, max: 0.85, ideal: 0.35, isNarrow: true };
  }
  if (upper === "M" || upper === "W") {
    return { min: 0.65, max: 1.55, ideal: 1.05, isNarrow: false };
  }
  if (ch === "-" || ch === "—" || ch === "_") {
    return { min: 1.2, max: 6.0, ideal: 2.5, isNarrow: false };
  }
  return { min: 0.35, max: 1.25, ideal: 0.72, isNarrow: false };
}

/**
 * Coarse character-shape agreement score in [0, 1] comparing a component's
 * aspect ratio, ink density, and vertical position against expected character properties.
 */
function coarseCharShapeScore(
  comp: { width: number; height: number; pixelCount: number },
  ch: string,
  medianHeight: number,
): number {
  const aspect = comp.width / Math.max(1, comp.height);
  const bounds = charAspectBounds(ch);
  let aspectScore = 1.0;
  if (aspect < bounds.min) {
    aspectScore = Math.max(0, 1 - (bounds.min - aspect) / Math.max(0.1, bounds.min));
  } else if (aspect > bounds.max) {
    aspectScore = Math.max(0, 1 - (aspect - bounds.max) / Math.max(0.2, bounds.max));
  } else {
    aspectScore = 1 - Math.min(0.25, Math.abs(aspect - bounds.ideal) * 0.25);
  }

  const heightRatio = comp.height / Math.max(1, medianHeight);
  let heightScore = 1.0;
  if (heightRatio < 0.35 || heightRatio > 1.8) {
    heightScore = Math.max(0, 1 - Math.abs(heightRatio - 1.0) * 0.6);
  }

  const fillDensity = comp.pixelCount / Math.max(1, comp.width * comp.height);
  const densityScore = fillDensity >= 0.12 && fillDensity <= 0.92 ? 1.0 : 0.4;

  return aspectScore * 0.55 + heightScore * 0.3 + densityScore * 0.15;
}

/**
 * Find best vertical split column inside a wide component using foreground ink projection.
 * Returns null if no clean valley exists.
 */
function findBestSplitValley(
  mask: Uint8Array,
  imgW: number,
  comp: RawComponent,
  kParts: number = 2,
): number[] | null {
  if (comp.width < 12 || kParts < 2) return null;
  const colSums = new Int32Array(comp.width);
  for (let x = 0; x < comp.width; x++) {
    let s = 0;
    for (let y = comp.y; y < comp.y + comp.height; y++) {
      if (mask[y * imgW + (comp.x + x)]) s++;
    }
    colSums[x] = s;
  }

  const cuts: number[] = [];
  for (let p = 1; p < kParts; p++) {
    const target = (comp.width * p) / kParts;
    const searchStart = Math.max(3, Math.floor(target - comp.width * 0.22));
    const searchEnd = Math.min(comp.width - 4, Math.ceil(target + comp.width * 0.22));
    let bestX = -1;
    let bestCost = Infinity;
    for (let x = searchStart; x <= searchEnd; x++) {
      const distPenalty = Math.abs(x - target) / comp.width;
      const inkCost = colSums[x] / Math.max(1, comp.height);
      const cost = inkCost + distPenalty * 0.25;
      if (cost < bestCost) {
        bestCost = cost;
        bestX = x;
      }
    }
    if (bestX < 0) return null;
    // Allow touching-stem split when component is clearly wide (>= 1.2x height) even if stems overlap
    if (colSums[bestX] > comp.height * 0.88 && comp.width < comp.height * 1.2) return null;
    cuts.push(bestX);
  }
  return cuts;
}

interface TitleVariant {
  rawTitle: string;
  chars: string[];
  spaceBefore: boolean[];
  isOriginalCase: boolean;
}

// Fit the top and bottom of aligned letters within each row. This lets a small
// second line have its own scale and distinguishes x-height from descenders.
function caseFit(regions: AlignedRegion[], variant: TitleVariant, mask: MaskCandidate): number {
  const rows = new Map<number, AlignedRegion[]>();
  for (const r of regions) {
    if (r.status !== "accepted" || !/^[a-z]$/i.test(r.assignedChar)) continue;
    if (!rows.has(r.rowIndex)) rows.set(r.rowIndex, []);
    rows.get(r.rowIndex)!.push(r);
  }
  let error = 0;
  for (const row of rows.values()) {
    const letters = row.map(r => {
      const ch = r.assignedChar;
      const top = /[acemnorsuvwxzgpqy]/.test(ch) ? 0.72 : 1;
      const bottom = /[gjpqy]/.test(ch) ? -0.24 : 0;
      return { r, top, bottom };
    });
    const scale = median(letters.map(({r, top, bottom}) => r.height / (top - bottom)), 1);
    const baseline = median(letters.map(({r, bottom}) => r.y + r.height + bottom * scale), 0);
    for (const {r, top, bottom} of letters) {
      const topError = Math.abs((baseline - r.y) / scale - top);
      const bottomError = Math.abs((baseline - r.y - r.height) / scale - bottom);
      error += Math.min(0.6, topError + bottomError);
      // b/d/h/k have a single upright above x-height. Their capitals
      // spread ink across the upper band even at the same total height.
      if (/^[bdhk]$/i.test(r.assignedChar) && r.width >= 5) {
        const spans: number[] = [];
        for (let y = r.y + Math.ceil(r.height * 0.10); y < r.y + r.height * 0.24; y++) {
          let first = r.width, last = -1;
          for (let x = 0; x < r.width; x++) {
            if (mask.mask[y * mask.width + r.x + x]) {
              first = Math.min(first, x);
              last = x;
            }
          }
          if (last >= first) spans.push((last - first + 1) / r.width);
        }
        if (spans.length) {
          const spread = median(spans, 0);
          error += /^[A-Z]$/.test(r.assignedChar)
            ? Math.max(0, 0.58 - spread) : Math.max(0, spread - 0.55);
        }
      }
    }
  }
  // Uniform-height letterforms often cannot distinguish case. Prefer caps
  // unless the metadata explicitly uses lowercase throughout.
  const prior = variant.rawTitle === variant.rawTitle.toUpperCase() ? 0.12 :
    variant.isOriginalCase && variant.rawTitle === variant.rawTitle.toLowerCase() ? 0.16 :
    variant.isOriginalCase ? 0.04 : 0;
  return prior - error;
}

function buildTitleVariants(titleCandidates: string[]): TitleVariant[] {
  const seen = new Set<string>();
  const variants: TitleVariant[] = [];

  for (const raw of titleCandidates) {
    const nfc = raw.normalize("NFC").trim();
    if (!nfc) continue;
    for (const [idx, candidateStr] of [nfc, nfc.toUpperCase(), nfc.toLowerCase()].entries()) {
      if (seen.has(candidateStr)) continue;
      seen.add(candidateStr);

      const chars: string[] = [];
      const spaceBefore: boolean[] = [];
      let pendingSpace = false;
      for (const ch of Array.from(candidateStr)) {
        if (/\s/.test(ch)) {
          pendingSpace = true;
        } else {
          chars.push(ch);
          spaceBefore.push(pendingSpace);
          pendingSpace = false;
        }
      }
      if (chars.length > 0) {
        variants.push({ rawTitle: candidateStr, chars, spaceBefore, isOriginalCase: idx === 0 });
      }
    }
  }
  return variants;
}

/**
 * Align segmented components against normalized title candidates using bounded DP.
 * Operations supported:
 *  - 1-to-1 match (comp i -> char j)
 *  - 2-to-1 merge (comp i, i+1 -> char j, e.g. horizontal stencil break)
 *  - 1-to-2 split (comp i -> char j, j+1, e.g. touching letters)
 *  - skip component (artwork/emblem/underline)
 *  - skip title character (missing/subsumed character)
 */
export function alignComponentsToTitle(
  maskCand: MaskCandidate,
  titleCandidates: string[],
): AlignmentResult {
  let stencilBands = false;
  let rowClusters = groupComponentsIntoRows(maskCand.components);
  // A stencil cut can split every letter into the same two horizontal bands.
  // Only join bands when each already has enough pieces for the whole title
  // and its pieces line up with ink on the opposite side of the cut.
  if (rowClusters.length === 2) {
    const [upper, lower] = rowClusters;
    const count = Math.max(...titleCandidates.map(t => Array.from(t.replace(/\s/g, "")).length));
    const height = Math.min(upper.medianHeight, lower.medianHeight);
    const coveredBy = (a: RawComponent, others: RawComponent[]) => others.some(b =>
      Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) >= 0.6 * Math.min(a.width, b.width));
    if (count >= 3 && upper.components.length >= count && lower.components.length >= count &&
        lower.minY - upper.maxY <= height * 0.4 && Math.max(upper.medianHeight, lower.medianHeight) < height * 1.4 &&
        upper.components.every(c => coveredBy(c, lower.components)) && lower.components.every(c => coveredBy(c, upper.components))) {
      stencilBands = true;
      rowClusters = [{ rowIndex: 0, minY: upper.minY, maxY: lower.maxY, medianHeight: lower.maxY - upper.minY,
        components: [...upper.components, ...lower.components] }];
    }
  }
  const items = preMergeStackedFragments(rowClusters, stencilBands);
  const variants = buildTitleVariants(titleCandidates);

  if (items.length === 0 || variants.length === 0) {
    return {
      titleUsed: titleCandidates[0] ?? "",
      regions: items.map((it, idx) => ({
        id: `reg_${idx}`,
        x: it.comp.x,
        y: it.comp.y,
        width: it.comp.width,
        height: it.comp.height,
        rowIndex: it.rowIndex,
        assignedChar: "",
        status: "rejected",
        confidence: 0,
        rejectionReason: items.length === 0 ? "NO_COMPONENTS" : "NO_TITLE_CANDIDATES",
        sourceComponentIds: it.sourceIds,
        pixelCount: it.comp.pixelCount,
      })),
      score: 0,
      margin: 0,
      rowClusters,
    };
  }

  // Filter obvious giant solid frames or tiny specks from DP matching, keep them as ignored
  const heights = items.map((it) => it.comp.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 24;
  const totalImgArea = maskCand.width * maskCand.height;

  const activeItems: typeof items = [];
  const ignoredRegions: AlignedRegion[] = [];

  for (const it of items) {
    const c = it.comp;
    const areaFrac = (c.width * c.height) / Math.max(1, totalImgArea);
    const aspect = c.width / Math.max(1, c.height);
    const isGiantFrame = areaFrac > 0.5 && c.pixelCount / Math.max(1, c.width * c.height) > 0.6;
    const isUnderline = c.height < medH * 0.22 && aspect > 4.0;
    const isSpeck = c.height < Math.max(3, medH * 0.16) && c.width < Math.max(3, medH * 0.16);

    if (isGiantFrame || isUnderline || isSpeck) {
      ignoredRegions.push({
        id: `ign_${ignoredRegions.length}`,
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height,
        rowIndex: it.rowIndex,
        assignedChar: "",
        status: "ignored",
        confidence: 0,
        rejectionReason: "NON_LETTER_ARTWORK",
        sourceComponentIds: it.sourceIds,
        pixelCount: c.pixelCount,
      });
    } else {
      activeItems.push(it);
    }
  }

  const rowMedH = new Map(rowClusters.map(row => [row.rowIndex, row.medianHeight]));

  let bestResult: AlignmentResult | null = null;
  let secondBestScore = -Infinity;

  for (const variant of variants) {
    const N = activeItems.length;
    const M = variant.chars.length;
    if (N === 0) continue;

    // DP table: dp[i][j] = max score aligning activeItems[0..i-1] with chars[0..j-1]
    const NEG_INF = -1e9;
    const dp: number[][] = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(NEG_INF));
    type BackPtr = {
      pi: number;
      pj: number;
      op: "match" | "merge2" | "split2" | "split3" | "skipComp" | "skipChar";
      splitCuts?: number[];
    };
    const back: Array<Array<BackPtr | null>> = Array.from({ length: N + 1 }, () =>
      new Array(M + 1).fill(null),
    );

    dp[0][0] = 0;

    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= M; j++) {
        const cur = dp[i][j];
        if (cur <= NEG_INF / 2) continue;

        // 1. Skip component (artwork / emblem / noise)
        if (i < N) {
          const skipPen = -0.35;
          if (cur + skipPen > dp[i + 1][j]) {
            dp[i + 1][j] = cur + skipPen;
            back[i + 1][j] = { pi: i, pj: j, op: "skipComp" };
          }
        }

        // 2. Skip title character
        if (j < M) {
          const skipCharPen = -0.45;
          if (cur + skipCharPen > dp[i][j + 1]) {
            dp[i][j + 1] = cur + skipCharPen;
            back[i][j + 1] = { pi: i, pj: j, op: "skipChar" };
          }
        }

        // 3. 1-to-1 match
        if (i < N && j < M) {
          const item = activeItems[i];
          const itemMedH = rowMedH.get(item.rowIndex) ?? medH;
          const ch = variant.chars[j];
          const shape = coarseCharShapeScore(item.comp, ch, itemMedH);
          // Word-gap bonus if title has space before char j and component has a wide gap from i-1
          let gapBonus = 0;
          if (j > 0 && i > 0 && item.rowIndex === activeItems[i - 1].rowIndex) {
            const gap = item.comp.x - (activeItems[i - 1].comp.x + activeItems[i - 1].comp.width);
            if (variant.spaceBefore[j] && gap > itemMedH * 0.25) gapBonus = 0.15;
          }
          const score = 1.0 * shape + gapBonus;
          if (cur + score > dp[i + 1][j + 1]) {
            dp[i + 1][j + 1] = cur + score;
            back[i + 1][j + 1] = { pi: i, pj: j, op: "match" };
          }
        }

        // 4. 2-to-1 merge (horizontal stencil fragments)
        if (i + 1 < N && j < M) {
          const a = activeItems[i];
          const b = activeItems[i + 1];
          if (a.rowIndex === b.rowIndex) {
            const hGap = b.comp.x - (a.comp.x + a.comp.width);
            const itemMedH = rowMedH.get(a.rowIndex) ?? medH;
            const twoStems = Math.max(a.comp.width, b.comp.width) < itemMedH * 0.22;
            if (hGap >= -2 && hGap <= itemMedH * (twoStems ? 0.48 : 0.22)) {
              const minX = Math.min(a.comp.x, b.comp.x);
              const minY = Math.min(a.comp.y, b.comp.y);
              const maxX = Math.max(a.comp.x + a.comp.width, b.comp.x + b.comp.width);
              const maxY = Math.max(a.comp.y + a.comp.height, b.comp.y + b.comp.height);
              const mergedDim = {
                width: maxX - minX,
                height: maxY - minY,
                pixelCount: a.comp.pixelCount + b.comp.pixelCount,
              };
              const shape = coarseCharShapeScore(mergedDim, variant.chars[j], itemMedH);
              const score = 0.9 * shape - 0.15;
              if (cur + score > dp[i + 2][j + 1]) {
                dp[i + 2][j + 1] = cur + score;
                back[i + 2][j + 1] = { pi: i, pj: j, op: "merge2" };
              }
            }
          }
        }

        // 5. 1-to-2 split (touching letters)
        if (i < N && j + 1 < M) {
          const item = activeItems[i];
          const localHeight = rowMedH.get(item.rowIndex) ?? medH;
          const aspect = item.comp.width / Math.max(1, item.comp.height);
          if (aspect >= 0.85) {
            const cuts = findBestSplitValley(maskCand.mask, maskCand.width, item.comp, 2);
            if (cuts && cuts.length === 1) {
              const cutX = cuts[0];
              const leftDim = {
                width: cutX,
                height: item.comp.height,
                pixelCount: Math.round(item.comp.pixelCount * (cutX / item.comp.width)),
              };
              const rightDim = {
                width: item.comp.width - cutX,
                height: item.comp.height,
                pixelCount: Math.round(
                  item.comp.pixelCount * ((item.comp.width - cutX) / item.comp.width),
                ),
              };
              const s1 = coarseCharShapeScore(leftDim, variant.chars[j], localHeight);
              const s2 = coarseCharShapeScore(rightDim, variant.chars[j + 1], localHeight);
              const score = (s1 + s2) * 0.9 - 0.12;
              if (cur + score > dp[i + 1][j + 2]) {
                dp[i + 1][j + 2] = cur + score;
                back[i + 1][j + 2] = { pi: i, pj: j, op: "split2", splitCuts: cuts };
              }
            }
          }
        }
        // 6. 1-to-3 split (3 touching letters)
        if (i < N && j + 2 < M) {
          const item = activeItems[i];
          const localHeight = rowMedH.get(item.rowIndex) ?? medH;
          const aspect = item.comp.width / Math.max(1, item.comp.height);
          if (aspect >= 1.75) {
            const cuts = findBestSplitValley(maskCand.mask, maskCand.width, item.comp, 3);
            if (cuts && cuts.length === 2) {
              const [c1, c2] = cuts;
              const w1 = c1;
              const w2 = c2 - c1;
              const w3 = item.comp.width - c2;
              const s1 = coarseCharShapeScore(
                { width: w1, height: item.comp.height, pixelCount: Math.round(item.comp.pixelCount * (w1 / item.comp.width)) },
                variant.chars[j],
                localHeight,
              );
              const s2 = coarseCharShapeScore(
                { width: w2, height: item.comp.height, pixelCount: Math.round(item.comp.pixelCount * (w2 / item.comp.width)) },
                variant.chars[j + 1],
                localHeight,
              );
              const s3 = coarseCharShapeScore(
                { width: w3, height: item.comp.height, pixelCount: Math.round(item.comp.pixelCount * (w3 / item.comp.width)) },
                variant.chars[j + 2],
                localHeight,
              );
              const score = (s1 + s2 + s3) * 0.88 - 0.18;
              if (cur + score > dp[i + 1][j + 3]) {
                dp[i + 1][j + 3] = cur + score;
                back[i + 1][j + 3] = { pi: i, pj: j, op: "split3", splitCuts: cuts };
              }
            }
          }
        }
      }
    }

    // Backtrack
    const aligned: AlignedRegion[] = [];
    let ci = N;
    let cj = M;
    let regIdx = 0;

    while (ci > 0 || cj > 0) {
      const ptr = back[ci][cj];
      if (!ptr) break;
      const localHeight = rowMedH.get(activeItems[ptr.pi]?.rowIndex) ?? medH;

      if (ptr.op === "match") {
        const it = activeItems[ptr.pi];
        const ch = variant.chars[ptr.pj];
        const shape = coarseCharShapeScore(it.comp, ch, localHeight);
        aligned.push({
          id: `reg_${regIdx++}`,
          x: it.comp.x,
          y: it.comp.y,
          width: it.comp.width,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: ch,
          status: shape >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, shape)),
          rejectionReason: shape < 0.45 ? "INSUFFICIENT_EVIDENCE" : undefined,
          sourceComponentIds: it.sourceIds,
          pixelCount: it.comp.pixelCount,
          strokeWidthPx: it.comp.strokeWidthPx,
        });
      } else if (ptr.op === "merge2") {
        const a = activeItems[ptr.pi];
        const b = activeItems[ptr.pi + 1];
        const ch = variant.chars[ptr.pj];
        const minX = Math.min(a.comp.x, b.comp.x);
        const minY = Math.min(a.comp.y, b.comp.y);
        const maxX = Math.max(a.comp.x + a.comp.width, b.comp.x + b.comp.width);
        const maxY = Math.max(a.comp.y + a.comp.height, b.comp.y + b.comp.height);
        const shape = coarseCharShapeScore(
          { width: maxX - minX, height: maxY - minY, pixelCount: a.comp.pixelCount + b.comp.pixelCount },
          ch,
          localHeight,
        );
        aligned.push({
          id: `reg_${regIdx++}`,
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
          rowIndex: a.rowIndex,
          assignedChar: ch,
          status: shape >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, shape * 0.92)),
          rejectionReason: shape < 0.45 ? "INSUFFICIENT_EVIDENCE" : undefined,
          sourceComponentIds: [...a.sourceIds, ...b.sourceIds],
          pixelCount: a.comp.pixelCount + b.comp.pixelCount,
          strokeWidthPx: Math.max(a.comp.strokeWidthPx, b.comp.strokeWidthPx),
        });
      } else if (ptr.op === "split2" && ptr.splitCuts) {
        const it = activeItems[ptr.pi];
        const cutX = ptr.splitCuts[0];
        const ch1 = variant.chars[ptr.pj];
        const ch2 = variant.chars[ptr.pj + 1];
        const w1 = cutX;
        const w2 = it.comp.width - cutX;
        const s1 = coarseCharShapeScore(
          { width: w1, height: it.comp.height, pixelCount: Math.round(it.comp.pixelCount * (w1 / it.comp.width)) },
          ch1,
          localHeight,
        );
        const s2 = coarseCharShapeScore(
          { width: w2, height: it.comp.height, pixelCount: Math.round(it.comp.pixelCount * (w2 / it.comp.width)) },
          ch2,
          localHeight,
        );
        aligned.push({
          id: `reg_${regIdx++}`,
          x: it.comp.x + cutX,
          y: it.comp.y,
          width: w2,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: ch2,
          status: s2 >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, s2 * 0.88)),
          rejectionReason: s2 < 0.45 ? "AMBIGUOUS_LIGATURE" : undefined,
          sourceComponentIds: it.sourceIds,
          pixelCount: Math.round(it.comp.pixelCount * (w2 / it.comp.width)),
          strokeWidthPx: it.comp.strokeWidthPx,
          wasSplit: true,
        });
        aligned.push({
          id: `reg_${regIdx++}`,
          x: it.comp.x,
          y: it.comp.y,
          width: w1,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: ch1,
          status: s1 >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, s1 * 0.88)),
          rejectionReason: s1 < 0.45 ? "AMBIGUOUS_LIGATURE" : undefined,
          sourceComponentIds: it.sourceIds,
          pixelCount: Math.round(it.comp.pixelCount * (w1 / it.comp.width)),
          strokeWidthPx: it.comp.strokeWidthPx,
          wasSplit: true,
        });
      } else if (ptr.op === "split3" && ptr.splitCuts && ptr.splitCuts.length === 2) {
        const it = activeItems[ptr.pi];
        const [c1, c2] = ptr.splitCuts;
        const parts = [
          { x: it.comp.x + c2, w: it.comp.width - c2, ch: variant.chars[ptr.pj + 2] },
          { x: it.comp.x + c1, w: c2 - c1, ch: variant.chars[ptr.pj + 1] },
          { x: it.comp.x, w: c1, ch: variant.chars[ptr.pj] },
        ];
        for (const p of parts) {
          const sc = coarseCharShapeScore(
            { width: p.w, height: it.comp.height, pixelCount: Math.round(it.comp.pixelCount * (p.w / it.comp.width)) },
            p.ch,
            localHeight,
          );
          aligned.push({
            id: `reg_${regIdx++}`,
            x: p.x,
            y: it.comp.y,
            width: p.w,
            height: it.comp.height,
            rowIndex: it.rowIndex,
            assignedChar: p.ch,
            status: sc >= 0.45 ? "accepted" : "uncertain",
            confidence: Math.max(0, Math.min(1, sc * 0.86)),
            rejectionReason: sc < 0.45 ? "AMBIGUOUS_LIGATURE" : undefined,
            sourceComponentIds: it.sourceIds,
            pixelCount: Math.round(it.comp.pixelCount * (p.w / it.comp.width)),
            strokeWidthPx: it.comp.strokeWidthPx,
            wasSplit: true,
          });
        }
      } else if (ptr.op === "skipComp") {
        const it = activeItems[ptr.pi];
        aligned.push({
          id: `reg_${regIdx++}`,
          x: it.comp.x,
          y: it.comp.y,
          width: it.comp.width,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: "",
          status: "rejected",
          confidence: 0,
          rejectionReason: "NON_LETTER_ARTWORK",
          sourceComponentIds: it.sourceIds,
          pixelCount: it.comp.pixelCount,
          strokeWidthPx: it.comp.strokeWidthPx,
        });
      }

      ci = ptr.pi;
      cj = ptr.pj;
    }

    aligned.reverse();
    const totalScore = dp[N][M] + caseFit(aligned, variant, maskCand);
    if (bestResult === null || totalScore > bestResult.score) {
      if (bestResult) secondBestScore = Math.max(secondBestScore, bestResult.score);
      bestResult = {
        titleUsed: variant.rawTitle,
        regions: [...aligned, ...ignoredRegions],
        score: totalScore,
        margin: 0,
        rowClusters,
      };
    } else {
      secondBestScore = Math.max(secondBestScore, totalScore);
    }
  }

  if (!bestResult) {
    return {
      titleUsed: titleCandidates[0] ?? "",
      regions: ignoredRegions,
      score: 0,
      margin: 0,
      rowClusters,
    };
  }

  bestResult.margin = Number.isFinite(secondBestScore)
    ? Math.max(0, bestResult.score - secondBestScore)
    : bestResult.score;
  return bestResult;
}
