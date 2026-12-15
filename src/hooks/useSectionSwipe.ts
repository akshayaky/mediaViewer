import { useEffect, useRef, useState } from 'react';
import { NavTab } from '../components/Sidebar';

export const SWIPEABLE_TABS = ['home', 'movies', 'tv', 'games'] as const;
export type SwipeableTab = (typeof SWIPEABLE_TABS)[number];

export const EDGE_DEAD_ZONE_PX = 28;
export const AXIS_LOCK_DISTANCE_PX = 16;
export const AXIS_LOCK_RATIO = 1.5;
export const SWIPE_COMMIT_RATIO = 0.25;
export const SWIPE_COMMIT_VELOCITY_PX_MS = 0.45;

export interface SwipeStartCheckInput {
  clientX: number;
  viewportWidth: number;
  hasOpenDialog?: boolean;
  isInsideNoSwipeZone?: boolean;
  isInteractiveElement?: boolean;
}

export function shouldIgnoreSwipeStart(input: SwipeStartCheckInput): boolean {
  if (input.hasOpenDialog) return true;
  if (input.isInsideNoSwipeZone) return true;
  if (input.isInteractiveElement) return true;
  if (input.clientX < EDGE_DEAD_ZONE_PX || input.clientX > input.viewportWidth - EDGE_DEAD_ZONE_PX) {
    return true;
  }
  return false;
}

export interface EvaluateSwipeInput {
  dx: number;
  dy: number;
  width: number;
  velocityX: number;
  currentIndex: number;
  tabCount: number;
}

export interface EvaluateSwipeResult {
  shouldLockHorizontal: boolean;
  shouldAbortVertical: boolean;
  direction: -1 | 1;
  canSwitch: boolean;
  shouldCommit: boolean;
  effectiveOffsetPx: number;
}

export function evaluateSwipeGesture(input: EvaluateSwipeInput): EvaluateSwipeResult {
  const absDx = Math.abs(input.dx);
  const absDy = Math.abs(input.dy);
  const direction: -1 | 1 = input.dx < 0 ? 1 : -1; // swipe left -> next tab (+1), swipe right -> prev tab (-1)
  const targetIndex = input.currentIndex + direction;
  const canSwitch = targetIndex >= 0 && targetIndex < input.tabCount;

  const shouldLockHorizontal = absDx > AXIS_LOCK_DISTANCE_PX && absDx > absDy * AXIS_LOCK_RATIO;
  const shouldAbortVertical = absDy > AXIS_LOCK_DISTANCE_PX && absDy > absDx;

  const meetsDistance = absDx > Math.max(1, input.width) * SWIPE_COMMIT_RATIO;
  const meetsVelocity = Math.abs(input.velocityX) > SWIPE_COMMIT_VELOCITY_PX_MS;
  const shouldCommit = canSwitch && (meetsDistance || meetsVelocity);

  const effectiveOffsetPx = canSwitch ? input.dx : input.dx * 0.22;

  return {
    shouldLockHorizontal,
    shouldAbortVertical,
    direction,
    canSwitch,
    shouldCommit,
    effectiveOffsetPx,
  };
}

function isTargetInteractiveOrNoSwipe(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[data-no-tab-swipe="true"]')) return true;
  if (target.closest('input, select, textarea, [contenteditable="true"], [role="slider"]')) return true;
  return false;
}

function hasAnyOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]'));
}

function findRailScroller(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest<HTMLElement>('[data-swipe-boundary="rail"]');
}

function canRailConsumeSwipe(rail: HTMLElement | null, dx: number): boolean {
  if (!rail) return false;
  const maxScroll = rail.scrollWidth - rail.clientWidth;
  if (maxScroll <= 1) return false;
  if (dx > 0) return rail.scrollLeft > 1;
  if (dx < 0) return rail.scrollLeft < maxScroll - 1;
  return false;
}

export interface UseSectionSwipeOptions {
  enabled: boolean;
  activeTab: NavTab;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  onSelectTab: (tab: NavTab) => void;
}

export interface SectionSwipeIndicator {
  targetTab: SwipeableTab | null;
  direction: -1 | 1;
  progress: number;
}

export function useSectionSwipe({
  enabled,
  activeTab,
  wrapperRef,
  onSelectTab,
}: UseSectionSwipeOptions): SectionSwipeIndicator {
  const [indicator, setIndicator] = useState<SectionSwipeIndicator>({
    targetTab: null,
    direction: 1,
    progress: 0,
  });

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const onSelectTabRef = useRef(onSelectTab);
  onSelectTabRef.current = onSelectTab;
  const pendingSlideDirectionRef = useRef<-1 | 1 | null>(null);

  // Slide-in animation after swipe commit
  useEffect(() => {
    const dir = pendingSlideDirectionRef.current;
    const el = wrapperRef.current;
    if (!dir || !el) return;
    pendingSlideDirectionRef.current = null;

    const prefersReduced =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced || typeof el.animate !== 'function') return;

    const startX = dir === 1 ? '28%' : '-28%';
    const anim = el.animate(
      [
        { transform: `translate3d(${startX}, 0, 0)`, opacity: 0.78 },
        { transform: 'translate3d(0px, 0, 0)', opacity: 1 },
      ],
      {
        duration: 240,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }
    );
    return () => {
      try {
        anim.cancel();
      } catch {
        // ignore
      }
    };
  }, [activeTab, wrapperRef]);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!enabled || !el) {
      setIndicator({ targetTab: null, direction: 1, progress: 0 });
      return;
    }

    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastTime = 0;
    let velocityX = 0;
    let lockedHorizontal = false;
    let aborted = false;
    let railEl: HTMLElement | null = null;
    let touchActive = false;

    const resetVisual = (animateBack: boolean) => {
      if (!el) return;
      if (animateBack) {
        const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.style.transition = prefersReduced ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)';
        el.style.transform = '';
        window.setTimeout(() => {
          if (el) {
            el.style.transition = '';
            el.style.willChange = '';
            delete el.dataset.swipeAxis;
          }
        }, prefersReduced ? 0 : 210);
      } else {
        el.style.transition = '';
        el.style.transform = '';
        el.style.willChange = '';
        delete el.dataset.swipeAxis;
      }
      setIndicator({ targetTab: null, direction: 1, progress: 0 });
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const currentIdx = SWIPEABLE_TABS.indexOf(activeTabRef.current as SwipeableTab);
      if (currentIdx === -1) return;

      const touch = e.touches[0];
      if (
        shouldIgnoreSwipeStart({
          clientX: touch.clientX,
          viewportWidth: window.innerWidth,
          hasOpenDialog: hasAnyOpenDialog(),
          isInsideNoSwipeZone: isTargetInteractiveOrNoSwipe(e.target),
        })
      ) {
        touchActive = false;
        return;
      }

      touchActive = true;
      lockedHorizontal = false;
      aborted = false;
      startX = touch.clientX;
      startY = touch.clientY;
      lastX = touch.clientX;
      lastTime = e.timeStamp;
      velocityX = 0;
      railEl = findRailScroller(e.target);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!touchActive || aborted || e.touches.length !== 1) return;
      const currentIdx = SWIPEABLE_TABS.indexOf(activeTabRef.current as SwipeableTab);
      if (currentIdx === -1) return;

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const dt = Math.max(4, e.timeStamp - lastTime);
      velocityX = (touch.clientX - lastX) / dt;
      lastX = touch.clientX;
      lastTime = e.timeStamp;

      if (!lockedHorizontal) {
        const evalPre = evaluateSwipeGesture({
          dx,
          dy,
          width: el.clientWidth || window.innerWidth,
          velocityX,
          currentIndex: currentIdx,
          tabCount: SWIPEABLE_TABS.length,
        });

        if (evalPre.shouldAbortVertical) {
          aborted = true;
          return;
        }

        if (evalPre.shouldLockHorizontal) {
          if (canRailConsumeSwipe(railEl, dx)) {
            aborted = true;
            return;
          }
          lockedHorizontal = true;
          el.dataset.swipeAxis = 'x';
          el.style.transition = 'none';
          el.style.willChange = 'transform';
        } else {
          return;
        }
      }

      const evalMove = evaluateSwipeGesture({
        dx,
        dy,
        width: el.clientWidth || window.innerWidth,
        velocityX,
        currentIndex: currentIdx,
        tabCount: SWIPEABLE_TABS.length,
      });

      el.style.transform = `translate3d(${evalMove.effectiveOffsetPx}px, 0, 0)`;
      const nextIdx = currentIdx + evalMove.direction;
      const targetTab = evalMove.canSwitch ? SWIPEABLE_TABS[nextIdx] : null;
      const progress = Math.min(1, Math.abs(dx) / Math.max(1, (el.clientWidth || window.innerWidth) * SWIPE_COMMIT_RATIO));
      setIndicator({ targetTab, direction: evalMove.direction, progress });
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (!touchActive) return;
      touchActive = false;
      if (!lockedHorizontal || aborted) {
        delete el.dataset.swipeAxis;
        return;
      }

      const currentIdx = SWIPEABLE_TABS.indexOf(activeTabRef.current as SwipeableTab);
      const touch = e.changedTouches[0];
      const dx = touch ? touch.clientX - startX : lastX - startX;
      const dy = touch ? touch.clientY - startY : 0;

      const evalEnd = evaluateSwipeGesture({
        dx,
        dy,
        width: el.clientWidth || window.innerWidth,
        velocityX,
        currentIndex: currentIdx,
        tabCount: SWIPEABLE_TABS.length,
      });

      if (evalEnd.shouldCommit) {
        const nextTab = SWIPEABLE_TABS[currentIdx + evalEnd.direction];
        pendingSlideDirectionRef.current = evalEnd.direction;
        resetVisual(false);
        onSelectTabRef.current(nextTab);
      } else {
        resetVisual(true);
      }
    };

    el.dataset.tabSwipeEnabled = 'true';
    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: true });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      delete el.dataset.tabSwipeEnabled;
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
      resetVisual(false);
    };
  }, [enabled, wrapperRef]);

  return indicator;
}
