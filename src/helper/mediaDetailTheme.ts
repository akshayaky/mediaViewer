import type { CSSProperties } from 'react';

/**
 * Turns the page's accent colour (taken from the poster) into everything the
 * stylesheet needs to stay readable on top of it.
 *
 * What lives here (needs maths): tone detection + accent-derived colours.
 * What lives in MediaDetailView.css (just edit it): every other colour/size.
 */

type RGB = [number, number, number];

export type PageTone = 'light' | 'dark';

export const DEFAULT_ACCENT = '#423e3f';
const DEFAULT_ACCENT_RGB = '225, 29, 72';

/**
 * Luminance above this => the page background is "light", so the stylesheet
 * switches to dark text. 0.179 is the point where black and white text have
 * equal contrast. Raise it to use dark text less often, lower it to use it more.
 */
const LIGHT_BACKGROUND_THRESHOLD = 0.179;

const clamp = (n: number) => Math.min(255, Math.max(0, Math.round(n)));

export function parseColor(color: string): RGB | null {
  const value = color.trim();

  if (value.startsWith('#')) {
    let hex = value.slice(1);
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('');
    if (hex.length < 6) return null;
    const channels = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    return channels.some(Number.isNaN) ? null : (channels as RGB);
  }

  if (value.startsWith('rgb')) {
    const nums = value.match(/\d+(\.\d+)?/g);
    if (nums && nums.length >= 3) return [Number(nums[0]), Number(nums[1]), Number(nums[2])];
  }

  return null;
}

/** WCAG relative luminance (0 = black, 1 = white). */
function luminance([r, g, b]: RGB): number {
  const [lr, lg, lb] = [r, g, b].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function getPageTone(rgb: RGB): PageTone {
  return luminance(rgb) > LIGHT_BACKGROUND_THRESHOLD ? 'light' : 'dark';
}

function mix(a: RGB, b: RGB, amount: number): RGB {
  return [
    clamp(a[0] + (b[0] - a[0]) * amount),
    clamp(a[1] + (b[1] - a[1]) * amount),
    clamp(a[2] + (b[2] - a[2]) * amount)
  ];
}

function mixToLuminanceLimit(from: RGB, toward: RGB, maxLuminance: number): RGB {
  const fromLuminance = luminance(from);
  const towardLuminance = luminance(toward);
  if (fromLuminance <= maxLuminance && towardLuminance <= maxLuminance) return toward;
  if (fromLuminance > maxLuminance && towardLuminance > maxLuminance) return fromLuminance < towardLuminance ? from : toward;

  let low = 0;
  let high = 1;
  for (let i = 0; i < 16; i++) {
    const amount = (low + high) / 2;
    const isWithinLimit = luminance(mix(from, toward, amount)) <= maxLuminance;
    if (fromLuminance <= maxLuminance) {
      if (isWithinLimit) low = amount;
      else high = amount;
    } else if (isWithinLimit) {
      high = amount;
    } else {
      low = amount;
    }
  }
  return mix(from, toward, fromLuminance <= maxLuminance ? low : high);
}

const toCss = (c: RGB) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const BLACK: RGB = [0, 0, 0];
const WHITE: RGB = [255, 255, 255];

export interface SidebarAccentColors {
  background: string;
  activeBackground: string;
  inactiveForeground: string;
}

export function getSidebarAccentColors(accentColor: string): SidebarAccentColors {
  const accent = parseColor(accentColor) ?? parseColor(DEFAULT_ACCENT)!;
  const tone = getPageTone(accent);
  const background = luminance(accent) <= 0.035
    ? accent
    : mixToLuminanceLimit(accent, BLACK, 0.035);
  const activeTone = luminance(accent) <= 0.16
    ? mixToLuminanceLimit(accent, WHITE, 0.16)
    : mixToLuminanceLimit(accent, BLACK, 0.16);
  const activeBackground = mixToLuminanceLimit(background, activeTone, 0.16);

  return {
    background: `rgba(${accent.join(', ')}, 0.28)`,
    activeBackground: toCss(activeBackground),
    inactiveForeground: tone === 'light' ? '#1f2430' : '#f8f8fa'
  };
}

/** Shared translucent glass surface styling matching MediaDetailView's content background. */
export function getModalSurfaceStyle(accentColor?: string): CSSProperties {
  if (accentColor) {
    const rgb = parseColor(accentColor) ?? parseColor(DEFAULT_ACCENT)!;
    return {
      backgroundColor: `rgba(${rgb.join(', ')}, 0.88)`,
      backdropFilter: 'blur(40px) saturate(180%)',
      WebkitBackdropFilter: 'blur(40px) saturate(180%)',
    };
  }
  return {
    backgroundColor: 'rgba(17, 19, 25, 0.58)',
    backdropFilter: 'blur(24px) saturate(180%)',
    WebkitBackdropFilter: 'blur(24px) saturate(180%)',
  };
}

export interface ModalTheme {
  isLight: boolean;
  surfaceStyle: CSSProperties;
  textHeading: string;
  textBody: string;
  textMuted: string;
  textFaint: string;
  divider: string;
  surface: string;
  surfaceHover: string;
  input: string;
  footer: string;
  cancelBtn: string;
  closeBtn: string;
  placeholderBox: string;
}

/**
 * Returns tone-aware background, border, and text classes matching MediaDetailView
 * so modals stay readable on both light and dark poster accent colors.
 */
export function getModalTheme(accentColor?: string): ModalTheme {
  const isLight = Boolean(accentColor && getMediaTheme(accentColor).tone === 'light');
  return {
    isLight,
    surfaceStyle: getModalSurfaceStyle(accentColor),
    textHeading: isLight ? 'text-[#14141a]' : 'text-white',
    textBody: isLight ? 'text-[#1f2430]' : 'text-gray-200',
    textMuted: isLight ? 'text-[#14141a]/70' : 'text-white/65',
    textFaint: isLight ? 'text-[#14141a]/50' : 'text-white/45',
    divider: isLight ? 'border-black/10' : 'border-white/10',
    surface: isLight ? 'bg-black/[0.04] border-black/10' : 'bg-black/25 border-white/10',
    surfaceHover: isLight ? 'hover:bg-black/[0.07] hover:border-black/20' : 'hover:bg-black/35 hover:border-white/20',
    input: isLight
      ? 'bg-black/[0.04] border-black/12 text-[#14141a] placeholder-[#14141a]/45'
      : 'bg-black/25 border-white/12 text-white placeholder-white/40',
    footer: isLight ? 'bg-black/[0.03] border-t border-black/10' : 'bg-black/20 border-t border-white/10',
    cancelBtn: isLight
      ? 'border-black/12 text-[#1f2430] hover:bg-black/[0.06]'
      : 'border-white/15 text-white/75 hover:bg-white/10 hover:text-white',
    closeBtn: isLight
      ? 'text-[#14141a]/65 hover:text-[#14141a] hover:bg-black/[0.06]'
      : 'text-white/65 hover:text-white hover:bg-white/10',
    placeholderBox: isLight ? 'bg-black/[0.08]' : 'bg-white/10',
  };
}

const toHex = ([r, g, b]: RGB): string =>
  `#${[r, g, b].map(v => clamp(v).toString(16).padStart(2, '0')).join('')}`;

function mixToMinLuminance(from: RGB, toward: RGB, minLuminance: number): RGB {
  if (luminance(from) >= minLuminance) return from;
  if (luminance(toward) < minLuminance) return toward;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 16; i++) {
    const amount = (low + high) / 2;
    if (luminance(mix(from, toward, amount)) < minLuminance) low = amount;
    else high = amount;
  }
  return mix(from, toward, high);
}

/**
 * Keeps extracted logo ink readable on dark/light detail cards while preserving
 * vivid brand hues (only lifting near-black text on dark tones).
 */
export function adjustCompanionHeadingColor(color: string, tone: PageTone): string {
  const rgb = parseColor(color);
  if (!rgb) return color;
  if (tone === 'dark' && luminance(rgb) < 0.032) {
    return toHex(mixToMinLuminance(rgb, WHITE, 0.14));
  }
  return color;
}

/**
 * Returns true when bright extracted ink needs a subtle dark outline/shadow to
 * stay legible over frosted light detail cards.
 */
export function needsLightBackdropShadow(color: string, tone: PageTone): boolean {
  if (tone !== 'light') return false;
  const rgb = parseColor(color);
  return rgb ? luminance(rgb) > 0.72 : false;
}

/** "r, g, b" string used by rgba(var(--accent-rgb), 0.3) in the stylesheet. */
export function getAccentRgb(accentColor?: string): string {
  if (!accentColor) return DEFAULT_ACCENT_RGB;
  if (accentColor.startsWith('#')) {
    return `${parseInt(accentColor.slice(1, 3), 16)}, ${parseInt(accentColor.slice(3, 5), 16)}, ${parseInt(accentColor.slice(5, 7), 16)}`;
  }
  if (accentColor.startsWith('rgb')) {
    return accentColor.match(/\d+/g)?.join(', ') || DEFAULT_ACCENT_RGB;
  }
  return DEFAULT_ACCENT_RGB;
}

export interface MediaTheme {
  /** Drives [data-tone="light|dark"] in the stylesheet. */
  tone: PageTone;
  /** CSS custom properties to put on the page root. */
  cssVars: CSSProperties;
}

export function getMediaTheme(accentColor?: string): MediaTheme {
  const accent = accentColor || DEFAULT_ACCENT;
  const rgb = parseColor(accent) ?? parseColor(DEFAULT_ACCENT)!;
  const tone = getPageTone(rgb);

  return {
    tone,
    cssVars: {
      '--accent-color': accent,
      '--accent-rgb': getAccentRgb(accentColor),
      // Accent used as text/icon colour on the translucent cards.
      '--mdv-accent-text': toCss(tone === 'light' ? mix(rgb, BLACK, 0.6) : mix(rgb, WHITE, 0.5)),
      // Accent used as text/icon colour on the always-dark pills and chips.
      '--mdv-accent-on-dark': toCss(mix(rgb, WHITE, 0.5)),
      // Text/icon colour for anything filled with the accent (buttons, type badge).
      '--mdv-on-accent': tone === 'light' ? '#111827' : '#ffffff'
    } as CSSProperties
  };
}

/**
 * Smoothly transitions the application's root accent color CSS variables
 * (--hero-accent, --hero-accent-rgb, --hero-accent-light) and invokes an optional
 * callback on each animation frame with cubic ease-out easing over 850ms.
 */
export function animateAccentTransition(
  targetColor: string,
  onColorChange?: (color: string) => void,
  duration = 850
): () => void {
  if (typeof document === 'undefined') return () => {};

  const root = document.documentElement;
  const currentAccent = getComputedStyle(root).getPropertyValue('--hero-accent').trim() || '#E27D12';
  const from = parseColor(currentAccent);
  const to = parseColor(targetColor);

  const applyColor = (c: string) => {
    root.style.setProperty('--hero-accent', c);
    root.style.setProperty('--hero-accent-rgb', getAccentRgb(c));
    root.style.setProperty('--hero-accent-light', `color-mix(in srgb, ${c}, white 20%)`);
    onColorChange?.(c);
  };

  if (!from || !to || from.every((channel, index) => channel === to[index])) {
    applyColor(targetColor);
    return () => {};
  }

  const isReducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const animDuration = isReducedMotion ? 0 : duration;

  if (animDuration === 0) {
    applyColor(targetColor);
    return () => {};
  }

  const startTime = performance.now();
  let frame = 0;
  const animate = (now: number) => {
    const progress = Math.min((now - startTime) / animDuration, 1);
    const eased = 1 - (1 - progress) ** 3;
    const color = `rgb(${from.map((channel, index) =>
      Math.round(channel + (to[index] - channel) * eased)
    ).join(', ')})`;
    if (progress < 1) {
      applyColor(color);
      frame = requestAnimationFrame(animate);
    } else {
      applyColor(targetColor);
    }
  };
  frame = requestAnimationFrame(animate);
  return () => cancelAnimationFrame(frame);
}

