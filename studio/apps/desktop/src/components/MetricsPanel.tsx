import React, { useState } from "react";
import { useProjectStore } from "../stores/projectStore";

export const MetricsPanel: React.FC = () => {
  const project = useProjectStore((s) => s.project);
  const selectedGlyph = useProjectStore((s) => s.selectedGlyph);
  const updateGlobalMetrics = useProjectStore((s) => s.updateGlobalMetrics);
  const updateGlyphMetrics = useProjectStore((s) => s.updateGlyphMetrics);
  const setKerningPair = useProjectStore((s) => s.setKerningPair);
  const removeKerningPair = useProjectStore((s) => s.removeKerningPair);

  const [leftChar, setLeftChar] = useState("A");
  const [rightChar, setRightChar] = useState("V");
  const [kernVal, setKernVal] = useState(-40);

  const glyph = selectedGlyph !== null ? project.glyphs[selectedGlyph.toString()] : undefined;
  const pairs = Object.entries(project.kerningPairs);

  const handleAddPair = (e: React.FormEvent) => {
    e.preventDefault();
    const l = leftChar.trim().slice(0, 1);
    const r = rightChar.trim().slice(0, 1);
    if (!l || !r) return;
    setKerningPair(`${l},${r}`, kernVal);
  };

  return (
    <div style={styles.container}>
      {/* Selected Glyph Metrics */}
      <section style={styles.section}>
        <h4 style={styles.heading}>
          Glyph Metrics {glyph ? `(${glyph.char})` : ""}
        </h4>
        {glyph ? (
          <div style={styles.grid}>
            <MetricField
              label="Advance Width"
              value={glyph.metrics.advanceWidth}
              onChange={(v) => updateGlyphMetrics(glyph.unicode, { advanceWidth: v })}
            />
            <MetricField
              label="Left Bearing"
              value={glyph.metrics.leftSideBearing}
              onChange={(v) => updateGlyphMetrics(glyph.unicode, { leftSideBearing: v })}
            />
            <MetricField
              label="Right Bearing"
              value={glyph.metrics.rightSideBearing}
              onChange={(v) => updateGlyphMetrics(glyph.unicode, { rightSideBearing: v })}
            />
          </div>
        ) : (
          <p style={styles.empty}>Draw or select an existing glyph to edit its metrics.</p>
        )}
      </section>

      {/* Global Font Metrics */}
      <section style={styles.section}>
        <h4 style={styles.heading}>Global Font Metrics (UPM)</h4>
        <div style={styles.grid}>
          <MetricField
            label="Units/Em"
            value={project.metrics.unitsPerEm}
            onChange={(v) => updateGlobalMetrics({ unitsPerEm: Math.max(256, v) })}
          />
          <MetricField
            label="Ascender"
            value={project.metrics.ascender}
            onChange={(v) => updateGlobalMetrics({ ascender: v })}
          />
          <MetricField
            label="Cap Height"
            value={project.metrics.capHeight}
            onChange={(v) => updateGlobalMetrics({ capHeight: v })}
          />
          <MetricField
            label="X-Height"
            value={project.metrics.xHeight}
            onChange={(v) => updateGlobalMetrics({ xHeight: v })}
          />
          <MetricField
            label="Descender"
            value={project.metrics.descender}
            onChange={(v) => updateGlobalMetrics({ descender: v })}
          />
        </div>
      </section>

      {/* Pairwise Kerning */}
      <section style={styles.section}>
        <h4 style={styles.heading}>Pairwise Kerning</h4>
        <form onSubmit={handleAddPair} style={styles.kernForm}>
          <input
            value={leftChar}
            onChange={(e) => setLeftChar(e.target.value)}
            maxLength={1}
            style={styles.charInput}
            title="Left character"
          />
          <input
            value={rightChar}
            onChange={(e) => setRightChar(e.target.value)}
            maxLength={1}
            style={styles.charInput}
            title="Right character"
          />
          <input
            type="number"
            value={kernVal}
            onChange={(e) => setKernVal(Number(e.target.value))}
            style={styles.numInput}
            step={5}
          />
          <button type="submit" style={styles.addBtn}>+</button>
        </form>

        {pairs.length === 0 ? (
          <p style={styles.empty}>No kerning pairs defined (e.g. A,V = -40).</p>
        ) : (
          <div style={styles.pairList}>
            {pairs.map(([pair, val]) => (
              <div key={pair} style={styles.pairRow}>
                <span style={styles.pairLabel}>{pair.replace(",", " + ")}</span>
                <input
                  type="number"
                  value={val}
                  step={5}
                  onChange={(e) => setKerningPair(pair, Number(e.target.value))}
                  style={styles.pairValInput}
                />
                <button
                  onClick={() => removeKerningPair(pair)}
                  style={styles.delBtn}
                  title="Remove pair"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

const MetricField: React.FC<{
  label: string;
  value: number;
  onChange: (val: number) => void;
}> = ({ label, value, onChange }) => (
  <label style={styles.field}>
    <span style={styles.fieldLabel}>{label}</span>
    <input
      type="number"
      value={value}
      step={10}
      onChange={(e) => onChange(Number(e.target.value))}
      style={styles.fieldInput}
    />
  </label>
);

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: 12,
    height: "100%",
    overflowY: "auto",
  },
  section: {
    backgroundColor: "#262626",
    border: "1px solid #333",
    borderRadius: 6,
    padding: 10,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  heading: {
    margin: 0,
    fontSize: 11,
    fontWeight: 600,
    color: "#aaa",
    textTransform: "uppercase",
    letterSpacing: 0.8,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 6,
  },
  field: { display: "flex", flexDirection: "column", gap: 3 },
  fieldLabel: { fontSize: 10, color: "#888" },
  fieldInput: {
    width: "100%",
    padding: "4px 6px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#eee",
    fontSize: 12,
    boxSizing: "border-box",
  },
  empty: { margin: 0, fontSize: 11, color: "#666" },
  kernForm: { display: "flex", gap: 4, alignItems: "center" },
  charInput: {
    width: 32,
    padding: "5px 4px",
    textAlign: "center",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#fff",
    fontSize: 12,
  },
  numInput: {
    flex: 1,
    minWidth: 0,
    padding: "5px 6px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#fff",
    fontSize: 12,
  },
  addBtn: {
    padding: "5px 10px",
    backgroundColor: "#1b5e20",
    border: "1px solid #4caf50",
    borderRadius: 4,
    color: "#fff",
    cursor: "pointer",
    fontWeight: 700,
  },
  pairList: { display: "flex", flexDirection: "column", gap: 4, maxHeight: 160, overflowY: "auto" },
  pairRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "3px 6px",
    backgroundColor: "#1c1c1c",
    borderRadius: 4,
  },
  pairLabel: { fontSize: 12, fontWeight: 600, color: "#ddd", width: 48 },
  pairValInput: {
    flex: 1,
    minWidth: 0,
    padding: "3px 5px",
    backgroundColor: "#252525",
    border: "1px solid #3a3a3a",
    borderRadius: 3,
    color: "#eee",
    fontSize: 11,
  },
  delBtn: {
    background: "none",
    border: "none",
    color: "#888",
    cursor: "pointer",
    fontSize: 11,
  },
};
