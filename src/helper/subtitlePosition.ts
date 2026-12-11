export interface BoxRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

const DEFAULT_CLEARANCE_PX = 8;
const MAX_SUBTITLE_BOTTOM_PCT = 85;
const FALLBACK_CONTROLS_CLEARANCE_PCT = 12;

/**
 * Computes the HTML5 subtitle overlay `bottom` percentage.
 * Keeps the subtitle at its resting `verticalPosition` (minimum 2%) unless
 * on-screen controls are visible and the subtitle box would overlap the
 * seekbar/controls or the bottom-left logo/title overlay.
 */
export function computeSubtitleBottomPercent(
  verticalPosition: number,
  controlsVisible: boolean,
  viewportRect: BoxRect | null,
  subtitleRect: BoxRect | null,
  seekbarRect: BoxRect | null,
  logoRect: BoxRect | null,
  clearancePx = DEFAULT_CLEARANCE_PX
): number {
  const baseBottomPct = Math.max(verticalPosition, 2);
  if (!controlsVisible || !viewportRect || viewportRect.height <= 0 || !subtitleRect) {
    return baseBottomPct;
  }

  let requiredBottomPx = (baseBottomPct / 100) * viewportRect.height;

  if (seekbarRect && seekbarRect.height > 0) {
    const seekClearancePx = viewportRect.bottom - (seekbarRect.top - clearancePx);
    if (seekClearancePx > requiredBottomPx) {
      requiredBottomPx = seekClearancePx;
    }
  }

  if (logoRect && logoRect.width > 0 && logoRect.height > 0) {
    const overlapsHorizontally =
      subtitleRect.right > logoRect.left - clearancePx &&
      subtitleRect.left < logoRect.right + clearancePx;

    if (overlapsHorizontally) {
      const candBottomY = viewportRect.bottom - requiredBottomPx;
      const candTopY = candBottomY - subtitleRect.height;
      const overlapsVertically =
        candBottomY > logoRect.top - clearancePx &&
        candTopY < logoRect.bottom + clearancePx;

      if (overlapsVertically) {
        const logoClearancePx = viewportRect.bottom - (logoRect.top - clearancePx);
        if (logoClearancePx > requiredBottomPx) {
          requiredBottomPx = logoClearancePx;
        }
      }
    }
  }

  const nextPct = Math.min(
    MAX_SUBTITLE_BOTTOM_PCT,
    Math.max(baseBottomPct, (requiredBottomPx / viewportRect.height) * 100)
  );
  return Math.round(nextPct * 100) / 100;
}

/**
 * Computes the libmpv `sub-pos` property (0 = top, 100 = bottom).
 * Shifts subtitles up when controls are visible only as much as needed
 * to clear the seekbar (and logo if it extends into the centered subtitle zone).
 */
export function computeNativeSubPos(
  verticalPosition: number,
  controlsVisible: boolean,
  viewportRect: BoxRect | null,
  seekbarRect: BoxRect | null,
  logoRect: BoxRect | null,
  clearancePx = DEFAULT_CLEARANCE_PX
): string {
  if (!controlsVisible) {
    return String(100 - verticalPosition);
  }

  if (!viewportRect || viewportRect.height <= 0) {
    return String(100 - Math.max(verticalPosition, FALLBACK_CONTROLS_CLEARANCE_PCT));
  }

  let requiredBottomPx = (verticalPosition / 100) * viewportRect.height;

  if (seekbarRect && seekbarRect.height > 0) {
    const seekClearancePx = viewportRect.bottom - (seekbarRect.top - clearancePx);
    if (seekClearancePx > requiredBottomPx) {
      requiredBottomPx = seekClearancePx;
    }
  }

  if (logoRect && logoRect.width > 0 && logoRect.height > 0) {
    const reachesSubtitleZone =
      logoRect.right + clearancePx > viewportRect.left + viewportRect.width * 0.28;

    if (reachesSubtitleZone) {
      const candBottomY = viewportRect.bottom - requiredBottomPx;
      const approxSubHeight = Math.max(24, viewportRect.height * 0.05);
      const candTopY = candBottomY - approxSubHeight;
      const overlapsVertically =
        candBottomY > logoRect.top - clearancePx &&
        candTopY < logoRect.bottom + clearancePx;

      if (overlapsVertically) {
        const logoClearancePx = viewportRect.bottom - (logoRect.top - clearancePx);
        if (logoClearancePx > requiredBottomPx) {
          requiredBottomPx = logoClearancePx;
        }
      }
    }
  }

  const clearancePct = Math.min(
    MAX_SUBTITLE_BOTTOM_PCT,
    Math.max(verticalPosition, Math.round((requiredBottomPx / viewportRect.height) * 100))
  );
  return String(100 - clearancePct);
}
