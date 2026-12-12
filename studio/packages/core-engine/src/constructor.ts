// ============================================================
// @pfs/core-engine — Procedural Glyph Constructor (A-Z, a-z, 0-9, Punct)
// ============================================================

import type {
  ConstructionRule,
  FontMetricsGlobal,
  FontStyleDNA,
  GlyphOrigin,
  GlyphRecord,
  RawPoint,
  VectorContour,
  DualGlyph,
  StyleDNA,
  ComponentBank,
  ComponentPrimitive,
  SkeletonPath,
  SkeletonPoint,
  SkeletonPathRole,
  Point,
  BBox,
} from "@pfs/schema";
import { createGlyphRecord } from "@pfs/schema";
import {
  buildCenterline,
  expandCenterline,
  chaikinSmooth,
  type CapStyle,
} from "@pfs/vector-utils";
import {
  getGlyphBlueprint,
  type BlueprintAnchor,
  type BlueprintPrimitive,
  type VerticalZone,
} from "./rules.js";

interface Pt {
  x: number;
  y: number;
}

function seededRandom(seed: number): () => number {
  let s = (seed * 1664525 + 1013904223) >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function resampleStroke(pts: readonly Pt[], stepLen: number = 35): Pt[] {
  if (pts.length < 2) return [...pts];
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.round(dist / stepLen));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

function sampleCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps: number = 14): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

function sampleArc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startRad: number,
  endRad: number,
  steps: number = 18,
): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startRad + ((endRad - startRad) * i) / steps;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

function dotStroke(cx: number, cy: number, r: number = 14): Pt[] {
  return sampleArc(cx, cy, r, r, 0, Math.PI * 2, 10);
}

/**
 * Generate centerline strokes in font units (Y-up, 0 = baseline).
 */
function buildSkeletonStrokes(
  char: string,
  w: number,
  capH: number,
  xH: number,
  ascH: number,
  descH: number,
  roundness: number,
  variantIndex: number,
): Pt[][] {
  const mx = w * 0.5;
  const my = capH * 0.5;
  const xMid = xH * 0.5;

  switch (char) {
    // === UPPERCASE ===
    case "A":
      return [
        [{ x: 0, y: 0 }, { x: mx, y: capH }, { x: w, y: 0 }],
        [{ x: w * 0.18, y: capH * 0.36 }, { x: w * 0.82, y: capH * 0.36 }],
      ];
    case "B": {
      const bowlX = w * (0.62 + roundness * 0.1);
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [
          { x: 0, y: capH },
          ...sampleCubic({ x: 0, y: capH }, { x: bowlX, y: capH }, { x: w * 0.95, y: capH * 0.92 }, { x: w * 0.95, y: capH * 0.76 }).slice(1),
          ...sampleCubic({ x: w * 0.95, y: capH * 0.76 }, { x: w * 0.95, y: capH * 0.58 }, { x: bowlX, y: capH * 0.52 }, { x: 0, y: capH * 0.52 }).slice(1),
        ],
        [
          { x: 0, y: capH * 0.52 },
          ...sampleCubic({ x: 0, y: capH * 0.52 }, { x: bowlX * 1.08, y: capH * 0.52 }, { x: w, y: capH * 0.44 }, { x: w, y: capH * 0.26 }).slice(1),
          ...sampleCubic({ x: w, y: capH * 0.26 }, { x: w, y: capH * 0.06 }, { x: bowlX * 1.08, y: 0 }, { x: 0, y: 0 }).slice(1),
        ],
      ];
    }
    case "C":
      return [sampleArc(mx * 1.06, my, mx * 0.96, my, Math.PI * 0.22, Math.PI * 1.78, 24)];
    case "D":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [
          { x: 0, y: capH },
          ...sampleCubic({ x: 0, y: capH }, { x: w * 0.65, y: capH }, { x: w, y: capH * 0.82 }, { x: w, y: my }).slice(1),
          ...sampleCubic({ x: w, y: my }, { x: w, y: capH * 0.18 }, { x: w * 0.65, y: 0 }, { x: 0, y: 0 }).slice(1),
        ],
      ];
    case "E":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [{ x: 0, y: capH }, { x: w * 0.92, y: capH }],
        [{ x: 0, y: capH * 0.52 }, { x: w * 0.78, y: capH * 0.52 }],
        [{ x: 0, y: 0 }, { x: w * 0.95, y: 0 }],
      ];
    case "F":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [{ x: 0, y: capH }, { x: w * 0.92, y: capH }],
        [{ x: 0, y: capH * 0.52 }, { x: w * 0.76, y: capH * 0.52 }],
      ];
    case "G":
      return [
        sampleArc(mx * 1.04, my, mx * 0.96, my, Math.PI * 0.2, Math.PI * 1.88, 24),
        [{ x: mx, y: capH * 0.44 }, { x: w, y: capH * 0.44 }, { x: w, y: capH * 0.08 }],
      ];
    case "H":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [{ x: w, y: 0 }, { x: w, y: capH }],
        [{ x: 0, y: capH * 0.52 }, { x: w, y: capH * 0.52 }],
      ];
    case "I":
      return variantIndex % 2 === 0
        ? [
            [{ x: mx, y: 0 }, { x: mx, y: capH }],
            [{ x: mx - w * 0.28, y: capH }, { x: mx + w * 0.28, y: capH }],
            [{ x: mx - w * 0.28, y: 0 }, { x: mx + w * 0.28, y: 0 }],
          ]
        : [[{ x: mx, y: 0 }, { x: mx, y: capH }]];
    case "J":
      return [
        [
          { x: w * 0.78, y: capH },
          { x: w * 0.78, y: capH * 0.26 },
          ...sampleArc(w * 0.42, capH * 0.26, w * 0.36, capH * 0.26, 0, -Math.PI * 0.92, 14).slice(1),
        ],
      ];
    case "K":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [{ x: w * 0.95, y: capH }, { x: 0, y: capH * 0.42 }],
        [{ x: w * 0.25, y: capH * 0.57 }, { x: w, y: 0 }],
      ];
    case "L":
      return [[{ x: 0, y: capH }, { x: 0, y: 0 }, { x: w * 0.92, y: 0 }]];
    case "M":
      return [[{ x: 0, y: 0 }, { x: 0, y: capH }, { x: mx, y: capH * 0.32 }, { x: w, y: capH }, { x: w, y: 0 }]];
    case "N":
      return [[{ x: 0, y: 0 }, { x: 0, y: capH }, { x: w, y: 0 }, { x: w, y: capH }]];
    case "O":
      return [sampleArc(mx, my, mx, my, 0, Math.PI * 2, 28)];
    case "P":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [
          { x: 0, y: capH },
          ...sampleCubic({ x: 0, y: capH }, { x: w * 0.7, y: capH }, { x: w, y: capH * 0.9 }, { x: w, y: capH * 0.73 }).slice(1),
          ...sampleCubic({ x: w, y: capH * 0.73 }, { x: w, y: capH * 0.54 }, { x: w * 0.7, y: capH * 0.46 }, { x: 0, y: capH * 0.46 }).slice(1),
        ],
      ];
    case "Q":
      return [
        sampleArc(mx, my, mx, my, 0, Math.PI * 2, 28),
        [{ x: mx * 1.15, y: capH * 0.26 }, { x: w * 1.05, y: -capH * 0.06 }],
      ];
    case "R":
      return [
        [{ x: 0, y: 0 }, { x: 0, y: capH }],
        [
          { x: 0, y: capH },
          ...sampleCubic({ x: 0, y: capH }, { x: w * 0.7, y: capH }, { x: w, y: capH * 0.9 }, { x: w, y: capH * 0.73 }).slice(1),
          ...sampleCubic({ x: w, y: capH * 0.73 }, { x: w, y: capH * 0.54 }, { x: w * 0.7, y: capH * 0.48 }, { x: 0, y: capH * 0.48 }).slice(1),
        ],
        [{ x: w * 0.42, y: capH * 0.48 }, { x: w, y: 0 }],
      ];
    case "S":
      return [
        [
          ...sampleCubic({ x: w * 0.9, y: capH * 0.85 }, { x: w * 0.7, y: capH * 1.04 }, { x: w * 0.08, y: capH * 1.02 }, { x: w * 0.08, y: capH * 0.76 }),
          ...sampleCubic({ x: w * 0.08, y: capH * 0.76 }, { x: w * 0.08, y: capH * 0.52 }, { x: w * 0.94, y: capH * 0.48 }, { x: w * 0.94, y: capH * 0.24 }).slice(1),
          ...sampleCubic({ x: w * 0.94, y: capH * 0.24 }, { x: w * 0.94, y: -capH * 0.03 }, { x: w * 0.22, y: -capH * 0.04 }, { x: w * 0.04, y: capH * 0.14 }).slice(1),
        ],
      ];
    case "T":
      return [[{ x: 0, y: capH }, { x: w, y: capH }], [{ x: mx, y: capH }, { x: mx, y: 0 }]];
    case "U":
      return [[{ x: 0, y: capH }, { x: 0, y: capH * 0.34 }, ...sampleArc(mx, capH * 0.34, mx, capH * 0.34, Math.PI, Math.PI * 2, 16).slice(1), { x: w, y: capH }]];
    case "V":
      return [[{ x: 0, y: capH }, { x: mx, y: 0 }, { x: w, y: capH }]];
    case "W":
      return [[{ x: 0, y: capH }, { x: w * 0.24, y: 0 }, { x: mx, y: capH * 0.64 }, { x: w * 0.76, y: 0 }, { x: w, y: capH }]];
    case "X":
      return [[{ x: 0, y: capH }, { x: w, y: 0 }], [{ x: w, y: capH }, { x: 0, y: 0 }]];
    case "Y":
      return [[{ x: 0, y: capH }, { x: mx, y: capH * 0.46 }, { x: w, y: capH }], [{ x: mx, y: capH * 0.46 }, { x: mx, y: 0 }]];
    case "Z":
      return [[{ x: 0, y: capH }, { x: w, y: capH }, { x: 0, y: 0 }, { x: w, y: 0 }]];

    // === LOWERCASE (distinct xHeight/ascender/descender rules) ===
    case "a":
      return variantIndex % 2 === 0
        ? [
            // Single-story handwriting 'a'
            sampleArc(mx * 0.92, xMid, mx * 0.88, xMid, 0, Math.PI * 2, 22),
            [{ x: w * 0.92, y: xH }, { x: w * 0.92, y: 0 }],
          ]
        : [
            // Double-story 'a'
            sampleArc(mx, xH * 0.72, mx * 0.85, xH * 0.28, Math.PI * 0.85, 0, 12).concat([{ x: w * 0.9, y: 0 }]),
            sampleArc(mx * 0.92, xH * 0.28, mx * 0.88, xH * 0.28, 0, Math.PI * 2, 18),
          ];
    case "b":
      return [
        [{ x: 0, y: ascH }, { x: 0, y: 0 }],
        sampleArc(mx, xMid, mx, xMid, -Math.PI * 0.5, Math.PI * 1.5, 22),
      ];
    case "c":
      return [sampleArc(mx * 1.05, xMid, mx * 0.95, xMid, Math.PI * 0.2, Math.PI * 1.8, 22)];
    case "d":
      return [
        [{ x: w, y: ascH }, { x: w, y: 0 }],
        sampleArc(mx, xMid, mx, xMid, 0, Math.PI * 2, 22),
      ];
    case "e":
      return [
        [
          { x: 0, y: xMid },
          { x: w, y: xMid },
          ...sampleArc(mx, xMid, mx, xMid, 0, Math.PI * 1.75, 22),
        ],
      ];
    case "f":
      return [
        [
          ...sampleArc(w * 0.65, ascH * 0.85, w * 0.35, ascH * 0.15, 0.2, Math.PI, 12),
          { x: w * 0.3, y: 0 },
        ],
        [{ x: 0, y: xH }, { x: w * 0.8, y: xH }],
      ];
    case "g":
      return [
        sampleArc(mx, xMid, mx * 0.9, xMid, 0, Math.PI * 2, 22),
        [
          { x: w * 0.92, y: xH },
          { x: w * 0.92, y: descH * 0.4 },
          ...sampleArc(mx, descH * 0.4, mx * 0.85, Math.abs(descH) * 0.55, 0, -Math.PI * 0.9, 14).slice(1),
        ],
      ];
    case "h":
      return [
        [{ x: 0, y: ascH }, { x: 0, y: 0 }],
        [
          { x: 0, y: xH * 0.68 },
          ...sampleArc(mx, xH * 0.68, mx, xH * 0.32, Math.PI, 0, 14),
          { x: w, y: 0 },
        ],
      ];
    case "i":
      return [
        [{ x: mx, y: xH }, { x: mx, y: 0 }],
        dotStroke(mx, xH + (ascH - xH) * 0.45),
      ];
    case "j":
      return [
        [
          { x: w * 0.68, y: xH },
          { x: w * 0.68, y: descH * 0.4 },
          ...sampleArc(w * 0.36, descH * 0.4, w * 0.32, Math.abs(descH) * 0.5, 0, -Math.PI * 0.85, 12),
        ],
        dotStroke(w * 0.68, xH + (ascH - xH) * 0.45),
      ];
    case "k":
      return [
        [{ x: 0, y: ascH }, { x: 0, y: 0 }],
        [{ x: w * 0.9, y: xH }, { x: 0, y: xH * 0.42 }],
        [{ x: w * 0.25, y: xH * 0.55 }, { x: w * 0.95, y: 0 }],
      ];
    case "l":
      return [[{ x: mx, y: ascH }, { x: mx, y: 0 }]];
    case "m":
      return [
        [{ x: 0, y: xH }, { x: 0, y: 0 }],
        [
          { x: 0, y: xH * 0.68 },
          ...sampleArc(w * 0.25, xH * 0.68, w * 0.25, xH * 0.32, Math.PI, 0, 10),
          { x: mx, y: 0 },
        ],
        [
          { x: mx, y: xH * 0.68 },
          ...sampleArc(w * 0.75, xH * 0.68, w * 0.25, xH * 0.32, Math.PI, 0, 10),
          { x: w, y: 0 },
        ],
      ];
    case "n":
      return [
        [{ x: 0, y: xH }, { x: 0, y: 0 }],
        [
          { x: 0, y: xH * 0.68 },
          ...sampleArc(mx, xH * 0.68, mx, xH * 0.32, Math.PI, 0, 14),
          { x: w, y: 0 },
        ],
      ];
    case "o":
      return [sampleArc(mx, xMid, mx, xMid, 0, Math.PI * 2, 24)];
    case "p":
      return [
        [{ x: 0, y: xH }, { x: 0, y: descH }],
        sampleArc(mx, xMid, mx, xMid, 0, Math.PI * 2, 22),
      ];
    case "q":
      return [
        [{ x: w, y: xH }, { x: w, y: descH }],
        sampleArc(mx, xMid, mx, xMid, 0, Math.PI * 2, 22),
      ];
    case "r":
      return [
        [{ x: 0, y: xH }, { x: 0, y: 0 }],
        sampleArc(w * 0.52, xH * 0.68, w * 0.52, xH * 0.32, Math.PI, Math.PI * 0.15, 12),
      ];
    case "s":
      return [
        [
          ...sampleCubic({ x: w * 0.88, y: xH * 0.84 }, { x: w * 0.68, y: xH * 1.04 }, { x: w * 0.1, y: xH * 1.02 }, { x: w * 0.1, y: xH * 0.75 }),
          ...sampleCubic({ x: w * 0.1, y: xH * 0.75 }, { x: w * 0.1, y: xH * 0.52 }, { x: w * 0.92, y: xH * 0.48 }, { x: w * 0.92, y: xH * 0.24 }).slice(1),
          ...sampleCubic({ x: w * 0.92, y: xH * 0.24 }, { x: w * 0.92, y: -xH * 0.04 }, { x: w * 0.2, y: -xH * 0.04 }, { x: w * 0.04, y: xH * 0.14 }).slice(1),
        ],
      ];
    case "t":
      return [
        [{ x: w * 0.42, y: ascH * 0.9 }, { x: w * 0.42, y: xH * 0.2 }, ...sampleArc(w * 0.68, xH * 0.2, w * 0.26, xH * 0.2, Math.PI, Math.PI * 1.85, 10)],
        [{ x: w * 0.08, y: xH }, { x: w * 0.82, y: xH }],
      ];
    case "u":
      return [
        [
          { x: 0, y: xH },
          { x: 0, y: xH * 0.34 },
          ...sampleArc(mx, xH * 0.34, mx, xH * 0.34, Math.PI, Math.PI * 2, 14).slice(1),
          { x: w, y: xH },
          { x: w, y: 0 },
        ],
      ];
    case "v":
      return [[{ x: 0, y: xH }, { x: mx, y: 0 }, { x: w, y: xH }]];
    case "w":
      return [[{ x: 0, y: xH }, { x: w * 0.24, y: 0 }, { x: mx, y: xH * 0.65 }, { x: w * 0.76, y: 0 }, { x: w, y: xH }]];
    case "x":
      return [[{ x: 0, y: xH }, { x: w, y: 0 }], [{ x: w, y: xH }, { x: 0, y: 0 }]];
    case "y":
      return [
        [{ x: 0, y: xH }, { x: mx, y: 0 }],
        [{ x: w, y: xH }, { x: w * 0.2, y: descH }],
      ];
    case "z":
      return [[{ x: 0, y: xH }, { x: w, y: xH }, { x: 0, y: 0 }, { x: w, y: 0 }]];

    // === NUMERALS (0–9) ===
    case "0":
      return [sampleArc(mx, my, mx * 0.88, my, 0, Math.PI * 2, 26)];
    case "1":
      return [
        [{ x: w * 0.25, y: capH * 0.78 }, { x: mx, y: capH }, { x: mx, y: 0 }],
        [{ x: w * 0.2, y: 0 }, { x: w * 0.8, y: 0 }],
      ];
    case "2":
      return [
        [
          ...sampleArc(mx, capH * 0.72, mx * 0.85, capH * 0.28, Math.PI * 0.9, -0.1, 16),
          { x: 0, y: 0 },
          { x: w, y: 0 },
        ],
      ];
    case "3":
      return [
        [
          ...sampleArc(mx * 0.9, capH * 0.75, mx * 0.85, capH * 0.25, Math.PI * 0.85, -Math.PI * 0.5, 16),
          ...sampleArc(mx * 0.9, capH * 0.25, mx * 0.9, capH * 0.25, Math.PI * 0.5, -Math.PI * 0.85, 16),
        ],
      ];
    case "4":
      return variantIndex % 2 === 0
        ? [
            [{ x: w * 0.75, y: 0 }, { x: w * 0.75, y: capH }, { x: 0, y: capH * 0.3 }, { x: w, y: capH * 0.3 }],
          ]
        : [
            [{ x: w * 0.1, y: capH }, { x: w * 0.1, y: capH * 0.32 }, { x: w, y: capH * 0.32 }],
            [{ x: w * 0.75, y: capH }, { x: w * 0.75, y: 0 }],
          ];
    case "5":
      return [
        [{ x: w * 0.9, y: capH }, { x: w * 0.15, y: capH }, { x: w * 0.12, y: capH * 0.56 }],
        sampleArc(mx * 0.95, capH * 0.3, mx * 0.9, capH * 0.3, Math.PI * 0.75, -Math.PI * 0.8, 18),
      ];
    case "6":
      return [
        [
          ...sampleArc(mx, capH * 0.6, mx * 0.85, capH * 0.4, Math.PI * 0.25, Math.PI * 1.15, 14),
          ...sampleArc(mx, capH * 0.28, mx * 0.9, capH * 0.28, Math.PI, Math.PI * 3, 20),
        ],
      ];
    case "7":
      return [[{ x: 0, y: capH }, { x: w, y: capH }, { x: w * 0.3, y: 0 }]];
    case "8":
      return [
        sampleArc(mx, capH * 0.74, mx * 0.78, capH * 0.26, 0, Math.PI * 2, 20),
        sampleArc(mx, capH * 0.26, mx * 0.88, capH * 0.26, 0, Math.PI * 2, 20),
      ];
    case "9":
      return [
        sampleArc(mx, capH * 0.7, mx * 0.88, capH * 0.3, 0, Math.PI * 2, 20),
        [{ x: w * 0.92, y: capH * 0.7 }, { x: w * 0.75, y: capH * 0.18 }, ...sampleArc(mx, capH * 0.22, mx * 0.75, capH * 0.22, 0, -Math.PI * 0.85, 10)],
      ];

    // === PUNCTUATION ===
    case ".":
      return [dotStroke(mx, 18, 16)];
    case ",":
      return [dotStroke(mx, 22, 14), [{ x: mx, y: 18 }, { x: mx - 24, y: -45 }]];
    case "!":
      return [[{ x: mx, y: capH }, { x: mx, y: capH * 0.24 }], dotStroke(mx, 18, 16)];
    case "?":
      return [
        [
          ...sampleArc(mx, capH * 0.75, mx * 0.8, capH * 0.25, Math.PI * 0.95, -Math.PI * 0.3, 16),
          { x: mx, y: capH * 0.26 },
        ],
        dotStroke(mx, 18, 16),
      ];
    case ";":
      return [dotStroke(mx, xH * 0.65, 14), dotStroke(mx, 22, 14), [{ x: mx, y: 18 }, { x: mx - 24, y: -45 }]];
    case ":":
      return [dotStroke(mx, xH * 0.65, 15), dotStroke(mx, 18, 15)];
    case "-":
      return [[{ x: w * 0.15, y: xMid }, { x: w * 0.85, y: xMid }]];
    case "_":
      return [[{ x: 0, y: -60 }, { x: w, y: -60 }]];
    case "'":
      return [[{ x: mx, y: capH }, { x: mx - 12, y: capH * 0.72 }]];
    case "\"":
      return [
        [{ x: w * 0.32, y: capH }, { x: w * 0.26, y: capH * 0.72 }],
        [{ x: w * 0.68, y: capH }, { x: w * 0.62, y: capH * 0.72 }],
      ];
    case "(":
      return [sampleArc(w * 0.85, my, w * 0.55, capH * 0.55, Math.PI * 0.62, Math.PI * 1.38, 18)];
    case ")":
      return [sampleArc(w * 0.15, my, w * 0.55, capH * 0.55, -Math.PI * 0.38, Math.PI * 0.38, 18)];
    case "[":
      return [[{ x: w * 0.75, y: capH }, { x: w * 0.3, y: capH }, { x: w * 0.3, y: descH * 0.4 }, { x: w * 0.75, y: descH * 0.4 }]];
    case "]":
      return [[{ x: w * 0.25, y: capH }, { x: w * 0.7, y: capH }, { x: w * 0.7, y: descH * 0.4 }, { x: w * 0.25, y: descH * 0.4 }]];
    case "{":
      return [[{ x: w * 0.75, y: capH }, { x: w * 0.45, y: capH * 0.85 }, { x: w * 0.45, y: my + 30 }, { x: w * 0.2, y: my }, { x: w * 0.45, y: my - 30 }, { x: w * 0.45, y: descH * 0.4 + 20 }, { x: w * 0.75, y: descH * 0.4 }]];
    case "}":
      return [[{ x: w * 0.25, y: capH }, { x: w * 0.55, y: capH * 0.85 }, { x: w * 0.55, y: my + 30 }, { x: w * 0.8, y: my }, { x: w * 0.55, y: my - 30 }, { x: w * 0.55, y: descH * 0.4 + 20 }, { x: w * 0.25, y: descH * 0.4 }]];
    case "/":
      return [[{ x: 0, y: 0 }, { x: w, y: capH }]];
    case "+":
      return [[{ x: mx, y: xH * 0.9 }, { x: mx, y: xH * 0.1 }], [{ x: w * 0.1, y: xMid }, { x: w * 0.9, y: xMid }]];
    case "=":
      return [[{ x: w * 0.1, y: xH * 0.68 }, { x: w * 0.9, y: xH * 0.68 }], [{ x: w * 0.1, y: xH * 0.32 }, { x: w * 0.9, y: xH * 0.32 }]];
    case "*":
      return [
        [{ x: mx, y: capH * 0.9 }, { x: mx, y: capH * 0.5 }],
        [{ x: w * 0.18, y: capH * 0.8 }, { x: w * 0.82, y: capH * 0.6 }],
        [{ x: w * 0.18, y: capH * 0.6 }, { x: w * 0.82, y: capH * 0.8 }],
      ];
    case "#":
      return [
        [{ x: w * 0.32, y: capH }, { x: w * 0.22, y: 0 }],
        [{ x: w * 0.76, y: capH }, { x: w * 0.66, y: 0 }],
        [{ x: 0, y: capH * 0.65 }, { x: w, y: capH * 0.65 }],
        [{ x: 0, y: capH * 0.35 }, { x: w, y: capH * 0.35 }],
      ];
    case "$":
      return [
        [
          ...sampleCubic({ x: w * 0.88, y: capH * 0.82 }, { x: w * 0.68, y: capH * 0.98 }, { x: w * 0.12, y: capH * 0.96 }, { x: w * 0.12, y: capH * 0.72 }),
          ...sampleCubic({ x: w * 0.12, y: capH * 0.72 }, { x: w * 0.12, y: capH * 0.5 }, { x: w * 0.9, y: capH * 0.46 }, { x: w * 0.9, y: capH * 0.24 }).slice(1),
          ...sampleCubic({ x: w * 0.9, y: capH * 0.24 }, { x: w * 0.9, y: 0 }, { x: w * 0.2, y: 0 }, { x: w * 0.08, y: capH * 0.16 }).slice(1),
        ],
        [{ x: mx, y: ascH }, { x: mx, y: descH * 0.4 }],
      ];
    case "%":
      return [
        [{ x: w * 0.1, y: 0 }, { x: w * 0.9, y: capH }],
        sampleArc(w * 0.22, capH * 0.78, w * 0.16, capH * 0.16, 0, Math.PI * 2, 14),
        sampleArc(w * 0.78, capH * 0.22, w * 0.16, capH * 0.16, 0, Math.PI * 2, 14),
      ];
    case "&":
      return [
        [
          { x: w, y: 0 },
          { x: w * 0.2, y: capH * 0.65 },
          ...sampleArc(w * 0.45, capH * 0.78, w * 0.25, capH * 0.2, Math.PI, -0.2, 12),
          { x: w * 0.12, y: capH * 0.28 },
          ...sampleArc(w * 0.45, capH * 0.24, w * 0.35, capH * 0.24, Math.PI, Math.PI * 2, 14),
          { x: w, y: capH * 0.38 },
        ],
      ];
    case "@":
      return [
        sampleArc(mx, my, mx * 0.5, my * 0.48, 0, Math.PI * 2, 18),
        sampleArc(mx, my, mx * 0.95, my * 0.95, 0, Math.PI * 1.75, 22),
      ];
    default:
      return [[{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: capH }, { x: 0, y: capH }, { x: 0, y: 0 }]];
  }
}

/**
 * Construct a procedural glyph from `FontStyleDNA` + `ConstructionRule` + `FontMetricsGlobal`.
 */
export function constructGlyph(
  targetUnicode: number,
  rule: ConstructionRule,
  sourceGlyphs: Map<number, GlyphRecord>,
  styleDNA: FontStyleDNA,
  metrics: FontMetricsGlobal,
  variantIndex: number = 0,
): GlyphRecord {
  const char = String.fromCodePoint(targetUnicode);
  const rand = seededRandom(targetUnicode * 31 + variantIndex * 997);

  const capH = metrics.capHeight > 0 ? metrics.capHeight : 700;
  const xH = metrics.xHeight > 0 ? metrics.xHeight : Math.round(capH * styleDNA.xHeightRatio);
  const ascH = metrics.ascender > 0 ? metrics.ascender : 800;
  const descH = metrics.descender < 0 ? metrics.descender : -200;

  let widthScale = 1.0;
  if ("Iil!.,:;'|".includes(char)) widthScale = 0.42;
  else if ("WMmw@#%&".includes(char)) widthScale = 1.15;
  else if (char >= "a" && char <= "z") widthScale = 0.78;
  else if ("-_+=()[]{}".includes(char)) widthScale = 0.62;

  const glyphWidth = Math.max(140, capH * styleDNA.avgWidthRatio * widthScale);
  const lsb = Math.round(Math.max(35, styleDNA.avgStrokeWidth * 0.85));
  const rsb = lsb;

  const yOffset = (rand() - 0.5) * 2 * styleDNA.baselineJitter;
  const slantRad = (styleDNA.slantAngleDeg * Math.PI) / 180;
  const shear = Math.tan(slantRad);

  const skeletonStrokes = buildSkeletonStrokes(
    char,
    glyphWidth,
    capH,
    xH,
    ascH,
    descH,
    styleDNA.cornerRoundness,
    variantIndex,
  );
  const capStyle: CapStyle = styleDNA.terminalStyle === "flat" ? "flat" : "round";

  const contours: VectorContour[] = [];

  for (let sIdx = 0; sIdx < skeletonStrokes.length; sIdx++) {
    const rawPts = resampleStroke(skeletonStrokes[sIdx], 36);
    if (rawPts.length < 2) continue;

    const wobbleAmp = styleDNA.strokeIrregularity * 16;
    const rawPoints: RawPoint[] = rawPts.map((pt, pIdx) => {
      const isEndpoint = pIdx === 0 || pIdx === rawPts.length - 1;
      const wx = isEndpoint ? 0 : (rand() - 0.5) * wobbleAmp;
      const wy = isEndpoint ? 0 : (rand() - 0.5) * wobbleAmp;

      const y = pt.y + yOffset + wy;
      const x = lsb + pt.x + y * shear + wx;

      let pressure = 0.5 + (rand() - 0.5) * styleDNA.strokeWidthVariance * 0.4;
      if (styleDNA.terminalStyle === "tapered" && isEndpoint) {
        pressure *= 0.65;
      }

      return {
        x,
        y,
        pressure: Math.max(0.25, Math.min(1.0, pressure)),
        timestamp: pIdx * 10,
      };
    });

    const smoothed =
      styleDNA.cornerRoundness > 0.25
        ? chaikinSmooth(rawPoints, styleDNA.cornerRoundness > 0.6 ? 2 : 1)
        : rawPoints;

    const baseWidth = styleDNA.avgStrokeWidth * 2;
    const minHalfWidth = Math.max(6, styleDNA.avgStrokeWidth * 0.2);
    const centerline = buildCenterline(smoothed, baseWidth).map((pt) => ({
      ...pt,
      halfWidth: Math.max(minHalfWidth, pt.halfWidth),
    }));
    const contour = expandCenterline(
      centerline,
      capStyle,
      `recon_${targetUnicode}_${variantIndex}_${sIdx}`,
    );

    if (contour.commands.length >= 3) {
      contours.push(contour);
    }
  }

  const availableCount = rule.requiredSources.filter((u) => sourceGlyphs.has(u)).length;
  let origin: GlyphOrigin = "reconstructed_extrapolated";
  let confidence = 0.45;

  if (availableCount > 0 && rule.priority === 1) {
    origin = "reconstructed_geometric";
    confidence = Math.min(0.92, 0.68 + availableCount * 0.08);
  } else if (availableCount > 0) {
    origin = "reconstructed_interpolated";
    confidence = Math.min(0.8, 0.55 + availableCount * 0.06);
  } else {
    origin = "reconstructed_extrapolated";
    confidence = 0.35;
  }

  confidence = Math.max(0.2, Math.round((confidence - variantIndex * 0.08) * 100) / 100);

  const glyph = createGlyphRecord(targetUnicode, origin);
  glyph.contours = contours;
  glyph.confidence = confidence;
  glyph.rulesApplied = [rule.ruleId, rule.description];
  glyph.metrics = {
    advanceWidth: Math.round(lsb + glyphWidth + rsb),
    leftSideBearing: lsb,
    rightSideBearing: rsb,
  };

  return glyph;
}


// ============================================================
// DualGlyph Constructor (ComponentBank + Parametric Fallback)
// ============================================================

const DEFAULT_FONT_METRICS: FontMetricsGlobal = {
  unitsPerEm: 1000,
  ascender: 800,
  capHeight: 700,
  xHeight: 500,
  baseline: 0,
  descender: -200,
};

function resolveVerticalSpan(
  zone: VerticalZone,
  styleDNA: StyleDNA,
  metrics: FontMetricsGlobal,
): { yMin: number; yMax: number } {
  const capH = metrics.capHeight > 0 ? metrics.capHeight : 700;
  const xH = capH * styleDNA.xHeightRatio;
  const ascH = metrics.ascender > capH ? metrics.ascender : capH * 1.12;
  const descH = metrics.descender < 0 ? metrics.descender : -capH * 0.28;

  switch (zone) {
    case "cap":
      return { yMin: 0, yMax: capH };
    case "xHeight":
      return { yMin: 0, yMax: xH };
    case "ascender":
      return { yMin: 0, yMax: ascH };
    case "descender":
      return { yMin: descH, yMax: xH };
    case "full":
      return { yMin: descH, yMax: ascH };
    case "punct_low":
      return { yMin: 0, yMax: capH * 0.14 };
    case "punct_mid":
      return { yMin: xH * 0.35, yMax: xH * 0.65 };
  }
}

function resolveAnchor(
  anchor: BlueprintAnchor,
  refWidth: number,
  yMin: number,
  yMax: number,
  barHeight: number,
): Pt {
  const ny = anchor.y === "barHeight" ? barHeight : anchor.y;
  return {
    x: anchor.x * refWidth,
    y: yMin + ny * (yMax - yMin),
  };
}

function isStraightishComponent(comp: ComponentPrimitive): boolean {
  const pts = comp.skeleton.points;
  if (pts.length < 2) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 180) return false;
  let maxDev = 0;
  for (const p of pts) {
    const d = Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / chord;
    if (d > maxDev) maxDev = d;
  }
  return maxDev / chord < 0.14;
}

function isClosedLoopComponent(comp: ComponentPrimitive): boolean {
  const pts = comp.skeleton.points;
  if (pts.length < 8) return false;
  if (comp.bbox.width < 120 || comp.bbox.height < 120) return false;
  let arcLen = 0;
  for (let i = 1; i < pts.length; i++) {
    arcLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const chord = Math.hypot(
    pts[pts.length - 1].x - pts[0].x,
    pts[pts.length - 1].y - pts[0].y,
  );
  return arcLen > 240 && chord < arcLen * 0.25;
}

/** Look up the best matching harvested primitive in `ComponentBank` for `role`. */
function findMatchingComponent(
  role: SkeletonPathRole,
  bank: ComponentBank,
  targetChar?: string,
): ComponentPrimitive | undefined {
  const isLower = targetChar ? targetChar >= "a" && targetChar <= "z" : false;
  switch (role) {
    case "stem":
    case "bar":
    case "diagonal": {
      const valid = bank.stems.filter(isStraightishComponent);
      if (valid.length === 0) return undefined;
      return (
        valid.find((p) => p.skeleton.role === role && (p.sourceChar >= "a") === isLower) ??
        valid.find((p) => p.skeleton.role === role) ??
        valid[0]
      );
    }
    case "bowl": {
      const valid = bank.bowls.filter(isClosedLoopComponent);
      if (valid.length === 0) return undefined;
      return (
        valid.find((p) => (p.sourceChar >= "a") === isLower) ??
        valid[0]
      );
    }
    // Directional open curves (arches like B/D/P/R/S/n/u, tails, dots) use
    // parametric blueprints warped by StyleDNA so bulge direction never flips.
    case "arch":
    case "tail":
    case "dot":
      return undefined;
  }
}

/**
 * Morph/scale a harvested `ComponentPrimitive`'s skeleton points to fit
 * between `dstStart` and `dstEnd` (or into `targetBox` for closed bowls).
 */
function morphComponentToTarget(
  comp: ComponentPrimitive,
  dstStart: Pt,
  dstEnd: Pt,
  targetBox?: { minX: number; minY: number; width: number; height: number },
): Pt[] {
  const srcPts = comp.skeleton.points;
  if (srcPts.length < 2) return [dstStart, dstEnd];

  if (targetBox && comp.bbox.width > 1 && comp.bbox.height > 1) {
    const sx = targetBox.width / comp.bbox.width;
    const sy = targetBox.height / comp.bbox.height;
    return srcPts.map((p) => ({
      x: targetBox.minX + (p.x - comp.bbox.minX) * sx,
      y: targetBox.minY + (p.y - comp.bbox.minY) * sy,
    }));
  }

  const s0 = srcPts[0];
  const s1 = srcPts[srcPts.length - 1];
  const sdx = s1.x - s0.x;
  const sdy = s1.y - s0.y;
  const sLen = Math.hypot(sdx, sdy);

  const ddx = dstEnd.x - dstStart.x;
  const ddy = dstEnd.y - dstStart.y;
  const dLen = Math.hypot(ddx, ddy);

  if (sLen < 4 || dLen < 4) {
    return [dstStart, dstEnd];
  }

  // Similarity transform: rotate + scale from (s0->s1) to (dstStart->dstEnd)
  const sAngle = Math.atan2(sdy, sdx);
  const dAngle = Math.atan2(ddy, ddx);
  const rot = dAngle - sAngle;
  const scale = dLen / sLen;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);

  return srcPts.map((p) => {
    const vx = (p.x - s0.x) * scale;
    const vy = (p.y - s0.y) * scale;
    return {
      x: dstStart.x + vx * cosR - vy * sinR,
      y: dstStart.y + vx * sinR + vy * cosR,
    };
  });
}

/** Parametric Bézier / arc / line fallback when `ComponentBank` lacks a primitive. */
function generateParametricPrimitive(
  prim: BlueprintPrimitive,
  refWidth: number,
  yMin: number,
  yMax: number,
  barHeight: number,
): Pt[] {
  const p0 = resolveAnchor(prim.start, refWidth, yMin, yMax, barHeight);
  const pEnd = resolveAnchor(prim.end, refWidth, yMin, yMax, barHeight);

  if (prim.role === "dot") {
    return [p0, { x: p0.x + 1, y: p0.y }];
  }

  if (prim.arc) {
    const { cx, cy, rx, ry, startRad, endRad } = prim.arc;
    const center = resolveAnchor({ x: cx, y: cy }, refWidth, yMin, yMax, barHeight);
    const radX = rx * refWidth;
    const radY = ry * (yMax - yMin);
    const steps = Math.abs(endRad - startRad) > Math.PI * 1.2 ? 24 : 20;
    return sampleArc(center.x, center.y, radX, radY, startRad, endRad, steps);
  }

  if (prim.segments && prim.segments.length > 0) {
    const out: Pt[] = [];
    let cur = p0;
    for (let i = 0; i < prim.segments.length; i++) {
      const seg = prim.segments[i];
      const c1 = resolveAnchor(seg.c1, refWidth, yMin, yMax, barHeight);
      const c2 = resolveAnchor(seg.c2, refWidth, yMin, yMax, barHeight);
      const end = resolveAnchor(seg.end, refWidth, yMin, yMax, barHeight);
      const pts = sampleCubic(cur, c1, c2, end, 10);
      out.push(...(i === 0 ? pts : pts.slice(1)));
      cur = end;
    }
    return out;
  }

  if (prim.controls && prim.controls.length >= 2) {
    const c1 = resolveAnchor(prim.controls[0], refWidth, yMin, yMax, barHeight);
    const c2 = resolveAnchor(prim.controls[1], refWidth, yMin, yMax, barHeight);
    return sampleCubic(p0, c1, c2, pEnd, 14);
  }

  if (prim.controls && prim.controls.length === 1) {
    const c = resolveAnchor(prim.controls[0], refWidth, yMin, yMax, barHeight);
    // Quadratic elevated to cubic
    const c1 = { x: p0.x + (2 / 3) * (c.x - p0.x), y: p0.y + (2 / 3) * (c.y - p0.y) };
    const c2 = { x: pEnd.x + (2 / 3) * (c.x - pEnd.x), y: pEnd.y + (2 / 3) * (c.y - pEnd.y) };
    return sampleCubic(p0, c1, c2, pEnd, 12);
  }

  return resampleStroke([p0, pEnd], 40);
}

/** Compute stroke half-width at `tangentAngle` from `StyleDNA`. */
export function computeWidthAtAngle(tangentAngle: number, styleDNA: StyleDNA): number {
  const stressRad = (styleDNA.stressAngle * Math.PI) / 180;
  // Angle difference from stress (thinnest) direction
  const diff = tangentAngle - stressRad;
  const sinSq = Math.sin(diff) * Math.sin(diff);
  const wVert = Math.max(4, styleDNA.baseWeight);
  const contrast = Math.max(0.25, Math.min(4.5, styleDNA.contrastRatio));
  const minHorizFloor = Math.max(6, wVert * 0.2);
  const wHoriz = Math.max(minHorizFloor, wVert / contrast);
  const fullW = wHoriz + (wVert - wHoriz) * sinSq;
  return Math.max(4, fullW * 0.5);
}

/** Snap nearly-coincident endpoints across skeleton paths so junctions stitch cleanly. */
function stitchSkeletonJunctions(paths: Pt[][], snapRadius: number = 14): void {
  for (let i = 0; i < paths.length; i++) {
    const a = paths[i];
    if (a.length < 2) continue;
    const aEnds = [0, a.length - 1];

    for (let j = i + 1; j < paths.length; j++) {
      const b = paths[j];
      if (b.length < 2) continue;
      const bEnds = [0, b.length - 1];

      for (const ai of aEnds) {
        for (const bi of bEnds) {
          const d = Math.hypot(a[ai].x - b[bi].x, a[ai].y - b[bi].y);
          if (d > 0.5 && d <= snapRadius) {
            const mx = (a[ai].x + b[bi].x) * 0.5;
            const my = (a[ai].y + b[bi].y) * 0.5;
            a[ai] = { x: mx, y: my };
            b[bi] = { x: mx, y: my };
          }
        }
      }
    }
  }
}

/** Expand a `SkeletonPath[]` into closed `Point[][]` contours and compute `BBox`. */
export function skeletonsToContoursAndBBox(
  skeletons: readonly SkeletonPath[],
): { contours: Point[][]; bbox: BBox } {
  const contours: Point[][] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const skel of skeletons) {
    const pts = skel.points;
    if (pts.length < 2) continue;

    let ring: Point[];
    if (skel.role === "dot") {
      const r = Math.max(8, pts[0].width);
      ring = sampleArc(pts[0].x, pts[0].y, r, r, 0, Math.PI * 2, 12);
    } else {
      const left: Point[] = [];
      const right: Point[] = [];
      for (const p of pts) {
        const nx = -Math.sin(p.tangentAngle);
        const ny = Math.cos(p.tangentAngle);
        left.push({ x: p.x + nx * p.width, y: p.y + ny * p.width });
        right.push({ x: p.x - nx * p.width, y: p.y - ny * p.width });
      }
      ring = [...left, ...right.reverse()];
    }

    contours.push(ring);
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  const bbox: BBox = Number.isFinite(minX)
    ? {
        minX,
        minY,
        maxX,
        maxY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

  return { contours, bbox };
}

/**
 * Construct a `DualGlyph` for `char` by assembling its normalized topological
 * blueprint from `ComponentBank` primitives where available and falling back
 * to parametric Bézier / arc curves.
 */
export function constructDualGlyph(
  char: string,
  styleDNA: StyleDNA,
  bank: ComponentBank,
  metrics: FontMetricsGlobal = DEFAULT_FONT_METRICS,
): DualGlyph {
  const blueprint = getGlyphBlueprint(char);
  const capH = metrics.capHeight > 0 ? metrics.capHeight : 700;

  if (!blueprint) {
    // Unknown character fallback: simple vertical stem
    const pts: SkeletonPoint[] = [
      { x: 0, y: 0, width: styleDNA.baseWeight * 0.5, tangentAngle: Math.PI / 2 },
      { x: 0, y: capH, width: styleDNA.baseWeight * 0.5, tangentAngle: Math.PI / 2 },
    ];
    const skeletons: SkeletonPath[] = [{ id: `${char}_0`, points: pts, role: "stem" }];
    const { contours, bbox } = skeletonsToContoursAndBBox(skeletons);
    return { char, source: "generated", skeletons, contours, bbox, approved: false };
  }

  const { yMin, yMax } = resolveVerticalSpan(blueprint.verticalZone, styleDNA, metrics);
  // Use capH for uppercase/tall zones, and proportional width for lowercase xHeight/descender zones
  const isLowerZone =
    blueprint.verticalZone === "xHeight" || blueprint.verticalZone === "descender";
  const refWidth = isLowerZone
    ? capH * Math.max(0.74, styleDNA.xHeightRatio * 1.08)
    : capH;

  const rawPaths: Pt[][] = [];
  const roles: SkeletonPathRole[] = [];
  const closedFlags: boolean[] = [];
  const relWidthArrays: Array<number[] | undefined> = [];

  for (const prim of blueprint.primitives) {
    const pStart = resolveAnchor(prim.start, refWidth, yMin, yMax, styleDNA.barHeight);
    const pEnd = resolveAnchor(prim.end, refWidth, yMin, yMax, styleDNA.barHeight);

    const isClosedArc =
      prim.arc !== undefined &&
      Math.abs(prim.arc.endRad - prim.arc.startRad) >= Math.PI * 1.85;
    const canTransplant =
      prim.role === "stem" ||
      prim.role === "bar" ||
      prim.role === "diagonal" ||
      (prim.role === "bowl" && isClosedArc);
    const harvested = canTransplant
      ? findMatchingComponent(prim.role, bank, char)
      : undefined;

    let pathPts: Pt[];
    let relWidths: number[] | undefined;

    if (harvested && harvested.skeleton.points.length >= 2) {
      // Preserve relative along-stroke width modulation only when not double-counting high-contrast angle modulation
      if (prim.role !== "bowl" || Math.abs(styleDNA.contrastRatio - 1) < 0.2) {
        const srcW = harvested.skeleton.points.map((p) => p.width).filter((w) => w > 0);
        const sortedW = [...srcW].sort((a, b) => a - b);
        const medW = sortedW.length > 0 ? sortedW[Math.floor(sortedW.length / 2)] : 0;
        if (medW > 1) {
          relWidths = harvested.skeleton.points.map((p) =>
            Math.max(0.55, Math.min(1.55, (p.width > 0 ? p.width : medW) / medW)),
          );
        }
      }

      if (prim.arc && isClosedArc) {
        const cx = prim.arc.cx * refWidth;
        const cy = yMin + prim.arc.cy * (yMax - yMin);
        const rx = prim.arc.rx * refWidth;
        const ry = prim.arc.ry * (yMax - yMin);
        pathPts = morphComponentToTarget(harvested, pStart, pEnd, {
          minX: cx - rx,
          minY: cy - ry,
          width: rx * 2,
          height: ry * 2,
        });
        // Guarantee strict closure on closed loops (O, Q, 0, o) even if the
        // hand-drawn seed loop had a small gap between start and end.
        if (pathPts.length >= 4) {
          const first = pathPts[0];
          const last = pathPts[pathPts.length - 1];
          const gap = Math.hypot(last.x - first.x, last.y - first.y);
          if (gap > 1) {
            const blendCount = Math.min(3, Math.floor(pathPts.length / 4));
            for (let k = 1; k <= blendCount; k++) {
              const idx = pathPts.length - 1 - (blendCount - k);
              const t = k / blendCount;
              pathPts[idx] = {
                x: pathPts[idx].x + (first.x - last.x) * t,
                y: pathPts[idx].y + (first.y - last.y) * t,
              };
            }
          }
          pathPts[pathPts.length - 1] = { x: first.x, y: first.y };
        }
      } else {
        pathPts = morphComponentToTarget(harvested, pStart, pEnd);
      }
    } else {
      pathPts = generateParametricPrimitive(
        prim,
        refWidth,
        yMin,
        yMax,
        styleDNA.barHeight,
      );
    }

    rawPaths.push(pathPts);
    roles.push(prim.role);
    closedFlags.push(isClosedArc);
    relWidthArrays.push(relWidths);
  }

  stitchSkeletonJunctions(rawPaths, 14);

  const skeletons: SkeletonPath[] = rawPaths.map((pts, idx) => {
    const isClosed = closedFlags[idx];
    const relW = relWidthArrays[idx];
    const n = pts.length;
    const skelPts: SkeletonPoint[] = pts.map((p, i) => {
      const lo = isClosed ? (i - 1 + n) % n : Math.max(0, i - 1);
      const hi = isClosed ? (i + 1) % n : Math.min(n - 1, i + 1);
      const tangentAngle = Math.atan2(pts[hi].y - pts[lo].y, pts[hi].x - pts[lo].x);
      const scaleW = relW && relW[i] !== undefined ? relW[i] : 1.0;
      return {
        x: p.x,
        y: p.y,
        width: Math.max(2, computeWidthAtAngle(tangentAngle, styleDNA) * scaleW),
        tangentAngle,
      };
    });
    return {
      id: `${char}_${idx}_${roles[idx]}`,
      points: skelPts,
      role: roles[idx],
      ...(isClosed ? { closed: true } : {}),
    };
  });

  const { contours, bbox } = skeletonsToContoursAndBBox(skeletons);

  return {
    char,
    source: "generated",
    skeletons,
    contours,
    bbox,
    approved: false,
  };
}
