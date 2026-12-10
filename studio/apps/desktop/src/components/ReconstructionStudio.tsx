import React, { useState } from "react";
import type { GlyphRecord, VectorContour, StyleTerminalStyle } from "@pfs/schema";
import {
  generateStructuralVariants,
  type ReconstructionCategory,
} from "@pfs/core-engine";
import { useProjectStore } from "../stores/projectStore";

function contoursToSvgPath(contours: readonly VectorContour[], ascender: number): string {
  const parts: string[] = [];
  for (const c of contours) {
    for (const cmd of c.commands) {
      if (cmd.type === "M" && cmd.values.length >= 2) {
        parts.push(`M${cmd.values[0]} ${ascender - cmd.values[1]}`);
      } else if (cmd.type === "L" && cmd.values.length >= 2) {
        parts.push(`L${cmd.values[0]} ${ascender - cmd.values[1]}`);
      } else if (cmd.type === "Q" && cmd.values.length >= 4) {
        parts.push(
          `Q${cmd.values[0]} ${ascender - cmd.values[1]} ${cmd.values[2]} ${ascender - cmd.values[3]}`,
        );
      } else if (cmd.type === "C" && cmd.values.length >= 6) {
        parts.push(
          `C${cmd.values[0]} ${ascender - cmd.values[1]} ${cmd.values[2]} ${ascender - cmd.values[3]} ${cmd.values[4]} ${ascender - cmd.values[5]}`,
        );
      } else if (cmd.type === "Z") {
        parts.push("Z");
      }
    }
  }
  return parts.join(" ");
}

export const ReconstructionStudio: React.FC = () => {
  const project = useProjectStore((s) => s.project);
  const selectedGlyph = useProjectStore((s) => s.selectedGlyph);
  const candidatesByUnicode = useProjectStore((s) => s.candidatesByUnicode);
  const reconstructAll = useProjectStore((s) => s.reconstructAll);
  const clearGeneratedGlyphs = useProjectStore((s) => s.clearGeneratedGlyphs);
  const autoRegenerate = useProjectStore((s) => s.autoRegenerate);
  const setAutoRegenerate = useProjectStore((s) => s.setAutoRegenerate);
  const selectCandidate = useProjectStore((s) => s.selectCandidate);
  const toggleLockGlyph = useProjectStore((s) => s.toggleLockGlyph);
  const regenerateSingleGlyph = useProjectStore((s) => s.regenerateSingleGlyph);
  const generateVariantsForGlyph = useProjectStore((s) => s.generateVariantsForGlyph);
  const clearGlyphVariants = useProjectStore((s) => s.clearGlyphVariants);
  const updateOpenTypeConfig = useProjectStore((s) => s.updateOpenTypeConfig);
  const addLigature = useProjectStore((s) => s.addLigature);
  const removeLigature = useProjectStore((s) => s.removeLigature);
  const dualStyleDNA = useProjectStore((s) => s.dualStyleDNA);
  const componentBank = useProjectStore((s) => s.componentBank);
  const updateDualStyleDNA = useProjectStore((s) => s.updateDualStyleDNA);
  const applyStructuralVariant = useProjectStore((s) => s.applyStructuralVariant);

  const [selectedCategories, setSelectedCategories] = useState<ReconstructionCategory[]>([
    "upper",
    "digits",
  ]);
  const [ligaInput, setLigaInput] = useState("fi");



  const toggleCategory = (cat: ReconstructionCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? (prev.length > 1 ? prev.filter((c) => c !== cat) : prev) : [...prev, cat],
    );
  };

  const candidates: GlyphRecord[] =
    selectedGlyph !== null ? candidatesByUnicode[selectedGlyph.toString()] ?? [] : [];
  const currentGlyph =
    selectedGlyph !== null ? project.glyphs[selectedGlyph.toString()] : undefined;

  return (
    <div style={styles.container}>
      {/* Category Selection & Regenerate */}
      <section style={styles.section}>
        <h4 style={styles.heading}>Target Character Sets</h4>
        <div style={styles.catGrid}>
          {(
            [
              { id: "upper", label: "A–Z" },
              { id: "lower", label: "a–z" },
              { id: "digits", label: "0–9" },
              { id: "punct", label: "Sym" },
            ] as const
          ).map((c) => {
            const active = selectedCategories.includes(c.id);
            return (
              <button
                key={c.id}
                onClick={() => toggleCategory(c.id)}
                style={{ ...styles.catBtn, ...(active ? styles.catBtnActive : {}) }}
              >
                {c.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            onClick={() => reconstructAll(selectedCategories)}
            style={{ ...styles.regenBtn, flex: 1 }}
          >
            🔄 Regenerate Unlocked
          </button>
          <button
            onClick={() => clearGeneratedGlyphs(selectedCategories)}
            style={{
              ...styles.smallBtn,
              borderColor: "#633",
              color: "#f28b82",
              padding: "6px 8px",
            }}
            title="Clear all auto-generated glyphs in the selected categories (keeps drawn & locked glyphs)"
          >
            🗑 Clear
          </button>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#aaa", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={autoRegenerate}
            onChange={(e) => setAutoRegenerate(e.target.checked)}
          />
          <span>Auto-regenerate when editing seeds</span>
        </label>
      </section>

      {/* Unified Live StyleDNA Sliders */}
      <section style={styles.section}>
        <h4 style={styles.heading}>Style DNA (Live)</h4>
        <SliderRow
          label="Base Weight"
          value={dualStyleDNA.baseWeight}
          min={12}
          max={160}
          step={2}
          unit="u"
          onChange={(v) => updateDualStyleDNA({ baseWeight: v })}
        />
        <SliderRow
          label="Contrast Ratio"
          value={dualStyleDNA.contrastRatio}
          min={0.5}
          max={3.5}
          step={0.05}
          onChange={(v) => updateDualStyleDNA({ contrastRatio: v })}
        />
        <SliderRow
          label="Slant Angle"
          value={dualStyleDNA.slantAngle}
          min={-25}
          max={25}
          step={1}
          unit="°"
          onChange={(v) => updateDualStyleDNA({ slantAngle: v })}
        />
        <SliderRow
          label="Width Ratio"
          value={dualStyleDNA.aspectRatio}
          min={0.4}
          max={1.3}
          step={0.02}
          onChange={(v) => updateDualStyleDNA({ aspectRatio: v })}
        />
        <SliderRow
          label="Bar Height"
          value={dualStyleDNA.barHeight}
          min={0.25}
          max={0.78}
          step={0.02}
          onChange={(v) => updateDualStyleDNA({ barHeight: v })}
        />
        <SliderRow
          label="Squircle Factor"
          value={dualStyleDNA.squircleFactor}
          min={1.2}
          max={5.0}
          step={0.1}
          onChange={(v) => updateDualStyleDNA({ squircleFactor: v })}
        />
        <SliderRow
          label="Baseline Jitter"
          value={dualStyleDNA.organicMetrics.baselineJitter}
          min={0}
          max={30}
          step={1}
          unit="u"
          onChange={(v) =>
            updateDualStyleDNA({
              organicMetrics: { ...dualStyleDNA.organicMetrics, baselineJitter: v },
            })
          }
        />
        <SliderRow
          label="Stroke Wobble"
          value={dualStyleDNA.organicMetrics.strokeWobble}
          min={0}
          max={1}
          step={0.05}
          onChange={(v) =>
            updateDualStyleDNA({
              organicMetrics: { ...dualStyleDNA.organicMetrics, strokeWobble: v },
            })
          }
        />
        <SliderRow
          label="Corner Radius"
          value={dualStyleDNA.organicMetrics.cornerRadius}
          min={0}
          max={50}
          step={2}
          unit="u"
          onChange={(v) =>
            updateDualStyleDNA({
              organicMetrics: { ...dualStyleDNA.organicMetrics, cornerRadius: v },
            })
          }
        />
        <SliderRow
          label="Stroke Taper"
          value={Number((1 - ((dualStyleDNA.widthProfile?.[0] ?? 1) + (dualStyleDNA.widthProfile?.[4] ?? 1)) / 2).toFixed(2))}
          min={-0.4}
          max={0.65}
          step={0.05}
          onChange={(taper) => {
            const endScale = Math.max(0.35, Math.min(1.4, 1 - taper));
            const midEdge = (1 + endScale) * 0.5;
            updateDualStyleDNA({
              widthProfile: [endScale, midEdge, 1.0, midEdge, endScale],
            });
          }}
        />
        <div style={styles.row}>
          <span style={styles.sliderLabel}>Terminals</span>
          <select
            value={dualStyleDNA.terminalStyle}
            onChange={(e) =>
              updateDualStyleDNA({ terminalStyle: e.target.value as StyleTerminalStyle })
            }
            style={styles.select}
          >
            <option value="rounded">Rounded</option>
            <option value="flat">Flat</option>
            <option value="chiseled">Chiseled</option>
            <option value="flared">Flared</option>
            <option value="serif">Serif</option>
          </select>
        </div>
      </section>

      {/* Structural Variants for Ambiguous Glyphs */}
      {selectedGlyph !== null && (() => {
        const ch = String.fromCodePoint(selectedGlyph);
        const structOpts = generateStructuralVariants(
          ch,
          dualStyleDNA,
          componentBank,
          project.metrics,
        );
        if (structOpts.length === 0) return null;
        return (
          <section style={styles.section}>
            <h4 style={styles.heading}>Structural Variants ({ch})</h4>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {structOpts.map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => applyStructuralVariant(opt.id)}
                  style={styles.catBtn}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>
        );
      })()}

      {/* Multi-Candidate Viewer */}
      <section style={styles.section}>
        <div style={styles.rowBetween}>
          <h4 style={styles.heading}>
            Candidates {selectedGlyph !== null ? `(${String.fromCodePoint(selectedGlyph)})` : ""}
          </h4>
          {selectedGlyph !== null && (
            <button
              onClick={() => regenerateSingleGlyph(selectedGlyph)}
              style={styles.smallBtn}
              disabled={currentGlyph?.locked}
            >
              ↻ Refresh
            </button>
          )}
        </div>

        {candidates.length === 0 ? (
          <p style={styles.empty}>
            Run <strong>Regenerate Unlocked Glyphs</strong> or click <strong>Refresh</strong> to compare candidates.
          </p>
        ) : (
          <div style={styles.candGrid}>
            {candidates.map((cand, idx) => {
              const pathD = contoursToSvgPath(cand.contours, project.metrics.ascender);
              const isApplied =
                currentGlyph &&
                currentGlyph.rulesApplied.join(",") === cand.rulesApplied.join(",") &&
                currentGlyph.confidence === cand.confidence;

              return (
                <div
                  key={idx}
                  style={{
                    ...styles.candCard,
                    borderColor: isApplied ? "#4caf50" : "#3a3a3a",
                  }}
                >
                  <svg viewBox="0 0 900 1000" style={styles.candSvg}>
                    <path d={pathD} fillRule="nonzero" fill="#e0e0e0" />
                  </svg>
                  <div style={styles.candMeta}>
                    <span style={styles.confBadge}>
                      {Math.round(cand.confidence * 100)}% conf
                    </span>
                    <span style={styles.ruleText} title={cand.rulesApplied.join(" | ")}>
                      {cand.rulesApplied[0] ?? cand.origin}
                    </span>
                  </div>
                  <div style={styles.candActions}>
                    <button
                      onClick={() => selectCandidate(cand.unicode, cand)}
                      style={styles.applyBtn}
                    >
                      {isApplied ? "✓ Active" : "Select"}
                    </button>
                    <button
                      onClick={() => {
                        selectCandidate(cand.unicode, cand);
                        if (!project.glyphs[cand.unicode.toString()]?.locked) {
                          toggleLockGlyph(cand.unicode);
                        }
                      }}
                      style={styles.smallBtn}
                      title="Select & Lock"
                    >
                      🔒
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Variants & OpenType Features (Stage 3) */}
      <section style={styles.section}>
        <div style={styles.rowBetween}>
          <h4 style={styles.heading}>Variants & OpenType (GSUB)</h4>
          {selectedGlyph !== null && currentGlyph && (
            <div style={{ display: "flex", gap: 4 }}>
              <button
                onClick={() => generateVariantsForGlyph(selectedGlyph, 2)}
                style={styles.smallBtn}
              >
                +2 Variants
              </button>
              {(currentGlyph.variants?.length ?? 0) > 0 && (
                <button
                  onClick={() => clearGlyphVariants(selectedGlyph)}
                  style={styles.smallBtn}
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>

        {currentGlyph?.variants && currentGlyph.variants.length > 0 && (
          <div style={styles.candGrid}>
            {currentGlyph.variants.map((v) => (
              <div key={v.id} style={styles.candCard}>
                <svg viewBox="0 0 900 1000" style={{ ...styles.candSvg, height: 64 }}>
                  <path d={contoursToSvgPath(v.contours, project.metrics.ascender)} fill="#ce93d8" />
                </svg>
                <span style={{ fontSize: 10, color: "#ce93d8", textAlign: "center" }}>{v.label}</span>
              </div>
            ))}
          </div>
        )}

        <SliderRow
          label="Variation"
          value={project.opentype?.variationIntensity ?? 0.45}
          min={0.05}
          max={1.0}
          step={0.05}
          onChange={(v) => updateOpenTypeConfig({ variationIntensity: v })}
        />

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 11, color: "#ccc" }}>
          <label>
            <input
              type="checkbox"
              checked={project.opentype?.enableStylisticAlternates ?? true}
              onChange={(e) => updateOpenTypeConfig({ enableStylisticAlternates: e.target.checked })}
            />{" "}
            salt/ss01
          </label>
          <label>
            <input
              type="checkbox"
              checked={project.opentype?.enableContextualAlternates ?? true}
              onChange={(e) => updateOpenTypeConfig({ enableContextualAlternates: e.target.checked })}
            />{" "}
            calt
          </label>
          <label>
            <input
              type="checkbox"
              checked={project.opentype?.enableLigatures ?? true}
              onChange={(e) => updateOpenTypeConfig({ enableLigatures: e.target.checked })}
            />{" "}
            liga
          </label>
        </div>

        <div style={styles.row}>
          <input
            value={ligaInput}
            onChange={(e) => setLigaInput(e.target.value)}
            maxLength={4}
            placeholder="fi"
            style={{ ...styles.select, width: 54, textAlign: "center" }}
          />
          <button
            onClick={() => addLigature(ligaInput)}
            style={{ ...styles.smallBtn, flex: 1 }}
            title="Build ligature from existing glyphs"
          >
            + Add Ligature
          </button>
        </div>

        {(project.opentype?.ligatures.length ?? 0) > 0 && (
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {project.opentype!.ligatures.map((l) => (
              <span
                key={l.id}
                style={{
                  fontSize: 10,
                  padding: "2px 6px",
                  backgroundColor: "#1a1a1a",
                  border: "1px solid #444",
                  borderRadius: 4,
                  color: "#ddd",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                {l.sequence}
                <button
                  onClick={() => removeLigature(l.id)}
                  style={{ background: "none", border: "none", color: "#888", cursor: "pointer", padding: 0 }}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step, unit = "", onChange }) => (
  <div style={styles.row}>
    <span style={styles.sliderLabel}>
      {label}: <strong>{Number(value.toFixed(2))}{unit}</strong>
    </span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      style={styles.slider}
    />
  </div>
);

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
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
  catGrid: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 },
  catBtn: {
    padding: "5px 4px",
    backgroundColor: "#1e1e1e",
    border: "1px solid #3a3a3a",
    borderRadius: 4,
    color: "#888",
    fontSize: 11,
    cursor: "pointer",
  },
  catBtnActive: {
    backgroundColor: "#1b5e20",
    borderColor: "#4caf50",
    color: "#fff",
    fontWeight: 600,
  },
  regenBtn: {
    padding: "7px 10px",
    backgroundColor: "#1565c0",
    border: "1px solid #42a5f5",
    borderRadius: 5,
    color: "#fff",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowBetween: { display: "flex", alignItems: "center", justifyContent: "space-between" },
  sliderLabel: { fontSize: 11, color: "#bbb", minWidth: 115 },
  slider: { flex: 1 },
  select: {
    padding: "4px 6px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#eee",
    fontSize: 11,
  },
  empty: { margin: 0, fontSize: 11, color: "#777" },
  candGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 },
  candCard: {
    backgroundColor: "#1c1c1c",
    border: "1px solid #3a3a3a",
    borderRadius: 6,
    padding: 6,
    display: "flex",
    flexDirection: "column",
    gap: 5,
  },
  candSvg: {
    width: "100%",
    height: 90,
    backgroundColor: "#141414",
    borderRadius: 4,
  },
  candMeta: { display: "flex", flexDirection: "column", gap: 2 },
  confBadge: { fontSize: 10, fontWeight: 700, color: "#64b5f6" },
  ruleText: {
    fontSize: 9,
    color: "#888",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  candActions: { display: "flex", gap: 4 },
  applyBtn: {
    flex: 1,
    padding: "4px 6px",
    backgroundColor: "#2e7d32",
    border: "1px solid #4caf50",
    borderRadius: 4,
    color: "#fff",
    fontSize: 11,
    cursor: "pointer",
  },
  smallBtn: {
    padding: "4px 7px",
    backgroundColor: "#2a2a2a",
    border: "1px solid #444",
    borderRadius: 4,
    color: "#ccc",
    fontSize: 11,
    cursor: "pointer",
  },
};
