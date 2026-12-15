import React, {
  createContext,
  PointerEvent,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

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

/**
 * Tunable physical parameters for elastic horizontal overscroll.
 * Defaults are calibrated for a subtle, near-critically damped Google Photos feel.
 */
export interface HorizontalOverscrollConfig {
  /**
   * Nonlinear progressive resistance factor normalized to viewport width.
   * Lower = softer initial pull; higher = firmer resistance buildup.
   */
  resistance: number;
  /** Spring stiffness k (1/s^2) driving recovery back to rest. */
  stiffness: number;
  /**
   * Spring damping coefficient c (1/s).
   * Critical damping is 2 * sqrt(stiffness); ~0.92-0.96 of critical gives a
   * crisp, near-critically damped recovery without lingering oscillation.
   */
  damping: number;
  /** Maximum fractional horizontal stretch deformation (e.g. 0.055 = 5.5% max scaleX). */
  maxDeformation: number;
  /** Idle delay (ms) after wheel overscroll before spring recovery starts. */
  wheelResetDelayMs: number;
}

export const HORIZONTAL_OVERSCROLL_CONFIG: HorizontalOverscrollConfig = {
  resistance: 0.22,
  stiffness: 320,
  damping: 33.5,
  maxDeformation: 0.055,
  wheelResetDelayMs: 120,
};

const MIN_VIEWPORT_WIDTH_PX = 240;
const SPRING_SUBSTEP_SECONDS = 1 / 240;
const MAX_FRAME_SECONDS = 0.05;
const SETTLE_DEFORMATION_EPS = 0.0002;
const SETTLE_VELOCITY_EPS = 0.002;
const POINTER_VELOCITY_WINDOW_MS = 100;
const POINTER_STALE_RELEASE_MS = 80;

function resolveConfig(override?: Partial<HorizontalOverscrollConfig>): HorizontalOverscrollConfig {
  return {
    resistance: Math.max(0.01, override?.resistance ?? HORIZONTAL_OVERSCROLL_CONFIG.resistance),
    stiffness: Math.max(1, override?.stiffness ?? HORIZONTAL_OVERSCROLL_CONFIG.stiffness),
    damping: Math.max(0, override?.damping ?? HORIZONTAL_OVERSCROLL_CONFIG.damping),
    maxDeformation: Math.max(0, override?.maxDeformation ?? HORIZONTAL_OVERSCROLL_CONFIG.maxDeformation),
    wheelResetDelayMs: Math.max(0, override?.wheelResetDelayMs ?? HORIZONTAL_OVERSCROLL_CONFIG.wheelResetDelayMs),
  };
}

function resolveViewportWidth(viewportWidth?: number): number {
  if (!viewportWidth || !Number.isFinite(viewportWidth)) return 400;
  return Math.max(MIN_VIEWPORT_WIDTH_PX, viewportWidth);
}

/**
 * Maps a raw overscroll drag distance (px) to a bounded, nonlinear stretch deformation
 * using a smooth hyperbolic curve: d(u) = maxDeformation * u / (u + resistance),
 * where u = |rawDelta| / viewportWidth.
 * Positive input = pulled past left/start boundary; negative = pulled past right/end boundary.
 */
export function computeOverscrollDeformation(
  rawDelta: number,
  viewportWidth = 400,
  config?: Partial<HorizontalOverscrollConfig>
): number {
  if (rawDelta === 0) return 0;
  const { resistance, maxDeformation } = resolveConfig(config);
  if (maxDeformation === 0) return 0;

  const width = resolveViewportWidth(viewportWidth);
  const sign = rawDelta > 0 ? 1 : -1;
  const normalizedPull = Math.abs(rawDelta) / width;
  return sign * maxDeformation * (normalizedPull / (normalizedPull + resistance));
}

/**
 * Exact inverse of computeOverscrollDeformation.
 * Used when interrupting spring recovery or wheel decay so active dragging picks up
 * from the exact current visual deformation with zero discontinuity.
 */
export function invertOverscrollDeformation(
  deformation: number,
  viewportWidth = 400,
  config?: Partial<HorizontalOverscrollConfig>
): number {
  if (deformation === 0) return 0;
  const { resistance, maxDeformation } = resolveConfig(config);
  if (maxDeformation === 0) return 0;

  const width = resolveViewportWidth(viewportWidth);
  const sign = deformation > 0 ? 1 : -1;
  const absD = Math.min(Math.abs(deformation), maxDeformation * 0.9999);
  const normalizedPull = (resistance * absD) / (maxDeformation - absD);
  return sign * normalizedPull * width;
}

/**
 * Derivative d(deformation)/d(rawDelta) in 1/px at a given raw overscroll distance.
 * Preserves exact velocity continuity across boundary impacts and spring handoffs.
 */
export function computeOverscrollSlopeAt(
  rawDelta: number,
  viewportWidth = 400,
  config?: Partial<HorizontalOverscrollConfig>
): number {
  const { resistance, maxDeformation } = resolveConfig(config);
  if (maxDeformation === 0) return 0;

  const width = resolveViewportWidth(viewportWidth);
  const u = Math.abs(rawDelta) / width;
  const denom = u + resistance;
  return (maxDeformation * resistance) / (width * denom * denom);
}

/**
 * Computes clamped scrollLeft and elastic deformation for a drag target position.
 */
export function computeBoundaryOverscroll(
  targetScrollLeft: number,
  maxScroll: number,
  viewportWidth = 400,
  config?: Partial<HorizontalOverscrollConfig>
): { scrollLeft: number; deformation: number; rawOverscroll: number } {
  const clampedMax = Math.max(0, maxScroll);
  if (clampedMax <= 1) {
    return { scrollLeft: 0, deformation: 0, rawOverscroll: 0 };
  }
  if (targetScrollLeft < 0) {
    const rawOverscroll = -targetScrollLeft;
    return {
      scrollLeft: 0,
      rawOverscroll,
      deformation: computeOverscrollDeformation(rawOverscroll, viewportWidth, config),
    };
  }
  if (targetScrollLeft > clampedMax) {
    const rawOverscroll = clampedMax - targetScrollLeft;
    return {
      scrollLeft: clampedMax,
      rawOverscroll,
      deformation: computeOverscrollDeformation(rawOverscroll, viewportWidth, config),
    };
  }
  return { scrollLeft: targetScrollLeft, deformation: 0, rawOverscroll: 0 };
}

export interface OverscrollSpringState {
  deformation: number;
  deformationVelocity: number;
}

export interface OverscrollSpringStepResult {
  deformation: number;
  deformationVelocity: number;
  crossedZero: boolean;
  remainingDtSeconds: number;
  settled: boolean;
}

/**
 * Advances the damped harmonic oscillator (d'' = -k * d - c * d') using fixed-substep RK4
 * so behavior is frame-rate independent and smoothly near-critically damped.
 */
export function stepOverscrollSpring(
  state: OverscrollSpringState,
  dtSeconds: number,
  config?: Partial<HorizontalOverscrollConfig>,
  options?: { stopAtZeroCrossing?: boolean }
): OverscrollSpringStepResult {
  const { stiffness, damping, maxDeformation } = resolveConfig(config);
  const totalDt = Math.min(MAX_FRAME_SECONDS, Math.max(0, dtSeconds));
  const stopAtZeroCrossing = Boolean(options?.stopAtZeroCrossing);

  let d = state.deformation;
  let v = state.deformationVelocity;

  if (totalDt === 0) {
    const settled = Math.abs(d) < SETTLE_DEFORMATION_EPS && Math.abs(v) < SETTLE_VELOCITY_EPS;
    return { deformation: settled ? 0 : d, deformationVelocity: settled ? 0 : v, crossedZero: false, remainingDtSeconds: 0, settled };
  }

  let elapsed = 0;
  while (elapsed < totalDt - 1e-9) {
    const h = Math.min(SPRING_SUBSTEP_SECONDS, totalDt - elapsed);
    const prevD = d;
    const prevV = v;

    const k1d = v;
    const k1v = -stiffness * d - damping * v;

    const d2 = d + 0.5 * h * k1d;
    const v2 = v + 0.5 * h * k1v;
    const k2d = v2;
    const k2v = -stiffness * d2 - damping * v2;

    const d3 = d + 0.5 * h * k2d;
    const v3 = v + 0.5 * h * k2v;
    const k3d = v3;
    const k3v = -stiffness * d3 - damping * v3;

    const d4 = d + h * k3d;
    const v4 = v + h * k3v;
    const k4d = v4;
    const k4v = -stiffness * d4 - damping * v4;

    d += (h / 6) * (k1d + 2 * k2d + 2 * k3d + k4d);
    v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);

    if (maxDeformation > 0 && Math.abs(d) > maxDeformation) {
      d = (d > 0 ? 1 : -1) * maxDeformation;
      if (d * v > 0) v = 0;
    }

    elapsed += h;

    const crossedZero = (prevD > 0 && d <= 0) || (prevD < 0 && d >= 0);
    if (crossedZero && stopAtZeroCrossing) {
      const span = Math.abs(d - prevD);
      const alpha = span > 1e-9 ? Math.min(1, Math.max(0, Math.abs(prevD) / span)) : 1;
      const crossV = prevV + (v - prevV) * alpha;
      const remaining = Math.max(0, totalDt - (elapsed - h + h * alpha));
      return {
        deformation: 0,
        deformationVelocity: crossV,
        crossedZero: true,
        remainingDtSeconds: remaining,
        settled: false,
      };
    }

    if (Math.abs(d) < SETTLE_DEFORMATION_EPS && Math.abs(v) < SETTLE_VELOCITY_EPS) {
      return {
        deformation: 0,
        deformationVelocity: 0,
        crossedZero: false,
        remainingDtSeconds: 0,
        settled: true,
      };
    }
  }

  return {
    deformation: d,
    deformationVelocity: v,
    crossedZero: false,
    remainingDtSeconds: 0,
    settled: false,
  };
}

export interface PointerSample {
  x: number;
  time: number;
}

/**
 * Computes gesture release velocity (px/ms) over a short sliding window so velocity
 * remains consistent across 60Hz, 120Hz, and high-polling input devices.
 */
export function computePointerReleaseVelocity(
  samples: ReadonlyArray<PointerSample>,
  now: number,
  maxVelocity = HORIZONTAL_SCROLL_VELOCITY_CONFIG.MAX_VELOCITY,
  velocityMultiplier = HORIZONTAL_SCROLL_VELOCITY_CONFIG.VELOCITY_MULTIPLIER
): number {
  if (samples.length < 2) return 0;
  const latest = samples[samples.length - 1];
  if (now - latest.time >= POINTER_STALE_RELEASE_MS) return 0;

  let anchor = samples[0];
  for (let i = samples.length - 2; i >= 0; i--) {
    const candidate = samples[i];
    if (latest.time - candidate.time >= 16) {
      anchor = candidate;
      if (latest.time - candidate.time >= 50) break;
    }
  }

  const dt = latest.time - anchor.time;
  if (dt < 4) return 0;
  const rawVelocity = ((latest.x - anchor.x) / dt) * velocityMultiplier;
  return Math.max(-maxVelocity, Math.min(maxVelocity, rawVelocity));
}

interface HorizontalDragScrollProps {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  dataFocusZone?: string;
  overscrollConfig?: Partial<HorizontalOverscrollConfig>;
}

interface DragState {
  pointerId: number;
  startX: number;
  startScrollLeft: number;
  samples: PointerSample[];
  moved: boolean;
  cursor: string;
  userSelect: string;
  viewportWidth: number;
  maxScroll: number;
}

type MotionMode = 'idle' | 'momentum' | 'spring';

interface PhysicsState {
  mode: MotionMode;
  deformation: number;
  deformationVelocity: number;
  scrollVelocity: number;
  allowMomentumHandoff: boolean;
  lastFrameTime: number;
  rafId: number | null;
  viewportWidth: number;
  maxScroll: number;
}

export const HorizontalDragScroll = React.forwardRef<HTMLDivElement, HorizontalDragScrollProps>(
  ({ children, className = '', style, onScroll, dataFocusZone, overscrollConfig }, forwardedRef) => {
    const scrollElRef = useRef<HTMLDivElement | null>(null);
    const glowLayerRef = useRef<HTMLDivElement | null>(null);
    const leftGlowRef = useRef<HTMLDivElement | null>(null);
    const rightGlowRef = useRef<HTMLDivElement | null>(null);
    const [glowLayerEl, setGlowLayerEl] = useState<HTMLDivElement | null>(null);
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

    const resolvedConfig = useMemo(
      () => resolveConfig(overscrollConfig),
      [
        overscrollConfig?.resistance,
        overscrollConfig?.stiffness,
        overscrollConfig?.damping,
        overscrollConfig?.maxDeformation,
        overscrollConfig?.wheelResetDelayMs,
      ]
    );
    const configRef = useRef(resolvedConfig);
    configRef.current = resolvedConfig;

    const prefersReducedMotionRef = useRef(false);
    useEffect(() => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      prefersReducedMotionRef.current = mediaQuery.matches;
      const onChange = (event: MediaQueryListEvent) => {
        prefersReducedMotionRef.current = event.matches;
      };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onChange);
        return () => mediaQuery.removeEventListener('change', onChange);
      }
      return undefined;
    }, []);

    const dragStateRef = useRef<DragState | null>(null);
    const suppressClickRef = useRef(false);
    const clearSuppressedClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wheelResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const appliedOriginRef = useRef<'left' | 'right' | null>(null);
    const willChangeActiveRef = useRef(false);

    const physicsRef = useRef<PhysicsState>({
      mode: 'idle',
      deformation: 0,
      deformationVelocity: 0,
      scrollVelocity: 0,
      allowMomentumHandoff: false,
      lastFrameTime: 0,
      rafId: null,
      viewportWidth: 400,
      maxScroll: 0,
    });

    const clearWheelResetTimer = useCallback(() => {
      if (wheelResetTimerRef.current) {
        clearTimeout(wheelResetTimerRef.current);
        wheelResetTimerRef.current = null;
      }
    }, []);

    const cancelPhysicsRaf = useCallback(() => {
      const physics = physicsRef.current;
      if (physics.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(physics.rafId);
      }
      physics.rafId = null;
    }, []);

    const syncWillChange = useCallback((active: boolean) => {
      if (willChangeActiveRef.current === active) return;
      willChangeActiveRef.current = active;
      const value = active ? 'transform' : '';
      if (scrollElRef.current) scrollElRef.current.style.willChange = value;
      if (glowLayerRef.current) glowLayerRef.current.style.willChange = value;
    }, []);

    const applyDeformation = useCallback((deformation: number) => {
      const physics = physicsRef.current;
      physics.deformation = deformation;

      const visualDeformation = prefersReducedMotionRef.current ? 0 : deformation;
      const absDeformation = Math.abs(visualDeformation);
      // Anchor to the edge opposite the pull direction so the boundary edge stays pinned
      // and content stretches elastically across the viewport without rigid translation.
      const originEdge: 'left' | 'right' | null =
        absDeformation > 1e-5 ? (visualDeformation > 0 ? 'left' : 'right') : null;

      if (appliedOriginRef.current !== originEdge) {
        appliedOriginRef.current = originEdge;
        const originValue =
          originEdge === 'left' ? '0% 50%' : originEdge === 'right' ? '100% 50%' : '';
        if (scrollElRef.current) scrollElRef.current.style.transformOrigin = originValue;
        if (glowLayerRef.current) glowLayerRef.current.style.transformOrigin = originValue;
      }

      const transform = originEdge ? `scale3d(${(1 + absDeformation).toFixed(5)}, 1, 1)` : '';
      if (scrollElRef.current) {
        scrollElRef.current.style.transform = transform;
      }
      if (glowLayerRef.current) {
        glowLayerRef.current.style.transform = transform;
      }

      const needWillChange =
        originEdge !== null || physics.mode !== 'idle' || dragStateRef.current !== null;
      syncWillChange(needWillChange);

      const maxDeformation = Math.max(1e-4, configRef.current.maxDeformation);
      const normalized = Math.min(1, absDeformation / maxDeformation);
      const glowOpacity = normalized > 0.01 ? Math.pow(normalized, 0.85) * 0.45 : 0;

      if (leftGlowRef.current) {
        leftGlowRef.current.style.opacity = visualDeformation > 1e-4 ? glowOpacity.toFixed(3) : '0';
      }
      if (rightGlowRef.current) {
        rightGlowRef.current.style.opacity = visualDeformation < -1e-4 ? glowOpacity.toFixed(3) : '0';
      }
    }, [syncWillChange]);

    const pausePhysicsForInput = useCallback(() => {
      cancelPhysicsRaf();
      clearWheelResetTimer();
      const physics = physicsRef.current;
      physics.mode = 'idle';
      physics.scrollVelocity = 0;
      physics.deformationVelocity = 0;
      physics.allowMomentumHandoff = false;
    }, [cancelPhysicsRaf, clearWheelResetTimer]);

    const startPhysicsLoop = useCallback(() => {
      const physics = physicsRef.current;
      const container = scrollElRef.current;
      if (!container || typeof requestAnimationFrame !== 'function') {
        if (physics.mode === 'spring') {
          applyDeformation(0);
        }
        physics.mode = 'idle';
        physics.deformationVelocity = 0;
        physics.scrollVelocity = 0;
        syncWillChange(false);
        return;
      }

      cancelPhysicsRaf();
      physics.lastFrameTime = performance.now();
      syncWillChange(true);

      const step = (now: number) => {
        const currentContainer = scrollElRef.current;
        if (!currentContainer) {
          physics.rafId = null;
          physics.mode = 'idle';
          return;
        }

        const dtMs = Math.min(48, Math.max(1, now - physics.lastFrameTime));
        physics.lastFrameTime = now;
        const cfg = configRef.current;

        if (physics.mode === 'momentum') {
          const { FRICTION, STOP_THRESHOLD } = HORIZONTAL_SCROLL_VELOCITY_CONFIG;
          const prevScroll = currentContainer.scrollLeft;
          const nextScroll = prevScroll - physics.scrollVelocity * dtMs;
          const maxScroll = physics.maxScroll;
          const hitLeft = physics.scrollVelocity > 0 && nextScroll <= 0;
          const hitRight = physics.scrollVelocity < 0 && nextScroll >= maxScroll;

          if ((hitLeft || hitRight) && maxScroll > 1) {
            const distToBoundary = hitLeft ? prevScroll : maxScroll - prevScroll;
            const totalStepDist = Math.abs(nextScroll - prevScroll);
            const hitFraction =
              totalStepDist > 1e-6 ? Math.min(1, Math.max(0, distToBoundary / totalStepDist)) : 0;
            const dtToHitMs = dtMs * hitFraction;
            const dtRemainingS = Math.max(0, (dtMs - dtToHitMs) / 1000);
            const impactVelocityPxMs =
              physics.scrollVelocity * Math.pow(FRICTION, dtToHitMs / 16.667);

            currentContainer.scrollLeft = hitLeft ? 0 : maxScroll;
            const slopeAtZero = computeOverscrollSlopeAt(0, physics.viewportWidth, cfg);

            physics.mode = 'spring';
            physics.deformation = 0;
            physics.deformationVelocity = slopeAtZero * (impactVelocityPxMs * 1000);
            physics.scrollVelocity = 0;
            physics.allowMomentumHandoff = false;

            if (dtRemainingS > 0) {
              const springResult = stepOverscrollSpring(
                { deformation: 0, deformationVelocity: physics.deformationVelocity },
                dtRemainingS,
                cfg
              );
              if (springResult.settled) {
                applyDeformation(0);
                physics.mode = 'idle';
                physics.deformationVelocity = 0;
                physics.rafId = null;
                syncWillChange(false);
                return;
              }
              applyDeformation(springResult.deformation);
              physics.deformationVelocity = springResult.deformationVelocity;
            }
            physics.rafId = requestAnimationFrame(step);
            return;
          }

          currentContainer.scrollLeft = Math.max(0, Math.min(maxScroll, nextScroll));
          physics.scrollVelocity *= Math.pow(FRICTION, dtMs / 16.667);

          if (Math.abs(physics.scrollVelocity) <= STOP_THRESHOLD || hitLeft || hitRight) {
            physics.mode = 'idle';
            physics.scrollVelocity = 0;
            physics.rafId = null;
            syncWillChange(false);
            return;
          }

          physics.rafId = requestAnimationFrame(step);
          return;
        }

        if (physics.mode === 'spring') {
          const result = stepOverscrollSpring(
            {
              deformation: physics.deformation,
              deformationVelocity: physics.deformationVelocity,
            },
            dtMs / 1000,
            cfg,
            { stopAtZeroCrossing: physics.allowMomentumHandoff }
          );

          if (result.crossedZero && physics.allowMomentumHandoff) {
            const slopeAtZero = computeOverscrollSlopeAt(0, physics.viewportWidth, cfg);
            const handoffVelocityPxMs =
              slopeAtZero > 1e-9 ? result.deformationVelocity / slopeAtZero / 1000 : 0;

            applyDeformation(0);
            physics.deformationVelocity = 0;
            physics.allowMomentumHandoff = false;

            if (Math.abs(handoffVelocityPxMs) > HORIZONTAL_SCROLL_VELOCITY_CONFIG.STOP_THRESHOLD) {
              const { FRICTION, STOP_THRESHOLD } = HORIZONTAL_SCROLL_VELOCITY_CONFIG;
              const remMs = result.remainingDtSeconds * 1000;
              const nextScroll = currentContainer.scrollLeft - handoffVelocityPxMs * remMs;
              currentContainer.scrollLeft = Math.max(0, Math.min(physics.maxScroll, nextScroll));
              physics.scrollVelocity = handoffVelocityPxMs * Math.pow(FRICTION, remMs / 16.667);

              if (Math.abs(physics.scrollVelocity) > STOP_THRESHOLD) {
                physics.mode = 'momentum';
                physics.rafId = requestAnimationFrame(step);
                return;
              }
            }

            physics.mode = 'idle';
            physics.scrollVelocity = 0;
            physics.rafId = null;
            syncWillChange(false);
            return;
          }

          if (result.settled) {
            applyDeformation(0);
            physics.mode = 'idle';
            physics.deformationVelocity = 0;
            physics.allowMomentumHandoff = false;
            physics.rafId = null;
            syncWillChange(false);
            return;
          }

          applyDeformation(result.deformation);
          physics.deformationVelocity = result.deformationVelocity;
          physics.rafId = requestAnimationFrame(step);
          return;
        }

        physics.rafId = null;
        syncWillChange(false);
      };

      physics.rafId = requestAnimationFrame(step);
    }, [applyDeformation, cancelPhysicsRaf, syncWillChange]);

    const launchSpringRecovery = useCallback(
      (deformationVelocity = 0, allowMomentumHandoff = false) => {
        const physics = physicsRef.current;
        if (Math.abs(physics.deformation) < SETTLE_DEFORMATION_EPS && Math.abs(deformationVelocity) < SETTLE_VELOCITY_EPS) {
          applyDeformation(0);
          physics.mode = 'idle';
          physics.deformationVelocity = 0;
          physics.allowMomentumHandoff = false;
          syncWillChange(false);
          return;
        }
        physics.mode = 'spring';
        physics.deformationVelocity = deformationVelocity;
        physics.scrollVelocity = 0;
        physics.allowMomentumHandoff = allowMomentumHandoff;
        startPhysicsLoop();
      },
      [applyDeformation, startPhysicsLoop, syncWillChange]
    );

    useEffect(() => () => {
      cancelPhysicsRaf();
      clearWheelResetTimer();
      if (clearSuppressedClickTimerRef.current) clearTimeout(clearSuppressedClickTimerRef.current);
    }, [cancelPhysicsRaf, clearWheelResetTimer]);

    const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;

      pausePhysicsForInput();
      const container = event.currentTarget;
      const now = performance.now();
      const viewportWidth = resolveViewportWidth(container.clientWidth);
      const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);

      const physics = physicsRef.current;
      physics.viewportWidth = viewportWidth;
      physics.maxScroll = maxScroll;

      // Invert active spring deformation into equivalent virtual raw overscroll so
      // interrupting recovery preserves exact position with zero snap/jump.
      const virtualRawOverscroll = invertOverscrollDeformation(
        physics.deformation,
        viewportWidth,
        configRef.current
      );

      dragStateRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: container.scrollLeft - virtualRawOverscroll,
        samples: [{ x: event.clientX, time: now }],
        moved: false,
        cursor: container.style.cursor,
        userSelect: container.style.userSelect,
        viewportWidth,
        maxScroll,
      };
    };

    const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      const delta = event.clientX - drag.startX;
      const isAlreadyDeformed = Math.abs(physicsRef.current.deformation) > 1e-4;
      if (!drag.moved && Math.abs(delta) < (isAlreadyDeformed ? 2 : 5)) return;

      const container = event.currentTarget;
      if (!drag.moved && !isAlreadyDeformed && event.pointerType === 'touch') {
        const isTabSwipeActive = Boolean(container.closest('[data-tab-swipe-enabled="true"]'));
        if (isTabSwipeActive) {
          const atLeftBoundary = delta > 0 && drag.startScrollLeft <= 1;
          const atRightBoundary = delta < 0 && drag.startScrollLeft >= drag.maxScroll - 1;
          if (atLeftBoundary || atRightBoundary || drag.maxScroll <= 1) {
            dragStateRef.current = null;
            return;
          }
        }
      }

      if (!drag.moved && !container.hasPointerCapture(event.pointerId)) {
        try {
          container.setPointerCapture(event.pointerId);
        } catch {
          // pointer capture unsupported in certain mock or test environments
        }
      }

      const now = performance.now();
      drag.samples.push({ x: event.clientX, time: now });
      while (drag.samples.length > 2 && now - drag.samples[0].time > POINTER_VELOCITY_WINDOW_MS) {
        drag.samples.shift();
      }

      drag.moved = true;
      container.style.cursor = 'grabbing';
      container.style.userSelect = 'none';

      const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
      drag.maxScroll = maxScroll;
      physicsRef.current.maxScroll = maxScroll;

      const { scrollLeft, deformation } = computeBoundaryOverscroll(
        drag.startScrollLeft - delta,
        maxScroll,
        drag.viewportWidth,
        configRef.current
      );

      if (container.scrollLeft !== scrollLeft) {
        container.scrollLeft = scrollLeft;
      }
      if (deformation !== 0 || physicsRef.current.deformation !== 0) {
        applyDeformation(deformation);
      }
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

      const physics = physicsRef.current;
      physics.viewportWidth = drag.viewportWidth;
      physics.maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);

      if (!drag.moved || cancelled) {
        if (Math.abs(physics.deformation) > 1e-5) {
          launchSpringRecovery(0, false);
        } else {
          syncWillChange(false);
        }
        return;
      }

      suppressClickRef.current = true;
      if (clearSuppressedClickTimerRef.current) clearTimeout(clearSuppressedClickTimerRef.current);
      clearSuppressedClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        clearSuppressedClickTimerRef.current = null;
      }, 500);

      const releaseVelocityPxMs = computePointerReleaseVelocity(drag.samples, performance.now());

      if (Math.abs(physics.deformation) > 1e-5) {
        const cfg = configRef.current;
        const releaseVelocityPxS = releaseVelocityPxMs * 1000;
        let deformationVelocity = 0;
        let allowMomentumHandoff = false;

        if (releaseVelocityPxS !== 0) {
          if (Math.sign(releaseVelocityPxS) === Math.sign(physics.deformation)) {
            // Continuing further into overscroll: preserve exact tangent deformation rate
            const rawPull = invertOverscrollDeformation(
              physics.deformation,
              drag.viewportWidth,
              cfg
            );
            const localSlope = computeOverscrollSlopeAt(rawPull, drag.viewportWidth, cfg);
            deformationVelocity = localSlope * releaseVelocityPxS;
          } else {
            // Flicking back toward scroll bounds: carry release velocity back through zero
            const slopeAtZero = computeOverscrollSlopeAt(0, drag.viewportWidth, cfg);
            deformationVelocity = slopeAtZero * releaseVelocityPxS;
            allowMomentumHandoff = physics.maxScroll > 1;
          }
        }

        launchSpringRecovery(deformationVelocity, allowMomentumHandoff);
        return;
      }

      if (Math.abs(releaseVelocityPxMs) > HORIZONTAL_SCROLL_VELOCITY_CONFIG.STOP_THRESHOLD) {
        physics.mode = 'momentum';
        physics.scrollVelocity = releaseVelocityPxMs;
        physics.deformationVelocity = 0;
        physics.allowMomentumHandoff = false;
        startPhysicsLoop();
      } else {
        syncWillChange(false);
      }
    };

    const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
      const container = event.currentTarget;
      const viewportWidth = resolveViewportWidth(container.clientWidth);
      const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
      if (maxScroll <= 1) return;

      const rawDelta =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.shiftKey
            ? event.deltaY
            : 0;
      if (rawDelta === 0) return;

      const deltaScale =
        event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? viewportWidth : 1;
      const horizontalDelta = rawDelta * deltaScale;

      const physics = physicsRef.current;
      physics.viewportWidth = viewportWidth;
      physics.maxScroll = maxScroll;
      const cfg = configRef.current;

      const isDeformed = Math.abs(physics.deformation) > 1e-5;
      const atStart = container.scrollLeft <= 1 && horizontalDelta < 0;
      const atEnd = container.scrollLeft >= maxScroll - 1 && horizontalDelta > 0;

      if (atStart || atEnd || isDeformed) {
        pausePhysicsForInput();
        const currentRaw = invertOverscrollDeformation(physics.deformation, viewportWidth, cfg);
        const nextRaw = currentRaw - horizontalDelta;

        // Reversed direction past 0: exit overscroll seamlessly into normal scroll
        if ((currentRaw > 0 && nextRaw <= 0) || (currentRaw < 0 && nextRaw >= 0)) {
          applyDeformation(0);
          const overflowScroll = -nextRaw;
          container.scrollLeft =
            currentRaw > 0
              ? Math.min(maxScroll, overflowScroll)
              : Math.max(0, maxScroll + overflowScroll);
          syncWillChange(false);
          return;
        }

        const nextDeformation = computeOverscrollDeformation(nextRaw, viewportWidth, cfg);
        applyDeformation(nextDeformation);
        wheelResetTimerRef.current = setTimeout(() => {
          wheelResetTimerRef.current = null;
          launchSpringRecovery(0, false);
        }, cfg.wheelResetDelayMs);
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
      const target = event.currentTarget;
      if (glowLayerRef.current) {
        glowLayerRef.current.style.setProperty('--mdv-scroll-left', `${target.scrollLeft}px`);
      }

      // If programmatic or keyboard/TV scrolling moves off an overscrolled boundary, recover cleanly
      const physics = physicsRef.current;
      if (!dragStateRef.current && physics.mode === 'idle' && Math.abs(physics.deformation) > 1e-5) {
        const maxScroll = Math.max(0, target.scrollWidth - target.clientWidth);
        const offStart = physics.deformation > 0 && target.scrollLeft > 1;
        const offEnd = physics.deformation < 0 && target.scrollLeft < maxScroll - 1;
        if (offStart || offEnd) {
          launchSpringRecovery(0, false);
        }
      }

      onScroll?.(event);
    }, [launchSpringRecovery, onScroll]);

    const glowContextValue = useMemo<HorizontalDragScrollGlowContextValue>(
      () => ({ glowLayerEl, scrollEl }),
      [glowLayerEl, scrollEl]
    );

    return (
      <div className="relative overflow-x-clip">
        <div
          ref={setGlowLayerRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0"
        />
        <div
          ref={leftGlowRef}
          aria-hidden="true"
          data-overscroll-edge="left"
          className="pointer-events-none absolute inset-y-1 left-0 z-20 w-16 opacity-0"
          style={{
            background:
              'radial-gradient(ellipse 100% 65% at 0% 50%, rgba(var(--hero-accent-rgb, 226, 125, 18), 0.30), transparent 76%)',
          }}
        />
        <div
          ref={rightGlowRef}
          aria-hidden="true"
          data-overscroll-edge="right"
          className="pointer-events-none absolute inset-y-1 right-0 z-20 w-16 opacity-0"
          style={{
            background:
              'radial-gradient(ellipse 100% 65% at 100% 50%, rgba(var(--hero-accent-rgb, 226, 125, 18), 0.30), transparent 76%)',
          }}
        />
        <div
          ref={setCombinedScrollRef}
          data-focus-zone={dataFocusZone}
          data-swipe-boundary="rail"
          className={`relative z-10 cursor-grab select-none overflow-y-hidden ${className}`}
          style={{ touchAction: 'pan-y', overscrollBehaviorX: 'contain', ...style }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={event => handlePointerUp(event, true)}
          onClickCapture={handleClickCapture}
          onScroll={handleScroll}
          onWheel={handleWheel}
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
