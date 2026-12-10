import React, { useState } from "react";
import type { GlyphOrigin } from "@pfs/schema";
import { useProjectStore } from "../stores/projectStore";

type GlyphCategory = "upper" | "lower" | "digits" | "punct";

const CHAR_SETS: Record<GlyphCategory, { label: string; chars: string }> = {
  upper: { label: "A–Z", chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
  lower: { label: "a–z", chars: "abcdefghijklmnopqrstuvwxyz" },
  digits: { label: "0–9", chars: "0123456789" },
  punct: { label: "Sym", chars: ".,!?;:-_'\"()[]{}/@#$%&*+=" },
};

function getGlyphColor(origin: GlyphOrigin | undefined, confidence?: number): string {
  if (!origin) return "#444";
  switch (origin) {
    case "user_drawn":
    case "user_corrected":
      return "#4caf50";
    case "reconstructed_geometric":
    case "reconstructed_interpolated":
    case "reconstructed_extrapolated":
      return confidence !== undefined && confidence < 0.6 ? "#ff9800" : "#2196f3";
    case "user_imported":
      return "#9c27b0";
    default:
      return "#444";
  }
}

export const GlyphGrid: React.FC = () => {
  const [category, setCategory] = useState<GlyphCategory>("upper");
  const selectedGlyph = useProjectStore((s) => s.selectedGlyph);
  const glyphs = useProjectStore((s) => s.project.glyphs);
  const selectGlyph = useProjectStore((s) => s.selectGlyph);

  const items = Array.from(CHAR_SETS[category].chars).map((char) => ({
    unicode: char.codePointAt(0)!,
    char,
  }));

  return (
    <div style={styles.container}>
      <div style={styles.headerRow}>
        <h3 style={styles.heading}>Glyphs</h3>
        <span style={styles.countBadge}>{Object.keys(glyphs).length}</span>
      </div>

      {/* Category tabs */}
      <div style={styles.tabs}>
        {(Object.keys(CHAR_SETS) as GlyphCategory[]).map((cat) => (
          <button
            key={cat}
            onClick={() => setCategory(cat)}
            style={{
              ...styles.tab,
              ...(category === cat ? styles.tabActive : {}),
            }}
          >
            {CHAR_SETS[cat].label}
          </button>
        ))}
      </div>

      <div style={styles.grid}>
        {items.map(({ unicode, char }) => {
          const glyph = glyphs[unicode.toString()];
          const isSelected = selectedGlyph === unicode;
          const borderColor = getGlyphColor(glyph?.origin, glyph?.confidence);
          const hasContours = glyph && glyph.contours.length > 0;
          const needsReview =
            glyph &&
            glyph.origin.startsWith("reconstructed") &&
            glyph.confidence < 0.6;

          return (
            <div
              key={unicode}
              onClick={() => selectGlyph(unicode)}
              style={{
                ...styles.cell,
                borderColor: isSelected ? "#fff" : borderColor,
                backgroundColor: isSelected ? "#3a3a3a" : "#2a2a2a",
                boxShadow: isSelected ? "0 0 0 2px #fff" : "none",
              }}
              title={
                glyph
                  ? `${char} — ${glyph.origin} (${Math.round(glyph.confidence * 100)}%)${glyph.locked ? " [LOCKED]" : ""}`
                  : `${char} — missing`
              }
            >
              <span
                style={{
                  ...styles.charLabel,
                  color: hasContours ? "#fff" : "#666",
                }}
              >
                {char}
              </span>
              {glyph?.locked && (
                <span style={styles.lockBadge} title="Locked">🔒</span>
              )}
              {glyph && glyph.origin !== "user_drawn" && glyph.confidence > 0 && (
                <span
                  style={{
                    ...styles.badge,
                    backgroundColor: needsReview
                      ? "rgba(255,152,0,0.8)"
                      : "rgba(33,150,243,0.75)",
                  }}
                >
                  {Math.round(glyph.confidence * 100)}%
                </span>
              )}
              <span
                style={{
                  ...styles.dot,
                  backgroundColor: borderColor,
                }}
              />
            </div>
          );
        })}
      </div>

      <div style={styles.legend}>
        <LegendItem color="#4caf50" label="Drawn" />
        <LegendItem color="#2196f3" label="Generated" />
        <LegendItem color="#ff9800" label="Review" />
        <LegendItem color="#444" label="Missing" />
      </div>
    </div>
  );
};

const LegendItem: React.FC<{ color: string; label: string }> = ({
  color,
  label,
}) => (
  <div style={styles.legendItem}>
    <span style={{ ...styles.legendDot, backgroundColor: color }} />
    <span style={styles.legendLabel}>{label}</span>
  </div>
);

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 12,
    height: "100%",
    overflow: "auto",
  },
  headerRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  heading: {
    margin: 0,
    fontSize: 14,
    fontWeight: 600,
    color: "#ccc",
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  countBadge: {
    fontSize: 11,
    color: "#aaa",
    backgroundColor: "#2d2d2d",
    padding: "2px 6px",
    borderRadius: 10,
  },
  tabs: {
    display: "grid",
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: 4,
  },
  tab: {
    padding: "4px 2px",
    backgroundColor: "#242424",
    border: "1px solid #333",
    borderRadius: 4,
    color: "#888",
    fontSize: 11,
    cursor: "pointer",
  },
  tabActive: {
    backgroundColor: "#333",
    borderColor: "#666",
    color: "#fff",
    fontWeight: 600,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: 6,
  },
  cell: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    aspectRatio: "1",
    borderRadius: 6,
    border: "2px solid",
    cursor: "pointer",
    transition: "all 0.15s ease",
    minWidth: 40,
  },
  charLabel: {
    fontSize: 20,
    fontWeight: 700,
    fontFamily: "system-ui, sans-serif",
    userSelect: "none",
  },
  lockBadge: {
    position: "absolute",
    top: 2,
    left: 2,
    fontSize: 9,
    lineHeight: 1,
  },
  badge: {
    position: "absolute",
    top: 2,
    right: 2,
    fontSize: 8,
    fontWeight: 600,
    color: "#fff",
    padding: "1px 3px",
    borderRadius: 3,
  },
  dot: {
    position: "absolute",
    bottom: 3,
    left: "50%",
    transform: "translateX(-50%)",
    width: 6,
    height: 6,
    borderRadius: "50%",
  },
  legend: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
    marginTop: "auto",
    paddingTop: 8,
    borderTop: "1px solid #333",
  },
  legendItem: {
    display: "flex",
    alignItems: "center",
    gap: 4,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: "50%",
  },
  legendLabel: {
    fontSize: 10,
    color: "#888",
  },
};
