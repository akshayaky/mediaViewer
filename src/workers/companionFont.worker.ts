import { compileFont, extractLogoFont } from "@pfs/logo-engine";
import { createDefaultProject } from "@pfs/schema";

export interface CompanionWorkerRequest {
  id: number;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  titleCandidates: string[];
  locale: string;
  requestedCharacters: string;
  familyName: string;
}

export interface CompanionWorkerResponse {
  id: number;
  eligible: boolean;
  ttfBytes: Uint8Array | null;
  unsupportedChars: string[];
  logoColor?: string;
  logoColors?: string[];
  letterColors?: Record<string, string>;
  logoColorMode?: "uniform" | "per-word" | "per-letter" | "gradient";
  logoGradient?: { direction: "horizontal" | "vertical"; stops: string[] };
  logoCaseStyle?: "uppercase" | "lowercase" | "mixed";
  reason: string;
}

self.onmessage = async (event: MessageEvent<CompanionWorkerRequest>) => {
  const req = event.data;
  try {
    const out = extractLogoFont({
      rgba: req.rgba,
      width: req.width,
      height: req.height,
      titleCandidates: req.titleCandidates,
      locale: req.locale,
      requestedCharacters: req.requestedCharacters,
      options: { variant: "heading" },
    });

    if (!out.headingRecommendation.eligible || !out.completion) {
      const res: CompanionWorkerResponse = {
        id: req.id,
        eligible: false,
        ttfBytes: null,
        unsupportedChars: [],
        reason: out.headingRecommendation.reason,
      };
      self.postMessage(res);
      return;
    }

    const project = createDefaultProject(req.familyName);
    project.metrics = out.estimatedMetrics;
    project.glyphs = out.completion.glyphs;

    const compiled = await compileFont(project, "ttf");
    if (!compiled.validation.valid) {
      const res: CompanionWorkerResponse = {
        id: req.id,
        eligible: false,
        ttfBytes: null,
        unsupportedChars: out.completion.unsupportedChars,
        reason: "Compiled TTF failed validation",
      };
      self.postMessage(res);
      return;
    }

    const res: CompanionWorkerResponse = {
      id: req.id,
      eligible: true,
      ttfBytes: compiled.bytes,
      unsupportedChars: out.completion.unsupportedChars,
      logoColor: out.logoColor,
      logoColors: out.logoColors,
      letterColors: out.letterColors,
      logoColorMode: out.logoColorMode,
      logoGradient: out.logoGradient,
      logoCaseStyle: out.logoCaseStyle,
      reason: out.headingRecommendation.reason,
    };
    self.postMessage(res, { transfer: [compiled.bytes.buffer] });
  } catch (err) {
    const res: CompanionWorkerResponse = {
      id: req.id,
      eligible: false,
      ttfBytes: null,
      unsupportedChars: [],
      reason: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
};
