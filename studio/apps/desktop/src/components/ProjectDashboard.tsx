import React, { useState } from "react";
import type { PFSProject } from "@pfs/schema";
import { useProjectStore } from "../stores/projectStore";

interface ProjectDashboardProps {
  onClose: () => void;
}

export const ProjectDashboard: React.FC<ProjectDashboardProps> = ({ onClose }) => {
  const project = useProjectStore((s) => s.project);
  const recentProjects = useProjectStore((s) => s.recentProjects);
  const createNewProject = useProjectStore((s) => s.createNewProject);
  const openProject = useProjectStore((s) => s.openProject);
  const loadRecentProject = useProjectStore((s) => s.loadRecentProject);
  const deleteRecentProject = useProjectStore((s) => s.deleteRecentProject);
  const updateMetadata = useProjectStore((s) => s.updateMetadata);
  const exportProjectJson = useProjectStore((s) => s.exportProjectJson);

  const [newFamily, setNewFamily] = useState("MyFont");
  const [newStyle, setNewStyle] = useState("Regular");
  const [error, setError] = useState<string | null>(null);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    createNewProject(newFamily.trim() || "UntitledFont", newStyle.trim() || "Regular");
    onClose();
  };

  const handleOpenFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.pfs.json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as PFSProject;
        if (!parsed.metadata || !parsed.glyphs || !parsed.metrics) {
          setError("Invalid .pfs.json project file.");
          return;
        }
        setError(null);
        openProject(parsed);
        onClose();
      } catch (err) {
        setError(`Failed to parse project file: ${String(err)}`);
      }
    };
    input.click();
  };

  const handleBackupDownload = () => {
    const json = exportProjectJson();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.metadata.familyName.replace(/\s+/g, "_")}.backup.pfs.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <h2 style={styles.title}>Project Dashboard & Metadata</h2>
          <button onClick={onClose} style={styles.closeBtn}>✕</button>
        </div>

        {error && <div style={styles.error}>{error}</div>}

        <div style={styles.columns}>
          {/* Left: Create & Open + Recent */}
          <div style={styles.col}>
            <section style={styles.section}>
              <h3 style={styles.sectionTitle}>Create New Project</h3>
              <form onSubmit={handleCreate} style={styles.form}>
                <input
                  value={newFamily}
                  onChange={(e) => setNewFamily(e.target.value)}
                  placeholder="Family Name"
                  style={styles.input}
                />
                <input
                  value={newStyle}
                  onChange={(e) => setNewStyle(e.target.value)}
                  placeholder="Style (Regular, Bold...)"
                  style={styles.input}
                />
                <div style={styles.row}>
                  <button type="submit" style={{ ...styles.btn, ...styles.primaryBtn }}>
                    + Create Project
                  </button>
                  <button type="button" onClick={handleOpenFile} style={styles.btn}>
                    📂 Open .pfs.json
                  </button>
                </div>
              </form>
            </section>

            <section style={styles.section}>
              <h3 style={styles.sectionTitle}>Recent Projects (Local Autosave)</h3>
              {recentProjects.length === 0 ? (
                <p style={styles.empty}>No saved projects yet.</p>
              ) : (
                <div style={styles.recentList}>
                  {recentProjects.map((item) => {
                    const isCurrent = item.projectId === project.projectId;
                    return (
                      <div
                        key={item.projectId}
                        style={{
                          ...styles.recentItem,
                          borderColor: isCurrent ? "#4caf50" : "#333",
                        }}
                      >
                        <div
                          style={styles.recentInfo}
                          onClick={() => {
                            loadRecentProject(item.projectId);
                            onClose();
                          }}
                        >
                          <div style={styles.recentName}>
                            {item.familyName} <span style={styles.recentStyle}>{item.styleName}</span>
                          </div>
                          <div style={styles.recentMeta}>
                            {item.glyphCount} glyphs · {new Date(item.updatedAt).toLocaleString()}
                          </div>
                        </div>
                        {!isCurrent && (
                          <button
                            onClick={() => deleteRecentProject(item.projectId)}
                            style={styles.delBtn}
                            title="Remove from recent"
                          >
                            🗑
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Right: Current Project Metadata & Backup */}
          <div style={styles.col}>
            <section style={styles.section}>
              <h3 style={styles.sectionTitle}>Current Font Metadata</h3>
              <div style={styles.fieldGroup}>
                <label style={styles.label}>Family Name</label>
                <input
                  value={project.metadata.familyName}
                  onChange={(e) => updateMetadata({ familyName: e.target.value })}
                  style={styles.input}
                />
              </div>
              <div style={styles.fieldGroup}>
                <label style={styles.label}>Style Name</label>
                <input
                  value={project.metadata.styleName}
                  onChange={(e) => updateMetadata({ styleName: e.target.value })}
                  style={styles.input}
                />
              </div>
              <div style={styles.fieldGroup}>
                <label style={styles.label}>Version</label>
                <input
                  value={project.metadata.version}
                  onChange={(e) => updateMetadata({ version: e.target.value })}
                  style={styles.input}
                />
              </div>
              <div style={styles.fieldGroup}>
                <label style={styles.label}>Designer</label>
                <input
                  value={project.metadata.designer}
                  onChange={(e) => updateMetadata({ designer: e.target.value })}
                  placeholder="Your name"
                  style={styles.input}
                />
              </div>
              <div style={styles.fieldGroup}>
                <label style={styles.label}>Copyright</label>
                <input
                  value={project.metadata.copyright}
                  onChange={(e) => updateMetadata({ copyright: e.target.value })}
                  placeholder="© 2026 ..."
                  style={styles.input}
                />
              </div>
              <button onClick={handleBackupDownload} style={styles.btn}>
                💾 Download Backup (.pfs.json)
              </button>
            </section>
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
    backgroundColor: "rgba(0,0,0,0.7)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
    padding: 20,
  },
  modal: {
    width: "100%",
    maxWidth: 820,
    maxHeight: "90vh",
    backgroundColor: "#1e1e1e",
    border: "1px solid #3a3a3a",
    borderRadius: 10,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxShadow: "0 16px 48px rgba(0,0,0,0.6)",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "12px 18px",
    borderBottom: "1px solid #333",
  },
  title: { margin: 0, fontSize: 16, fontWeight: 600, color: "#fff" },
  closeBtn: {
    background: "none",
    border: "none",
    color: "#aaa",
    fontSize: 18,
    cursor: "pointer",
  },
  error: {
    margin: "10px 18px 0",
    padding: "8px 12px",
    backgroundColor: "rgba(244,67,54,0.15)",
    border: "1px solid #f44336",
    borderRadius: 6,
    color: "#ff8a80",
    fontSize: 12,
  },
  columns: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 16,
    padding: 18,
    overflowY: "auto",
  },
  col: { display: "flex", flexDirection: "column", gap: 16 },
  section: {
    backgroundColor: "#252525",
    border: "1px solid #333",
    borderRadius: 8,
    padding: 14,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 12,
    textTransform: "uppercase",
    letterSpacing: 0.8,
    color: "#999",
  },
  form: { display: "flex", flexDirection: "column", gap: 8 },
  row: { display: "flex", gap: 8 },
  fieldGroup: { display: "flex", flexDirection: "column", gap: 4 },
  label: { fontSize: 11, color: "#aaa" },
  input: {
    padding: "7px 10px",
    backgroundColor: "#1a1a1a",
    border: "1px solid #444",
    borderRadius: 5,
    color: "#eee",
    fontSize: 13,
    outline: "none",
  },
  btn: {
    flex: 1,
    padding: "8px 12px",
    backgroundColor: "#2f2f2f",
    border: "1px solid #555",
    borderRadius: 6,
    color: "#ddd",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  primaryBtn: {
    backgroundColor: "#1b5e20",
    borderColor: "#4caf50",
    color: "#fff",
  },
  empty: { margin: 0, fontSize: 12, color: "#666" },
  recentList: { display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" },
  recentItem: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "8px 10px",
    backgroundColor: "#1c1c1c",
    border: "1px solid #333",
    borderRadius: 6,
    cursor: "pointer",
  },
  recentInfo: { flex: 1 },
  recentName: { fontSize: 13, fontWeight: 600, color: "#eee" },
  recentStyle: { fontSize: 11, fontWeight: 400, color: "#888", marginLeft: 4 },
  recentMeta: { fontSize: 10, color: "#777", marginTop: 2 },
  delBtn: {
    background: "none",
    border: "none",
    color: "#888",
    cursor: "pointer",
    fontSize: 13,
    padding: 4,
  },
};
