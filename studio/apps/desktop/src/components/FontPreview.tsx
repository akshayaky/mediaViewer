import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  matchFontsToStyleDNA,
  loadMatchedGoogleFont,
  type MatchedFontCandidate,
} from "@pfs/media-integration";
import type { VectorContour } from "@pfs/schema";
import { compileFont } from "@pfs/logo-engine";
import { useProjectStore } from "../stores/projectStore";

const PRESETS = [
  { label: "Heading", text: "Overview & Synopsis" },
  { label: "A–Z", text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
  { label: "Hello", text: "HELLO WORLD" },
  { label: "Pangram", text: "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG" },
  { label: "a–z 0–9", text: "abcdefghijklmnopqrstuvwxyz 0123456789" },
];

function contoursToPath(contours: readonly VectorContour[], ascender: number): string {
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

export const FontPreview: React.FC = () => {
  const [previewText, setPreviewText] = useState("HELLO WORLD");
  const [fontSize, setFontSize] = useState(48);
  const [tracking, setTracking] = useState(0);
  const [lineHeight, setLineHeight] = useState(1.4);
  const [previewMode, setPreviewMode] = useState<"live" | "compiled" | "matched">("live");
  const [genreHint, setGenreHint] = useState<string>("");
  const [useParametric, setUseParametric] = useState<boolean>(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [fontLoaded, setFontLoaded] = useState(false);
  const [isCompiling, setIsCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const fontFaceRef = useRef<FontFace | null>(null);

  const project = useProjectStore((s) => s.project);
  const dualStyleDNA = useProjectStore((s) => s.dualStyleDNA);
  const fontUrl = useProjectStore((s) => s.fontUrl);
  const loadFontUrl = useProjectStore((s) => s.loadFontUrl);
  const clearFontUrl = useProjectStore((s) => s.clearFontUrl);
  const glyphs = project.glyphs;
  const familyName = project.metadata.familyName;

  const totalSlots = 26;
  const userDrawn = Object.values(glyphs).filter(
    (g) => g.origin === "user_drawn" || g.origin === "user_corrected",
  ).length;
  const reconstructed = Object.values(glyphs).filter((g) =>
    g.origin.startsWith("reconstructed"),
  ).length;
  const totalGlyphs = Object.keys(glyphs).length;
  const coverage = Math.min(100, Math.round((totalGlyphs / totalSlots) * 100));

  useEffect(() => {
    if (!fontUrl) {
      setFontLoaded(false);
      return;
    }

    const fontFamily = "PFSPreview";
    if (fontFaceRef.current) {
      document.fonts.delete(fontFaceRef.current);
      fontFaceRef.current = null;
    }

    const face = new FontFace(fontFamily, `url(${fontUrl})`);
    fontFaceRef.current = face;

    face
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        setFontLoaded(true);
        setPreviewMode("compiled");
      })
      .catch((err) => {
        console.error("Failed to load font:", err);
        setFontLoaded(false);
      });

    return () => {
      if (fontFaceRef.current) {
        document.fonts.delete(fontFaceRef.current);
        fontFaceRef.current = null;
      }
    };
  }, [fontUrl]);

  const handleCompileLiveTtf = async () => {
    setIsCompiling(true);
    setCompileError(null);
    try {
      const res = await compileFont(project, "ttf");
      const blob = new Blob([res.bytes.slice().buffer], { type: res.mimeType });
      clearFontUrl();
      loadFontUrl(URL.createObjectURL(blob));
    } catch (err) {
      setCompileError(String(err));
    } finally {
      setIsCompiling(false);
    }
  };

  const handleLoadTTF = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ttf,.otf,.woff,.woff2";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      clearFontUrl();
      loadFontUrl(URL.createObjectURL(file));
    };
    input.click();
  };

  const matchedFonts: MatchedFontCandidate[] = useMemo(
    () =>
      matchFontsToStyleDNA(dualStyleDNA, {
        limit: 5,
        genreHint: genreHint || undefined,
        applyParametricTransfer: useParametric,
      }),
    [dualStyleDNA, genreHint, useParametric],
  );

  useEffect(() => {
    if (previewMode !== "matched") return;
    for (const cand of matchedFonts) {
      loadMatchedGoogleFont(cand);
    }
  }, [previewMode, matchedFonts]);

  const handleCopyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    });
  };

  // Render live vector glyphs directly from project.glyphs
  const upm = project.metrics.unitsPerEm || 1000;
  const asc = project.metrics.ascender || 800;
  const desc = project.metrics.descender || -200;
  const totalHeight = Math.max(1, asc - desc);

  return (
    <div style={styles.container}>
      <div style={styles.stats}>
        <StatBadge label="Drawn" value={userDrawn} color="#4caf50" />
        <StatBadge label="Generated" value={reconstructed} color="#2196f3" />
        <StatBadge label="A–Z Cov" value={`${coverage}%`} color="#ff9800" />
      </div>

      {/* Mode toggle: Live Vectors vs Compiled TTF */}
      <div style={styles.modeTabs}>
        <button
          onClick={() => setPreviewMode("live")}
          style={{
            ...styles.modeTab,
            ...(previewMode === "live" ? styles.modeTabActive : {}),
          }}
        >
          Live Glyphs
        </button>
        <button
          onClick={() => setPreviewMode("compiled")}
          style={{
            ...styles.modeTab,
            ...(previewMode === "compiled" ? styles.modeTabActive : {}),
          }}
        >
          Compiled TTF {fontLoaded ? "✓" : ""}
        </button>
        <button
          onClick={() => setPreviewMode("matched")}
          style={{
            ...styles.modeTab,
            ...(previewMode === "matched" ? styles.modeTabActive : {}),
          }}
          title="Closest open-source Google Fonts matched to your extracted StyleDNA"
        >
          Matched Fonts
        </button>
      </div>

      <div style={styles.presets}>
        {PRESETS.map((p) => (
          <button
            key={p.label}
            onClick={() => setPreviewText(p.text)}
            style={styles.presetBtn}
          >
            {p.label}
          </button>
        ))}
      </div>

      <input
        type="text"
        value={previewText}
        onChange={(e) => setPreviewText(e.target.value)}
        style={styles.input}
        placeholder="Type preview text…"
      />

      <div style={styles.sliderRow}>
        <label style={styles.sliderLabel}>Size: {fontSize}px</label>
        <input
          type="range"
          min={16}
          max={120}
          value={fontSize}
          onChange={(e) => setFontSize(Number(e.target.value))}
          style={styles.slider}
        />
      </div>

      <div style={styles.sliderRow}>
        <label style={styles.sliderLabel}>Track: {tracking}px</label>
        <input
          type="range"
          min={-10}
          max={40}
          value={tracking}
          onChange={(e) => setTracking(Number(e.target.value))}
          style={styles.slider}
        />
      </div>

      <div style={styles.sliderRow}>
        <label style={styles.sliderLabel}>Line: {lineHeight.toFixed(1)}</label>
        <input
          type="range"
          min={0.9}
          max={2.4}
          step={0.1}
          value={lineHeight}
          onChange={(e) => setLineHeight(Number(e.target.value))}
          style={styles.slider}
        />
      </div>

      <div style={styles.previewArea}>
        {previewMode === "live" ? (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-end",
              rowGap: `${Math.round(fontSize * (lineHeight - 1))}px`,
            }}
          >
            {Array.from(previewText).map((ch, idx) => {
              if (ch === " ") {
                return (
                  <span
                    key={idx}
                    style={{
                      display: "inline-block",
                      width: `${Math.max(6, fontSize * 0.36 + tracking)}px`,
                      height: `${fontSize}px`,
                    }}
                  />
                );
              }
              const code = ch.codePointAt(0)!;
              const glyph = glyphs[code.toString()];
              const prevChar = idx > 0 ? previewText[idx - 1] : null;
              const kern = prevChar ? project.kerningPairs[`${prevChar},${ch}`] ?? 0 : 0;
              const kernPx = (kern / upm) * fontSize;

              if (!glyph || glyph.contours.length === 0) {
                return (
                  <span
                    key={idx}
                    title={`Missing glyph: ${ch}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: `${Math.round(fontSize * 0.72)}px`,
                      color: "#555",
                      border: "1px dashed #3a3a3a",
                      borderRadius: 3,
                      minWidth: `${Math.round(fontSize * 0.55)}px`,
                      height: `${fontSize}px`,
                      marginLeft: `${kernPx}px`,
                      marginRight: `${tracking}px`,
                    }}
                  >
                    {ch}
                  </span>
                );
              }

              const adv = glyph.metrics.advanceWidth || 500;
              const pxW = (adv / totalHeight) * fontSize;
              const d = contoursToPath(glyph.contours, asc);
              const fill = glyph.origin.startsWith("reconstructed") ? "#90caf9" : "#f5f5f5";

              return (
                <svg
                  key={idx}
                  viewBox={`0 0 ${adv} ${totalHeight}`}
                  style={{
                    width: `${pxW}px`,
                    height: `${fontSize}px`,
                    marginLeft: `${kernPx}px`,
                    marginRight: `${tracking}px`,
                    overflow: "visible",
                    flexShrink: 0,
                  }}
                >
                  <path d={d} fill={fill} />
                </svg>
              );
            })}
          </div>
        ) : previewMode === "matched" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontSize: 11, color: "#9aa0a6" }}>
                DNA: <strong>{Math.round(dualStyleDNA.baseWeight)}u</strong> ·{" "}
                <strong>{dualStyleDNA.contrastRatio.toFixed(2)}x</strong> contrast ·{" "}
                <strong>{dualStyleDNA.aspectRatio.toFixed(2)}</strong> aspect ·{" "}
                <strong>{dualStyleDNA.terminalStyle}</strong>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <select
                  value={genreHint}
                  onChange={(e) => setGenreHint(e.target.value)}
                  style={{
                    background: "#262626",
                    color: "#e0e0e0",
                    border: "1px solid #444",
                    borderRadius: 4,
                    padding: "2px 6px",
                    fontSize: 11,
                  }}
                >
                  <option value="">All genres</option>
                  <option value="sci-fi">Sci-Fi</option>
                  <option value="horror">Horror</option>
                  <option value="thriller">Thriller</option>
                  <option value="drama">Drama</option>
                  <option value="action">Action</option>
                  <option value="animation">Animation</option>
                  <option value="comedy">Comedy</option>
                  <option value="fantasy">Fantasy</option>
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#ccc", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={useParametric}
                    onChange={(e) => setUseParametric(e.target.checked)}
                  />
                  Stretch/Slant
                </label>
              </div>
            </div>

            {matchedFonts.map((cand) => {
              const cssKey = `css-${cand.font.family}`;
              const jsonKey = `json-${cand.font.family}`;
              const mediaPayload = JSON.stringify(
                {
                  renderMode: "matched_font",
                  matchedFont: {
                    family: cand.font.family,
                    cssUrl: cand.googleFontsCssUrl,
                    fontWeight: cand.recommendedCss.fontWeight,
                    fontStyle: cand.recommendedCss.fontStyle,
                    letterSpacing: cand.recommendedCss.letterSpacing,
                    ...(cand.recommendedCss.transform
                      ? { transform: cand.recommendedCss.transform }
                      : {}),
                  },
                },
                null,
                2,
              );
              return (
                <div
                  key={cand.font.family}
                  style={{
                    background: "#161616",
                    border: "1px solid #2e2e2e",
                    borderRadius: 6,
                    padding: "8px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: "#f1f3f4" }}>
                        {cand.font.family}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "1px 6px",
                          borderRadius: 10,
                          background: cand.score >= 75 ? "#1b5e20" : cand.score >= 55 ? "#e65100" : "#37474f",
                          color: "#fff",
                        }}
                      >
                        {cand.score}%
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        onClick={() => handleCopyText(cssKey, cand.cssSnippet)}
                        style={styles.presetBtn}
                      >
                        {copiedId === cssKey ? "Copied CSS" : "Copy CSS"}
                      </button>
                      <button
                        onClick={() => handleCopyText(jsonKey, mediaPayload)}
                        style={styles.presetBtn}
                      >
                        {copiedId === jsonKey ? "Copied JSON" : "Copy JSON"}
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: 10, color: "#888" }}>
                    {cand.reasons.join(" · ")}
                  </div>
                  <div style={{ overflow: "hidden", padding: "4px 0" }}>
                    <div
                      style={{
                        fontFamily: cand.recommendedCss.fontFamily,
                        fontWeight: cand.recommendedCss.fontWeight,
                        fontStyle: cand.recommendedCss.fontStyle,
                        letterSpacing: tracking !== 0 ? `${tracking}px` : cand.recommendedCss.letterSpacing,
                        transform: cand.recommendedCss.transform,
                        transformOrigin: "left center",
                        fontSize: `${Math.min(54, Math.max(20, fontSize * 0.72))}px`,
                        lineHeight: 1.15,
                        color: "#ffffff",
                        whiteSpace: "nowrap",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {previewText || "HELLO WORLD"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <>
            <p
              style={{
                fontFamily: fontLoaded ? "PFSPreview, monospace" : "monospace",
                fontSize: `${fontSize}px`,
                letterSpacing: `${tracking}px`,
                lineHeight,
                color: fontLoaded ? "#fff" : "#555",
                wordBreak: "break-word",
                margin: 0,
              }}
            >
              {previewText || "Type something above…"}
            </p>
            {!fontLoaded && (
              <p style={styles.placeholder}>
                Click &ldquo;Compile &amp; Preview TTF&rdquo; below to render the compiled font file
              </p>
            )}
          </>
        )}
      </div>

      <div style={styles.btnRow}>
        <button
          onClick={() => void handleCompileLiveTtf()}
          disabled={isCompiling || totalGlyphs === 0}
          style={{ ...styles.loadBtn, ...styles.compileBtn }}
        >
          {isCompiling ? "⏳ Compiling…" : "⚡ Compile & Preview TTF"}
        </button>
        <button onClick={handleLoadTTF} style={styles.loadBtn} title="Load external .ttf/.woff2">
          📂
        </button>
      </div>

      {compileError && (
        <p style={{ margin: 0, fontSize: 10, color: "#ff8a80" }}>{compileError}</p>
      )}
      {fontLoaded && (
        <p style={styles.fontInfo}>
          ✓ Compiled font active: <strong>{familyName}</strong>
        </p>
      )}
    </div>
  );
};

const StatBadge: React.FC<{
  label: string;
  value: number | string;
  color: string;
}> = ({ label, value, color }) => (
  <div style={styles.statBadge}>
    <span style={{ ...styles.statValue, color }}>{value}</span>
    <span style={styles.statLabel}>{label}</span>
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
  stats: { display: "flex", gap: 8 },
  statBadge: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    flex: 1,
    padding: "6px 4px",
    backgroundColor: "#2a2a2a",
    borderRadius: 6,
    border: "1px solid #333",
  },
  statValue: { fontSize: 18, fontWeight: 700 },
  statLabel: { fontSize: 10, color: "#888", textTransform: "uppercase" },
  modeTabs: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 },
  modeTab: {
    padding: "5px 6px",
    backgroundColor: "#242424",
    border: "1px solid #3a3a3a",
    borderRadius: 4,
    color: "#888",
    fontSize: 11,
    cursor: "pointer",
  },
  modeTabActive: {
    backgroundColor: "#2e3b4e",
    borderColor: "#64b5f6",
    color: "#fff",
    fontWeight: 600,
  },
  presets: { display: "flex", gap: 4, flexWrap: "wrap" },
  presetBtn: {
    flex: 1,
    padding: "4px 6px",
    backgroundColor: "#242424",
    border: "1px solid #3a3a3a",
    borderRadius: 4,
    color: "#aaa",
    fontSize: 11,
    cursor: "pointer",
  },
  input: {
    width: "100%",
    padding: "8px 10px",
    backgroundColor: "#2a2a2a",
    border: "1px solid #444",
    borderRadius: 6,
    color: "#eee",
    fontSize: 14,
    outline: "none",
    boxSizing: "border-box",
  },
  sliderRow: { display: "flex", alignItems: "center", gap: 8 },
  sliderLabel: { fontSize: 11, color: "#888", minWidth: 74 },
  slider: { flex: 1 },
  previewArea: {
    flex: 1,
    minHeight: 150,
    backgroundColor: "#1a1a1a",
    border: "1px solid #333",
    borderRadius: 6,
    padding: 14,
    overflowY: "auto",
  },
  placeholder: { fontSize: 11, color: "#666", marginTop: 12, fontStyle: "italic" },
  btnRow: { display: "flex", gap: 6 },
  loadBtn: {
    padding: "8px 12px",
    backgroundColor: "#2a2a2a",
    border: "1px solid #555",
    borderRadius: 6,
    color: "#ccc",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  compileBtn: {
    flex: 1,
    backgroundColor: "#1b5e20",
    borderColor: "#4caf50",
    color: "#fff",
  },
  fontInfo: { margin: 0, fontSize: 11, color: "#4caf50", textAlign: "center" },
};
