import React, { useRef, useEffect, useCallback, useState } from "react";
import type { RawPoint, RawStroke, GlyphRecord, VectorContour, DualGlyph } from "@pfs/schema";
import { createGlyphRecord } from "@pfs/schema";
import {
  processStrokesToContours,
  processStrokesToDualGlyph,
  fontYToCanvasY,
} from "@pfs/vector-utils";
import { useProjectStore } from "../stores/projectStore";
import { v4 as uuidv4 } from "uuid";

const CANVAS_SIZE = 600;

type EditorMode = "draw" | "erase" | "vector";

interface ControlNode {
  contourIdx: number;
  cmdIdx: number;
  valIdx: number; // x index in cmd.values (y is valIdx + 1)
  isHandle: boolean;
  fontX: number;
  fontY: number;
}

const GUIDE_COLORS: Record<string, string> = {
  ascender: "rgba(255,100,100,0.3)",
  capHeight: "rgba(100,200,255,0.4)",
  xHeight: "rgba(100,255,100,0.4)",
  baseline: "rgba(255,255,255,0.5)",
  descender: "rgba(255,100,100,0.3)",
};

export const DrawingCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<EditorMode>("draw");
  const [brushWidth, setBrushWidth] = useState(24);
  const [variableBrush, setVariableBrush] = useState(true);
  const [strokes, setStrokes] = useState<RawStroke[]>([]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedNode, setSelectedNode] = useState<{
    contourIdx: number;
    cmdIdx: number;
    valIdx: number;
  } | null>(null);

  const currentStrokeRef = useRef<RawPoint[]>([]);
  const isDrawingRef = useRef(false);
  const isPanningRef = useRef(false);
  const panStartRef = useRef({ x: 0, y: 0 });
  const draggingNodeRef = useRef<ControlNode | null>(null);
  const draftContoursRef = useRef<VectorContour[] | null>(null);

  const selectedGlyph = useProjectStore((s) => s.selectedGlyph);
  const project = useProjectStore((s) => s.project);
  const setGlyph = useProjectStore((s) => s.setGlyph);
  const updateGlyphContours = useProjectStore((s) => s.updateGlyphContours);
  const toggleLockGlyph = useProjectStore((s) => s.toggleLockGlyph);
  const regenerateSingleGlyph = useProjectStore((s) => s.regenerateSingleGlyph);
  const resetGlyph = useProjectStore((s) => s.resetGlyph);
  const approveDualGlyph = useProjectStore((s) => s.approveDualGlyph);
  const dualGlyphs = useProjectStore((s) => s.dualGlyphs);
  const setIsDrawing = useProjectStore((s) => s.setIsDrawing);

  const currentRecord =
    selectedGlyph !== null ? project.glyphs[selectedGlyph.toString()] : undefined;

  // Load existing strokes when glyph selection changes
  useEffect(() => {
    setSelectedNode(null);
    draftContoursRef.current = null;
    if (selectedGlyph !== null) {
      const existing = project.glyphs[selectedGlyph.toString()];
      if (existing && existing.rawStrokes.length > 0) {
        setStrokes(existing.rawStrokes);
      } else {
        setStrokes([]);
      }
      if (existing && existing.rawStrokes.length === 0 && existing.contours.length > 0) {
        setMode("vector");
      }
    }
  }, [selectedGlyph]); // eslint-disable-line react-hooks/exhaustive-deps

  const getCenterOffsetX = useCallback(() => {
    const { ascender, descender } = project.metrics;
    const fontHeight = Math.max(1, ascender - descender);
    const scale = CANVAS_SIZE / fontHeight;
    const advW = currentRecord?.metrics.advanceWidth ?? 550;
    return (CANVAS_SIZE - advW * scale) * 0.5;
  }, [project.metrics, currentRecord?.metrics.advanceWidth]);

  const fontToCanvas = useCallback(
    (fx: number, fy: number) => {
      const { ascender, descender } = project.metrics;
      const fontHeight = Math.max(1, ascender - descender);
      const scale = CANVAS_SIZE / fontHeight;
      return {
        x: getCenterOffsetX() + fx * scale,
        y: (ascender - fy) * scale,
      };
    },
    [project.metrics, getCenterOffsetX],
  );

  const canvasToFont = useCallback(
    (cx: number, cy: number) => {
      const { ascender, descender } = project.metrics;
      const fontHeight = Math.max(1, ascender - descender);
      const scale = CANVAS_SIZE / fontHeight;
      return {
        x: (cx - getCenterOffsetX()) / scale,
        y: ascender - cy / scale,
      };
    },
    [project.metrics, getCenterOffsetX],
  );

  const extractNodes = useCallback((contours: readonly VectorContour[]): ControlNode[] => {
    const nodes: ControlNode[] = [];
    contours.forEach((contour, contourIdx) => {
      contour.commands.forEach((cmd, cmdIdx) => {
        if (cmd.type === "M" || cmd.type === "L") {
          if (cmd.values.length >= 2) {
            nodes.push({
              contourIdx,
              cmdIdx,
              valIdx: 0,
              isHandle: false,
              fontX: cmd.values[0],
              fontY: cmd.values[1],
            });
          }
        } else if (cmd.type === "Q" && cmd.values.length >= 4) {
          nodes.push({
            contourIdx,
            cmdIdx,
            valIdx: 0,
            isHandle: true,
            fontX: cmd.values[0],
            fontY: cmd.values[1],
          });
          nodes.push({
            contourIdx,
            cmdIdx,
            valIdx: 2,
            isHandle: false,
            fontX: cmd.values[2],
            fontY: cmd.values[3],
          });
        } else if (cmd.type === "C" && cmd.values.length >= 6) {
          nodes.push({
            contourIdx,
            cmdIdx,
            valIdx: 0,
            isHandle: true,
            fontX: cmd.values[0],
            fontY: cmd.values[1],
          });
          nodes.push({
            contourIdx,
            cmdIdx,
            valIdx: 2,
            isHandle: true,
            fontX: cmd.values[2],
            fontY: cmd.values[3],
          });
          nodes.push({
            contourIdx,
            cmdIdx,
            valIdx: 4,
            isHandle: false,
            fontX: cmd.values[4],
            fontY: cmd.values[5],
          });
        }
      });
    });
    return nodes;
  }, []);

  // Redraw canvas
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#1a1a1a";
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);

    // Subtle pixel grid
    ctx.strokeStyle = "rgba(255,255,255,0.03)";
    ctx.lineWidth = 1 / zoom;
    for (let g = 0; g <= CANVAS_SIZE; g += 50) {
      ctx.beginPath();
      ctx.moveTo(g, 0);
      ctx.lineTo(g, CANVAS_SIZE);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, g);
      ctx.lineTo(CANVAS_SIZE, g);
      ctx.stroke();
    }

    // Horizontal metric guides
    const { ascender, capHeight, xHeight, baseline, descender } = project.metrics;
    const guides = {
      ascender: fontYToCanvasY(ascender, CANVAS_SIZE, ascender, descender),
      capHeight: fontYToCanvasY(capHeight, CANVAS_SIZE, ascender, descender),
      xHeight: fontYToCanvasY(xHeight, CANVAS_SIZE, ascender, descender),
      baseline: fontYToCanvasY(baseline, CANVAS_SIZE, ascender, descender),
      descender: fontYToCanvasY(descender, CANVAS_SIZE, ascender, descender),
    };
    for (const [name, y] of Object.entries(guides)) {
      ctx.strokeStyle = GUIDE_COLORS[name] ?? "rgba(255,255,255,0.2)";
      ctx.lineWidth = 1 / zoom;
      ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(CANVAS_SIZE, y);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.font = `${10 / zoom}px monospace`;
      ctx.fillStyle = GUIDE_COLORS[name] ?? "rgba(255,255,255,0.3)";
      ctx.fillText(name, 4 / zoom, y - 3 / zoom);
    }

    // Vertical advanceWidth & LSB guides if glyph exists
    if (currentRecord) {
      const lsbX = fontToCanvas(currentRecord.metrics.leftSideBearing, 0).x;
      const advX = fontToCanvas(currentRecord.metrics.advanceWidth, 0).x;
      ctx.strokeStyle = "rgba(255, 193, 7, 0.25)";
      ctx.lineWidth = 1 / zoom;
      ctx.setLineDash([4 / zoom, 4 / zoom]);
      for (const vx of [lsbX, advX]) {
        ctx.beginPath();
        ctx.moveTo(vx, 0);
        ctx.lineTo(vx, CANVAS_SIZE);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // Character watermark
    if (selectedGlyph !== null) {
      ctx.font = "300px system-ui, sans-serif";
      ctx.fillStyle = "rgba(255,255,255,0.035)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String.fromCodePoint(selectedGlyph), CANVAS_SIZE / 2, CANVAS_SIZE / 2);
      ctx.textAlign = "start";
      ctx.textBaseline = "alphabetic";
    }

    // Active contours (either draft during vector drag or stored contours)
    const activeContours = draftContoursRef.current ?? currentRecord?.contours ?? [];

    if ((mode === "vector" || strokes.length === 0) && activeContours.length > 0) {
      ctx.save();
      ctx.fillStyle =
        mode === "vector" ? "rgba(76, 175, 80, 0.22)" : "rgba(33, 150, 243, 0.3)";
      ctx.strokeStyle = mode === "vector" ? "#81c784" : "#64b5f6";
      ctx.lineWidth = 1.5 / zoom;

      ctx.beginPath();
      for (const contour of activeContours) {
        for (const cmd of contour.commands) {
          if (cmd.type === "M" && cmd.values.length >= 2) {
            const p = fontToCanvas(cmd.values[0], cmd.values[1]);
            ctx.moveTo(p.x, p.y);
          } else if (cmd.type === "L" && cmd.values.length >= 2) {
            const p = fontToCanvas(cmd.values[0], cmd.values[1]);
            ctx.lineTo(p.x, p.y);
          } else if (cmd.type === "C" && cmd.values.length >= 6) {
            const p1 = fontToCanvas(cmd.values[0], cmd.values[1]);
            const p2 = fontToCanvas(cmd.values[2], cmd.values[3]);
            const p3 = fontToCanvas(cmd.values[4], cmd.values[5]);
            ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
          } else if (cmd.type === "Q" && cmd.values.length >= 4) {
            const p1 = fontToCanvas(cmd.values[0], cmd.values[1]);
            const p2 = fontToCanvas(cmd.values[2], cmd.values[3]);
            ctx.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y);
          } else if (cmd.type === "Z") {
            ctx.closePath();
          }
        }
      }
      ctx.fill("nonzero");
      ctx.stroke();
      ctx.restore();

      // Render editable Bézier control points in Vector Edit mode
      if (mode === "vector") {
        const nodes = extractNodes(activeContours);
        for (const node of nodes) {
          const p = fontToCanvas(node.fontX, node.fontY);
          const isSel =
            selectedNode &&
            selectedNode.contourIdx === node.contourIdx &&
            selectedNode.cmdIdx === node.cmdIdx &&
            selectedNode.valIdx === node.valIdx;

          ctx.beginPath();
          const r = (node.isHandle ? 3.5 : 4.5) / zoom;
          if (node.isHandle) {
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fillStyle = isSel ? "#ffeb3b" : "#ff9800";
          } else {
            ctx.rect(p.x - r, p.y - r, r * 2, r * 2);
            ctx.fillStyle = isSel ? "#ffeb3b" : "#fff";
          }
          ctx.fill();
          ctx.strokeStyle = "#111";
          ctx.lineWidth = 1 / zoom;
          ctx.stroke();
        }
      }
    }

    // Draw raw strokes in Draw/Erase mode
    if (mode !== "vector") {
      for (const stroke of strokes) {
        drawStroke(ctx, stroke.points, stroke.baseWidth);
      }
      if (currentStrokeRef.current.length > 1) {
        drawStroke(ctx, currentStrokeRef.current, brushWidth);
      }
    }

    ctx.restore();
  }, [
    strokes,
    selectedGlyph,
    currentRecord,
    project.metrics,
    mode,
    zoom,
    pan,
    brushWidth,
    selectedNode,
    fontToCanvas,
    extractNodes,
  ]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  function drawStroke(ctx: CanvasRenderingContext2D, points: RawPoint[], baseWidth: number) {
    if (points.length < 2) return;
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const pressure = (prev.pressure + curr.pressure) / 2;
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(curr.x, curr.y);
      ctx.strokeStyle = "#e0e0e0";
      ctx.lineWidth = baseWidth * pressure;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    }
  }

  // Convert pointer event into logical canvas coordinates (accounting for zoom & pan)
  const getLogicalPoint = (e: React.PointerEvent<HTMLCanvasElement>): RawPoint => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const rawX = ((e.clientX - rect.left) * CANVAS_SIZE) / rect.width;
    const rawY = ((e.clientY - rect.top) * CANVAS_SIZE) / rect.height;
    return {
      x: (rawX - pan.x) / zoom,
      y: (rawY - pan.y) / zoom,
      pressure: e.pressure > 0 ? e.pressure : 0.5,
      timestamp: Date.now(),
    };
  };

  const eraseNear = (pt: RawPoint) => {
    const threshold = 18 / zoom;
    setStrokes((prev) =>
      prev.filter(
        (s) =>
          !s.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < threshold + s.baseWidth * 0.4),
      ),
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Middle mouse or Alt+click pans
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      isPanningRef.current = true;
      panStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      return;
    }

    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getLogicalPoint(e);

    if (mode === "vector") {
      const contours = currentRecord?.contours ?? [];
      const nodes = extractNodes(contours);
      const hitRadius = 10 / zoom;
      const hit = nodes.find((n) => {
        const cp = fontToCanvas(n.fontX, n.fontY);
        return Math.hypot(cp.x - pt.x, cp.y - pt.y) <= hitRadius;
      });
      if (hit) {
        draggingNodeRef.current = hit;
        draftContoursRef.current = JSON.parse(JSON.stringify(contours)) as VectorContour[];
        setSelectedNode({
          contourIdx: hit.contourIdx,
          cmdIdx: hit.cmdIdx,
          valIdx: hit.valIdx,
        });
      } else {
        setSelectedNode(null);
      }
      return;
    }

    if (mode === "erase") {
      isDrawingRef.current = true;
      eraseNear(pt);
      return;
    }

    isDrawingRef.current = true;
    setIsDrawing(true);
    currentStrokeRef.current = [pt];
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isPanningRef.current) {
      setPan({ x: e.clientX - panStartRef.current.x, y: e.clientY - panStartRef.current.y });
      return;
    }

    const pt = getLogicalPoint(e);

    if (mode === "vector" && draggingNodeRef.current && draftContoursRef.current) {
      const { contourIdx, cmdIdx, valIdx } = draggingNodeRef.current;
      const fp = canvasToFont(pt.x, pt.y);
      const cmd = draftContoursRef.current[contourIdx]?.commands[cmdIdx];
      if (cmd) {
        cmd.values[valIdx] = Math.round(fp.x);
        cmd.values[valIdx + 1] = Math.round(fp.y);
        redraw();
      }
      return;
    }

    if (!isDrawingRef.current) return;

    if (mode === "erase") {
      eraseNear(pt);
      return;
    }

    const ptsArr = currentStrokeRef.current;
    if (variableBrush && e.pointerType !== "pen" && ptsArr.length > 0) {
      const prev = ptsArr[ptsArr.length - 1];
      const dt = Math.max(1, pt.timestamp - prev.timestamp);
      const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
      const speed = dist / dt; // px / ms
      // Slower -> thicker (up to 0.92), faster -> thinner (down to 0.24)
      const targetP = Math.max(0.24, Math.min(0.92, 0.78 - speed * 0.32));
      pt.pressure = prev.pressure * 0.65 + targetP * 0.35;
    }
    ptsArr.push(pt);
    redraw();
  };

  const handlePointerUp = (_e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isPanningRef.current) {
      isPanningRef.current = false;
      return;
    }

    if (mode === "vector" && draggingNodeRef.current && draftContoursRef.current) {
      const committed = draftContoursRef.current;
      draggingNodeRef.current = null;
      draftContoursRef.current = null;
      if (selectedGlyph !== null) {
        updateGlyphContours(selectedGlyph, committed);
      }
      return;
    }

    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    setIsDrawing(false);

    if (mode === "draw" && currentStrokeRef.current.length > 1) {
      const newStroke: RawStroke = {
        id: uuidv4(),
        points: [...currentStrokeRef.current],
        baseWidth: brushWidth,
      };
      setStrokes((prev) => [...prev, newStroke]);
    }
    currentStrokeRef.current = [];
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.4, Math.min(4.0, Number((z * factor).toFixed(2)))));
  };

  const handleDeleteSelectedNode = () => {
    if (!selectedNode || !currentRecord || selectedGlyph === null) return;
    const next = JSON.parse(JSON.stringify(currentRecord.contours)) as VectorContour[];
    const contour = next[selectedNode.contourIdx];
    if (!contour || contour.commands.length <= 4) return;
    contour.commands.splice(selectedNode.cmdIdx, 1);
    setSelectedNode(null);
    updateGlyphContours(selectedGlyph, next);
  };

  const handleClear = () => {
    setStrokes([]);
    if (selectedGlyph !== null) {
      resetGlyph(selectedGlyph);
    }
  };

  const handleSaveGlyph = () => {
    if (selectedGlyph === null || strokes.length === 0) return;

    const contours = processStrokesToContours(
      strokes,
      CANVAS_SIZE,
      CANVAS_SIZE,
      project.metrics.unitsPerEm,
      project.metrics.ascender,
      project.metrics.descender,
    );

    let minX = Infinity;
    let maxX = -Infinity;
    for (const c of contours) {
      for (const cmd of c.commands) {
        for (let i = 0; i + 1 < cmd.values.length; i += 2) {
          if (cmd.values[i] < minX) minX = cmd.values[i];
          if (cmd.values[i] > maxX) maxX = cmd.values[i];
        }
      }
    }

    const lsb = 50;
    const rsb = 50;
    const glyphWidth = Number.isFinite(minX) && Number.isFinite(maxX) ? Math.max(10, maxX - minX) : 400;
    const dxFont = Number.isFinite(minX) ? lsb - minX : 0;
    const advanceWidth = Math.max(200, Math.round(glyphWidth + lsb + rsb));

    // Normalize contours horizontally so minX === lsb regardless of where
    // on the canvas the user sketched the letter.
    const normalizedContours: VectorContour[] =
      Math.abs(dxFont) > 0.5
        ? contours.map((c) => ({
            ...c,
            commands: c.commands.map((cmd) => ({
              ...cmd,
              values: cmd.values.map((v, idx) =>
                idx % 2 === 0 ? Math.round(v + dxFont) : v,
              ),
            })),
          }))
        : contours;

    // Shift rawStrokes in canvas space so they stay visually aligned with the
    // centered normalized contours when switching between Draw and Vector modes.
    const fontHeight = Math.max(1, project.metrics.ascender - project.metrics.descender);
    const scale = CANVAS_SIZE / fontHeight;
    const newCenterOffsetX = (CANVAS_SIZE - advanceWidth * scale) * 0.5;
    const dxCanvas = newCenterOffsetX + dxFont * scale;
    const centeredStrokes: RawStroke[] = strokes.map((s) => ({
      ...s,
      points: s.points.map((p) => ({ ...p, x: p.x + dxCanvas })),
    }));
    setStrokes(centeredStrokes);

    const glyph: GlyphRecord = {
      ...createGlyphRecord(selectedGlyph, "user_drawn"),
      rawStrokes: centeredStrokes,
      contours: normalizedContours,
      confidence: 1.0,
      metrics: {
        advanceWidth,
        leftSideBearing: lsb,
        rightSideBearing: rsb,
      },
    };

    setGlyph(selectedGlyph, glyph);
  };

  const handleApproveGlyph = () => {
    if (selectedGlyph === null) return;
    const ch = String.fromCodePoint(selectedGlyph);

    if (strokes.length > 0) {
      const dual = processStrokesToDualGlyph(
        strokes,
        CANVAS_SIZE,
        CANVAS_SIZE,
        project.metrics.ascender,
        project.metrics.descender,
        { brushSize: brushWidth, char: ch },
      );
      approveDualGlyph(ch, { ...dual, approved: true });
      return;
    }

    const existingDual = dualGlyphs[ch];
    if (existingDual) {
      approveDualGlyph(ch, { ...existingDual, approved: true });
      return;
    }

    if (currentRecord && currentRecord.contours.length > 0) {
      const pointRings = currentRecord.contours.map((c) => {
        const pts: Array<{ x: number; y: number }> = [];
        for (const cmd of c.commands) {
          if (cmd.values.length >= 2) {
            pts.push({
              x: cmd.values[cmd.values.length - 2],
              y: cmd.values[cmd.values.length - 1],
            });
          }
        }
        return pts;
      }).filter((r) => r.length >= 3);

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const ring of pointRings) {
        for (const p of ring) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
      const dual: DualGlyph = {
        char: ch,
        source: "mouse",
        skeletons: [],
        contours: pointRings,
        bbox: Number.isFinite(minX)
          ? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
          : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
        approved: true,
      };
      approveDualGlyph(ch, dual);
    }
  };

  const selectedChar = selectedGlyph !== null ? String.fromCodePoint(selectedGlyph) : "—";

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.label}>
          Editing: <strong>{selectedChar}</strong>
          {selectedGlyph !== null && (
            <span style={styles.unicode}>
              {" "}U+{selectedGlyph.toString(16).toUpperCase().padStart(4, "0")}
            </span>
          )}
        </span>

        {/* Mode switcher */}
        <div style={styles.modeGroup}>
          <button
            onClick={() => setMode("draw")}
            style={{ ...styles.modeBtn, ...(mode === "draw" ? styles.modeActive : {}) }}
          >
            ✏ Draw
          </button>
          <button
            onClick={() => setMode("erase")}
            style={{ ...styles.modeBtn, ...(mode === "erase" ? styles.modeActive : {}) }}
          >
            🩹 Erase
          </button>
          <button
            onClick={() => setMode("vector")}
            style={{ ...styles.modeBtn, ...(mode === "vector" ? styles.modeActive : {}) }}
          >
            ⬡ Vectors
          </button>
        </div>

        {/* Zoom controls */}
        <div style={styles.zoomGroup}>
          <button onClick={() => setZoom((z) => Math.max(0.4, z - 0.2))} style={styles.smallBtn}>−</button>
          <span style={styles.zoomLabel}>{Math.round(zoom * 100)}%</span>
          <button onClick={() => setZoom((z) => Math.min(4, z + 0.2))} style={styles.smallBtn}>+</button>
          <button
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            style={styles.smallBtn}
            title="Reset zoom & pan (Alt+Drag to pan)"
          >
            ⟲
          </button>
        </div>
      </div>

      {/* Sub-bar for brush or vector actions */}
      <div style={styles.subBar}>
        {mode !== "vector" ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <label style={styles.brushLabel}>
              Brush: {brushWidth}px
              <input
                type="range"
                min={8}
                max={48}
                value={brushWidth}
                onChange={(e) => setBrushWidth(Number(e.target.value))}
                style={{ marginLeft: 8 }}
              />
            </label>
            <label style={{ ...styles.brushLabel, gap: 4, cursor: "pointer" }} title="Modulate stroke width by drawing speed or pen pressure">
              <input
                type="checkbox"
                checked={variableBrush}
                onChange={(e) => setVariableBrush(e.target.checked)}
              />
              Variable Thickness
            </label>
          </div>
        ) : (
          <div style={styles.vectorActions}>
            <span style={{ fontSize: 11, color: "#888" }}>
              Drag points to reshape · Alt+Drag to pan
            </span>
            {selectedNode && (
              <button onClick={handleDeleteSelectedNode} style={styles.smallBtn}>
                🗑 Delete Point
              </button>
            )}
          </div>
        )}

        {currentRecord && selectedGlyph !== null && (
          <div style={{ display: "flex", gap: 6 }}>
            <button
              onClick={() => toggleLockGlyph(selectedGlyph)}
              style={{
                ...styles.smallBtn,
                borderColor: currentRecord.locked ? "#ff9800" : "#444",
                color: currentRecord.locked ? "#ffb74d" : "#ccc",
              }}
            >
              {currentRecord.locked ? "🔒 Locked" : "🔓 Lock"}
            </button>
            <button
              onClick={() => regenerateSingleGlyph(selectedGlyph)}
              disabled={currentRecord.locked}
              style={{ ...styles.smallBtn, opacity: currentRecord.locked ? 0.4 : 1 }}
              title="Regenerate this glyph procedurally"
            >
              ↻ Regen
            </button>
          </div>
        )}
      </div>

      <canvas
        ref={canvasRef}
        width={CANVAS_SIZE}
        height={CANVAS_SIZE}
        style={{
          ...styles.canvas,
          cursor: mode === "vector" ? "default" : mode === "erase" ? "cell" : "crosshair",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onWheel={handleWheel}
      />

      <div style={styles.actions}>
        <button
          onClick={() => setStrokes((prev) => prev.slice(0, -1))}
          style={styles.btn}
          disabled={strokes.length === 0 || mode === "vector"}
        >
          ↩ Undo Stroke
        </button>
        <button
          onClick={handleClear}
          style={styles.btn}
          disabled={strokes.length === 0 && !currentRecord}
        >
          ✕ Clear Glyph
        </button>
        <button
          onClick={handleSaveGlyph}
          style={{ ...styles.btn, ...styles.saveBtn }}
          disabled={strokes.length === 0}
        >
          ✓ Save Glyph ({strokes.length} strokes)
        </button>
        <button
          onClick={handleApproveGlyph}
          style={{ ...styles.btn, background: "#2e7d32", borderColor: "#43a047", color: "#fff" }}
          disabled={strokes.length === 0 && !currentRecord}
          title="Approve glyph, add to seed pool, re-extract StyleDNA & ComponentBank, and regenerate unapproved glyphs"
        >
          ★ Approve & Expand Seeds
        </button>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 8,
    padding: 12,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    width: "100%",
    maxWidth: CANVAS_SIZE,
    gap: 8,
  },
  label: { fontSize: 14, color: "#ccc" },
  unicode: { fontSize: 11, color: "#777", marginLeft: 4 },
  modeGroup: { display: "flex", gap: 4 },
  modeBtn: {
    padding: "4px 9px",
    border: "1px solid #444",
    borderRadius: 5,
    backgroundColor: "#252525",
    color: "#aaa",
    cursor: "pointer",
    fontSize: 12,
  },
  modeActive: {
    backgroundColor: "#37474f",
    borderColor: "#80cbc4",
    color: "#fff",
    fontWeight: 600,
  },
  zoomGroup: { display: "flex", alignItems: "center", gap: 4 },
  zoomLabel: { fontSize: 11, color: "#aaa", minWidth: 36, textAlign: "center" },
  smallBtn: {
    padding: "3px 7px",
    border: "1px solid #444",
    borderRadius: 4,
    backgroundColor: "#262626",
    color: "#ccc",
    cursor: "pointer",
    fontSize: 11,
  },
  subBar: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    width: "100%",
    maxWidth: CANVAS_SIZE,
    minHeight: 26,
  },
  brushLabel: { display: "flex", alignItems: "center", fontSize: 11, color: "#aaa" },
  vectorActions: { display: "flex", alignItems: "center", gap: 8 },
  canvas: {
    width: "100%",
    maxWidth: CANVAS_SIZE,
    aspectRatio: "1",
    borderRadius: 8,
    border: "2px solid #333",
    touchAction: "none",
  },
  actions: {
    display: "flex",
    gap: 8,
    width: "100%",
    maxWidth: CANVAS_SIZE,
  },
  btn: {
    flex: 1,
    padding: "8px 12px",
    border: "1px solid #555",
    borderRadius: 6,
    backgroundColor: "#2a2a2a",
    color: "#ccc",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  saveBtn: {
    backgroundColor: "#1b5e20",
    borderColor: "#4caf50",
    color: "#fff",
  },
};
