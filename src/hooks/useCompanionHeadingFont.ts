import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type { CompanionWorkerResponse } from "../workers/companionFont.worker";

export const COMPANION_HEADING_FONT_FLAG_KEY = "veyview_companion_heading_fonts";

export const DEFAULT_HEADING_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 &():.,-!?/'\"éèêëáàâäñóöúüç";

export function isCompanionHeadingFontEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(COMPANION_HEADING_FONT_FLAG_KEY) !== "0";
  } catch {
    return false;
  }
}

export function setCompanionHeadingFontEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(COMPANION_HEADING_FONT_FLAG_KEY, enabled ? "1" : "0");
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Upgrade a TMDB w500 (or w300/w780) image URL to `original` when source
 * resolution limits logo letter extraction.
 */
export function buildTmdbHiResUrl(url: string): string | null {
  const match = url.match(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)(w\d+)(\/.+)$/i);
  if (!match) return null;
  if (match[2].toLowerCase() === "original") return null;
  return `${match[1]}original${match[3]}`;
}

let nextFaceId = 0;

async function decodeImageToRgba(
  url: string,
  signal: AbortSignal,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  let resp: Response;
  if (isTauri() && /^https?:\/\//i.test(url)) {
    resp = await tauriFetch(url, { signal });
  } else {
    resp = await fetch(url, { signal });
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { rgba: imgData.data, width: canvas.width, height: canvas.height };
}

export interface CompanionHeadingFontState {
  letterColors: Record<string, string> | null;
  fontFamily: string | null;
  logoColor: string | null;
  logoColors: string[] | null;
  logoColorMode: "uniform" | "per-word" | "per-letter" | null;
  logoCaseStyle: "uppercase" | "lowercase" | "mixed" | null;
  isHeadingSupported: (text: string) => boolean;
}

export function useCompanionHeadingFont(params: {
  logoUrl?: string;
  titleCandidates: string[];
  locale?: string;
  enabled?: boolean;
}): CompanionHeadingFontState {
  const enabled = params.enabled ?? isCompanionHeadingFontEnabled();
  const locale = params.locale ?? (typeof navigator !== "undefined" ? navigator.language : "en");
  const logoUrl = params.logoUrl;
  const candidates = JSON.stringify(params.titleCandidates);
  const key = JSON.stringify([logoUrl, candidates, locale]);
  const [loaded, setLoaded] = useState<{
    key: string;
    family: string;
    result: CompanionWorkerResponse;
  } | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!enabled || !logoUrl) return;
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    let face: FontFace | undefined;

    // While the extractor is in development every detail-page visit owns a fresh job.
    async function generate(url: string) {
      let decoded = await decodeImageToRgba(url, signal);
      if (decoded.width < 320 && !signal.aborted) {
        const original = buildTmdbHiResUrl(url);
        if (original) {
          try { decoded = await decodeImageToRgba(original, signal); } catch { /* Use the preview. */ }
        }
      }
      if (signal.aborted) return;
      worker = new Worker(new URL("../workers/companionFont.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = async ({ data }: MessageEvent<CompanionWorkerResponse>) => {
        worker?.terminate();
        if (signal.aborted || !data.eligible || !data.ttfBytes) return;
        const family = `VeyviewCompanion_${++nextFaceId}`;
        try {
          const font = await new FontFace(family, data.ttfBytes.slice().buffer).load();
          if (signal.aborted) return;
          document.fonts.add(font);
          face = font;
          setLoaded({ key, family, result: data });
        } catch { /* The detail heading uses the app font when a face cannot load. */ }
      };
      worker.onerror = () => worker?.terminate();
      worker.postMessage({
        id: 1, ...decoded, titleCandidates: JSON.parse(candidates), locale,
        requestedCharacters: DEFAULT_HEADING_CHARSET, familyName: "VeyviewCompanion",
      }, [decoded.rgba.buffer]);
    }
    void generate(logoUrl).catch(() => worker?.terminate());
    return () => {
      controller.abort();
      worker?.terminate();
      if (face) document.fonts.delete(face);
    };
  }, [enabled, key, logoUrl, candidates, locale]);

  const active = enabled && loaded?.key === key ? loaded : null;
  const result = active?.result;
  return {
    fontFamily: active?.family ?? null,
    letterColors: result?.letterColors ?? null,
    logoColor: result?.logoColor ?? null,
    logoColors: result?.logoColors ?? null,
    logoColorMode: result?.logoColorMode ?? null,
    logoCaseStyle: result?.logoCaseStyle ?? null,
    isHeadingSupported: (text) => {
      if (!result) return false;
      const displayed = result.logoCaseStyle === "uppercase" ? text.toUpperCase()
        : result.logoCaseStyle === "lowercase" ? text.toLowerCase() : text;
      return Array.from(displayed).every(ch => !result.unsupportedChars.includes(ch));
    },
  };
}
