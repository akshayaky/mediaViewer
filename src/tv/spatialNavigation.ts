export type FocusDirection = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[data-tv-focusable="true"]',
].join(', ');

interface FocusSnapshot {
  element: HTMLElement | null;
  fallbackSelector?: string;
}

const focusSnapshotStack: FocusSnapshot[] = [];
let lastContentElement: HTMLElement | null = null;

export function isEditableTextInput(el: HTMLElement): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const nonTextTypes = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file']);
    return !nonTextTypes.has(el.type);
  }
  return el.isContentEditable;
}

export function isElementFocusable(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.getAttribute('tabindex') === '-1') return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;

  const style = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none')) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  return true;
}

export function getActiveModalRoot(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>('[data-focus-zone="modal"], [role="dialog"][aria-modal="true"]')
  ).filter(el => {
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  return dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
}

export function getFocusableElements(root?: ParentNode): HTMLElement[] {
  const scope = root ?? getActiveModalRoot() ?? document.body;
  if (!scope) return [];
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isElementFocusable);
}

export interface FocusElementOptions {
  preventScroll?: boolean;
  inline?: ScrollLogicalPosition;
}

export function focusElementSafely(
  el: HTMLElement | null | undefined,
  scrollBehavior: ScrollBehavior = 'smooth',
  options?: FocusElementOptions
): boolean {
  if (!el || !isElementFocusable(el)) return false;

  if (!el.closest('[data-focus-zone="sidebar"]') && !el.closest('[data-focus-zone="modal"], [role="dialog"][aria-modal="true"]')) {
    lastContentElement = el;
  }

  // Keep text inputs in "box-focus" mode during D-pad navigation so focusing them doesn't
  // immediately pop up the soft keyboard or trap D-pad keys inside the text.
  if (
    isDirectionalTvNavigationActive() &&
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
    isEditableTextInput(el)
  ) {
    if (!el.readOnly) {
      el.readOnly = true;
      el.setAttribute('data-tv-box-focus', 'true');
    }
  }

  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }

  if (!options?.preventScroll) {
    try {
      const insideRail = Boolean(el.closest('[data-focus-zone="rail"]'));
      el.scrollIntoView({
        behavior: scrollBehavior,
        block: 'nearest',
        inline: options?.inline ?? (insideRail ? 'center' : 'nearest'),
      });
    } catch {
      // JSDOM or environments without smooth scrollIntoView support
    }
  }
  return true;
}

function isDirectionalTvNavigationActive(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  if (root.getAttribute('data-tv-mode') !== 'true') return false;
  const modality = root.getAttribute('data-tv-input');
  return modality === 'dpad' || modality === 'gamepad';
}

export function pushFocusSnapshot(fallbackSelector?: string, preferredElement?: HTMLElement | null): void {
  if (typeof document === 'undefined') return;
  const rawActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const active =
    rawActive && rawActive !== document.body && rawActive !== document.documentElement
      ? rawActive
      : null;
  const targetElement =
    active && (!preferredElement || preferredElement.contains(active))
      ? active
      : (preferredElement ?? active);
  const cardId =
    targetElement?.getAttribute('data-card-media-id') ||
    targetElement?.closest<HTMLElement>('[data-card-media-id]')?.getAttribute('data-card-media-id');
  const computedFallback =
    fallbackSelector || (cardId ? `[data-card-media-id="${CSS.escape(cardId)}"]` : undefined);
  focusSnapshotStack.push({
    element: targetElement,
    fallbackSelector: computedFallback,
  });
}

export function popFocusSnapshot(): boolean {
  const snapshot = focusSnapshotStack.pop();
  if (!snapshot) return false;
  const restoreOptions: FocusElementOptions = isDirectionalTvNavigationActive()
    ? { inline: 'nearest' }
    : { preventScroll: true };
  const storedEl = snapshot.element;
  if (storedEl && storedEl.isConnected && focusElementSafely(storedEl, 'auto', restoreOptions)) {
    return true;
  }
  if (snapshot.fallbackSelector && typeof document !== 'undefined') {
    const fallbackEl = document.querySelector<HTMLElement>(snapshot.fallbackSelector);
    if (fallbackEl && focusElementSafely(fallbackEl, 'auto', restoreOptions)) {
      return true;
    }
  }
  return false;
}

export function clearFocusSnapshots(): void {
  focusSnapshotStack.length = 0;
}

function getRectCenter(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): { x: number; y: number } {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

export function scoreCandidate(
  originRect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  candidateRect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  direction: FocusDirection
): number | null {
  const origin = getRectCenter(originRect);
  const cand = getRectCenter(candidateRect);

  const dx = cand.x - origin.x;
  const dy = cand.y - origin.y;

  // Require strict directional progress along primary axis (with small sub-pixel tolerance)
  const eps = 2;
  let primaryDist = 0;
  let crossDist = 0;
  let hasOverlap = false;

  switch (direction) {
    case 'right':
      if (dx <= eps) return null;
      primaryDist = Math.max(0, candidateRect.left - originRect.right);
      if (primaryDist === 0 && dx > eps) primaryDist = dx * 0.25;
      hasOverlap = candidateRect.bottom > originRect.top && candidateRect.top < originRect.bottom;
      crossDist = hasOverlap
        ? Math.abs(dy) * 0.35
        : Math.min(Math.abs(candidateRect.top - originRect.bottom), Math.abs(originRect.top - candidateRect.bottom)) + Math.abs(dy);
      break;
    case 'left':
      if (dx >= -eps) return null;
      primaryDist = Math.max(0, originRect.left - candidateRect.right);
      if (primaryDist === 0 && dx < -eps) primaryDist = Math.abs(dx) * 0.25;
      hasOverlap = candidateRect.bottom > originRect.top && candidateRect.top < originRect.bottom;
      crossDist = hasOverlap
        ? Math.abs(dy) * 0.35
        : Math.min(Math.abs(candidateRect.top - originRect.bottom), Math.abs(originRect.top - candidateRect.bottom)) + Math.abs(dy);
      break;
    case 'down':
      if (dy <= eps) return null;
      primaryDist = Math.max(0, candidateRect.top - originRect.bottom);
      if (primaryDist === 0 && dy > eps) primaryDist = dy * 0.25;
      hasOverlap = candidateRect.right > originRect.left && candidateRect.left < originRect.right;
      crossDist = hasOverlap
        ? Math.abs(dx) * 0.35
        : Math.min(Math.abs(candidateRect.left - originRect.right), Math.abs(originRect.left - candidateRect.right)) + Math.abs(dx);
      break;
    case 'up':
      if (dy >= -eps) return null;
      primaryDist = Math.max(0, originRect.top - candidateRect.bottom);
      if (primaryDist === 0 && dy < -eps) primaryDist = Math.abs(dy) * 0.25;
      hasOverlap = candidateRect.right > originRect.left && candidateRect.left < originRect.right;
      crossDist = hasOverlap
        ? Math.abs(dx) * 0.35
        : Math.min(Math.abs(candidateRect.left - originRect.right), Math.abs(originRect.left - candidateRect.right)) + Math.abs(dx);
      break;
  }

  // For vertical navigation (up/down), vertical proximity (primaryDist) must dominate so lists,
  // settings rows, and modals step row-by-row instead of skipping multiple rows to match X alignment.
  // For horizontal navigation (left/right), keep a strong row-alignment preference.
  const isVertical = direction === 'up' || direction === 'down';
  const overlapPenalty = hasOverlap ? 0 : isVertical ? 60 : 600;
  const crossWeight = isVertical ? 0.35 : 2.0;
  return primaryDist + crossDist * crossWeight + overlapPenalty;
}

function findBestInPool(
  originRect: DOMRect,
  pool: HTMLElement[],
  direction: FocusDirection
): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const cand of pool) {
    const score = scoreCandidate(originRect, cand.getBoundingClientRect(), direction);
    if (score !== null && score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function getActiveSidebarNav(sidebar: HTMLElement, candidates: HTMLElement[]): HTMLElement | null {
  const activeNav = sidebar.querySelector<HTMLElement>('[aria-current="page"]');
  if (activeNav && isElementFocusable(activeNav)) return activeNav;
  return candidates.find(c => sidebar.contains(c)) ?? null;
}

export function moveFocus(direction: FocusDirection, root?: ParentNode): HTMLElement | null {
  if (typeof document === 'undefined') return null;

  const modalRoot = root ? null : getActiveModalRoot();
  const scope = root ?? modalRoot ?? document.body;
  const candidates = getFocusableElements(scope);
  if (candidates.length === 0) return null;

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const activeInScope =
    Boolean(active) &&
    active !== document.body &&
    active !== document.documentElement &&
    scope.contains(active);

  if (!active || !activeInScope) {
    // Prefer an element marked data-tv-autofocus="true" inside scope
    const autoTarget = candidates.find(c => c.getAttribute('data-tv-autofocus') === 'true');
    const sidebar = !modalRoot ? document.querySelector<HTMLElement>('[data-focus-zone="sidebar"]') : null;
    const firstContent = sidebar ? candidates.find(c => !sidebar.contains(c)) : candidates[0];
    const fallbackTarget = autoTarget || firstContent || (sidebar ? getActiveSidebarNav(sidebar, candidates) : null) || candidates[0];
    focusElementSafely(fallbackTarget);
    return fallbackTarget;
  }

  const originRect = active.getBoundingClientRect();
  const currentRail = active.closest<HTMLElement>('[data-focus-zone="rail"]');
  const currentSidebar = active.closest<HTMLElement>('[data-focus-zone="sidebar"]');

  // 1. Inside a horizontal rail: keep Left/Right inside the same rail until boundary
  if (currentRail && (direction === 'left' || direction === 'right')) {
    const railCandidates = candidates.filter(c => c !== active && currentRail.contains(c));
    const inRail = findBestInPool(originRect, railCandidates, direction);
    if (inRail) {
      focusElementSafely(inRail);
      return inRail;
    }

    // At left edge of a rail -> jump cleanly to active Sidebar item
    if (direction === 'left' && !modalRoot) {
      const sidebar = document.querySelector<HTMLElement>('[data-focus-zone="sidebar"]');
      if (sidebar) {
        const activeNav = getActiveSidebarNav(sidebar, candidates);
        if (activeNav && focusElementSafely(activeNav)) {
          return activeNav;
        }
      }
    }
    return null;
  }

  // 2. Inside Sidebar: Left does nothing; Right returns to last content element if valid; Up/Down stays in sidebar
  if (currentSidebar && !modalRoot) {
    if (direction === 'left') return null;
    if (direction === 'up' || direction === 'down') {
      const sidebarCandidates = candidates.filter(c => c !== active && currentSidebar.contains(c));
      const nextNav = findBestInPool(originRect, sidebarCandidates, direction);
      if (nextNav) {
        focusElementSafely(nextNav);
        return nextNav;
      }
      return null;
    }
    if (direction === 'right') {
      const lastContent = lastContentElement?.isConnected ? lastContentElement : null;
      if (lastContent && candidates.includes(lastContent) && !currentSidebar.contains(lastContent)) {
        focusElementSafely(lastContent);
        return lastContent;
      }
      const nonSidebar = candidates.filter(c => !currentSidebar.contains(c));
      const target = findBestInPool(originRect, nonSidebar, 'right') || nonSidebar[0] || null;
      if (target) focusElementSafely(target);
      return target;
    }
  }

  // 3. Inside a grid / general content area: keep Up/Down/Right in content; Left at leftmost edge enters active sidebar tab
  const pool = candidates.filter(c => {
    if (c === active) return false;
    if ((direction === 'left' || direction === 'right') && c.getAttribute('data-tv-no-horizontal') === 'true') {
      return false;
    }
    return true;
  });
  const sidebar = !modalRoot ? document.querySelector<HTMLElement>('[data-focus-zone="sidebar"]') : null;
  const contentPool = sidebar ? pool.filter(c => !sidebar.contains(c)) : pool;

  if (!modalRoot && (direction === 'up' || direction === 'down')) {
    const contentMatch = findBestInPool(originRect, contentPool, direction);
    if (contentMatch) {
      focusElementSafely(contentMatch);
      return contentMatch;
    }
    return null;
  }

  // When moving left in content and nothing to the left in content, jump to active sidebar item
  if (!modalRoot && direction === 'left') {
    const contentMatch = findBestInPool(originRect, contentPool, 'left');
    if (contentMatch) {
      focusElementSafely(contentMatch);
      return contentMatch;
    }
    if (sidebar) {
      const activeNav = getActiveSidebarNav(sidebar, candidates);
      if (activeNav && focusElementSafely(activeNav)) {
        return activeNav;
      }
    }
    return null;
  }

  const best = findBestInPool(originRect, !modalRoot && sidebar ? contentPool : pool, direction);
  if (best) {
    focusElementSafely(best);
    return best;
  }
  return null;
}

export function triggerFocusedAction(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!active || active === document.body) return false;
  active.click();
  return true;
}
