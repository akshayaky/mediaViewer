import React, { useState } from "react";
import { GlyphGrid } from "./components/GlyphGrid";
import { DrawingCanvas } from "./components/DrawingCanvas";
import { FontPreview } from "./components/FontPreview";
import { MetricsPanel } from "./components/MetricsPanel";
import { ReconstructionStudio } from "./components/ReconstructionStudio";
import { Toolbar } from "./components/Toolbar";
import { ProjectDashboard } from "./components/ProjectDashboard";
import { ImageImportModal } from "./components/ImageImportModal";

type RightTab = "preview" | "studio" | "metrics";

export const App: React.FC = () => {
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [imageImportOpen, setImageImportOpen] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>("preview");

  return (
    <div className="app-root">
      <Toolbar
        onOpenDashboard={() => setDashboardOpen(true)}
        onOpenImageImport={() => setImageImportOpen(true)}
      />
      <div className="app-panels">
        <aside className="panel panel-left">
          <GlyphGrid />
        </aside>
        <main className="panel panel-center">
          <DrawingCanvas />
        </main>
        <aside className="panel panel-right">
          <div style={tabStyles.bar}>
            <button
              onClick={() => setRightTab("preview")}
              style={{
                ...tabStyles.tab,
                ...(rightTab === "preview" ? tabStyles.active : {}),
              }}
            >
              Preview
            </button>
            <button
              onClick={() => setRightTab("studio")}
              style={{
                ...tabStyles.tab,
                ...(rightTab === "studio" ? tabStyles.active : {}),
              }}
            >
              Studio
            </button>
            <button
              onClick={() => setRightTab("metrics")}
              style={{
                ...tabStyles.tab,
                ...(rightTab === "metrics" ? tabStyles.active : {}),
              }}
            >
              Metrics
            </button>
          </div>
          <div style={tabStyles.content}>
            {rightTab === "preview" && <FontPreview />}
            {rightTab === "studio" && <ReconstructionStudio />}
            {rightTab === "metrics" && <MetricsPanel />}
          </div>
        </aside>
      </div>
      {dashboardOpen && <ProjectDashboard onClose={() => setDashboardOpen(false)} />}
      {imageImportOpen && <ImageImportModal onClose={() => setImageImportOpen(false)} />}
    </div>
  );
};

const tabStyles: Record<string, React.CSSProperties> = {
  bar: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr 1fr",
    borderBottom: "1px solid #333",
    backgroundColor: "#1b1b1b",
  },
  tab: {
    padding: "9px 6px",
    background: "none",
    border: "none",
    borderBottom: "2px solid transparent",
    color: "#888",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  active: {
    color: "#fff",
    borderBottomColor: "#4caf50",
    backgroundColor: "#222",
  },
  content: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
};
