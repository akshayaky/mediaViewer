import React, { useState, useEffect } from "react";
import { compileFont, type BrowserFontFormat } from "@pfs/logo-engine";
import { useProjectStore } from "../stores/projectStore";

interface ToolbarProps {
  onOpenDashboard: () => void;
  onOpenImageImport: () => void;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  onOpenDashboard,
  onOpenImageImport,
}) => {
  const project = useProjectStore((s) => s.project);
  const familyName = project.metadata.familyName;
  const styleName = project.metadata.styleName;
  const setFamilyName = useProjectStore((s) => s.setFamilyName);
  const reconstructAll = useProjectStore((s) => s.reconstructAll);
  const exportProjectJson = useProjectStore((s) => s.exportProjectJson);
  const loadFontUrl = useProjectStore((s) => s.loadFontUrl);
  const clearFontUrl = useProjectStore((s) => s.clearFontUrl);
  const glyphs = project.glyphs;
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const canUndo = useProjectStore((s) => s.past.length > 0);
  const canRedo = useProjectStore((s) => s.future.length > 0);
  const lastSavedAt = useProjectStore((s) => s.lastSavedAt);

  const [isEditing, setIsEditing] = useState(false);
  const [nameInput, setNameInput] = useState(familyName);
  const [exportFormat, setExportFormat] = useState<BrowserFontFormat>("ttf");
  const [isExporting, setIsExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo]);

  const glyphCount = Object.keys(glyphs).length;
  const drawnCount = Object.values(glyphs).filter(
    (g) => g.origin === "user_drawn" || g.origin === "user_corrected",
  ).length;

  const handleNameSubmit = () => {
    setFamilyName(nameInput.trim() || "Untitled");
    setIsEditing(false);
  };

  const handleDownloadJson = () => {
    const json = exportProjectJson();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${familyName.replace(/\s+/g, "_")}.pfs.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportFont = async () => {
    setIsExporting(true);
    setExportNote(null);
    try {
      const res = await compileFont(project, exportFormat);
      const blob = new Blob([res.bytes.slice().buffer], { type: res.mimeType });
      const filename = res.filename;

      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = filename;
      a.click();

      if (exportFormat !== "svg") {
        clearFontUrl();
        loadFontUrl(downloadUrl);
      } else {
        URL.revokeObjectURL(downloadUrl);
      }
      const warnSuffix =
        res.validation.unsupportedFeatures.length > 0
          ? ` (${res.validation.unsupportedFeatures[0]})`
          : "";
      setExportNote(`Exported ${filename}${warnSuffix}`);
    } catch (err) {
      console.error("Font compilation failed:", err);
      setExportNote(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div style={styles.toolbar}>
      {/* Left: Logo, Dashboard, Project Name */}
      <div style={styles.left}>
        <span style={styles.logo}>⬡ PFS</span>
        <button onClick={onOpenDashboard} style={styles.btn} title="Projects & Metadata">
          📁 Projects
        </button>
        {isEditing ? (
          <input
            autoFocus
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            onBlur={handleNameSubmit}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleNameSubmit();
              if (e.key === "Escape") {
                setNameInput(familyName);
                setIsEditing(false);
              }
            }}
            style={styles.nameInput}
          />
        ) : (
          <span
            style={styles.familyName}
            onClick={() => {
              setNameInput(familyName);
              setIsEditing(true);
            }}
            title="Click to rename"
          >
            {familyName} <span style={styles.styleBadge}>{styleName}</span>
          </span>
        )}
      </div>

      {/* Center: History & Status */}
      <div style={styles.center}>
        <button
          onClick={undo}
          disabled={!canUndo}
          style={{ ...styles.iconBtn, opacity: canUndo ? 1 : 0.4 }}
          title="Undo (Ctrl+Z)"
        >
          ↩
        </button>
        <button
          onClick={redo}
          disabled={!canRedo}
          style={{ ...styles.iconBtn, opacity: canRedo ? 1 : 0.4 }}
          title="Redo (Ctrl+Y)"
        >
          ↪
        </button>
        <span style={styles.stat}>
          {drawnCount} drawn · {glyphCount} total
          {lastSavedAt ? ` · Saved ${lastSavedAt}` : ""}
          {exportNote ? ` · ${exportNote}` : ""}
        </span>
      </div>

      {/* Right: Reconstruct & Export */}
      <div style={styles.right}>
        <button onClick={onOpenImageImport} style={styles.btn} title="Import image or logo">
          🖼 Import
        </button>
        <button onClick={() => reconstructAll(["upper"])} style={styles.btn}>
          🔄 Reconstruct A–Z
        </button>
        <button
          onClick={handleDownloadJson}
          style={styles.btn}
          title="Save editable .pfs.json project file"
        >
          📄 .pfs.json
        </button>
        <select
          value={exportFormat}
          onChange={(e) => setExportFormat(e.target.value as BrowserFontFormat)}
          style={styles.select}
          title="Target font format"
        >
          <option value="ttf">TTF</option>
          <option value="woff2">WOFF2</option>
          <option value="woff">WOFF</option>
          <option value="svg">SVG</option>
        </select>
        <button
          onClick={() => void handleExportFont()}
          disabled={isExporting || glyphCount === 0}
          style={{ ...styles.btn, ...styles.exportBtn, opacity: isExporting || glyphCount === 0 ? 0.6 : 1 }}
          title={`Compile & download ${exportFormat.toUpperCase()} font`}
        >
          {isExporting ? "⏳ Compiling…" : `⬇ Export ${exportFormat.toUpperCase()}`}
        </button>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "8px 16px",
    backgroundColor: "#1e1e1e",
    borderBottom: "1px solid #333",
    minHeight: 48,
    gap: 12,
  },
  left: { display: "flex", alignItems: "center", gap: 10 },
  logo: { fontSize: 18, fontWeight: 800, color: "#4caf50" },
  familyName: {
    fontSize: 15,
    fontWeight: 600,
    color: "#ddd",
    cursor: "pointer",
    padding: "4px 8px",
    borderRadius: 4,
  },
  styleBadge: { fontSize: 11, fontWeight: 400, color: "#888" },
  nameInput: {
    fontSize: 15,
    fontWeight: 600,
    color: "#fff",
    backgroundColor: "#333",
    border: "1px solid #666",
    borderRadius: 4,
    padding: "4px 8px",
    outline: "none",
    width: 160,
  },
  center: { display: "flex", alignItems: "center", gap: 6 },
  iconBtn: {
    padding: "4px 8px",
    border: "1px solid #444",
    borderRadius: 4,
    backgroundColor: "#2a2a2a",
    color: "#ddd",
    cursor: "pointer",
    fontSize: 13,
  },
  stat: { fontSize: 12, color: "#888", marginLeft: 4 },
  right: { display: "flex", alignItems: "center", gap: 6 },
  select: {
    padding: "6px 8px",
    border: "1px solid #555",
    borderRadius: 6,
    backgroundColor: "#252525",
    color: "#ddd",
    fontSize: 12,
  },
  btn: {
    padding: "6px 10px",
    border: "1px solid #555",
    borderRadius: 6,
    backgroundColor: "#2a2a2a",
    color: "#ccc",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  exportBtn: {
    backgroundColor: "#1a237e",
    borderColor: "#5c6bc0",
    color: "#e8eaf6",
  },
};
