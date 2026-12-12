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

async function decodeBlobWithImageElement(
  blob: Blob,
  isSvg: boolean,
  signal: AbortSignal,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void }> {
  const typedBlob = isSvg && !blob.type.includes("svg")
    ? new Blob([blob], { type: "image/svg+xml" })
    : blob;
  const objectUrl = URL.createObjectURL(typedBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const onAbort = () => {
        el.src = "";
        reject(new DOMException("Aborted", "AbortError"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      el.onload = () => {
        signal.removeEventListener("abort", onAbort);
        resolve(el);
      };
      el.onerror = () => {
        signal.removeEventListener("abort", onAbort);
        reject(new Error("Image decode failed"));
      };
      el.src = objectUrl;
    });
    const nw = img.naturalWidth || 600;
    const nh = img.naturalHeight || 200;
    // Upscale compact SVGs for crisp contour extraction while bounding huge bitmaps
    const minScale = nw < 600 ? 800 / Math.max(1, nw) : 1;
    const maxScale = Math.max(nw, nh) > 2000 ? 2000 / Math.max(nw, nh) : 1;
    const scale = nw < 600 && isSvg ? minScale : Math.min(1, maxScale);
    const width = Math.max(1, Math.round(nw * scale));
    const height = Math.max(1, Math.round(nh * scale));
    return {
      width,
      height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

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
  const isSvg = blob.type.includes("svg") || /\.svg(?:$|[?#])/i.test(url);

  let width = 0;
  let height = 0;
  const canvas = document.createElement("canvas");
  let ctx: CanvasRenderingContext2D;

  if (!isSvg) {
    try {
      const bitmap = await createImageBitmap(blob);
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = longest > 2000 ? 2000 / longest : 1;
      width = Math.max(1, Math.round(bitmap.width * scale));
      height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.width = width;
      canvas.height = height;
      ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      const imgData = ctx.getImageData(0, 0, width, height);
      return { rgba: imgData.data, width, height };
    } catch {
      // Fallback to HTMLImageElement if createImageBitmap rejects the payload
    }
  }

  const decoded = await decodeBlobWithImageElement(blob, isSvg, signal);
  canvas.width = decoded.width;
  canvas.height = decoded.height;
  ctx = canvas.getContext("2d")!;
  decoded.draw(ctx, decoded.width, decoded.height);
  const imgData = ctx.getImageData(0, 0, decoded.width, decoded.height);
  return { rgba: imgData.data, width: decoded.width, height: decoded.height };
}

export interface CompanionHeadingFontState {
  letterColors: Record<string, string> | null;
  fontFamily: string | null;
  logoColor: string | null;
  logoColors: string[] | null;
  logoColorMode: "uniform" | "per-word" | "per-letter" | "gradient" | null;
  logoGradient: { direction: "horizontal" | "vertical"; stops: string[] } | null;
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
    const reportFallback = (reason: string) => {
      if (import.meta.env.DEV && !signal.aborted) console.debug("[Companion font] Fallback", reason);
    };

    // While the extractor is in development every detail-page visit owns a fresh job.
    async function generate(url: string) {
      let decoded = await decodeImageToRgba(url, signal);
      if ((decoded.width < 320 || decoded.height < 180) && !signal.aborted) {
        const original = buildTmdbHiResUrl(url);
        if (original) {
          try { decoded = await decodeImageToRgba(original, signal); } catch { /* Use the preview. */ }
        }
      }
      if (signal.aborted) return;
      worker = new Worker(new URL("../workers/companionFont.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = async ({ data }: MessageEvent<CompanionWorkerResponse>) => {
        worker?.terminate();
        if (signal.aborted) return;
        if (!data.eligible || !data.ttfBytes) return reportFallback(data.reason);
        const family = `VeyviewCompanion_${++nextFaceId}`;
        try {
          const font = await new FontFace(family, data.ttfBytes.slice().buffer).load();
          if (signal.aborted) return;
          document.fonts.add(font);
          face = font;
          setLoaded({ key, family, result: data });
        } catch { reportFallback("Browser rejected the compiled font"); }
      };
      worker.onerror = () => {
        worker?.terminate();
        reportFallback("Font worker failed");
      };
      worker.postMessage({
        id: 1, ...decoded, titleCandidates: JSON.parse(candidates), locale,
        requestedCharacters: DEFAULT_HEADING_CHARSET, familyName: "VeyviewCompanion",
      }, [decoded.rgba.buffer]);
    }
    void generate(logoUrl).catch(() => {
      worker?.terminate();
      reportFallback("Logo could not be loaded or decoded");
    });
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
    logoGradient: result?.logoGradient ?? null,
    logoCaseStyle: result?.logoCaseStyle ?? null,
    isHeadingSupported: (text) => {
      if (!result) return false;
      const displayed = result.logoCaseStyle === "uppercase" ? text.toUpperCase()
        : result.logoCaseStyle === "lowercase" ? text.toLowerCase() : text;
      return Array.from(displayed).every(ch => !result.unsupportedChars.includes(ch));
    },
  };
}
