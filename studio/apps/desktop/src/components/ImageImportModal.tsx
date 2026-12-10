import React, { useState, useRef, useEffect, useCallback } from "react";
import { extractLogoFont, type LogoEngineOutput } from "@pfs/logo-engine";
import { useProjectStore } from "../stores/projectStore";
import {
  loadImageFile,
  processImageToBinary,
  splitBoxAtValley,
  splitWideBoxesToMatchCount,
  applyTitleToBoxes,
  sortBoxesReadingOrder,
  vectorizeBoxToGlyphAndDual,
  type BinaryMaskMode,
  type SegmentedBox,
  type BinaryImageResult,
} from "../utils/imageProcessor";

interface ImageImportModalProps {
  onClose: () => void;
}

export const ImageImportModal: React.FC<ImageImportModalProps> = ({ onClose }) => {
  const project = useProjectStore((s) => s.project);
  const importGlyphs = useProjectStore((s) => s.importGlyphs);

  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [logoDataUrl, setLogoDataUrl] = useState<string | null>(null);
  const [preserveLogo, setPreserveLogo] = useState(true);
  const [mediaTitle, setMediaTitle] = useState("");
  const [autoClean, setAutoClean] = useState(true);
  const [maskMode, setMaskMode] = useState<BinaryMaskMode>("auto");
  const [threshold, setThreshold] = useState(155);
  const [contrast, setContrast] = useState(20);
  const [invert, setInvert] = useState(false);
  const [minArea, setMinArea] = useState(40);
  const [cropPad, setCropPad] = useState(0); // 0..0.25 trim from each edge

  const [binary, setBinary] = useState<BinaryImageResult | null>(null);
  const [boxes, setBoxes] = useState<SegmentedBox[]>([]);
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null);
  const [engineOutput, setEngineOutput] = useState<LogoEngineOutput | null>(null);
  const [manualOverride, setManualOverride] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ boxId: string; offsetX: number; offsetY: number } | null>(null);

  const handleFile = async (file: File) => {
    const img = await loadImageFile(file);
    setImgEl(img);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setLogoDataUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  // Re-run @pfs/logo-engine title-aware analysis whenever the image, crop, or wording changes
  useEffect(() => {
    if (!imgEl) return;
    setManualOverride(false);

    const sx = Math.floor(cropPad * imgEl.naturalWidth);
    const sy = Math.floor(cropPad * imgEl.naturalHeight);
    const sw = Math.max(10, Math.floor((1 - 2 * cropPad) * imgEl.naturalWidth));
    const sh = Math.max(10, Math.floor((1 - 2 * cropPad) * imgEl.naturalHeight));

    const offscreen = document.createElement("canvas");
    offscreen.width = sw;
    offscreen.height = sh;
    const ctx = offscreen.getContext("2d")!;
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);
    const fullImgData = ctx.getImageData(0, 0, sw, sh);

    const out = extractLogoFont({
      rgba: fullImgData.data,
      width: sw,
      height: sh,
      titleCandidates: mediaTitle.trim() ? [mediaTitle] : [],
      locale: typeof navigator !== "undefined" ? navigator.language : "en",
      targetMetrics: project.metrics,
    });
    setEngineOutput(out);

    // Also render preview binary at working resolution for the overlay canvas
    const res = processImageToBinary(imgEl, {
      threshold,
      contrast,
      invert,
      minArea,
      maskMode,
      crop: {
        left: cropPad,
        top: cropPad,
        right: 1 - cropPad,
        bottom: 1 - cropPad,
      },
    });
    setBinary(res);

    const scaleX = res.width / Math.max(1, sw);
    const scaleY = res.height / Math.max(1, sh);
    const mappedBoxes: SegmentedBox[] = out.sourceRegions.map((reg) => ({
      id: reg.id,
      x: Math.round(reg.bbox.x * scaleX),
      y: Math.round(reg.bbox.y * scaleY),
      width: Math.max(2, Math.round(reg.bbox.width * scaleX)),
      height: Math.max(2, Math.round(reg.bbox.height * scaleY)),
      assignedChar: reg.assignedChar,
      pixelCount: Math.round(reg.bbox.width * reg.bbox.height * 0.5),
      ignored: reg.status === "ignored" || reg.status === "rejected",
    }));
    setBoxes(mappedBoxes);
    setSelectedBoxId(mappedBoxes.find((b) => !b.ignored)?.id ?? mappedBoxes[0]?.id ?? null);
  }, [imgEl, mediaTitle, cropPad, threshold, contrast, invert, minArea, maskMode, project.metrics]);

  const drawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !binary) return;
    canvas.width = binary.width;
    canvas.height = binary.height;
    const ctx = canvas.getContext("2d")!;
    ctx.putImageData(binary.previewImageData, 0, 0);

    for (const box of boxes) {
      const isSel = box.id === selectedBoxId;
      const isIgn = Boolean(box.ignored);
      ctx.save();
      ctx.strokeStyle = isSel ? "#ffeb3b" : isIgn ? "#666" : "#4caf50";
      ctx.lineWidth = isSel ? 2.5 : 1.5;
      if (isIgn) ctx.setLineDash([4, 3]);
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.restore();

      const badgeLabel = isIgn ? "×" : box.assignedChar || "?";
      ctx.fillStyle = isSel ? "#ffeb3b" : isIgn ? "#555" : box.assignedChar ? "#4caf50" : "#ff9800";
      ctx.fillRect(box.x, Math.max(0, box.y - 16), 22, 16);
      ctx.fillStyle = isIgn ? "#ddd" : "#111";
      ctx.font = "bold 11px monospace";
      ctx.fillText(badgeLabel, box.x + 5, Math.max(12, box.y - 4));
    }
  }, [binary, boxes, selectedBoxId]);

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay]);

  const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasCoords(e);
    const hit = boxes.find(
      (b) => pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height,
    );
    if (hit) {
      setSelectedBoxId(hit.id);
      dragRef.current = { boxId: hit.id, offsetX: pt.x - hit.x, offsetY: pt.y - hit.y };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    const pt = getCanvasCoords(e);
    const { boxId, offsetX, offsetY } = dragRef.current;
    setBoxes((prev) =>
      prev.map((b) =>
        b.id === boxId ? { ...b, x: Math.round(pt.x - offsetX), y: Math.round(pt.y - offsetY) } : b,
      ),
    );
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const selectedBox = boxes.find((b) => b.id === selectedBoxId);

  const handleAddBox = () => {
    if (!binary) return;
    const id = `manual_${Date.now()}`;
    const newBox: SegmentedBox = {
      id,
      x: Math.round(binary.width * 0.35),
      y: Math.round(binary.height * 0.35),
      width: 60,
      height: 80,
      assignedChar: "A",
      pixelCount: 0,
    };
    setManualOverride(true);
    setBoxes((prev) => [...prev, newBox]);
    setSelectedBoxId(id);
  };

  const activeBoxes = boxes.filter((b) => !b.ignored);
  const titleCharsCount = mediaTitle.replace(/\s+/g, "").length;

  const handleAutoSplit = () => {
    if (!binary || titleCharsCount === 0) return;
    setManualOverride(true);
    setBoxes((prev) => {
      const split = splitWideBoxesToMatchCount(binary.mask, binary.width, prev, titleCharsCount);
      return applyTitleToBoxes(split, mediaTitle);
    });
  };

  const handleSplitSelected = () => {
    if (!binary || !selectedBox) return;
    const parts = splitBoxAtValley(binary.mask, binary.width, selectedBox);
    if (!parts) return;
    setManualOverride(true);
    setBoxes((prev) => {
      const next = prev.flatMap((b) => (b.id === selectedBox.id ? parts : [b]));
      return applyTitleToBoxes(sortBoxesReadingOrder(next), mediaTitle);
    });
    setSelectedBoxId(parts[0].id);
  };

  const handleMergeWithNext = () => {
    if (!selectedBox) return;
    setManualOverride(true);
    setBoxes((prev) => {
      const ordered = sortBoxesReadingOrder(prev);
      const idx = ordered.findIndex((b) => b.id === selectedBox.id);
      if (idx < 0 || idx >= ordered.length - 1) return prev;
      const a = ordered[idx];
      const b = ordered[idx + 1];
      const minX = Math.min(a.x, b.x);
      const minY = Math.min(a.y, b.y);
      const maxX = Math.max(a.x + a.width, b.x + b.width);
      const maxY = Math.max(a.y + a.height, b.y + b.height);
      const merged: SegmentedBox = {
        ...a,
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        pixelCount: a.pixelCount + b.pixelCount,
        ignored: false,
      };
      const next = [...ordered.slice(0, idx), merged, ...ordered.slice(idx + 2)];
      return applyTitleToBoxes(next, mediaTitle);
    });
  };

  const handleExtractAndImport = () => {
    if (engineOutput && !manualOverride && engineOutput.acceptedGlyphs.length > 0) {
      const extracted = engineOutput.acceptedGlyphs.map((g) => g.glyph);
      const extractedDuals = engineOutput.acceptedGlyphs
        .map((g) => g.dualGlyph)
        .filter((d): d is NonNullable<typeof d> => d !== null);
      importGlyphs(
        extracted,
        preserveLogo ? logoDataUrl : null,
        extractedDuals,
        engineOutput.logoEvidence,
      );
      onClose();
      return;
    }

    if (!binary || boxes.length === 0) return;
    const bestByChar = new Map<string, SegmentedBox>();
    for (const b of boxes) {
      if (b.ignored) continue;
      const ch = b.assignedChar.trim();
      if (ch.length === 0) continue;
      const prev = bestByChar.get(ch);
      if (!prev || b.pixelCount > prev.pixelCount) {
        bestByChar.set(ch, b);
      }
    }

    const results = Array.from(bestByChar.values())
      .map((b) =>
        vectorizeBoxToGlyphAndDual(binary.mask, binary.width, binary.height, b, project.metrics),
      )
      .filter((r) => r.glyph.contours.length > 0);

    const extracted = results.map((r) => r.glyph);
    const extractedDuals = results
      .map((r) => r.dualGlyph)
      .filter((d): d is NonNullable<typeof d> => d !== null);

    importGlyphs(
      extracted,
      preserveLogo ? logoDataUrl : null,
      extractedDuals,
      engineOutput?.logoEvidence ?? null,
    );
    onClose();
  };

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <h2 style={styles.title}>Image & Logo Import Pipeline</h2>
          <button onClick={onClose} style={styles.closeBtn}>✕</button>
        </div>

        <div style={styles.body}>
          {/* Left: Dropzone & Canvas */}
          <div style={styles.canvasCol}>
            {!imgEl ? (
              <label
                style={styles.dropzone}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleFile(f);
                }}
              >
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.svg"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFile(f);
                  }}
                />
                <span style={{ fontSize: 28 }}>🖼</span>
                <span>Drop PNG / JPG / SVG here or click to browse</span>
                <span style={{ fontSize: 11, color: "#777" }}>
                  Supports handwritten sheets, alphabet scans, and logos
                </span>
              </label>
            ) : (
              <canvas
                ref={canvasRef}
                style={styles.previewCanvas}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
              />
            )}
          </div>

          {/* Right: Controls & Manual Boundary Editor */}
          <div style={styles.ctrlCol}>
            <section style={styles.section}>
              <h4 style={styles.secTitle}>0. Media / Logo Title Mapping</h4>
              <input
                type="text"
                value={mediaTitle}
                onChange={(e) => setMediaTitle(e.target.value)}
                placeholder="Type exact title (e.g. STRANGER THINGS)"
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "6px 8px",
                  backgroundColor: "#2b2b2b",
                  border: "1px solid #444",
                  borderRadius: 4,
                  color: "#fff",
                  fontSize: 12,
                }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#aaa" }}>
                <span>
                  {activeBoxes.length} boxes{titleCharsCount > 0 ? ` ↔ ${titleCharsCount} title chars` : ""}
                </span>
                {titleCharsCount > activeBoxes.length && (
                  <button onClick={handleAutoSplit} style={styles.smallBtn}>
                    ✂ Auto-Split
                  </button>
                )}
              </div>
              {engineOutput && (
                <div style={{ fontSize: 11, color: "#9ecbff", backgroundColor: "#1f2a38", padding: "6px 8px", borderRadius: 4 }}>
                  <div>
                    Engine: {engineOutput.acceptedGlyphs.length} glyphs ({engineOutput.maskStrategy})
                  </div>
                  <div style={{ color: engineOutput.headingRecommendation.eligible ? "#8ce99a" : "#ffd43b" }}>
                    {engineOutput.headingRecommendation.reason}
                  </div>
                </div>
              )}
              <label style={styles.checkRow}>
                <input type="checkbox" checked={autoClean} onChange={(e) => setAutoClean(e.target.checked)} />
                <span>Auto-merge dots & filter graphic icons</span>
              </label>
            </section>

            <section style={styles.section}>
              <h4 style={styles.secTitle}>1. Threshold & Crop</h4>
              <label style={styles.ctrlRow}>
                <span>Mask Mode ({binary?.detectedMode ?? "auto"}):</span>
                <select
                  value={maskMode}
                  onChange={(e) => setMaskMode(e.target.value as BinaryMaskMode)}
                  style={{
                    backgroundColor: "#2b2b2b",
                    color: "#fff",
                    border: "1px solid #444",
                    borderRadius: 4,
                    padding: "2px 6px",
                    fontSize: 11,
                  }}
                >
                  <option value="auto">Auto (Alpha for PNG / Lum)</option>
                  <option value="alpha">Alpha Channel (TMDB PNG)</option>
                  <option value="luminance">Luminance (Opaque / Badge)</option>
                </select>
              </label>
              <label style={styles.ctrlRow}>
                <span>Threshold: {threshold}</span>
                <input type="range" min={20} max={240} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
              </label>
              <label style={styles.ctrlRow}>
                <span>Contrast: {contrast}</span>
                <input type="range" min={-80} max={80} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} />
              </label>
              <label style={styles.ctrlRow}>
                <span>Crop Margin: {Math.round(cropPad * 100)}%</span>
                <input type="range" min={0} max={0.25} step={0.01} value={cropPad} onChange={(e) => setCropPad(Number(e.target.value))} />
              </label>
              <label style={styles.ctrlRow}>
                <span>Noise Filter: {minArea}px</span>
                <input type="range" min={10} max={300} step={10} value={minArea} onChange={(e) => setMinArea(Number(e.target.value))} />
              </label>
              <label style={styles.checkRow}>
                <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} />
                <span>Invert (light lettering on dark background)</span>
              </label>
              <label style={styles.checkRow}>
                <input type="checkbox" checked={preserveLogo} onChange={(e) => setPreserveLogo(e.target.checked)} />
                <span>Preserve original logo artwork separately</span>
              </label>
            </section>

            <section style={styles.section}>
              <div style={styles.rowBetween}>
                <h4 style={styles.secTitle}>2. Segment Boundaries ({boxes.length})</h4>
                <button onClick={handleAddBox} disabled={!binary} style={styles.smallBtn}>
                  + Box
                </button>
              </div>
              {selectedBox ? (
                <div style={styles.boxEditor}>
                  <label style={styles.ctrlRow}>
                    <span>Assign Char:</span>
                    <input
                      value={selectedBox.assignedChar}
                      maxLength={1}
                      onChange={(e) =>
                        setBoxes((prev) =>
                          prev.map((b) =>
                            b.id === selectedBox.id ? { ...b, assignedChar: e.target.value } : b,
                          ),
                        )
                      }
                      style={styles.charInput}
                    />
                  </label>
                  <div style={styles.dimGrid}>
                    <label style={styles.dimField}>
                      W
                      <input
                        type="number"
                        value={selectedBox.width}
                        onChange={(e) =>
                          setBoxes((prev) =>
                            prev.map((b) =>
                              b.id === selectedBox.id ? { ...b, width: Math.max(8, Number(e.target.value)) } : b,
                            ),
                          )
                        }
                        style={styles.numInput}
                      />
                    </label>
                    <label style={styles.dimField}>
                      H
                      <input
                        type="number"
                        value={selectedBox.height}
                        onChange={(e) =>
                          setBoxes((prev) =>
                            prev.map((b) =>
                              b.id === selectedBox.id ? { ...b, height: Math.max(8, Number(e.target.value)) } : b,
                            ),
                          )
                        }
                        style={styles.numInput}
                      />
                    </label>
                  </div>
                  <label style={styles.checkRow}>
                    <input
                      type="checkbox"
                      checked={Boolean(selectedBox.ignored)}
                      onChange={(e) =>
                        setBoxes((prev) => {
                          const updated = prev.map((b) =>
                            b.id === selectedBox.id ? { ...b, ignored: e.target.checked } : b,
                          );
                          return mediaTitle.trim() ? applyTitleToBoxes(updated, mediaTitle) : updated;
                        })
                      }
                    />
                    <span>Ignore (Graphic / Icon, not a letter)</span>
                  </label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button onClick={handleSplitSelected} style={{ ...styles.smallBtn, flex: 1 }}>
                      ✂ Split
                    </button>
                    <button onClick={handleMergeWithNext} style={{ ...styles.smallBtn, flex: 1 }}>
                      ⇄ Merge Next
                    </button>
                  </div>
                  <button
                    onClick={() => {
                      setBoxes((prev) => {
                        const filtered = prev.filter((b) => b.id !== selectedBox.id);
                        return mediaTitle.trim() ? applyTitleToBoxes(filtered, mediaTitle) : filtered;
                      });
                      setSelectedBoxId(null);
                    }}
                    style={styles.delBtn}
                  >
                    🗑 Remove Selected Box
                  </button>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: 11, color: "#777" }}>
                  Click any green box on the image to drag or assign its character.
                </p>
              )}
            </section>

            <button
              onClick={handleExtractAndImport}
              disabled={!binary || boxes.length === 0}
              style={styles.importBtn}
            >
              ✓ Extract & Import {activeBoxes.filter((b) => b.assignedChar.trim().length > 0).length} Glyphs
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgba(0,0,0,0.75)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
    padding: 20,
  },
  modal: {
    width: "100%",
    maxWidth: 960,
    maxHeight: "90vh",
    backgroundColor: "#1e1e1e",
    border: "1px solid #3a3a3a",
    borderRadius: 10,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "12px 18px",
    borderBottom: "1px solid #333",
  },
  title: { margin: 0, fontSize: 16, fontWeight: 600, color: "#fff" },
  closeBtn: { background: "none", border: "none", color: "#aaa", fontSize: 18, cursor: "pointer" },
  body: {
    display: "grid",
    gridTemplateColumns: "1fr 310px",
    gap: 16,
    padding: 16,
    overflowY: "auto",
  },
  canvasCol: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#141414",
    borderRadius: 8,
    border: "1px solid #333",
    minHeight: 420,
    overflow: "hidden",
  },
  dropzone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    width: "100%",
    height: "100%",
    minHeight: 400,
    cursor: "pointer",
    color: "#ccc",
    fontSize: 13,
  },
  previewCanvas: { maxWidth: "100%", maxHeight: 480, cursor: "grab" },
  ctrlCol: { display: "flex", flexDirection: "column", gap: 12 },
  section: {
    backgroundColor: "#252525",
    border: "1px solid #333",
    borderRadius: 6,
    padding: 10,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  secTitle: { margin: 0, fontSize: 11, textTransform: "uppercase", color: "#aaa", letterSpacing: 0.8 },
  ctrlRow: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#ccc", gap: 8 },
  checkRow: { display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#ccc" },
  rowBetween: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  boxEditor: { display: "flex", flexDirection: "column", gap: 8 },
  charInput: {
    width: 44,
    textAlign: "center",
    padding: "4px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #555",
    borderRadius: 4,
    color: "#fff",
    fontSize: 14,
    fontWeight: 700,
  },
  dimGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 },
  dimField: { display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#aaa" },
  numInput: {
    flex: 1,
    minWidth: 0,
    padding: "4px 6px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#eee",
    fontSize: 11,
  },
  smallBtn: {
    padding: "3px 8px",
    backgroundColor: "#2f2f2f",
    border: "1px solid #555",
    borderRadius: 4,
    color: "#ddd",
    fontSize: 11,
    cursor: "pointer",
  },
  delBtn: {
    padding: "5px 8px",
    backgroundColor: "#4a1c1c",
    border: "1px solid #c62828",
    borderRadius: 4,
    color: "#ffcdd2",
    fontSize: 11,
    cursor: "pointer",
  },
  importBtn: {
    padding: "10px 14px",
    backgroundColor: "#1b5e20",
    border: "1px solid #4caf50",
    borderRadius: 6,
    color: "#fff",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
  },
};
