import { buildDonorGlyphContours } from "./donorPack.js";
import { deriveGlobalFontMetrics } from "./metrics.js";
import type { MaskCandidate } from "./types.js";

export interface InkRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  ownerMask?: Uint8Array;
  sourceLabelIds?: number[];
}

/** A split owns only its slice. A merge owns its component labels, never
 * everything inside the rectangular bounds of the merged glyph. */
export function ownsInk(mask: MaskCandidate, r: InkRegion, x: number, y: number): boolean {
  if (r.ownerMask) return !!r.ownerMask[y * r.width + x];
  const pos = (r.y + y) * mask.width + r.x + x;
  return !!mask.mask[pos] && (!mask.labelMap || !r.sourceLabelIds?.length ||
    r.sourceLabelIds.includes(mask.labelMap[pos]));
}

const SIDE = 20;
const SIZE = SIDE * SIDE;
interface Shape {
  pixels: number[];
  distance: Uint8Array;
  holes: number;
}

// Truncated distance to ink makes small variations in weight, outlines
// and stencil breaks much less costly than a missing or misplaced stem.
function describe(ink: Uint8Array): Shape {
  const distance = new Uint8Array(SIZE).fill(6);
  const pixels: number[] = [];
  for (let i = 0; i < SIZE; i++) {
    if (ink[i]) {
      pixels.push(i);
      distance[i] = 0;
    } else {
      if (i % SIDE) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
      if (i >= SIDE) distance[i] = Math.min(distance[i], distance[i - SIDE] + 1);
    }
  }
  for (let i = SIZE - 1; i >= 0; i--) {
    if (i % SIDE !== SIDE - 1) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
    if (i < SIZE - SIDE) distance[i] = Math.min(distance[i], distance[i + SIDE] + 1);
  }
  let holes = 0;
  const pending: number[] = [];
  for (let i = 0; i < SIZE; i++) {
    if (ink[i]) continue;
    pending.push(i);
    ink[i] = 1;
    let area = 0, touchesEdge = false;
    while (pending.length) {
      const p = pending.pop()!;
      const x = p % SIDE;
      area++;
      if (x === 0 || x === SIDE - 1 || p < SIDE || p >= SIZE - SIDE) touchesEdge = true;
      for (const n of [p - SIDE, p + SIDE, x ? p - 1 : -1, x < SIDE - 1 ? p + 1 : -1]) {
        if (ink[n] === 0) {
          ink[n] = 1;
          pending.push(n);
        }
      }
    }
    if (!touchesEdge && area >= 5) holes++;
  }
  return { pixels, distance, holes };
}

// Only cache generic, locally constructed templates. Source pixels live for one alignment.
const templates = new Map<string, Shape[]>();
function referenceShapes(ch: string): Shape[] {
  const cached = templates.get(ch);
  if (cached) return cached;
  const shapes: Shape[] = [];
  for (const weight of [0.95, 1.9]) {
    const { contours } = buildDonorGlyphContours(ch, "sans", deriveGlobalFontMetrics([]), 1, weight);
    const rings = contours.map(c => c.commands.filter(cmd => cmd.type !== "Z").map(cmd => cmd.values));
    const points = rings.flat();
    if (!points.length) continue;
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const left = Math.min(...xs), top = Math.max(...ys);
    const dx = (Math.max(...xs) - left) / SIDE, dy = (top - Math.min(...ys)) / SIDE;
    const ink = new Uint8Array(SIZE);
    for (let row = 0; row < SIDE; row++) {
      const y = top - (row + 0.5) * dy;
      const edges: number[] = [];
      for (const ring of rings) {
        let a = ring[ring.length - 1];
        for (const b of ring) {
          if ((a[1] > y) !== (b[1] > y)) {
            edges.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
          }
          a = b;
        }
      }
      edges.sort((a, b) => a - b);
      let edge = 0;
      for (let col = 0; col < SIDE; col++) {
        while (edge < edges.length && edges[edge] < left + (col + 0.5) * dx) edge++;
        ink[row * SIDE + col] = edge % 2;
      }
    }
    shapes.push(describe(ink));
  }
  templates.set(ch, shapes);
  return shapes;
}

function distance(a: Shape, b: Shape): number {
  let sum = 0;
  for (const pos of a.pixels) sum += b.distance[pos];
  return sum / Math.max(1, a.pixels.length);
}

function similarity(a: Shape, b: Shape): number {
  const error = (distance(a, b) + distance(b, a)) / 2;
  return Math.max(0, 1 - error / 2.5 - (a.holes === b.holes ? 0 : 0.1));
}

export function measureLetter(mask: MaskCandidate, region: InkRegion) {
  const ink = new Uint8Array(SIZE);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const sx = Math.floor((x + 0.5) * region.width / SIDE);
      const sy = Math.floor((y + 0.5) * region.height / SIDE);
      if (ownsInk(mask, region, sx, sy)) ink[y * SIDE + x] = 1;
    }
  }
  const observed = describe(ink);
  const scores = new Map<string, number>();
  const score = (ch: string): number | undefined => {
    if (!/^[A-Za-z0-9]$/.test(ch) || observed.pixels.length < 12 || region.height < 8) return;
    if (scores.has(ch)) return scores.get(ch);
    let best = 0;
    for (const ref of referenceShapes(ch)) best = Math.max(best, similarity(observed, ref));
    scores.set(ch, best);
    return best;
  };
  return { score, observed, compare: (other: Shape) => similarity(observed, other) };
}

/** A weak fit alone is normal for display faces. Count a contradiction
 * only when a different letter explains the same pixels substantially better. */
export function contradictsLabel(mask: MaskCandidate, r: InkRegion & {
  assignedChar: string;
  identityScore?: number;
}): boolean {
  if (r.identityScore === undefined || r.identityScore > 0.8 || r.width < 8) return false;
  const { score } = measureLetter(mask, r);
  const alphabet = /^[a-z]$/.test(r.assignedChar) ? "abcdefghijklmnopqrstuvwxyz" : "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const other of alphabet) {
    // Normalizing a thin upright to full width can make it look like any heavy letter.
    if (/[IiJl]/.test(other) && r.width > r.height * 0.55) continue;
    if ((score(other) ?? 0) > Math.max(0.82, r.identityScore + 0.17)) return true;
  }
  return false;
}
