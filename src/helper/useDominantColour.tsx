import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

type RGB = [number, number, number];
type Sample = RGB | boolean | null;

// Cache only the small result, never image bytes or inline image URLs. Share
// pending work across StrictMode remounts and adjacent slides with the same URL.
const samples = new Map<string, Sample>();
const pending = new Map<string, Promise<Sample>>();
const MAX_SAMPLES = 64;

function samplePixels(pixels: Uint8ClampedArray, logo: boolean): Sample {
  let r = 0, g = 0, b = 0, count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < (logo ? 32 : 128)) continue;
    r += pixels[i];
    g += pixels[i + 1];
    b += pixels[i + 2];
    count++;
  }
  if (!count) return null;
  if (logo) return (0.2126 * r + 0.7152 * g + 0.0722 * b) / (255 * count) < 0.22;
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

async function decodeSample(src: string, logo: boolean): Promise<Sample> {
  let objectUrl: string | undefined;
  try {
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      const local = src.startsWith('http://127.0.0.1') || src.startsWith('http://localhost');
      const fetcher = isTauri() && !local ? tauriFetch : fetch;
      const response = await fetcher(src);
      if (!response.ok) throw new Error(`Artwork request failed (${response.status})`);
      objectUrl = URL.createObjectURL(await response.blob());
    }
    const img = new Image();
    img.src = objectUrl ?? src;
    await img.decode();
    const canvas = document.createElement('canvas');
    const size = logo ? 48 : 32;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, size, size);
    return samplePixels(ctx.getImageData(0, 0, size, size).data, logo);
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export function sampleArtwork(src: string, logo: boolean): Promise<Sample> {
  const key = (logo ? 'logo:' : 'color:') + src;
  if (samples.has(key)) return Promise.resolve(samples.get(key)!);
  const existing = pending.get(key);
  if (existing) return existing;
  const result = decodeSample(src, logo).then(value => {
    if (key.length <= 2048 && /^https?:/.test(src)) {
      if (samples.size >= MAX_SAMPLES) samples.delete(samples.keys().next().value!);
      samples.set(key, value);
    }
    return value;
  }).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

function useArtworkSample(src: string | null | undefined, logo: boolean, active: boolean) {
  const [result, setResult] = useState<{ src: string; value: Sample }>();
  useEffect(() => {
    if (!active || !src || result?.src === src) return;
    let cancelled = false;
    void sampleArtwork(src, logo).then(value => {
      if (!cancelled) setResult({ src, value });
    }).catch(() => { /* Keep the default color when artwork isn't available. */ });
    return () => { cancelled = true; };
  }, [src, logo, active, result]);
  return result && result.src === src ? result.value : null;
}

export function useDominantColor(imageSrc?: string | null, active = true) {
  const src = imageSrc?.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w\d+)\//, '$1w300/');
  const sample = useArtworkSample(src, false, active);
  return Array.isArray(sample) ? sample : null;
}

export function useLogoLuminance(imageSrc?: string | null): { isDarkLogo: boolean } {
  return { isDarkLogo: useArtworkSample(imageSrc, true, true) === true };
}

function rgbToOklch([r, g, b]: RGB): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;

  const linearize = (v: number) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

  [r, g, b] = [r, g, b].map(linearize) as RGB;

  const l = Math.cbrt(
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
  );
  const m = Math.cbrt(
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
  );
  const s = Math.cbrt(
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
  );

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.sqrt(a * a + bb * bb);
  const h = (Math.atan2(bb, a) * 180) / Math.PI;

  return [L, C, (h + 360) % 360];
}

export function getCardColor(rgb: string): string {
  const match = rgb.match(/\d+(\.\d+)?/g);
  if (!match || match.length < 3) return "oklch(0.25 0.025 250)";

  const [r, g, b] = match.slice(0, 3).map(Number);

  let [L, C, h] = rgbToOklch([r, g, b]);

  if (L < 0.12 || C < 0.025) {
    h = 250;
    C = 0.025;
  }

  const cardL = Math.max(0.22, Math.min(L * 0.65, 0.32));
  const cardC = Math.min(Math.max(C * 0.5, 0.025), 0.06);

  return `oklch(${cardL.toFixed(3)} ${cardC.toFixed(3)} ${h.toFixed(1)})`;
}
