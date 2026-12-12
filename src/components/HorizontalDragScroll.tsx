import React, { createContext, PointerEvent, ReactNode, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

export interface HorizontalDragScrollGlowContextValue {
  glowLayerEl: HTMLDivElement | null;
  scrollEl: HTMLDivElement | null;
}

const HorizontalDragScrollGlowContext = createContext<HorizontalDragScrollGlowContextValue | null>(null);

export const useHorizontalDragScrollGlow = () => useContext(HorizontalDragScrollGlowContext);

/**
 * Easily tunable momentum / inertia settings for horizontal drag scrolling.
 */
export const HORIZONTAL_SCROLL_VELOCITY_CONFIG = {
  /** Multiplier applied to release velocity (higher = further fling). */
  VELOCITY_MULTIPLIER: 1.15,
  /** Per-frame deceleration factor normalized to 60fps (0.88 = snappy, 0.96 = long glide). */
  FRICTION: 0.93,
  /** Minimum speed (px/ms) below which inertia stops. */
  STOP_THRESHOLD: 0.04,
  /** Maximum release speed (px/ms) to prevent extreme jumps. */
  MAX_VELOCITY: 3.5,
};

interface HorizontalDragScrollProps {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  dataFocusZone?: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  startScrollLeft: number;
  lastX: number;
  lastTime: number;
  velocity: number; // px/ms (positive = dragging right = scrolling left)
  moved: boolean;
  cursor: string;
  userSelect: string;
}

export const HorizontalDragScroll = React.forwardRef<HTMLDivElement, HorizontalDragScrollProps>(
  ({ children, className = '', style, onScroll, dataFocusZone }, forwardedRef) => {
    const scrollElRef = useRef<HTMLDivElement | null>(null);
    const glowLayerRef = useRef<HTMLDivElement | null>(null);
    const [glowLayerEl, setGlowLayerEl] = useState<HTMLDivElement | null>(null);
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
    const dragStateRef = useRef<DragState | null>(null);
    const suppressClickRef = useRef(false);
    const clearSuppressedClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const momentumRafRef = useRef<number | null>(null);

    const stopMomentum = () => {
      if (momentumRafRef.current !== null) {
        cancelAnimationFrame(momentumRafRef.current);
        momentumRafRef.current = null;
      }
    };

    React.useEffect(() => () => {
      stopMomentum();
      if (clearSuppressedClickTimerRef.current) clearTimeout(clearSuppressedClickTimerRef.current);
    }, []);

    const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
      // For mouse, only allow main button (left click)
      if (event.pointerType === 'mouse' && event.button !== 0) return;

      stopMomentum();
      const container = event.currentTarget;
      const now = performance.now();
      dragStateRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: container.scrollLeft,
        lastX: event.clientX,
        lastTime: now,
        velocity: 0,
        moved: false,
        cursor: container.style.cursor,
        userSelect: container.style.userSelect
      };
    };

    const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      const delta = event.clientX - drag.startX;
      if (!drag.moved && Math.abs(delta) < 5) return;

      if (!drag.moved && event.pointerType === 'touch') {
        const maxScroll = event.currentTarget.scrollWidth - event.currentTarget.clientWidth;
        const atLeftBoundary = delta > 0 && drag.startScrollLeft <= 1;
        const atRightBoundary = delta < 0 && drag.startScrollLeft >= maxScroll - 1;
        if (atLeftBoundary || atRightBoundary || maxScroll <= 1) {
          dragStateRef.current = null;
          return;
        }
      }

      if (!drag.moved && !event.currentTarget.hasPointerCapture(event.pointerId)) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // pointer capture unsupported in certain mock or test environments
        }
      }

      const now = performance.now();
      const dt = Math.max(1, now - drag.lastTime);
      const instantVelocity = (event.clientX - drag.lastX) / dt;
      drag.velocity = drag.velocity * 0.3 + instantVelocity * 0.7;
      drag.lastX = event.clientX;
      drag.lastTime = now;

      drag.moved = true;
      event.currentTarget.style.cursor = 'grabbing';
      event.currentTarget.style.userSelect = 'none';
      event.currentTarget.scrollLeft = drag.startScrollLeft - delta;
      if (event.cancelable) {
        event.preventDefault();
      }
    };

    const handlePointerUp = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      const container = event.currentTarget;
      if (container.hasPointerCapture(event.pointerId)) {
        try {
          container.releasePointerCapture(event.pointerId);
        } catch {
          // ignore
        }
      }

      dragStateRef.current = null;
      container.style.cursor = drag.cursor;
      container.style.userSelect = drag.userSelect;

      if (!drag.moved || cancelled) return;

      suppressClickRef.current = true;
      if (clearSuppressedClickTimerRef.current) clearTimeout(clearSuppressedClickTimerRef.current);
      clearSuppressedClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        clearSuppressedClickTimerRef.current = null;
      }, 500);

      // Apply momentum glide if released while moving
      const timeSinceLastMove = performance.now() - drag.lastTime;
      const { VELOCITY_MULTIPLIER, FRICTION, STOP_THRESHOLD, MAX_VELOCITY } = HORIZONTAL_SCROLL_VELOCITY_CONFIG;
      let velocity =
        timeSinceLastMove < 80
          ? Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, drag.velocity * VELOCITY_MULTIPLIER))
          : 0;

      if (Math.abs(velocity) > STOP_THRESHOLD && typeof requestAnimationFrame === 'function') {
        let lastFrameTime = performance.now();
        const step = (now: number) => {
          const dt = Math.min(48, Math.max(1, now - lastFrameTime));
          lastFrameTime = now;

          const prevScroll = container.scrollLeft;
          container.scrollLeft = prevScroll - velocity * dt;
          velocity *= Math.pow(FRICTION, dt / 16.667);

          const maxScroll = container.scrollWidth - container.clientWidth;
          const hitBoundary =
            (velocity > 0 && container.scrollLeft <= 0) ||
            (velocity < 0 && container.scrollLeft >= maxScroll);

          if (Math.abs(velocity) > STOP_THRESHOLD && !hitBoundary) {
            momentumRafRef.current = requestAnimationFrame(step);
          } else {
            momentumRafRef.current = null;
          }
        };
        momentumRafRef.current = requestAnimationFrame(step);
      }
    };

    const handleClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
      if (!suppressClickRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClickRef.current = false;
      if (clearSuppressedClickTimerRef.current) {
        clearTimeout(clearSuppressedClickTimerRef.current);
        clearSuppressedClickTimerRef.current = null;
      }
    };

    const setCombinedScrollRef = useCallback((node: HTMLDivElement | null) => {
      scrollElRef.current = node;
      setScrollEl(node);
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    }, [forwardedRef]);

    const setGlowLayerRef = useCallback((node: HTMLDivElement | null) => {
      glowLayerRef.current = node;
      setGlowLayerEl(node);
    }, []);

    useLayoutEffect(() => {
      if (glowLayerRef.current && scrollElRef.current) {
        glowLayerRef.current.style.setProperty('--mdv-scroll-left', `${scrollElRef.current.scrollLeft}px`);
      }
    }, [glowLayerEl, scrollEl]);

    const handleScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
      if (glowLayerRef.current) {
        glowLayerRef.current.style.setProperty('--mdv-scroll-left', `${event.currentTarget.scrollLeft}px`);
      }
      onScroll?.(event);
    }, [onScroll]);

    const glowContextValue = useMemo<HorizontalDragScrollGlowContextValue>(
      () => ({ glowLayerEl, scrollEl }),
      [glowLayerEl, scrollEl]
    );

    return (
      <div className="relative">
        <div
          ref={setGlowLayerRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0"
        />
        <div
          ref={setCombinedScrollRef}
          data-focus-zone={dataFocusZone}
          data-swipe-boundary="rail"
          className={`relative z-10 cursor-grab select-none overflow-y-hidden ${className}`}
          style={{ touchAction: 'pan-y', ...style }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={event => handlePointerUp(event, true)}
          onClickCapture={handleClickCapture}
          onScroll={handleScroll}
        >
          <HorizontalDragScrollGlowContext.Provider value={glowContextValue}>
            {children}
          </HorizontalDragScrollGlowContext.Provider>
        </div>
      </div>
    );
  }
);

HorizontalDragScroll.displayName = 'HorizontalDragScroll';
