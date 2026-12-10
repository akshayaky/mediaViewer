import { create } from "zustand";
import type {
  PFSProject,
  GlyphRecord,
  VectorContour,
  ProjectMetadata,
  FontMetricsGlobal,
  GlyphMetrics,
  FontStyleDNA,
  OpenTypeFeaturesConfig,
  DualGlyph,
  StyleDNA,
  ComponentBank,
  LogoEvidenceRecord,
} from "@pfs/schema";
import { createDefaultProject, createGlyphRecord } from "@pfs/schema";
import {
  extractStyleDNA,
  extractDualStyleDNA,
  estimateSeedVerticalMetrics,
  buildComponentBank,
  constructDualGlyph,
  applyStyleDNAToGlyph,
  generateDualAlphabet,
  propagateVariantChoice,
  CATEGORY_UNICODES,
  generateGlyphVariants,
  buildLigatureFromGlyphs,
  type ReconstructionCategory,
  type StructuralVariantId,
} from "@pfs/core-engine";
import { processStrokesToDualGlyph } from "@pfs/vector-utils";

const MAX_HISTORY = 50;
const RECENT_INDEX_KEY = "pfs_recent_projects_v1";
const PROJECT_STORAGE_PREFIX = "pfs_project_v1_";

export interface RecentProjectSummary {
  projectId: string;
  familyName: string;
  styleName: string;
  glyphCount: number;
  updatedAt: string;
}

function loadRecentIndex(): RecentProjectSummary[] {
  try {
    const raw = localStorage.getItem(RECENT_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistProjectToStorage(project: PFSProject): RecentProjectSummary[] {
  try {
    localStorage.setItem(
      `${PROJECT_STORAGE_PREFIX}${project.projectId}`,
      JSON.stringify(project),
    );
    const list = loadRecentIndex().filter((p) => p.projectId !== project.projectId);
    const summary: RecentProjectSummary = {
      projectId: project.projectId,
      familyName: project.metadata.familyName,
      styleName: project.metadata.styleName,
      glyphCount: Object.keys(project.glyphs).length,
      updatedAt: new Date().toISOString(),
    };
    const next = [summary, ...list].slice(0, 15);
    localStorage.setItem(RECENT_INDEX_KEY, JSON.stringify(next));
    return next;
  } catch {
    return loadRecentIndex();
  }
}

function cloneProject(project: PFSProject): PFSProject {
  return JSON.parse(JSON.stringify(project)) as PFSProject;
}

interface ProjectState {
  project: PFSProject;
  selectedGlyph: number | null;
  isDrawing: boolean;
  fontUrl: string | null;
  preservedLogoUrl: string | null;
  candidatesByUnicode: Record<string, GlyphRecord[]>;
  past: PFSProject[];
  future: PFSProject[];
  recentProjects: RecentProjectSummary[];
  lastSavedAt: string | null;

  // DualGlyph Synthesis & Iterative Seed Expansion
  dualGlyphs: Record<string, DualGlyph>;
  dualStyleDNA: StyleDNA;
  componentBank: ComponentBank;
  updateDualStyleDNA: (partial: Partial<StyleDNA>) => void;
  approveDualGlyph: (char: string, updatedDualGlyph?: DualGlyph) => void;
  applyStructuralVariant: (choice: StructuralVariantId) => void;

  // History
  undo: () => void;
  redo: () => void;

  // Project lifecycle
  createNewProject: (familyName?: string, styleName?: string) => void;
  openProject: (project: PFSProject) => void;
  loadRecentProject: (projectId: string) => void;
  deleteRecentProject: (projectId: string) => void;

  // Glyph actions
  setGlyph: (unicode: number, glyph: GlyphRecord) => void;
  importGlyphs: (
    glyphs: GlyphRecord[],
    preservedLogoUrl?: string | null,
    importedDualGlyphs?: DualGlyph[],
    logoEvidence?: LogoEvidenceRecord | null,
  ) => void;
  updateGlyphContours: (unicode: number, contours: VectorContour[]) => void;
  toggleLockGlyph: (unicode: number) => void;
  regenerateSingleGlyph: (unicode: number) => void;
  selectCandidate: (unicode: number, candidate: GlyphRecord) => void;
  selectGlyph: (unicode: number | null) => void;
  setIsDrawing: (drawing: boolean) => void;

  // Project & typography metadata
  updateProject: (updater: (project: PFSProject) => PFSProject) => void;
  setFamilyName: (name: string) => void;
  updateMetadata: (partial: Partial<ProjectMetadata>) => void;
  updateGlobalMetrics: (partial: Partial<FontMetricsGlobal>) => void;
  updateGlyphMetrics: (unicode: number, partial: Partial<GlyphMetrics>) => void;
  updateStyleDNA: (partial: Partial<FontStyleDNA>) => void;
  setKerningPair: (pair: string, value: number) => void;
  removeKerningPair: (pair: string) => void;

  // Variants & OpenType
  generateVariantsForGlyph: (unicode: number, count?: number) => void;
  clearGlyphVariants: (unicode: number) => void;
  updateOpenTypeConfig: (partial: Partial<OpenTypeFeaturesConfig>) => void;
  addLigature: (sequence: string) => void;
  removeLigature: (id: string) => void;

  // Reconstruction & export
  autoRegenerate: boolean;
  setAutoRegenerate: (enabled: boolean) => void;
  clearGeneratedGlyphs: (categories?: ReconstructionCategory[]) => void;
  resetGlyph: (unicode: number) => void;
  reconstructAll: (categories?: ReconstructionCategory[]) => void;
  exportProjectJson: () => string;
  loadFontUrl: (url: string) => void;
  clearFontUrl: () => void;
}

function commitProjectChange(
  state: ProjectState,
  nextProject: PFSProject,
): Partial<ProjectState> {
  const past = [...state.past, cloneProject(state.project)].slice(-MAX_HISTORY);
  const recentProjects = persistProjectToStorage(nextProject);
  return {
    project: nextProject,
    past,
    future: [],
    recentProjects,
    lastSavedAt: new Date().toLocaleTimeString(),
  };
}

const initialProject = (() => {
  const recent = loadRecentIndex();
  if (recent.length > 0) {
    try {
      const saved = localStorage.getItem(`${PROJECT_STORAGE_PREFIX}${recent[0].projectId}`);
      if (saved) return JSON.parse(saved) as PFSProject;
    } catch {
      // fall through
    }
  }
  return createDefaultProject("MyHandwriting");
})();

export const useProjectStore = create<ProjectState>((set, get) => ({
  project: initialProject,
  selectedGlyph: 0x41,
  isDrawing: false,
  fontUrl: null,
  preservedLogoUrl: null,
  candidatesByUnicode: {},
  past: [],
  future: [],
  recentProjects: loadRecentIndex(),
  lastSavedAt: null,
  autoRegenerate: true,
  setAutoRegenerate: (enabled) => set({ autoRegenerate: enabled }),
  dualGlyphs: {},
  dualStyleDNA: {
    baseWeight: 60,
    contrastRatio: 1.0,
    stressAngle: 0,
    slantAngle: 0,
    aspectRatio: 0.72,
    xHeightRatio: 0.71,
    barHeight: 0.52,
    squircleFactor: 2.0,
    terminalStyle: "flat",
    serifMetrics: { width: 0, height: 0 },
    organicMetrics: { baselineJitter: 0, strokeWobble: 0, cornerRadius: 0 },
    logoFlags: { isOutlineOnly: false, isStencil: false, stencilGapWidth: 0, caseMode: "standard" },
  },
  componentBank: { stems: [], bowls: [], arches: [], terminals: [] },

  undo: () =>
    set((state) => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextFuture = [cloneProject(state.project), ...state.future].slice(0, MAX_HISTORY);
      const recentProjects = persistProjectToStorage(previous);
      return { project: previous, past: nextPast, future: nextFuture, recentProjects };
    }),

  redo: () =>
    set((state) => {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const nextFuture = state.future.slice(1);
      const nextPast = [...state.past, cloneProject(state.project)].slice(-MAX_HISTORY);
      const recentProjects = persistProjectToStorage(next);
      return { project: next, past: nextPast, future: nextFuture, recentProjects };
    }),

  createNewProject: (familyName = "UntitledFont", styleName = "Regular") =>
    set((state) => {
      const fresh = createDefaultProject(familyName);
      fresh.metadata.styleName = styleName;
      const recentProjects = persistProjectToStorage(fresh);
      if (state.fontUrl) URL.revokeObjectURL(state.fontUrl);
      return {
        project: fresh,
        selectedGlyph: 0x41,
        fontUrl: null,
        preservedLogoUrl: null,
        candidatesByUnicode: {},
        dualGlyphs: {},
        componentBank: { stems: [], bowls: [], arches: [], terminals: [] },
        past: [],
        future: [],
        recentProjects,
        lastSavedAt: new Date().toLocaleTimeString(),
      };
    }),

  openProject: (loaded) =>
    set((state) => {
      const recentProjects = persistProjectToStorage(loaded);
      if (state.fontUrl) URL.revokeObjectURL(state.fontUrl);
      return {
        project: loaded,
        selectedGlyph: 0x41,
        fontUrl: null,
        preservedLogoUrl: null,
        candidatesByUnicode: {},
        dualGlyphs: {},
        componentBank: { stems: [], bowls: [], arches: [], terminals: [] },
        past: [],
        future: [],
        recentProjects,
        lastSavedAt: new Date().toLocaleTimeString(),
      };
    }),

  loadRecentProject: (projectId) => {
    try {
      const raw = localStorage.getItem(`${PROJECT_STORAGE_PREFIX}${projectId}`);
      if (!raw) return;
      get().openProject(JSON.parse(raw) as PFSProject);
    } catch (err) {
      console.error("Failed to load recent project:", err);
    }
  },

  deleteRecentProject: (projectId) =>
    set((state) => {
      try {
        localStorage.removeItem(`${PROJECT_STORAGE_PREFIX}${projectId}`);
        const next = state.recentProjects.filter((p) => p.projectId !== projectId);
        localStorage.setItem(RECENT_INDEX_KEY, JSON.stringify(next));
        return { recentProjects: next };
      } catch {
        return state;
      }
    }),

  setGlyph: (unicode, glyph) =>
    set((state) => {
      const nextGlyphs = { ...state.project.glyphs, [unicode.toString()]: glyph };
      const nextDualGlyphs = { ...state.dualGlyphs };
      const dual = glyphRecordToDualGlyph(glyph, state.project.metrics);
      if (dual) {
        nextDualGlyphs[glyph.char] = dual;
      }

      const tempState: ProjectState = {
        ...state,
        project: { ...state.project, glyphs: nextGlyphs },
        dualGlyphs: nextDualGlyphs,
      };
      const seedMap = collectSeedDualGlyphs(tempState);
      const seedList = Object.values(seedMap);
      const nextDNA =
        seedList.length > 0
          ? extractDualStyleDNA(seedList, state.project.metrics)
          : state.dualStyleDNA;
      const nextBank =
        seedList.length > 0 ? buildComponentBank(seedList) : state.componentBank;
      const effMetrics =
        seedList.length > 0
          ? estimateSeedVerticalMetrics(seedList, state.project.metrics)
          : state.project.metrics;

      const nextCandidates = { ...state.candidatesByUnicode };

      // Auto-regenerate any existing unlocked generated glyphs so edits to
      // seed letters or numbers immediately propagate.
      if (state.autoRegenerate && seedList.length > 0) {
        const altDna: StyleDNA = {
          ...nextDNA,
          squircleFactor: Math.min(5.0, Math.max(1.2, nextDNA.squircleFactor + (nextDNA.squircleFactor > 2.4 ? -0.4 : 0.5))),
          aspectRatio: Math.min(1.4, Math.max(0.4, nextDNA.aspectRatio * 0.94)),
        };
        for (const [key, existing] of Object.entries(nextGlyphs)) {
          if (
            !existing ||
            existing.locked ||
            existing.origin === "user_drawn" ||
            existing.origin === "user_imported" ||
            existing.origin === "user_corrected"
          ) {
            continue;
          }
          const ch = existing.char;
          const dg0 = applyStyleDNAToGlyph(
            constructDualGlyph(ch, nextDNA, nextBank, effMetrics),
            nextDNA,
          );
          const dg1 = applyStyleDNAToGlyph(
            constructDualGlyph(ch, altDna, nextBank, effMetrics),
            altDna,
          );
          nextDualGlyphs[ch] = dg0;
          const rec0 = dualGlyphToGlyphRecord(dg0, nextDNA.aspectRatio, ["dual_dna_primary"]);
          const rec1 = dualGlyphToGlyphRecord(dg1, altDna.aspectRatio, ["dual_dna_alt"], 0.78);
          nextGlyphs[key] = rec0;
          nextCandidates[key] = [rec0, rec1];
        }
      }

      return {
        dualStyleDNA: nextDNA,
        componentBank: nextBank,
        dualGlyphs: nextDualGlyphs,
        candidatesByUnicode: nextCandidates,
        ...commitProjectChange(state, {
          ...state.project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: nextGlyphs,
        }),
      };
    }),

  importGlyphs: (glyphs, preservedLogoUrl = null, importedDualGlyphs = [], logoEvidence = null) =>
    set((state) => {
      const nextGlyphs = { ...state.project.glyphs };
      const nextDualGlyphs = { ...state.dualGlyphs };
      const dualByChar = new Map<string, DualGlyph>();
      for (const dg of importedDualGlyphs) {
        dualByChar.set(dg.char, dg);
      }

      for (const g of glyphs) {
        nextGlyphs[g.unicode.toString()] = g;
        const suppliedDual = dualByChar.get(g.char);
        const dual = suppliedDual ?? glyphRecordToDualGlyph(g, state.project.metrics);
        if (dual) {
          nextDualGlyphs[g.char] = dual;
        }
      }

      const tempState: ProjectState = {
        ...state,
        project: { ...state.project, glyphs: nextGlyphs },
        dualGlyphs: nextDualGlyphs,
      };
      const seedMap = collectSeedDualGlyphs(tempState);
      const seedList = Object.values(seedMap);
      const nextDNA =
        seedList.length > 0
          ? extractDualStyleDNA(seedList, state.project.metrics)
          : state.dualStyleDNA;
      const nextBank =
        seedList.length > 0 ? buildComponentBank(seedList) : state.componentBank;

      return {
        dualStyleDNA: nextDNA,
        componentBank: nextBank,
        dualGlyphs: nextDualGlyphs,
        ...commitProjectChange(state, {
          ...state.project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: nextGlyphs,
          ...(logoEvidence ? { logoEvidence } : {}),
        }),
        preservedLogoUrl: preservedLogoUrl ?? state.preservedLogoUrl,
      };
    }),

  updateGlyphContours: (unicode, contours) => {
    const existing = get().project.glyphs[unicode.toString()];
    if (!existing) return;
    const updated: GlyphRecord = {
      ...existing,
      contours,
      origin: existing.origin === "user_drawn" ? "user_drawn" : "user_corrected",
      confidence: 1.0,
    };
    get().setGlyph(unicode, updated);
  },

  toggleLockGlyph: (unicode) =>
    set((state) => {
      const key = unicode.toString();
      const existing = state.project.glyphs[key];
      if (!existing) return state;
      return commitProjectChange(state, {
        ...state.project,
        glyphs: { ...state.project.glyphs, [key]: { ...existing, locked: !existing.locked } },
      });
    }),

  regenerateSingleGlyph: (unicode) =>
    set((state) => {
      const { project } = state;
      const existing = project.glyphs[unicode.toString()];
      if (existing?.locked) return state;

      const ch = String.fromCodePoint(unicode);
      const seedMap = collectSeedDualGlyphs(state, unicode);
      const seedList = Object.values(seedMap);
      const dna =
        seedList.length > 0
          ? extractDualStyleDNA(seedList, project.metrics)
          : state.dualStyleDNA;
      const bank = seedList.length > 0 ? buildComponentBank(seedList) : state.componentBank;
      const effMetrics =
        seedList.length > 0
          ? estimateSeedVerticalMetrics(seedList, project.metrics)
          : project.metrics;

      const dg0 = applyStyleDNAToGlyph(
        constructDualGlyph(ch, dna, bank, effMetrics),
        dna,
      );
      const altDna: StyleDNA = {
        ...dna,
        squircleFactor: Math.min(5.0, Math.max(1.2, dna.squircleFactor + (dna.squircleFactor > 2.4 ? -0.4 : 0.5))),
        aspectRatio: Math.min(1.4, Math.max(0.4, dna.aspectRatio * 0.94)),
      };
      const dg1 = applyStyleDNAToGlyph(
        constructDualGlyph(ch, altDna, bank, effMetrics),
        altDna,
      );

      const c0 = dualGlyphToGlyphRecord(dg0, dna.aspectRatio, ["dual_dna_primary"]);
      const c1 = dualGlyphToGlyphRecord(dg1, altDna.aspectRatio, ["dual_dna_alt"], 0.78);

      return {
        dualStyleDNA: dna,
        componentBank: bank,
        dualGlyphs: { ...state.dualGlyphs, [ch]: dg0 },
        ...commitProjectChange(state, {
          ...project,
          styleDNA: styleDNAToLegacy(dna),
          glyphs: { ...project.glyphs, [unicode.toString()]: c0 },
        }),
        candidatesByUnicode: {
          ...state.candidatesByUnicode,
          [unicode.toString()]: [c0, c1],
        },
      };
    }),

  selectCandidate: (unicode, candidate) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        glyphs: { ...state.project.glyphs, [unicode.toString()]: candidate },
      }),
    ),

  selectGlyph: (unicode) => set({ selectedGlyph: unicode }),
  setIsDrawing: (drawing) => set({ isDrawing: drawing }),

  updateProject: (updater) =>
    set((state) => commitProjectChange(state, updater(state.project))),

  setFamilyName: (name) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        metadata: { ...state.project.metadata, familyName: name },
      }),
    ),

  updateMetadata: (partial) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        metadata: { ...state.project.metadata, ...partial },
      }),
    ),

  updateGlobalMetrics: (partial) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        metrics: { ...state.project.metrics, ...partial },
      }),
    ),

  updateGlyphMetrics: (unicode, partial) =>
    set((state) => {
      const key = unicode.toString();
      const existing = state.project.glyphs[key];
      if (!existing) return state;
      return commitProjectChange(state, {
        ...state.project,
        glyphs: {
          ...state.project.glyphs,
          [key]: { ...existing, metrics: { ...existing.metrics, ...partial } },
        },
      });
    }),

  updateStyleDNA: (partial) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        styleDNA: { ...state.project.styleDNA, ...partial },
      }),
    ),

  setKerningPair: (pair, value) =>
    set((state) =>
      commitProjectChange(state, {
        ...state.project,
        kerningPairs: { ...state.project.kerningPairs, [pair]: value },
      }),
    ),

  removeKerningPair: (pair) =>
    set((state) => {
      const nextKerning = { ...state.project.kerningPairs };
      delete nextKerning[pair];
      return commitProjectChange(state, { ...state.project, kerningPairs: nextKerning });
    }),

  generateVariantsForGlyph: (unicode, count = 2) =>
    set((state) => {
      const key = unicode.toString();
      const glyph = state.project.glyphs[key];
      if (!glyph || glyph.contours.length === 0) return state;

      const dna = {
        ...extractStyleDNA(Object.values(state.project.glyphs), state.project.metrics),
        ...state.project.styleDNA,
      };
      const intensity = state.project.opentype?.variationIntensity ?? 0.45;
      const variants = generateGlyphVariants(glyph, dna, state.project.metrics, count, intensity);

      return commitProjectChange(state, {
        ...state.project,
        glyphs: {
          ...state.project.glyphs,
          [key]: { ...glyph, variants },
        },
      });
    }),

  clearGlyphVariants: (unicode) =>
    set((state) => {
      const key = unicode.toString();
      const glyph = state.project.glyphs[key];
      if (!glyph) return state;
      return commitProjectChange(state, {
        ...state.project,
        glyphs: {
          ...state.project.glyphs,
          [key]: { ...glyph, variants: [] },
        },
      });
    }),

  updateOpenTypeConfig: (partial) =>
    set((state) => {
      const current: OpenTypeFeaturesConfig = state.project.opentype ?? {
        enableStylisticAlternates: true,
        enableContextualAlternates: true,
        enableLigatures: true,
        variationIntensity: 0.45,
        ligatures: [],
      };
      return commitProjectChange(state, {
        ...state.project,
        opentype: { ...current, ...partial },
      });
    }),

  addLigature: (sequence) =>
    set((state) => {
      const lig = buildLigatureFromGlyphs(sequence.trim(), state.project.glyphs);
      if (!lig) return state;
      const current: OpenTypeFeaturesConfig = state.project.opentype ?? {
        enableStylisticAlternates: true,
        enableContextualAlternates: true,
        enableLigatures: true,
        variationIntensity: 0.45,
        ligatures: [],
      };
      const filtered = current.ligatures.filter((l) => l.sequence !== lig.sequence);
      return commitProjectChange(state, {
        ...state.project,
        opentype: { ...current, ligatures: [...filtered, lig] },
      });
    }),

  removeLigature: (id) =>
    set((state) => {
      if (!state.project.opentype) return state;
      return commitProjectChange(state, {
        ...state.project,
        opentype: {
          ...state.project.opentype,
          ligatures: state.project.opentype.ligatures.filter((l) => l.id !== id),
        },
      });
    }),

  clearGeneratedGlyphs: (categories) =>
    set((state) => {
      const allowedSet = categories
        ? new Set<number>(categories.flatMap((cat) => CATEGORY_UNICODES[cat]))
        : null;
      const nextGlyphs: Record<string, GlyphRecord> = {};
      const nextDualGlyphs: Record<string, DualGlyph> = { ...state.dualGlyphs };
      const nextCandidates: Record<string, GlyphRecord[]> = { ...state.candidatesByUnicode };

      for (const [key, glyph] of Object.entries(state.project.glyphs)) {
        const code = Number(key);
        const isSeedOrLocked =
          glyph.locked ||
          glyph.origin === "user_drawn" ||
          glyph.origin === "user_imported" ||
          glyph.origin === "user_corrected";
        const inTarget = allowedSet ? allowedSet.has(code) : true;
        if (isSeedOrLocked || !inTarget) {
          nextGlyphs[key] = glyph;
        } else {
          delete nextDualGlyphs[glyph.char];
          delete nextCandidates[key];
        }
      }

      return {
        dualGlyphs: nextDualGlyphs,
        candidatesByUnicode: nextCandidates,
        ...commitProjectChange(state, {
          ...state.project,
          glyphs: nextGlyphs,
        }),
      };
    }),

  resetGlyph: (unicode) =>
    set((state) => {
      const key = unicode.toString();
      const existing = state.project.glyphs[key];
      const nextGlyphs = { ...state.project.glyphs };
      delete nextGlyphs[key];
      const nextDualGlyphs = { ...state.dualGlyphs };
      if (existing) delete nextDualGlyphs[existing.char];
      const nextCandidates = { ...state.candidatesByUnicode };
      delete nextCandidates[key];

      const tempState: ProjectState = {
        ...state,
        project: { ...state.project, glyphs: nextGlyphs },
        dualGlyphs: nextDualGlyphs,
      };
      const seedMap = collectSeedDualGlyphs(tempState);
      const seedList = Object.values(seedMap);
      const nextDNA =
        seedList.length > 0
          ? extractDualStyleDNA(seedList, state.project.metrics)
          : state.dualStyleDNA;
      const nextBank =
        seedList.length > 0 ? buildComponentBank(seedList) : { stems: [], bowls: [], arches: [], terminals: [] };

      return {
        dualStyleDNA: nextDNA,
        componentBank: nextBank,
        dualGlyphs: nextDualGlyphs,
        candidatesByUnicode: nextCandidates,
        ...commitProjectChange(state, {
          ...state.project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: nextGlyphs,
        }),
      };
    }),

  reconstructAll: (categories = ["upper"]) => {
    set((state) => {
      const { project } = state;
      const seedMap = collectSeedDualGlyphs(state);
      const seedList = Object.values(seedMap);

      const nextDNA =
        seedList.length > 0
          ? extractDualStyleDNA(seedList, project.metrics)
          : state.dualStyleDNA;
      const nextBank =
        seedList.length > 0 ? buildComponentBank(seedList) : state.componentBank;
      const effMetrics =
        seedList.length > 0
          ? estimateSeedVerticalMetrics(seedList, project.metrics)
          : project.metrics;

      const nextDualGlyphs: Record<string, DualGlyph> = {
        ...state.dualGlyphs,
        ...seedMap,
      };
      const newGlyphs: Record<string, GlyphRecord> = { ...project.glyphs };
      const nextCandidates: Record<string, GlyphRecord[]> = { ...state.candidatesByUnicode };

      const altDna: StyleDNA = {
        ...nextDNA,
        squircleFactor: Math.min(5.0, Math.max(1.2, nextDNA.squircleFactor + (nextDNA.squircleFactor > 2.4 ? -0.4 : 0.5))),
        aspectRatio: Math.min(1.4, Math.max(0.4, nextDNA.aspectRatio * 0.94)),
      };

      for (const cat of categories) {
        for (const code of CATEGORY_UNICODES[cat]) {
          const key = code.toString();
          const existing = newGlyphs[key];
          if (
            existing &&
            (existing.locked ||
              existing.origin === "user_drawn" ||
              existing.origin === "user_imported" ||
              existing.origin === "user_corrected")
          ) {
            continue;
          }

          const ch = String.fromCodePoint(code);
          const dg0 = applyStyleDNAToGlyph(
            constructDualGlyph(ch, nextDNA, nextBank, effMetrics),
            nextDNA,
          );
          const dg1 = applyStyleDNAToGlyph(
            constructDualGlyph(ch, altDna, nextBank, effMetrics),
            altDna,
          );

          nextDualGlyphs[ch] = dg0;
          const rec0 = dualGlyphToGlyphRecord(dg0, nextDNA.aspectRatio, ["dual_dna_primary"]);
          const rec1 = dualGlyphToGlyphRecord(dg1, altDna.aspectRatio, ["dual_dna_alt"], 0.78);
          newGlyphs[key] = rec0;
          nextCandidates[key] = [rec0, rec1];
        }
      }

      return {
        dualStyleDNA: nextDNA,
        componentBank: nextBank,
        dualGlyphs: nextDualGlyphs,
        candidatesByUnicode: nextCandidates,
        ...commitProjectChange(state, {
          ...project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: newGlyphs,
        }),
      };
    });
  },

  exportProjectJson: () => JSON.stringify(get().project, null, 2),
  loadFontUrl: (url) => set({ fontUrl: url }),

  clearFontUrl: () => {
    const { fontUrl } = get();
    if (fontUrl) URL.revokeObjectURL(fontUrl);
    set({ fontUrl: null });
  },

  updateDualStyleDNA: (partial) => {
    set((state) => {
      const nextDNA: StyleDNA = {
        ...state.dualStyleDNA,
        ...partial,
        serifMetrics: {
          ...state.dualStyleDNA.serifMetrics,
          ...(partial.serifMetrics ?? {}),
        },
        organicMetrics: {
          ...state.dualStyleDNA.organicMetrics,
          ...(partial.organicMetrics ?? {}),
        },
        logoFlags: {
          ...state.dualStyleDNA.logoFlags,
          ...(partial.logoFlags ?? {}),
        },
      };

      const seedMap = collectSeedDualGlyphs(state);
      const seedList = Object.values(seedMap);
      const effMetrics =
        seedList.length > 0
          ? estimateSeedVerticalMetrics(seedList, state.project.metrics)
          : state.project.metrics;

      const nextDualGlyphs: Record<string, DualGlyph> = { ...state.dualGlyphs, ...seedMap };
      const nextProjectGlyphs = { ...state.project.glyphs };

      // Ensure we have generated DualGlyphs to update if only seeds exist
      const hasGenerated = Object.values(nextDualGlyphs).some((g) => !g.approved);
      const targets = hasGenerated
        ? Object.values(nextDualGlyphs)
        : generateDualAlphabet(nextDNA, state.componentBank, seedList, effMetrics, ["upper"]);

      for (const dg of targets) {
        const code = dg.char.codePointAt(0);
        const existingRec = code !== undefined ? nextProjectGlyphs[code.toString()] : undefined;
        const isProtected =
          dg.approved ||
          existingRec?.locked ||
          existingRec?.origin === "user_drawn" ||
          existingRec?.origin === "user_imported" ||
          existingRec?.origin === "user_corrected";
        if (isProtected) {
          nextDualGlyphs[dg.char] = dg;
          continue;
        }
        const rebuilt = applyStyleDNAToGlyph(
          constructDualGlyph(dg.char, nextDNA, state.componentBank, effMetrics),
          nextDNA,
        );
        nextDualGlyphs[dg.char] = rebuilt;
        if (code !== undefined) {
          nextProjectGlyphs[code.toString()] = dualGlyphToGlyphRecord(rebuilt, nextDNA.aspectRatio);
        }
      }

      return {
        dualStyleDNA: nextDNA,
        dualGlyphs: nextDualGlyphs,
        ...commitProjectChange(state, {
          ...state.project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: nextProjectGlyphs,
        }),
      };
    });
  },

  approveDualGlyph: (char, updatedDualGlyph) => {
    set((state) => {
      const nextDualGlyphs: Record<string, DualGlyph> = { ...state.dualGlyphs };
      const baseGlyph = updatedDualGlyph ?? nextDualGlyphs[char];
      if (!baseGlyph) return state;

      // 1. Collect existing seeds + mark approved & add to active seed pool
      const existingSeeds = collectSeedDualGlyphs(state);
      Object.assign(nextDualGlyphs, existingSeeds);
      nextDualGlyphs[char] = { ...baseGlyph, approved: true };

      const seedPool = Object.values(nextDualGlyphs).filter(
        (g) => g.approved || g.source === "mouse" || g.source === "logo-image",
      );

      // 2. Re-extract StyleDNA, ComponentBank & vertical metrics from expanded seed pool
      const nextDNA =
        seedPool.length > 0
          ? extractDualStyleDNA(seedPool, state.project.metrics)
          : state.dualStyleDNA;
      const nextBank =
        seedPool.length > 0 ? buildComponentBank(seedPool) : state.componentBank;
      const effMetrics =
        seedPool.length > 0
          ? estimateSeedVerticalMetrics(seedPool, state.project.metrics)
          : state.project.metrics;

      // 3. Preserve approved glyph and regenerate all remaining unapproved glyphs
      const nextProjectGlyphs = { ...state.project.glyphs };
      const approvedCode = char.codePointAt(0);
      if (approvedCode !== undefined) {
        const existingRec = nextProjectGlyphs[approvedCode.toString()];
        nextProjectGlyphs[approvedCode.toString()] = existingRec && existingRec.rawStrokes.length > 0
          ? { ...existingRec, locked: true, confidence: 1.0 }
          : {
              ...dualGlyphToGlyphRecord(nextDualGlyphs[char], nextDNA.aspectRatio),
              origin: "user_corrected",
              locked: true,
            };
      }

      // If no unapproved glyphs exist yet, expand into A–Z so Approve & Expand Seeds works immediately
      const targetChars = new Set<string>(Object.keys(nextDualGlyphs));
      const hasUnapproved = Object.values(nextDualGlyphs).some((g) => !g.approved);
      if (!hasUnapproved) {
        for (const code of CATEGORY_UNICODES.upper) {
          targetChars.add(String.fromCodePoint(code));
        }
      }

      for (const ch of targetChars) {
        const dg = nextDualGlyphs[ch];
        const code = ch.codePointAt(0);
        const existingRec = code !== undefined ? nextProjectGlyphs[code.toString()] : undefined;
        if (
          dg?.approved ||
          existingRec?.locked ||
          existingRec?.origin === "user_drawn" ||
          existingRec?.origin === "user_imported" ||
          existingRec?.origin === "user_corrected"
        ) {
          continue;
        }
        const regenerated = applyStyleDNAToGlyph(
          constructDualGlyph(ch, nextDNA, nextBank, effMetrics),
          nextDNA,
        );
        nextDualGlyphs[ch] = regenerated;
        if (code !== undefined) {
          nextProjectGlyphs[code.toString()] = dualGlyphToGlyphRecord(regenerated, nextDNA.aspectRatio);
        }
      }

      return {
        dualStyleDNA: nextDNA,
        componentBank: nextBank,
        dualGlyphs: nextDualGlyphs,
        ...commitProjectChange(state, {
          ...state.project,
          styleDNA: styleDNAToLegacy(nextDNA),
          glyphs: nextProjectGlyphs,
        }),
      };
    });
  },

  applyStructuralVariant: (choice) => {
    set((state) => {
      const nextDualGlyphs = propagateVariantChoice(
        choice,
        state.dualGlyphs,
        state.dualStyleDNA,
        state.componentBank,
        state.project.metrics,
      );
      const nextProjectGlyphs = { ...state.project.glyphs };
      for (const [ch, dg] of Object.entries(nextDualGlyphs)) {
        const code = ch.codePointAt(0);
        if (code === undefined) continue;
        const existing = nextProjectGlyphs[code.toString()];
        if (!existing || !existing.locked) {
          nextProjectGlyphs[code.toString()] = dualGlyphToGlyphRecord(dg, state.dualStyleDNA.aspectRatio);
        }
      }
      return {
        dualGlyphs: nextDualGlyphs,
        ...commitProjectChange(state, {
          ...state.project,
          glyphs: nextProjectGlyphs,
        }),
      };
    });
  },
}));

const CANVAS_SIZE = 600;

function styleDNAToLegacy(dna: StyleDNA): FontStyleDNA {
  return {
    avgStrokeWidth: Math.round(dna.baseWeight),
    strokeWidthVariance: Math.min(0.8, Math.abs(dna.contrastRatio - 1) * 0.5),
    slantAngleDeg: Math.round(dna.slantAngle * 10) / 10,
    xHeightRatio: dna.xHeightRatio,
    avgWidthRatio: dna.aspectRatio,
    cornerRoundness: dna.terminalStyle === "rounded" ? 0.7 : 0.25,
    baselineJitter: Math.round(dna.organicMetrics.baselineJitter),
    strokeIrregularity: dna.organicMetrics.strokeWobble,
    terminalStyle: dna.terminalStyle === "rounded" ? "round" : "flat",
  };
}

function glyphRecordToDualGlyph(
  rec: GlyphRecord,
  metrics: FontMetricsGlobal,
): DualGlyph | null {
  if (rec.rawStrokes.length > 0) {
    const brushSize = rec.rawStrokes[0]?.baseWidth || 24;
    const dual = processStrokesToDualGlyph(
      rec.rawStrokes,
      CANVAS_SIZE,
      CANVAS_SIZE,
      metrics.ascender,
      metrics.descender,
      { brushSize, char: rec.char },
    );
    return { ...dual, approved: true };
  }

  if (rec.contours.length > 0) {
    const pointRings = rec.contours
      .map((c) => {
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
      })
      .filter((r) => r.length >= 3);

    if (pointRings.length === 0) return null;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of pointRings) {
      for (const p of ring) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }

    return {
      char: rec.char,
      source: rec.origin === "user_imported" ? "logo-image" : "mouse",
      skeletons: [],
      contours: pointRings,
      bbox: Number.isFinite(minX)
        ? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
        : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      approved: true,
    };
  }

  return null;
}

function collectSeedDualGlyphs(
  state: ProjectState,
  excludeUnicode?: number,
): Record<string, DualGlyph> {
  const seeds: Record<string, DualGlyph> = {};

  for (const [ch, dg] of Object.entries(state.dualGlyphs)) {
    const code = ch.codePointAt(0);
    if (excludeUnicode !== undefined && code === excludeUnicode) continue;
    if (dg.approved || dg.source === "mouse" || dg.source === "logo-image") {
      seeds[ch] = dg;
    }
  }

  for (const [k, rec] of Object.entries(state.project.glyphs)) {
    const code = Number(k);
    if (excludeUnicode !== undefined && code === excludeUnicode) continue;
    if (
      rec.origin === "user_drawn" ||
      rec.origin === "user_imported" ||
      rec.origin === "user_corrected" ||
      rec.locked
    ) {
      // Rebuild from rawStrokes if available so latest edits are always reflected
      if (rec.rawStrokes.length > 0 || !seeds[rec.char]) {
        const dual = glyphRecordToDualGlyph(rec, state.project.metrics);
        if (dual) {
          seeds[rec.char] = dual;
        }
      }
    }
  }

  return seeds;
}

function dualGlyphToGlyphRecord(
  dg: DualGlyph,
  aspectRatio: number,
  rulesApplied: string[] = ["dual_dna"],
  confidenceOverride?: number,
): GlyphRecord {
  const unicode = dg.char.codePointAt(0) ?? 0x41;
  const rec = createGlyphRecord(
    unicode,
    dg.source === "mouse" ? "user_drawn" : dg.source === "logo-image" ? "user_imported" : "reconstructed_geometric",
  );
  const sb = Math.max(30, Math.round(60 * aspectRatio));
  const shiftX = Number.isFinite(dg.bbox.minX) ? sb - dg.bbox.minX : sb;

  const contours: VectorContour[] = dg.contours
    .filter((ring) => ring.length >= 3)
    .map((ring, idx) => ({
      id: `dual_${unicode}_${idx}`,
      closed: true,
      commands: [
        { type: "M" as const, values: [Math.round(ring[0].x + shiftX), Math.round(ring[0].y)] },
        ...ring.slice(1).map((p) => ({
          type: "L" as const,
          values: [Math.round(p.x + shiftX), Math.round(p.y)],
        })),
        { type: "Z" as const, values: [] },
      ],
    }));

  rec.contours = contours;
  rec.locked = dg.approved;
  rec.confidence = confidenceOverride ?? (dg.approved ? 1.0 : 0.85);
  rec.rulesApplied = rulesApplied;
  rec.metrics = {
    advanceWidth: Math.max(sb * 2, Math.round(dg.bbox.width + sb * 2)),
    leftSideBearing: sb,
    rightSideBearing: sb,
  };
  return rec;
}
