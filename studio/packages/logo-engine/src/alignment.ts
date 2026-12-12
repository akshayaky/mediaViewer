import type { LogoRejectionReason } from "@pfs/schema";
import { median } from "./metrics.js";
import { measureLetter, ownsInk } from "./letterIdentity.js";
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
  identityScore?: number;
  rejectionReason?: LogoRejectionReason;
  /** Component IDs merged into this region, or split sub-box info */
  sourceComponentIds: string[];
  /** 1-based component label IDs from MaskCandidate.labelMap owned by this region */
  sourceLabelIds?: number[];
  /** Word index within titleUsed */
  wordIndex?: number;
  /** Pixel count of foreground ink */
  pixelCount: number;
  /** Estimated median stroke width in detection-image pixels */
  strokeWidthPx?: number;
  /** Whether this region was produced by splitting a touching component */
  wasSplit?: boolean;
  /** Owned sub-mask in detection-grid coordinates local to (x, y, width, height) */
  ownerMask?: Uint8Array;
}

export interface AlignmentResult {
  titleUsed: string;
  regions: AlignedRegion[];
  score: number;
  margin: number;
  rowClusters: RowCluster[];
}

function isHollowEnclosingFrame(
  comp: RawComponent,
  all: readonly RawComponent[],
  imgW: number,
  imgH: number,
): boolean {
  if (comp.width < imgW * 0.52 || comp.height < imgH * 0.42) return false;
  const fill = comp.pixelCount / Math.max(1, comp.width * comp.height);
  if (fill >= 0.55) return false;

  let enclosed = 0;
  const minEnclosedH = Math.max(14, comp.height * 0.15);
  for (const o of all) {
    if (o.id === comp.id) continue;
    // Only count substantial letter-sized components, not tiny 6-18px brush splatters around calligraphy
    if (o.height < minEnclosedH || o.pixelCount < 45) continue;
    if (
      o.width < comp.width * 0.65 &&
      o.height < comp.height * 0.72 &&
      o.x >= comp.x &&
      o.y >= comp.y &&
      o.x + o.width <= comp.x + comp.width &&
      o.y + o.height <= comp.y + comp.height
    ) {
      enclosed++;
    }
  }
  return enclosed >= 3;
}

interface TrimmedComponentResult {
  components: RawComponent[];
  ignored: RawComponent[];
  ownerMasksByCompId: Map<string, Uint8Array>;
  badgePlateInk: number;
}

/**
 * Trim long thin decorative divider bars / underlines attached to an anchor letter
 * (e.g. T-bar, L-underline) FIRST, then filter pure hollow enclosing frames.
 */
function preprocessDecorativeComponents(
  maskCand: MaskCandidate,
): TrimmedComponentResult {
  const { components, labelMap, width: imgW, height: imgH } = maskCand;
  const trimmedStage: RawComponent[] = [];
  const ignored: RawComponent[] = [];
  const ownerMasksByCompId = new Map<string, Uint8Array>();

  for (const comp of components) {
    let handled = false;
    // Check if this wide component has a tall letter core + long thin horizontal bar spanning over/under >= 2 components
    if (labelMap && comp.width > imgW * 0.45 && comp.height >= 24) {
      const enclosedInX = components.filter(
        (o) =>
          o.id !== comp.id &&
          o.height >= 12 &&
          o.width < comp.width * 0.4 &&
          o.x >= comp.x &&
          o.x + o.width <= comp.x + comp.width,
      );

      if (enclosedInX.length >= 2) {
        const colSpan = new Int32Array(comp.width);
        for (let dx = 0; dx < comp.width; dx++) {
          let mnY = comp.height;
          let mxY = -1;
          const x = comp.x + dx;
          for (let dy = 0; dy < comp.height; dy++) {
            const y = comp.y + dy;
            if (labelMap[y * imgW + x] === comp.labelId) {
              if (dy < mnY) mnY = dy;
              if (dy > mxY) mxY = dy;
            }
          }
          if (mxY >= mnY) colSpan[dx] = mxY - mnY + 1;
        }

        const tallThresh = comp.height * 0.3;
        let coreMin = comp.width;
        let coreMax = -1;
        let tallCols = 0;
        for (let dx = 0; dx < comp.width; dx++) {
          if (colSpan[dx] >= tallThresh) {
            tallCols++;
            if (dx < coreMin) coreMin = dx;
            if (dx > coreMax) coreMax = dx;
          }
        }

        if (coreMax >= coreMin && tallCols < comp.width * 0.42) {
          const coreLeftWorld = comp.x + coreMin;
          const coreRightWorld = comp.x + coreMax;
          const enclosedRight = enclosedInX.filter((o) => o.x > coreRightWorld + 2);
          const enclosedLeft = enclosedInX.filter((o) => o.x + o.width < coreLeftWorld - 2);

          if (enclosedRight.length >= 2 && enclosedLeft.length === 0) {
            const firstEncX = Math.min(...enclosedRight.map((o) => o.x));
            let thinCheckCols = 0;
            for (let dx = Math.min(comp.width - 1, firstEncX - comp.x); dx < comp.width; dx++) {
              if (colSpan[dx] > comp.height * 0.25) thinCheckCols++;
            }
            if (thinCheckCols <= (comp.x + comp.width - firstEncX) * 0.25) {
              const trimRightWorld = Math.min(
                comp.x + comp.width - 1,
                Math.max(coreRightWorld + Math.round(comp.height * 0.2), firstEncX - 2),
              );
              const newW = Math.max(4, trimRightWorld - comp.x + 1);
              const owner = new Uint8Array(newW * comp.height);
              let pxCnt = 0;
              for (let dy = 0; dy < comp.height; dy++) {
                const y = comp.y + dy;
                for (let dx = 0; dx < newW; dx++) {
                  const x = comp.x + dx;
                  if (labelMap[y * imgW + x] === comp.labelId) {
                    owner[dy * newW + dx] = 1;
                    pxCnt++;
                  }
                }
              }
              if (pxCnt >= 12) {
                ownerMasksByCompId.set(comp.id, owner);
                trimmedStage.push({ ...comp, width: newW, pixelCount: pxCnt });
                handled = true;
              }
            }
          } else if (enclosedLeft.length >= 2 && enclosedRight.length === 0) {
            const lastEncRight = Math.max(...enclosedLeft.map((o) => o.x + o.width));
            const trimLeftWorld = Math.max(
              comp.x,
              Math.min(coreLeftWorld - Math.round(comp.height * 0.2), lastEncRight + 1),
            );
            const newW = Math.max(4, comp.x + comp.width - trimLeftWorld);
            const owner = new Uint8Array(newW * comp.height);
            let pxCnt = 0;
            for (let dy = 0; dy < comp.height; dy++) {
              const y = comp.y + dy;
              for (let dx = 0; dx < newW; dx++) {
                const x = trimLeftWorld + dx;
                if (labelMap[y * imgW + x] === comp.labelId) {
                  owner[dy * newW + dx] = 1;
                  pxCnt++;
                }
              }
            }
            if (pxCnt >= 12) {
              ownerMasksByCompId.set(comp.id, owner);
              trimmedStage.push({ ...comp, x: trimLeftWorld, width: newW, pixelCount: pxCnt });
              handled = true;
            }
          }
        }
      }
    }

    if (!handled) trimmedStage.push(comp);
  }

  const kept: RawComponent[] = [];
  let badgePlateInk = 0;
  for (const comp of trimmedStage) {
    if (isHollowEnclosingFrame(comp, trimmedStage, imgW, imgH)) {
      ignored.push(comp);
      continue;
    }
    // Reject solid-rimmed badge/plaque plates containing bright cutout letters (e.g. Tacoma FD brown ribbon/oval in lum_dark_on_light)
    if (
      labelMap &&
      comp.width > imgW * 0.5 &&
      comp.height >= 40 &&
      (comp.width * comp.height) / Math.max(1, imgW * imgH) > 0.14
    ) {
      const xStart = comp.x + Math.floor(comp.width * 0.22);
      const xEnd = comp.x + Math.ceil(comp.width * 0.78);
      const spanW = Math.max(1, xEnd - xStart);
      const searchH = Math.max(3, Math.floor(comp.height * 0.2));
      let bestTopFrac = 0;
      let bestBotFrac = 0;
      for (let dy = 0; dy < searchH; dy++) {
        let topH = 0;
        let botH = 0;
        const yt = comp.y + dy;
        const yb = comp.y + comp.height - 1 - dy;
        for (let x = xStart; x < xEnd; x++) {
          if (labelMap[yt * imgW + x] === comp.labelId) topH++;
          if (labelMap[yb * imgW + x] === comp.labelId) botH++;
        }
        if (topH / spanW > bestTopFrac) bestTopFrac = topH / spanW;
        if (botH / spanW > bestBotFrac) bestBotFrac = botH / spanW;
      }
      if (bestTopFrac > 0.72 && bestBotFrac > 0.72) {
        badgePlateInk += comp.pixelCount;
        ignored.push(comp);
        continue;
      }
    }
    kept.push(comp);
  }

  return { components: kept, ignored, ownerMasksByCompId, badgePlateInk };
}

/**
 * Group components into horizontal text rows by vertical overlap and center-Y proximity,
 * clustering tallest components first so small punctuation/apostrophes join existing rows.
 */
export function groupComponentsIntoRows(components: readonly RawComponent[]): RowCluster[] {
  if (components.length === 0) return [];

  // Tallest components first so real letters establish row heights before small dots/apostrophes attach
  const sorted = [...components].sort((a, b) =>
    b.height !== a.height ? b.height - a.height : a.y - b.y,
  );
  const clusters: RowCluster[] = [];

  for (const comp of sorted) {
    const cy = comp.y + comp.height * 0.5;
    let bestRow: RowCluster | null = null;
    let bestScore = -Infinity;

    for (const row of clusters) {
      const overlap = Math.min(row.maxY, comp.y + comp.height) - Math.max(row.minY, comp.y);
      const minH = Math.max(1, Math.min(row.medianHeight, comp.height));
      const maxH = Math.max(row.medianHeight, comp.height);
      const refH = Math.sqrt(row.medianHeight * comp.height);
      const rowCy = (row.minY + row.maxY) * 0.5;
      const dist = Math.abs(cy - rowCy);

      // Forbid merging vertically stacked components that overlap horizontally with an existing
      // component in the row without sharing the same vertical band (e.g. "Dinner for" above "Schmucks")
      let stackedConflict = false;
      for (const rc of row.components) {
        const xOv = Math.min(rc.x + rc.width, comp.x + comp.width) - Math.max(rc.x, comp.x);
        const yOv = Math.min(rc.y + rc.height, comp.y + comp.height) - Math.max(rc.y, comp.y);
        const minW = Math.max(1, Math.min(rc.width, comp.width));
        const pairMinH = Math.max(1, Math.min(rc.height, comp.height));
        if (xOv > minW * 0.35 && yOv < pairMinH * 0.4) {
          stackedConflict = true;
          break;
        }
      }
      if (stackedConflict) continue;

      // Height compatibility: prevent small normal letters from being absorbed into wide emblem/shield rows
      // (width > height * 2.5), while keeping normal stacked/inline symbols ("&" in DEADPOOL, "v" orbital arc).
      const hasEmblemInRow = row.components.some(
        (rc) => rc.width > rc.height * 2.5 && rc.height > comp.height * 1.4,
      );
      if (hasEmblemInRow && comp.width <= comp.height * 2.2) continue;
      const heightRatio = maxH / minH;
      const centeredInsideRow = comp.y >= row.minY - 2 && comp.y + comp.height <= row.maxY + 2;
      if (heightRatio > 2.25 && !centeredInsideRow) continue;

      // Also check horizontal-neighbor Y-continuity for gentle curved/arched words (e.g. ALAPPUZHA),
      // while blocking normal letters from attaching to wide irregular emblems/shields.
      let neighborLinked = false;
      const rowSpanY = row.maxY - row.minY;
      if (
        comp.width <= comp.height * 2.5 &&
        rowSpanY <= comp.height * 1.85 &&
        heightRatio <= 1.4
      ) {
        for (const rc of row.components) {
          if (rc.width > rc.height * 2.5) continue;
          const pairRatio = Math.max(rc.height, comp.height) / Math.max(1, Math.min(rc.height, comp.height));
          const hGap = Math.max(comp.x - (rc.x + rc.width), rc.x - (comp.x + comp.width));
          const rcCy = rc.y + rc.height * 0.5;
          if (hGap >= -3 && hGap <= refH * 0.9 && Math.abs(cy - rcCy) <= refH * 0.6 && pairRatio <= 1.4) {
            neighborLinked = true;
            break;
          }
        }
      }

      if (
        dist <= refH * 0.55 ||
        (overlap > minH * 0.45 && dist <= refH * 0.85) ||
        neighborLinked
      ) {
        const strongBandBonus = overlap > minH * 0.82 && heightRatio <= 1.35 && dist <= refH * 0.25 ? 20 : 0;
        const matchScore = overlap - dist * 0.5 + strongBandBonus;
        if (matchScore > bestScore) {
          bestScore = matchScore;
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

interface MergedItem {
  comp: RawComponent;
  rowIndex: number;
  sourceIds: string[];
  sourceLabelIds: number[];
  ownerMask?: Uint8Array;
}

/**
 * Merge vertically stacked fragments within a row or adjacent small dots/accents
 * (e.g., i/j dots, stencil halves) before DP, while keeping track of constituent IDs & labels.
 */
function preMergeStackedFragments(
  rows: RowCluster[],
  stencilBands: boolean,
  ownerMasksByCompId: Map<string, Uint8Array>,
  maxTitleLen: number = Infinity,
): MergedItem[] {
  const all: MergedItem[] = [];
  for (const row of rows) {
    for (const c of row.components) {
      all.push({
        comp: c,
        rowIndex: row.rowIndex,
        sourceIds: [c.id],
        sourceLabelIds: [c.labelId],
        ownerMask: ownerMasksByCompId.get(c.id),
      });
    }
  }
  if (all.length < 2) return all;

  const heights = all.map((a) => a.comp.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 24;

  const used = new Set<number>();
  const merged: MergedItem[] = [];

  for (let i = 0; i < all.length; i++) {
    if (used.has(i)) continue;
    let acc = { ...all[i].comp };
    let rowIdx = all[i].rowIndex;
    const ids = [...all[i].sourceIds];
    const labelIds = [...all[i].sourceLabelIds];
    let accOwner = all[i].ownerMask;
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
          (rowIdx === all[j].rowIndex ||
            (smallerH <= largerH * 0.38 &&
              Math.min(acc.width, other.width) <= largerH * 0.45 &&
              vGap <= largerH * 0.32 &&
              (rows[rowIdx].components.length === 1 ||
                rows[all[j].rowIndex].components.length === 1 ||
                smallerH <= largerH * 0.2))) &&
          xOverlap / minW >= 0.35 &&
          vGap <= medH * 0.45 &&
          smallerH <= medH * 0.5 &&
          largerH <= medH * 1.4;
        const isStencilSplit =
          rowIdx === all[j].rowIndex &&
          xOverlap / minW >= 0.55 &&
          vGap <= medH * 0.35 &&
          (stencilBands ||
            acc.height < acc.width * 0.95 ||
            other.height < other.width * 0.95 ||
            (Math.abs(acc.width - other.width) <= 2 && xOverlap / minW >= 0.9)) &&
          Math.max(acc.y + acc.height, other.y + other.height) - Math.min(acc.y, other.y) <=
            medH * 2.6;

        // Merge fragmented stencil side-arms (e.g. 'E'/'R' small right bars abutting narrow stem) or horizontally nested sub-stems ('M' inner leg)
        const minSideX = Math.min(acc.x, other.x);
        const maxSideX = Math.max(acc.x + acc.width, other.x + other.width);
        const hGapArm = Math.max(other.x - (acc.x + acc.width), acc.x - (other.x + other.width));
        const isHorizStencilArm =
          all.length > maxTitleLen &&
          acc.height >= medH * 0.65 &&
          acc.width < acc.height * 0.56 &&
          other.height < acc.height * 0.42 &&
          other.height >= acc.height * 0.14 &&
          other.y >= acc.y - acc.height * 0.08 &&
          other.y + other.height <= acc.y + acc.height + acc.height * 0.08 &&
          hGapArm >= -Math.min(acc.width, other.width) * 0.18 &&
          hGapArm <= acc.height * 0.1 &&
          maxSideX - minSideX <= acc.height * 1.18;
        const isNestedBoxFragment =
          all.length > maxTitleLen &&
          xOverlap / minW >= 0.8 &&
          smallerH >= medH * 0.25 &&
          other.y >= acc.y - medH * 0.08 &&
          other.y + other.height <= acc.y + acc.height + medH * 0.08;

        if (isDotOrAccent || isStencilSplit || isHorizStencilArm || isNestedBoxFragment) {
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
          labelIds.push(...all[j].sourceLabelIds);
          accOwner = undefined; // Merged component uses sourceLabelIds
          used.add(j);
          changed = true;
        }
      }
    }
    merged.push({
      comp: acc,
      rowIndex: rowIdx,
      sourceIds: ids,
      sourceLabelIds: labelIds,
      ownerMask: accOwner,
    });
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
  if (ch === "i" || ch === "I" || ch === "1" || ch === "!" || ch === "|" || ch === ":" || ch === "." || ch === "'") {
    return { min: 0.08, max: 0.65, ideal: 0.25, isNarrow: true };
  }
  if (ch === "l" || ch === "j" || ch === "J") {
    return { min: 0.08, max: 0.85, ideal: 0.35, isNarrow: true };
  }
  if (upper === "M" || upper === "W") {
    return { min: 0.65, max: 1.55, ideal: 1.05, isNarrow: false };
  }
  if (ch === "-" || ch === "—" || ch === "_") {
    return { min: 1.2, max: 6.0, ideal: 2.5, isNarrow: false };
  }
  return { min: 0.35, max: 1.35, ideal: 0.72, isNarrow: false };
}

function isSmallPunctChar(ch: string): boolean {
  return /^['".,:;*°\-_!?/]$/.test(ch);
}

/**
 * Coarse character-shape agreement score in [0, 1] comparing a component's
 * aspect ratio, ink density, vertical position, and minimum size against expected character.
 */
function coarseCharShapeScore(
  comp: { x?: number; y?: number; width: number; height: number; pixelCount: number },
  ch: string,
  medianHeight: number,
  rowMinY?: number,
  rowMaxY?: number,
  globalPrimaryH?: number,
): number {
  const isPunct = isSmallPunctChar(ch);
  const isAlnum = /^[A-Za-z0-9]$/.test(ch);

  // Reject tiny specks trying to pose as letters/digits
  if (isAlnum) {
    if (comp.height < 6 || (comp.height < 10 && comp.pixelCount < 25)) return 0.02;
    if (globalPrimaryH && globalPrimaryH >= 24 && comp.height < globalPrimaryH * 0.2 && comp.pixelCount < 45) {
      return 0.02;
    }
  }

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
  if (isPunct) {
    heightScore = comp.height <= medianHeight * 0.85 ? 0.95 : 0.65;
  } else if (heightRatio < 0.35 || heightRatio > 1.8) {
    heightScore = Math.max(0, 1 - Math.abs(heightRatio - 1.0) * 0.65);
  }

  const fillDensity = comp.pixelCount / Math.max(1, comp.width * comp.height);
  const densityScore = fillDensity >= 0.1 && fillDensity <= 0.92 ? 1.0 : 0.4;

  // Guard against wide or tall aspect-mismatched artwork blobs (e.g. 380x167 badge frame) posing as a single letter
  if (isAlnum && aspectScore < 0.42) {
    return aspectScore * 0.45;
  }

  // Penalize high-floating tiny pieces (like planet dots above a row) matching non-punctuation letters,
  // while keeping arched same-height letters (e.g. curved "ALAPPUZHA") intact.
  let posScore = 1.0;
  if (isAlnum && comp.y !== undefined && rowMinY !== undefined && rowMaxY !== undefined) {
    const rowSpan = rowMaxY - rowMinY;
    if (
      rowSpan >= medianHeight * 1.05 &&
      comp.height < medianHeight * 0.6 &&
      comp.y + comp.height < rowMaxY - medianHeight * 0.42
    ) {
      posScore = 0.15;
    }
  }

  return (aspectScore * 0.55 + heightScore * 0.3 + densityScore * 0.15) * posScore;
}

interface SlantedCut {
  cx: number;
  dx: number;
  inkFrac: number;
}

/**
 * Find K-1 ordered vertical or slanted valley cuts across a wide merged component.
 * Enforces monotonic spacing, bounded slant, and real ink in every slice.
 */
function findBalancedSplitValleys(
  mask: Uint8Array,
  imgW: number,
  labelMap: Int32Array | undefined,
  item: MergedItem,
  kParts: number,
  targetChars: string[],
): { cuts: SlantedCut[]; sliceStats: Array<{ minX: number; maxX: number; minY: number; maxY: number; pixelCount: number; mask: Uint8Array }> } | null {
  const comp = item.comp;
  if (comp.width < kParts * 6 || kParts < 2) return null;

  const allowedLabels = new Set(item.sourceLabelIds);
  const cw = comp.width;
  const ch = comp.height;
  const localMask = new Uint8Array(cw * ch);
  let totalInk = 0;

  for (let dy = 0; dy < ch; dy++) {
    const y = comp.y + dy;
    for (let dx = 0; dx < cw; dx++) {
      const x = comp.x + dx;
      let on = false;
      if (item.ownerMask) {
        on = item.ownerMask[dy * cw + dx] === 1;
      } else if (labelMap && allowedLabels.size > 0) {
        on = allowedLabels.has(labelMap[y * imgW + x]);
      } else {
        on = mask[y * imgW + x] === 1;
      }
      if (on) {
        localMask[dy * cw + dx] = 1;
        totalInk++;
      }
    }
  }
  if (totalInk < kParts * 12) return null;

  // Compute target cut positions weighted by char ideal widths
  const weights = targetChars.map((c) => charAspectBounds(c).ideal);
  const totalW = weights.reduce((a, b) => a + b, 0) || kParts;
  const cumTargets: number[] = [];
  let accW = 0;
  for (let p = 0; p < kParts - 1; p++) {
    accW += weights[p];
    cumTargets.push((cw * accW) / totalW);
  }

  const cuts: SlantedCut[] = [];
  let prevEnd = 0;
  const maxDx = Math.round(ch * 0.34);
  const stepDx = Math.max(2, Math.round(ch * 0.08));

  for (let p = 0; p < kParts - 1; p++) {
    const target = cumTargets[p];
    const minSlice = Math.max(4, Math.floor(cw / (kParts * 2.5)));
    const minX = Math.max(prevEnd + minSlice, Math.floor(target - cw * 0.16));
    const maxX = Math.min(cw - (kParts - 1 - p) * minSlice, Math.ceil(target + cw * 0.16));
    if (minX > maxX) return null;

    let bestCost = Infinity;
    let bestCut: SlantedCut | null = null;

    // Test dx = 0 first, then slanted angles with a small preference for vertical cuts on upright letters
    const dxCandidates = [0];
    for (let dx = -maxDx; dx <= maxDx; dx += stepDx) {
      if (dx !== 0) dxCandidates.push(dx);
    }

    for (const dx of dxCandidates) {
      const slantPen = (Math.abs(dx) / Math.max(1, ch)) * 0.12;
      for (let cx = minX; cx <= maxX; cx++) {
        const xTop = cx - dx * 0.5;
        const xBot = cx + dx * 0.5;
        if (xTop < 1 || xBot < 1 || xTop >= cw - 1 || xBot >= cw - 1) continue;

        let hits = 0;
        for (let dy = 0; dy < ch; dy++) {
          const t = ch > 1 ? dy / (ch - 1) - 0.5 : 0;
          const px = Math.round(cx + dx * t);
          if (localMask[dy * cw + px]) hits++;
        }
        const inkFrac = hits / ch;
        const distPen = Math.abs(cx - target) / cw;
        const cost = inkFrac + distPen * 0.32 + slantPen;
        if (cost < bestCost) {
          bestCost = cost;
          bestCut = { cx, dx, inkFrac };
        }
      }
    }

    if (!bestCut) return null;
    // Reject cuts across solid unbroken stems/bars unless component is very wide
    if (bestCut.inkFrac > 0.54 && cw < ch * kParts * 0.9) return null;
    if (bestCut.inkFrac > 0.72) return null;
    cuts.push(bestCut);
    prevEnd = bestCut.cx;
  }

  // Partition localMask into K slice masks and verify each slice has real ink & consistent height
  const sliceMasks = Array.from({ length: kParts }, () => new Uint8Array(cw * ch));
  const sliceStats = Array.from({ length: kParts }, (_, idx) => ({
    minX: cw,
    maxX: -1,
    minY: ch,
    maxY: -1,
    pixelCount: 0,
    mask: sliceMasks[idx],
  }));

  for (let dy = 0; dy < ch; dy++) {
    const t = ch > 1 ? dy / (ch - 1) - 0.5 : 0;
    const bounds = cuts.map((c) => Math.round(c.cx + c.dx * t));
    for (let dx = 0; dx < cw; dx++) {
      const idx = dy * cw + dx;
      if (!localMask[idx]) continue;
      let part = 0;
      while (part < bounds.length && dx >= bounds[part]) part++;
      const st = sliceStats[part];
      st.mask[idx] = 1;
      st.pixelCount++;
      if (dx < st.minX) st.minX = dx;
      if (dx > st.maxX) st.maxX = dx;
      if (dy < st.minY) st.minY = dy;
      if (dy > st.maxY) st.maxY = dy;
    }
  }

  const minSliceInk = (totalInk / kParts) * 0.22;
  const sliceHeights: number[] = [];
  for (const st of sliceStats) {
    if (st.pixelCount < minSliceInk || st.maxX < st.minX || st.maxY < st.minY) return null;
    sliceHeights.push(st.maxY - st.minY + 1);
  }
  if (kParts >= 4) {
    const minSH = Math.min(...sliceHeights);
    const maxSH = Math.max(...sliceHeights);
    if (maxSH > minSH * 2.1) return null;
  }

  return { cuts, sliceStats };
}

function minSplitWidthRatio(chars: string[]): number {
  let sum = 0;
  for (const ch of chars) {
    const b = charAspectBounds(ch);
    sum += b.isNarrow ? 0.28 : b.ideal > 0.9 ? 0.72 : 0.55;
  }
  return sum;
}

interface TitleVariant {
  rawTitle: string;
  chars: string[];
  wordIndex: number[];
  spaceBefore: boolean[];
  isOriginalCase: boolean;
  candidateOrder: number;
  hasLatinLetters: boolean;
  isNonLatinScript: boolean;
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
  let latinCount = 0;
  for (const row of rows.values()) {
    // A high x-height can leave only a short section of ascender visible.
    // Estimate it from baseline-sharing letters before sampling that band.
    const tall = row.filter(r => /^[A-Zbdhkl]$/.test(r.assignedChar));
    const short = row.filter(r => /^[acemnorsuvwxz]$/.test(r.assignedChar));
    const ratio = tall.length && short.length
      ? median(short.map(r => r.height), 0) / median(tall.map(r => r.height), 1)
      : 0.72;
    const xHeight = ratio >= 0.52 && ratio <= 0.87 ? ratio : 0.72;
    const letters = row.map((r) => {
      const ch = r.assignedChar;
      const top = /[acemnorsuvwxzgpqy]/.test(ch) ? xHeight : 1;
      const bottom = /[gjpqy]/.test(ch) ? -0.24 : 0;
      return { r, top, bottom };
    });
    latinCount += letters.length;
    const scale = median(
      letters.map(({ r, top, bottom }) => r.height / (top - bottom)),
      1,
    );
    const baseline = median(
      letters.map(({ r, bottom }) => r.y + r.height + bottom * scale),
      0,
    );
    for (const { r, top, bottom } of letters) {
      const topError = Math.abs((baseline - r.y) / scale - top);
      const bottomError = Math.abs((baseline - r.y - r.height) / scale - bottom);
      error += Math.min(0.6, topError + bottomError);
      // b/d/h/k have a single upright above x-height. Their capitals
      // spread ink across the upper band even at the same total height.
      if (/^[bdhk]$/i.test(r.assignedChar) && r.width >= 5) {
        const spans: number[] = [];
        const band = Math.min(0.24, (1 - xHeight) * 0.9);
        for (let y = Math.ceil(r.height * band * 0.4); y < r.height * band; y++) {
          let first = r.width,
            last = -1;
          for (let x = 0; x < r.width; x++) {
            if (ownsInk(mask, r, x, y)) {
              first = Math.min(first, x);
              last = x;
            }
          }
          if (last >= first) spans.push((last - first + 1) / r.width);
        }
        if (spans.length) {
          const spread = median(spans, 0);
          error += /^[A-Z]$/.test(r.assignedChar)
            ? Math.max(0, 0.58 - spread)
            : Math.max(0, spread - 0.55);
        }
      }
    }
  }

  // Only apply caseFit error penalty among variants of the same Latin title;
  // do NOT let a non-Latin fallback candidate beat a Latin title just because it has 0 Latin chars.
  const normError = latinCount > 0 ? error : 0;
  const prior =
    variant.rawTitle === variant.rawTitle.toUpperCase() && variant.hasLatinLetters
      ? 0.12
      : variant.isOriginalCase && variant.rawTitle === variant.rawTitle.toLowerCase()
        ? 0.16
        : variant.isOriginalCase
          ? 0.04
          : 0;
  // Slight preference for earlier title candidate (typically display title) over non-Latin original_title on near-ties
  const orderBonus = variant.candidateOrder === 0 ? 0.35 : 0;
  return prior + orderBonus - normError;
}

function buildTitleVariants(titleCandidates: string[]): TitleVariant[] {
  const seen = new Set<string>();
  const variants: TitleVariant[] = [];

  for (let candIdx = 0; candIdx < titleCandidates.length; candIdx++) {
    const raw = titleCandidates[candIdx];
    const nfc = raw.normalize("NFC").trim();
    if (!nfc) continue;
    const hasLatinLetters = /[A-Za-z]/.test(nfc);
    const nonLatinLetters = (nfc.match(/[^\x00-\x7F\s]/g) || []).length;
    const isNonLatinScript = nonLatinLetters > (nfc.match(/[A-Za-z]/g) || []).length;

    const forms = hasLatinLetters
      ? [nfc, nfc.toUpperCase(), nfc.toLowerCase()]
      : [nfc];

    for (let idx = 0; idx < forms.length; idx++) {
      const candidateStr = forms[idx];
      if (seen.has(candidateStr)) continue;
      seen.add(candidateStr);

      const chars: string[] = [];
      const wordIndex: number[] = [];
      const spaceBefore: boolean[] = [];
      let pendingSpace = false;
      let curWord = 0;

      // Group combining marks (\p{M}) with their base grapheme for non-Latin scripts
      // so viramas/vowel signs are not treated as standalone capital boxes.
      const codePoints = Array.from(candidateStr);
      for (let i = 0; i < codePoints.length; i++) {
        const ch = codePoints[i];
        if (/\s/.test(ch)) {
          if (chars.length > 0 && !pendingSpace) curWord++;
          pendingSpace = true;
          continue;
        }
        // Skip standalone combining marks when matching visual boxes if preceded by a letter
        if (/\p{M}/u.test(ch) && chars.length > 0) {
          continue;
        }
        chars.push(ch);
        wordIndex.push(curWord);
        spaceBefore.push(pendingSpace);
        pendingSpace = false;
      }

      if (chars.length > 0) {
        variants.push({
          rawTitle: candidateStr,
          chars,
          wordIndex,
          spaceBefore,
          isOriginalCase: idx === 0,
          candidateOrder: candIdx,
          hasLatinLetters,
          isNonLatinScript,
        });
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
 *  - 1-to-K split (comp i -> char j..j+K-1, K = 2..4 touching letters with slanted valley cuts)
 *  - skip component (artwork/emblem/underline)
 *  - skip title character (missing/subsumed character)
 */
export function alignComponentsToTitle(
  maskCand: MaskCandidate,
  titleCandidates: string[],
): AlignmentResult {
  const prep = preprocessDecorativeComponents(maskCand);
  let stencilBands = false;
  let rowClusters = groupComponentsIntoRows(prep.components);

  // A stencil cut can split every letter into the same two horizontal bands.
  if (rowClusters.length === 2) {
    const [upper, lower] = rowClusters;
    const count = Math.max(...titleCandidates.map((t) => Array.from(t.replace(/\s/g, "")).length));
    const height = Math.min(upper.medianHeight, lower.medianHeight);
    const coveredBy = (a: RawComponent, others: RawComponent[]) =>
      others.some(
        (b) =>
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) >=
          0.6 * Math.min(a.width, b.width),
      );
    if (
      count >= 3 &&
      upper.components.length >= count &&
      lower.components.length >= count &&
      lower.minY - upper.maxY <= height * 0.4 &&
      Math.max(upper.medianHeight, lower.medianHeight) < height * 1.4 &&
      upper.components.every((c) => coveredBy(c, lower.components)) &&
      lower.components.every((c) => coveredBy(c, upper.components))
    ) {
      stencilBands = true;
      rowClusters = [
        {
          rowIndex: 0,
          minY: upper.minY,
          maxY: lower.maxY,
          medianHeight: lower.maxY - upper.minY,
          components: [...upper.components, ...lower.components],
        },
      ];
    }
  }

  const variants = buildTitleVariants(titleCandidates);
  const maxTitleLen = Math.max(0, ...variants.map((v) => v.chars.length));
  const items = preMergeStackedFragments(rowClusters, stencilBands, prep.ownerMasksByCompId, maxTitleLen);

  const ignoredFromPreprocess: AlignedRegion[] = prep.ignored.map((c, idx) => ({
    id: `ign_f_${idx}`,
    x: c.x,
    y: c.y,
    width: c.width,
    height: c.height,
    rowIndex: 0,
    assignedChar: "",
    status: "ignored",
    confidence: 0,
    rejectionReason: "NON_LETTER_ARTWORK",
    sourceComponentIds: [c.id],
    sourceLabelIds: [c.labelId],
    pixelCount: c.pixelCount,
  }));

  if (items.length === 0 || variants.length === 0) {
    return {
      titleUsed: titleCandidates[0] ?? "",
      regions: [
        ...items.map((it, idx) => ({
          id: `reg_${idx}`,
          x: it.comp.x,
          y: it.comp.y,
          width: it.comp.width,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: "",
          status: "rejected" as const,
          confidence: 0,
          rejectionReason: (items.length === 0 ? "NO_COMPONENTS" : "NO_TITLE_CANDIDATES") as LogoRejectionReason,
          sourceComponentIds: it.sourceIds,
          sourceLabelIds: it.sourceLabelIds,
          pixelCount: it.comp.pixelCount,
        })),
        ...ignoredFromPreprocess,
      ],
      score: 0,
      margin: 0,
      rowClusters,
    };
  }

  const heights = items.map((it) => it.comp.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 24;
  const nonTinyPxs = items.filter((it) => it.comp.pixelCount >= 20).map((it) => it.comp.height).sort((a, b) => a - b);
  const primaryH = nonTinyPxs.length > 0 ? nonTinyPxs[Math.floor(nonTinyPxs.length * 0.7)] : medH;
  const totalImgArea = maskCand.width * maskCand.height;

  // Identify dominant text row scale so tiny planet dots, badge rivets, or baseline separator periods
  // (e.g. Avenue 5 dot, Tacoma FD highlight speck, L2: E.M.P.U.R.A.A.N dots) cannot hijack DP matching.
  const preRowStats = new Map<number, { count: number; medH: number; ink: number }>();
  let totalPreInk = 0;
  for (const it of items) {
    totalPreInk += it.comp.pixelCount;
  }
  for (const row of rowClusters) {
    const hs = row.components.map((c) => c.height).sort((a, b) => a - b);
    const med = hs[Math.floor(hs.length / 2)] || 0;
    const ink = row.components.reduce((s, c) => s + c.pixelCount, 0);
    preRowStats.set(row.rowIndex, { count: row.components.length, medH: med, ink });
  }
  let maxSubstantialH = 0;
  for (const rs of preRowStats.values()) {
    if (rs.count >= 2 && rs.medH >= 14 && rs.medH > maxSubstantialH) {
      maxSubstantialH = rs.medH;
    }
  }
  if (maxSubstantialH === 0) maxSubstantialH = primaryH;

  const activeItems: MergedItem[] = [];
  const ignoredRegions: AlignedRegion[] = [...ignoredFromPreprocess];
  const anyTitleHasPunct = variants.some((v) => v.chars.some((ch) => isSmallPunctChar(ch)));

  for (const it of items) {
    const c = it.comp;
    const rs = preRowStats.get(it.rowIndex);
    const areaFrac = (c.width * c.height) / Math.max(1, totalImgArea);
    const aspect = c.width / Math.max(1, c.height);
    const isGiantFrame = areaFrac > 0.5 && c.pixelCount / Math.max(1, c.width * c.height) > 0.6;
    const isIsolatedEmblem =
      maxSubstantialH >= 20 &&
      rs !== undefined &&
      rs.count <= 2 &&
      c.height > maxSubstantialH * 3.0 &&
      areaFrac > 0.18;
    const isUnderline = c.height < medH * 0.22 && aspect > 4.0;
    const isTinySpeck = c.height < 6 && c.width < 6 && !anyTitleHasPunct;
    const isNoiseFragment = c.pixelCount < 10 && c.height < 6;
    const isBaselineDotRow =
      maxSubstantialH >= 32 &&
      (rs?.medH ?? c.height) < Math.max(11, maxSubstantialH * 0.2);
    const isIsolatedSpeckRow =
      maxSubstantialH >= 30 &&
      rs !== undefined &&
      rs.count <= 2 &&
      rs.medH < maxSubstantialH * 0.34 &&
      rs.ink < totalPreInk * 0.06;

    if (isGiantFrame || isIsolatedEmblem || isUnderline || isTinySpeck || isNoiseFragment || isBaselineDotRow || isIsolatedSpeckRow) {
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
        sourceLabelIds: it.sourceLabelIds,
        pixelCount: c.pixelCount,
      });
    } else {
      activeItems.push(it);
    }
  }

  const rowBounds = new Map<number, { medH: number; minY: number; maxY: number; medSingleW: number }>();
  for (const row of rowClusters) {
    const widths = row.components.map((c) => c.width).sort((a, b) => a - b);
    rowBounds.set(row.rowIndex, {
      medH: row.medianHeight,
      minY: row.minY,
      maxY: row.maxY,
      medSingleW: widths[Math.floor(widths.length / 2)] || row.medianHeight * 0.7,
    });
  }

  const totalActiveInk = activeItems.reduce((s, it) => s + it.comp.pixelCount, 0);

  let bestResult: AlignmentResult | null = null;
  let secondBestScore = -Infinity;

  // Cache the owned silhouette across title/case variants and DP states.
  // Geometry remains the prior for stylized, tiny and unsupported letters.
  const shapes = new Map<number, ReturnType<typeof measureLetter>>();
  function shapeAt(i: number, count: number) {
    const key = i * 3 + count;
    const cached = shapes.get(key);
    if (cached) return cached;
    const parts = activeItems.slice(i, i + count);
    const x = Math.min(...parts.map(p => p.comp.x));
    const y = Math.min(...parts.map(p => p.comp.y));
    const measure = measureLetter(maskCand, {
      x, y,
      width: Math.max(...parts.map(p => p.comp.x + p.comp.width)) - x,
      height: Math.max(...parts.map(p => p.comp.y + p.comp.height)) - y,
      sourceLabelIds: parts.flatMap(p => p.sourceLabelIds),
      ownerMask: count === 1 ? parts[0].ownerMask : undefined,
    });
    shapes.set(key, measure);
    return measure;
  }
  const evidence = (score?: number) => score === undefined ? 0 : (score - 0.65) * 0.55;

  for (const variant of variants) {
    const N = activeItems.length;
    const M = variant.chars.length;
    if (N === 0) continue;

    // Precompute valid splits for each activeItem up to K=4 where shape/width warrant it
    type SplitCacheEntry = {
      k: number;
      startJ: number;
      cuts: SlantedCut[];
      sliceStats: Array<{ minX: number; maxX: number; minY: number; maxY: number; pixelCount: number; mask: Uint8Array }>;
      score: number;
    };
    const splitCache = new Map<string, SplitCacheEntry | null>();

    const getSplit = (i: number, j: number, k: number): SplitCacheEntry | null => {
      if (j + k > M) return null;
      const cacheKey = `${i}:${j}:${k}`;
      if (splitCache.has(cacheKey)) return splitCache.get(cacheKey)!;

      const item = activeItems[i];
      const rb = rowBounds.get(item.rowIndex);
      const localH = rb?.medH ?? medH;
      const aspect = item.comp.width / Math.max(1, item.comp.height);
      const targetChars = variant.chars.slice(j, j + k);
      const minAspectReq = Math.max(k === 2 ? 0.88 : k === 3 ? 1.6 : 2.15, minSplitWidthRatio(targetChars));

      // Guard: don't split normal single wide letters when row has >=4 components of similar width
      const rowCompCount = rowClusters.find((r) => r.rowIndex === item.rowIndex)?.components.length ?? 0;
      if (k === 2 && rowCompCount >= 4 && rb && rb.medSingleW > 0 && item.comp.width <= rb.medSingleW * 1.22 && aspect < 1.38) {
        splitCache.set(cacheKey, null);
        return null;
      }
      if (aspect < minAspectReq || (k === 2 && item.comp.width < localH * minAspectReq * 0.92)) {
        splitCache.set(cacheKey, null);
        return null;
      }

      const found = findBalancedSplitValleys(
        maskCand.mask,
        maskCand.width,
        maskCand.labelMap,
        item,
        k,
        targetChars,
      );
      if (!found) {
        splitCache.set(cacheKey, null);
        return null;
      }

      let sumScore = 0;
      let validSlices = true;
      for (let p = 0; p < k; p++) {
        const st = found.sliceStats[p];
        const sw = st.maxX - st.minX + 1;
        const sh = st.maxY - st.minY + 1;
        const s = coarseCharShapeScore(
          { x: item.comp.x + st.minX, y: item.comp.y + st.minY, width: sw, height: sh, pixelCount: st.pixelCount },
          targetChars[p],
          localH,
          rb?.minY,
          rb?.maxY,
          primaryH,
        );
        if (s < 0.25) validSlices = false;
        const slice = new Uint8Array(sw * sh);
        for (let y = 0; y < sh; y++) {
          const start = (st.minY + y) * item.comp.width + st.minX;
          slice.set(st.mask.subarray(start, start + sw), y * sw);
        }
        // Cache only the tight local mask for backtracking, not a copy
        // of the entire touching component for every letter.
        st.mask = slice;
        const measure = measureLetter(maskCand, { x: 0, y: 0, width: sw, height: sh, ownerMask: slice });
        sumScore += s + evidence(measure.score(targetChars[p]));
      }
      if (!validSlices) {
        splitCache.set(cacheKey, null);
        return null;
      }

      const avgValley = found.cuts.reduce((s, c) => s + c.inkFrac, 0) / found.cuts.length;
      // Slightly less than K separate 1-to-1 matches, while rewarding valid multi-letter splits (CO in TACOMA)
      const score = sumScore * 0.9 - 0.12 * (k - 1) - avgValley * 0.35;
      const entry: SplitCacheEntry = { k, startJ: j, cuts: found.cuts, sliceStats: found.sliceStats, score };
      splitCache.set(cacheKey, entry);
      return entry;
    };

    const NEG_INF = -1e9;
    const dp: number[][] = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(NEG_INF));
    const lastRow: number[][] = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(-1));
    type BackPtr = {
      pi: number;
      pj: number;
      op: "match" | "merge2" | "merge3" | "splitK" | "skipComp" | "skipChar";
      splitEntry?: SplitCacheEntry;
    };
    const back: Array<Array<BackPtr | null>> = Array.from({ length: N + 1 }, () =>
      new Array(M + 1).fill(null),
    );

    dp[0][0] = 0;

    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= M; j++) {
        const cur = dp[i][j];
        if (cur <= NEG_INF / 2) continue;
        const prevMatchedRow = lastRow[i][j];

        // 1. Skip component (artwork / emblem / noise)
        if (i < N) {
          // Penalize skipping big real letter components slightly more than tiny specks
          const inkFrac = activeItems[i].comp.pixelCount / Math.max(1, totalActiveInk);
          const skipPen = inkFrac > 0.15 ? -0.55 : -0.32;
          if (cur + skipPen > dp[i + 1][j]) {
            dp[i + 1][j] = cur + skipPen;
            lastRow[i + 1][j] = prevMatchedRow;
            back[i + 1][j] = { pi: i, pj: j, op: "skipComp" };
          }
        }

        // 2. Skip title character
        if (j < M) {
          const skipCharPen = isSmallPunctChar(variant.chars[j]) ? -0.15 : -0.48;
          if (cur + skipCharPen > dp[i][j + 1]) {
            dp[i][j + 1] = cur + skipCharPen;
            lastRow[i][j + 1] = prevMatchedRow;
            back[i][j + 1] = { pi: i, pj: j, op: "skipChar" };
          }
        }

        // 3. 1-to-1 match
        if (i < N && j < M) {
          const item = activeItems[i];
          const rb = rowBounds.get(item.rowIndex);
          const itemMedH = rb?.medH ?? medH;
          const ch = variant.chars[j];
          const shape = coarseCharShapeScore(item.comp, ch, itemMedH, rb?.minY, rb?.maxY, primaryH);
          let gapBonus = 0;
          if (j > 0 && i > 0 && item.rowIndex === activeItems[i - 1].rowIndex) {
            const gap = item.comp.x - (activeItems[i - 1].comp.x + activeItems[i - 1].comp.width);
            if (variant.spaceBefore[j] && gap > itemMedH * 0.25) gapBonus = 0.15;
          }
          const intraWordJumpPen =
            prevMatchedRow >= 0 && !variant.spaceBefore[j] && prevMatchedRow !== item.rowIndex
              ? -0.38
              : 0;
          const score = shape + evidence(shapeAt(i, 1).score(ch)) + gapBonus + intraWordJumpPen;
          if (cur + score > dp[i + 1][j + 1]) {
            dp[i + 1][j + 1] = cur + score;
            lastRow[i + 1][j + 1] = item.rowIndex;
            back[i + 1][j + 1] = { pi: i, pj: j, op: "match" };
          }
        }

        // 4. 2-to-1 merge (horizontal stencil fragments)
        if (i + 1 < N && j < M) {
          const a = activeItems[i];
          const b = activeItems[i + 1];
          if (a.rowIndex === b.rowIndex) {
            const hGap = b.comp.x - (a.comp.x + a.comp.width);
            const rb = rowBounds.get(a.rowIndex);
            const itemMedH = rb?.medH ?? medH;
            const minX = Math.min(a.comp.x, b.comp.x);
            const minY = Math.min(a.comp.y, b.comp.y);
            const maxX = Math.max(a.comp.x + a.comp.width, b.comp.x + b.comp.width);
            const maxY = Math.max(a.comp.y + a.comp.height, b.comp.y + b.comp.height);
            const mergedW = maxX - minX;
            const mergedH = maxY - minY;
            const xOv = Math.max(0, Math.min(a.comp.x + a.comp.width, b.comp.x + b.comp.width) - Math.max(a.comp.x, b.comp.x));
            const minW = Math.max(1, Math.min(a.comp.width, b.comp.width));
            const hasExcess = N > M;
            const twoStems = Math.max(a.comp.width, b.comp.width) < itemMedH * 0.22;
            const validOverlapMerge =
              hasExcess &&
              xOv / minW < 0.65 &&
              mergedW > Math.max(a.comp.width, b.comp.width) * 1.06 &&
              hGap >= -itemMedH * 0.24;
            const maxAllowGap = itemMedH * (twoStems ? 0.48 : hasExcess ? 0.16 : 0.22);
            const charUpper = variant.chars[j].toUpperCase();
            const maxMergedWFactor = charUpper === "M" || charUpper === "W" ? 1.85 : 1.55;
            if ((hGap >= -2 || validOverlapMerge) && hGap <= maxAllowGap && mergedW <= itemMedH * maxMergedWFactor) {
              const shape = coarseCharShapeScore(
                { x: minX, y: minY, width: mergedW, height: mergedH, pixelCount: a.comp.pixelCount + b.comp.pixelCount },
                variant.chars[j],
                itemMedH,
                rb?.minY,
                rb?.maxY,
                primaryH,
              );
              const intraWordJumpPen =
                prevMatchedRow >= 0 && !variant.spaceBefore[j] && prevMatchedRow !== a.rowIndex
                  ? -0.38
                  : 0;
              const mergeReward =
                hasExcess && shape >= 0.62 && hGap <= itemMedH * 0.14
                  ? 1.0 * shape - 0.02
                  : 0.9 * shape - 0.15;
              const score = mergeReward + evidence(shapeAt(i, 2).score(variant.chars[j])) + intraWordJumpPen;
              if (cur + score > dp[i + 2][j + 1]) {
                dp[i + 2][j + 1] = cur + score;
                lastRow[i + 2][j + 1] = a.rowIndex;
                back[i + 2][j + 1] = { pi: i, pj: j, op: "merge2" };
              }
            }
          }
        }

        // 4b. 3-to-1 merge (multi-cut stencil letters like M, W, E, R when surplus components exist)
        if (N > M + 1 && i + 2 < N && j < M) {
          const a = activeItems[i];
          const b = activeItems[i + 1];
          const c = activeItems[i + 2];
          if (a.rowIndex === b.rowIndex && b.rowIndex === c.rowIndex) {
            const rb = rowBounds.get(a.rowIndex);
            const itemMedH = rb?.medH ?? medH;
            const gapAB = b.comp.x - (a.comp.x + a.comp.width);
            const gapBC = c.comp.x - (b.comp.x + b.comp.width);
            const minX = Math.min(a.comp.x, b.comp.x, c.comp.x);
            const minY = Math.min(a.comp.y, b.comp.y, c.comp.y);
            const maxX = Math.max(a.comp.x + a.comp.width, b.comp.x + b.comp.width, c.comp.x + c.comp.width);
            const maxY = Math.max(a.comp.y + a.comp.height, b.comp.y + b.comp.height, c.comp.y + c.comp.height);
            const mergedW = maxX - minX;
            const mergedH = maxY - minY;
            const charUpper3 = variant.chars[j].toUpperCase();
            const maxMergedWFactor3 = charUpper3 === "M" || charUpper3 === "W" ? 1.85 : 1.6;
            if (
              gapAB >= -itemMedH * 0.22 &&
              gapAB <= itemMedH * 0.14 &&
              gapBC >= -itemMedH * 0.22 &&
              gapBC <= itemMedH * 0.14 &&
              mergedW <= itemMedH * maxMergedWFactor3
            ) {
              const shape = coarseCharShapeScore(
                {
                  x: minX,
                  y: minY,
                  width: mergedW,
                  height: mergedH,
                  pixelCount: a.comp.pixelCount + b.comp.pixelCount + c.comp.pixelCount,
                },
                variant.chars[j],
                itemMedH,
                rb?.minY,
                rb?.maxY,
                primaryH,
              );
              if (shape >= 0.62) {
                const intraWordJumpPen =
                  prevMatchedRow >= 0 && !variant.spaceBefore[j] && prevMatchedRow !== a.rowIndex
                    ? -0.38
                    : 0;
                const score = 0.98 * shape - 0.03 + evidence(shapeAt(i, 3).score(variant.chars[j])) + intraWordJumpPen;
                if (cur + score > dp[i + 3][j + 1]) {
                  dp[i + 3][j + 1] = cur + score;
                  lastRow[i + 3][j + 1] = a.rowIndex;
                  back[i + 3][j + 1] = { pi: i, pj: j, op: "merge3" };
                }
              }
            }
          }
        }

        // 5. 1-to-K split (K = 2..4 touching letters)
        if (i < N) {
          for (const k of [2, 3, 4]) {
            if (j + k > M) break;
            const sp = getSplit(i, j, k);
            if (!sp) continue;
            const intraWordJumpPen =
              prevMatchedRow >= 0 && !variant.spaceBefore[j] && prevMatchedRow !== activeItems[i].rowIndex
                ? -0.38
                : 0;
            const totalSpScore = sp.score + intraWordJumpPen;
            if (cur + totalSpScore > dp[i + 1][j + k]) {
              dp[i + 1][j + k] = cur + totalSpScore;
              lastRow[i + 1][j + k] = activeItems[i].rowIndex;
              back[i + 1][j + k] = { pi: i, pj: j, op: "splitK", splitEntry: sp };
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
      const rb = rowBounds.get(activeItems[ptr.pi]?.rowIndex);
      const localHeight = rb?.medH ?? medH;

      if (ptr.op === "match") {
        const it = activeItems[ptr.pi];
        const ch = variant.chars[ptr.pj];
        const shape = coarseCharShapeScore(it.comp, ch, localHeight, rb?.minY, rb?.maxY, primaryH);
        aligned.push({
          id: `reg_${regIdx++}`,
          x: it.comp.x,
          y: it.comp.y,
          width: it.comp.width,
          height: it.comp.height,
          rowIndex: it.rowIndex,
          assignedChar: ch,
          wordIndex: variant.wordIndex[ptr.pj],
          status: shape >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, shape)),
          rejectionReason: shape < 0.45 ? "INSUFFICIENT_EVIDENCE" : undefined,
          sourceComponentIds: it.sourceIds,
          sourceLabelIds: it.sourceLabelIds,
          pixelCount: it.comp.pixelCount,
          strokeWidthPx: it.comp.strokeWidthPx,
          ownerMask: it.ownerMask,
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
          { x: minX, y: minY, width: maxX - minX, height: maxY - minY, pixelCount: a.comp.pixelCount + b.comp.pixelCount },
          ch,
          localHeight,
          rb?.minY,
          rb?.maxY,
          primaryH,
        );
        aligned.push({
          id: `reg_${regIdx++}`,
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
          rowIndex: a.rowIndex,
          assignedChar: ch,
          wordIndex: variant.wordIndex[ptr.pj],
          status: shape >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, shape * 0.92)),
          rejectionReason: shape < 0.45 ? "INSUFFICIENT_EVIDENCE" : undefined,
          sourceComponentIds: [...a.sourceIds, ...b.sourceIds],
          sourceLabelIds: [...a.sourceLabelIds, ...b.sourceLabelIds],
          pixelCount: a.comp.pixelCount + b.comp.pixelCount,
          strokeWidthPx: Math.max(a.comp.strokeWidthPx, b.comp.strokeWidthPx),
        });
      } else if (ptr.op === "merge3") {
        const a = activeItems[ptr.pi];
        const b = activeItems[ptr.pi + 1];
        const c = activeItems[ptr.pi + 2];
        const ch = variant.chars[ptr.pj];
        const minX = Math.min(a.comp.x, b.comp.x, c.comp.x);
        const minY = Math.min(a.comp.y, b.comp.y, c.comp.y);
        const maxX = Math.max(a.comp.x + a.comp.width, b.comp.x + b.comp.width, c.comp.x + c.comp.width);
        const maxY = Math.max(a.comp.y + a.comp.height, b.comp.y + b.comp.height, c.comp.y + c.comp.height);
        const shape = coarseCharShapeScore(
          {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            pixelCount: a.comp.pixelCount + b.comp.pixelCount + c.comp.pixelCount,
          },
          ch,
          localHeight,
          rb?.minY,
          rb?.maxY,
          primaryH,
        );
        aligned.push({
          id: `reg_${regIdx++}`,
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
          rowIndex: a.rowIndex,
          assignedChar: ch,
          wordIndex: variant.wordIndex[ptr.pj],
          status: shape >= 0.45 ? "accepted" : "uncertain",
          confidence: Math.max(0, Math.min(1, shape * 0.9)),
          rejectionReason: shape < 0.45 ? "INSUFFICIENT_EVIDENCE" : undefined,
          sourceComponentIds: [...a.sourceIds, ...b.sourceIds, ...c.sourceIds],
          sourceLabelIds: [...a.sourceLabelIds, ...b.sourceLabelIds, ...c.sourceLabelIds],
          pixelCount: a.comp.pixelCount + b.comp.pixelCount + c.comp.pixelCount,
          strokeWidthPx: Math.max(a.comp.strokeWidthPx, b.comp.strokeWidthPx, c.comp.strokeWidthPx),
        });
      } else if (ptr.op === "splitK" && ptr.splitEntry) {
        const it = activeItems[ptr.pi];
        const sp = ptr.splitEntry;
        for (let p = sp.k - 1; p >= 0; p--) {
          const st = sp.sliceStats[p];
          const sw = st.maxX - st.minX + 1;
          const sh = st.maxY - st.minY + 1;
          const ch = variant.chars[ptr.pj + p];
          const sc = coarseCharShapeScore(
            { x: it.comp.x + st.minX, y: it.comp.y + st.minY, width: sw, height: sh, pixelCount: st.pixelCount },
            ch,
            localHeight,
            rb?.minY,
            rb?.maxY,
            primaryH,
          );
          const confScale = sp.k === 2 ? 0.88 : sp.k === 3 ? 0.85 : 0.82;
          aligned.push({
            id: `reg_${regIdx++}`,
            x: it.comp.x + st.minX,
            y: it.comp.y + st.minY,
            width: sw,
            height: sh,
            rowIndex: it.rowIndex,
            assignedChar: ch,
            wordIndex: variant.wordIndex[ptr.pj + p],
            status: sc >= 0.45 ? "accepted" : "uncertain",
            confidence: Math.max(0, Math.min(1, sc * confScale)),
            rejectionReason: sc < 0.45 ? "AMBIGUOUS_LIGATURE" : undefined,
            sourceComponentIds: it.sourceIds,
            sourceLabelIds: it.sourceLabelIds,
            pixelCount: st.pixelCount,
            strokeWidthPx: it.comp.strokeWidthPx,
            wasSplit: true,
            ownerMask: st.mask,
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
          sourceLabelIds: it.sourceLabelIds,
          pixelCount: it.comp.pixelCount,
          strokeWidthPx: it.comp.strokeWidthPx,
        });
      }

      ci = ptr.pi;
      cj = ptr.pj;
    }

    aligned.reverse();

    const letters = aligned.filter(r => r.status === "accepted" && /^[A-Za-z0-9]$/.test(r.assignedChar));
    const measures = letters.map(r => measureLetter(maskCand, r));
    let identityPenalty = 0;
    for (let i = 0; i < letters.length; i++) {
      const r = letters[i];
      const fit = measures[i].score(r.assignedChar);
      if (fit === undefined) continue;
      r.identityScore = fit;
      r.confidence *= 0.7 + Math.min(0.3, fit * 0.4);
      // Repeated letters in this artwork are stronger style references
      // than generic templates. Prefer a consensus trace over an outlier.
      const peers: number[] = [];
      for (let j = 0; j < letters.length; j++) {
        if (j !== i && letters[j].assignedChar === r.assignedChar) {
          peers.push(measures[i].compare(measures[j].observed));
          if (peers.length === 6) break;
        }
      }
      if (peers.length) {
        const disagreement = 1 - median(peers, 1);
        r.confidence *= 1 - 0.25 * disagreement;
        identityPenalty += 0.3 * disagreement;
      }
      // Strong reciprocal preference is evidence for a shifted pair.
      // Don't transplant either contour under the wrong code point. A
      // different title can win, or completion can rebuild the missing pair.
      const prev = letters[i - 1];
      if (!prev || prev.rowIndex !== r.rowIndex || prev.identityScore === undefined ||
          prev.status !== "accepted" || prev.assignedChar === r.assignedChar) continue;
      const left = measures[i - 1].score(r.assignedChar) ?? 0;
      const right = measures[i].score(prev.assignedChar) ?? 0;
      if (Math.min(left, right) > 0.75 && left - prev.identityScore > 0.14 && right - fit > 0.14) {
        for (const suspect of [prev, r]) {
          suspect.status = "uncertain";
          suspect.confidence = Math.min(0.3, suspect.confidence);
          suspect.rejectionReason = "TITLE_MISMATCH";
        }
        identityPenalty += 1;
      }
    }

    // Ink Coverage Guard: if the alignment skipped >= 72% of active ink (e.g. Tacoma FD dark specks, Aavesham splatters)
    const acceptedRegs = aligned.filter((r) => r.status === "accepted");
    const acceptedInk = acceptedRegs.reduce((s, r) => s + r.pixelCount, 0);
    let coveragePenalty = 0;
    const totalWithPlates = totalActiveInk + prep.badgePlateInk;
    if (
      totalActiveInk > 0 &&
      (acceptedInk < totalActiveInk * 0.28 || (acceptedInk < totalActiveInk * 0.38 && acceptedRegs.length < M * 0.85))
    ) {
      coveragePenalty = -8.0;
      for (const r of acceptedRegs) {
        r.status = "uncertain";
        r.confidence = Math.min(r.confidence, 0.3);
        r.rejectionReason = "INSUFFICIENT_EVIDENCE";
      }
    } else if (prep.badgePlateInk > totalWithPlates * 0.25) {
      // Mask mainly captured solid-rimmed cutout plaque pixels (inverted polarity relative to foreground letters)
      coveragePenalty = -4.5;
    }

    const totalScore = dp[N][M] + caseFit(aligned, variant, maskCand) + coveragePenalty - identityPenalty;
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
