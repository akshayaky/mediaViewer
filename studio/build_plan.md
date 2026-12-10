# Procedural Font Studio — Build & Architecture Plan

This document serves as the master implementation plan for **Procedural Font Studio**, a standalone, local-first, non-AI procedural font creation application designed for future integration into a React + TypeScript + Vite + Tauri 2 media library.

---

## 1. Phased Build Strategy

The 6 roadmap phases and the initial technical validation gate are grouped into **4 incremental build stages**:

| Stage | Scope | Key Deliverables |
|---|---|---|
| **Stage 0** | **Architecture + Validation Prototype** | Module boundaries, data contracts, risk register, and a working A–Z prototype (draw 8–10 glyphs → reconstruct remaining → export TTF → live preview). |
| **Stage 1** | **Phases 1 & 2 (Editor + Core Font Engine)** | Full drawing/vector editor, undo/redo, `.pfs.json` save/load, glyph grid, typography metrics/kerning, TTF/OTF/WOFF2 export. |
| **Stage 2** | **Phases 3 & 4 (Reconstruction Studio + Image/Logo Import)** | Multi-candidate selection, confidence scoring, OpenCV.js segmentation, manual boundary correction, logo extraction. |
| **Stage 3** | **Phases 5 & 6 (Advanced Typography + Media Viewer)** | Glyph variants, OpenType alternates/ligatures, PyInstaller/Nuitka sidecar bundling, Tauri 2 media library integration & DB schema. |

---

## 2. Module Boundaries

The reconstruction engine is kept pure TypeScript (zero DOM/React dependencies) and the font compiler is isolated in Python so both can run headless or inside Tauri 2.

```text
procedural-font-studio/
├── packages/
│   ├── core-engine/          # Pure TS: Style DNA analyzer, stroke decomposer, geometric rules, interpolator
│   ├── vector-utils/         # Pure TS: Stroke smoothing, Douglas-Peucker, Catmull-Rom -> Cubic Bézier, normalization
│   └── font-compiler/        # Python 3 + FontTools: JSON -> UFO -> TTF/OTF/WOFF2 + validation
├── apps/
│   └── desktop/              # React + TypeScript + Vite + Tauri 2 UI (Canvas editor, Grid, Preview)
└── shared/
    └── schema/               # Versioned JSON schemas & TypeScript contracts
```

---

## 3. Core Data Structures (TypeScript)

Original strokes are stored separately from processed vector outlines so global style changes never destroy user input.

```typescript
export type GlyphOrigin =
  | "user_drawn"
  | "user_imported"
  | "reconstructed_geometric"
  | "reconstructed_interpolated"
  | "reconstructed_extrapolated"
  | "user_corrected";

export interface RawPoint {
  x: number;
  y: number;
  pressure: number; // 0.0 - 1.0 (defaults to 0.5 for mouse)
  timestamp: number;
}

export interface RawStroke {
  id: string;
  points: RawPoint[];
  baseWidth: number;
}

export interface BezierCommand {
  type: "M" | "L" | "C" | "Q" | "Z";
  values: number[]; // Normalized to font units (e.g., 1000 UPM)
}

export interface VectorContour {
  id: string;
  closed: boolean;
  commands: BezierCommand[];
}

export interface GlyphRecord {
  unicode: number;            // e.g., 65 for 'A'
  char: string;               // e.g., "A"
  origin: GlyphOrigin;
  locked: boolean;            // Prevents global regeneration from overwriting
  confidence: number;         // 0.0 - 1.0 (1.0 for user_drawn / user_corrected)
  rulesApplied: string[];     // e.g., ["F_from_E_drop_bottom_bar"]
  rawStrokes: RawStroke[];    // Original input preserved
  contours: VectorContour[];  // Editable vector outlines in font units
  metrics: {
    advanceWidth: number;
    leftSideBearing: number;
    rightSideBearing: number;
  };
}

export interface FontStyleDNA {
  avgStrokeWidth: number;
  strokeWidthVariance: number;
  slantAngleDeg: number;      // Italic/oblique lean
  xHeightRatio: number;       // Relative to capHeight
  avgWidthRatio: number;      // Width / capHeight
  cornerRoundness: number;    // 0.0 (sharp) - 1.0 (rounded)
  baselineJitter: number;     // Natural handwriting vertical drift
  strokeIrregularity: number; // Controlled organic wobble
  terminalStyle: "flat" | "round" | "tapered";
}
```

---

## 4. Project File Format (`.pfs.json`)

Local-first, human-readable, and versioned for safe migrations and backups:

```json
{
  "schemaVersion": "1.0.0",
  "projectId": "uuid-v4",
  "metadata": {
    "familyName": "MyHandwriting",
    "styleName": "Regular",
    "version": "0.1",
    "designer": "",
    "copyright": ""
  },
  "metrics": {
    "unitsPerEm": 1000,
    "ascender": 800,
    "capHeight": 700,
    "xHeight": 500,
    "baseline": 0,
    "descender": -200
  },
  "styleDNA": {},
  "glyphs": {
    "65": {}
  },
  "kerningPairs": {
    "A,V": -40
  },
  "exportHistory": []
}
```

---

## 5. Frontend ↔ Font Engine Interface

To keep the Python `fontTools` engine decoupled from Tauri 2 (and runnable standalone during Stage 0), communication uses a strict **JSON-in / JSON-out CLI contract** (`python -m font_compiler build --stdin` or Tauri `Command::new_sidecar`).

* **Request (Frontend → Python):** Sends the `.pfs.json` payload plus an `exportConfig` (`formats: ["ttf", "otf", "woff2"]`, `outputDir`).
* **Response (Python → Frontend):**
  ```json
  {
    "status": "ok",
    "outputs": { "ttf": "/path/to/MyHandwriting.ttf" },
    "validation": {
      "valid": true,
      "glyphCount": 26,
      "warnings": []
    }
  }
  ```
* **Live Preview:** The frontend loads the generated `.ttf` bytes directly via the browser `FontFace` API (`new FontFace(name, arrayBuffer)`) so the preview renders the actual compiled font rather than an SVG approximation.

---

## 6. Technical Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Open strokes vs. closed outlines** | Drawing produces centerlines; TTF/OTF requires closed, non-self-intersecting contours with consistent winding order. | Expand centerlines into closed outlines using variable-width stroke expansion + boolean union (Paper.js / clipper) before exporting to Python. |
| **Over-geometric reconstruction** | Reconstructed letters look robotic next to organic hand-drawn letters. | Apply `baselineJitter`, `slantAngleDeg`, and subtle `strokeIrregularity` from `FontStyleDNA` to all procedurally constructed strokes. |
| **Sparse seed sets** | If a user only draws straight letters (`E, H, I, L, T`), curved letters (`O, C, S`) lack curve data. | Fall back to parameterized geometric arcs scaled by `avgWidthRatio` and `cornerRoundness`, and flag them with lower `confidence` for manual review. |
| **Python packaging in Tauri 2** | End users shouldn't need to install Python manually. | Develop against a standard local Python venv in Stages 0–2; bundle as a PyInstaller/Nuitka sidecar binary in Stage 3. |

---

## 7. Detailed Stage Checklists

### Stage 0: Validation Prototype (Current Gate)
- [ ] **0A:** Define architecture, schemas, and contracts *(Complete)*.
- [ ] **0B:** Build minimal drawing canvas for 8–10 uppercase seed characters.
- [ ] **0C:** Implement `vector-utils` (stroke smoothing, centerline-to-outline expansion, UPM normalization).
- [ ] **0D:** Implement `core-engine` v0 (Style DNA extraction, stroke decomposition, A–Z geometric construction rules, candidate generation).
- [ ] **0E:** Implement `font-compiler` v0 (Python `fontTools` `.ttf` builder + validator).
- [ ] **0F:** Test with 3 distinct handwriting styles (geometric, natural connected, irregular expressive) and verify live preview + TTF validity.

### Stage 1: Core Editor & Font Engine (Phases 1 & 2)
- [ ] Project dashboard (create, open, recent, metadata).
- [ ] Full glyph editor (direct Bézier control point editing, zoom/pan, guides, undo/redo).
- [ ] Glyph grid with status badges (drawn, generated, locked, needs review).
- [ ] Typography metrics panel (ascender, descender, side bearings, pairwise kerning).
- [ ] Multi-format export (TTF, OTF, WOFF, WOFF2, SVG) + `.pfs.json` autosave/backup.

### Stage 2: Reconstruction Studio & Image/Logo Import (Phases 3 & 4)
- [ ] Full uppercase, lowercase, numeral, and punctuation rule sets.
- [ ] Side-by-side multi-candidate viewer with rule explanations and confidence scores.
- [ ] Global Style DNA sliders with non-destructive regeneration (respecting locked glyphs).
- [ ] OpenCV.js image import pipeline (crop, threshold, background removal, connected-component segmentation).
- [ ] Manual segmentation boundary editor and logo extraction workflow.

### Stage 3: Advanced Typography & Media Viewer Integration (Phases 5 & 6)
- [ ] Multiple glyph variants per character and controlled organic variation.
- [ ] OpenType feature generation (stylistic alternates, contextual alternates, ligatures).
- [ ] Bundle Python `font-compiler` as a standalone Tauri 2 sidecar binary.
- [ ] Media library integration package (SQLite schema, font assignment, logo-vs-font rendering toggle).