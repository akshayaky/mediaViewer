import { describe, expect, it } from 'vitest';
import {
  computeBoundaryOverscroll,
  computeOverscrollDeformation,
  computeOverscrollSlopeAt,
  computePointerReleaseVelocity,
  HORIZONTAL_OVERSCROLL_CONFIG,
  invertOverscrollDeformation,
  stepOverscrollSpring,
} from '../components/HorizontalDragScroll';

describe('HorizontalDragScroll elastic overscroll physics', () => {
  it('applies nonlinear progressive resistance bounded by maxDeformation without a hard stop', () => {
    expect(computeOverscrollDeformation(0, 400)).toBe(0);

    const pull50 = computeOverscrollDeformation(50, 400);
    const pull100 = computeOverscrollDeformation(100, 400);
    const pull200 = computeOverscrollDeformation(200, 400);
    const pull500 = computeOverscrollDeformation(500, 400);
    const pull1000 = computeOverscrollDeformation(1000, 400);

    // Strictly monotonic without an abrupt hard stop
    expect(pull50).toBeGreaterThan(0);
    expect(pull100).toBeGreaterThan(pull50);
    expect(pull200).toBeGreaterThan(pull100);
    expect(pull500).toBeGreaterThan(pull200);
    expect(pull1000).toBeGreaterThan(pull500);
    expect(pull1000).toBeLessThan(HORIZONTAL_OVERSCROLL_CONFIG.maxDeformation);

    // Marginal deformation per unit pull strictly decreases as pull grows
    const step1 = pull50 - 0;
    const step2 = pull100 - pull50;
    const step3 = computeOverscrollDeformation(250, 400) - pull200;
    const step4 = computeOverscrollDeformation(550, 400) - pull500;
    expect(step2).toBeLessThan(step1);
    expect(step3).toBeLessThan(step2);
    expect(step4).toBeLessThan(step3);

    // Negative pull (past right/end boundary) mirrors positive pull
    expect(computeOverscrollDeformation(-100, 400)).toBeCloseTo(-pull100, 6);
  });

  it('inverts deformation back to exact virtual raw pull for interruption continuity', () => {
    for (const rawPull of [-420, -135, -24, 0, 18, 95, 360]) {
      const deformation = computeOverscrollDeformation(rawPull, 480);
      const recovered = invertOverscrollDeformation(deformation, 480);
      expect(recovered).toBeCloseTo(rawPull, 6);
    }

    // Reversing from overscroll across zero transitions seamlessly into scrollLeft
    const startDeformation = computeOverscrollDeformation(120, 400);
    const virtualRaw = invertOverscrollDeformation(startDeformation, 400);
    const startScrollLeft = 0 - virtualRaw;

    // 0 drag delta reproduces the exact interrupted deformation
    const atInterrupt = computeBoundaryOverscroll(startScrollLeft, 600, 400);
    expect(atInterrupt.scrollLeft).toBe(0);
    expect(atInterrupt.deformation).toBeCloseTo(startDeformation, 6);

    // Dragging back left past the virtual pull enters normal scrolling smoothly
    const afterReversal = computeBoundaryOverscroll(startScrollLeft + 150, 600, 400);
    expect(afterReversal.deformation).toBe(0);
    expect(afterReversal.scrollLeft).toBeCloseTo(30, 6);
  });

  it('clamps scrollLeft at boundaries and scales consistently across viewport sizes', () => {
    expect(computeBoundaryOverscroll(-50, 0, 400)).toEqual({
      scrollLeft: 0,
      deformation: 0,
      rawOverscroll: 0,
    });
    expect(computeBoundaryOverscroll(50, 1, 400)).toEqual({
      scrollLeft: 0,
      deformation: 0,
      rawOverscroll: 0,
    });

    expect(computeBoundaryOverscroll(200, 500, 400)).toEqual({
      scrollLeft: 200,
      deformation: 0,
      rawOverscroll: 0,
    });

    const atStart = computeBoundaryOverscroll(-80, 500, 400);
    expect(atStart.scrollLeft).toBe(0);
    expect(atStart.deformation).toBeGreaterThan(0);

    const atEnd = computeBoundaryOverscroll(580, 500, 400);
    expect(atEnd.scrollLeft).toBe(500);
    expect(atEnd.deformation).toBeCloseTo(-atStart.deformation, 6);

    // Viewport-normalized pull produces identical deformation across phone and desktop viewports,
    // and initial pixel slope at the boundary scales evenly across viewport sizes.
    expect(computeOverscrollDeformation(390 * 0.2, 390)).toBeCloseTo(
      computeOverscrollDeformation(1280 * 0.2, 1280),
      6
    );
    expect(computeOverscrollSlopeAt(0, 390) * 390).toBeCloseTo(
      computeOverscrollSlopeAt(0, 1280) * 1280,
      6
    );
  });

  it('uses a near-critically damped spring that settles cleanly and preserves velocity continuity', () => {
    // Release from deformed rest returns smoothly toward 0 without heavy oscillation
    let state = { deformation: 0.04, deformationVelocity: 0 };
    let minDeformation = state.deformation;
    let settled = false;
    for (let i = 0; i < 60; i++) {
      const step = stepOverscrollSpring(state, 1 / 60);
      state = { deformation: step.deformation, deformationVelocity: step.deformationVelocity };
      if (state.deformation < minDeformation) minDeformation = state.deformation;
      if (step.settled) {
        settled = true;
        break;
      }
    }
    expect(settled).toBe(true);
    expect(state.deformation).toBe(0);
    expect(minDeformation).toBeGreaterThan(-0.001);

    // Frame-rate invariance: 60Hz vs 120Hz stepping matches closely
    let s60 = { deformation: 0.035, deformationVelocity: 0.25 };
    let s120 = { deformation: 0.035, deformationVelocity: 0.25 };
    for (let i = 0; i < 10; i++) {
      const r60 = stepOverscrollSpring(s60, 1 / 60);
      s60 = { deformation: r60.deformation, deformationVelocity: r60.deformationVelocity };
      const r120a = stepOverscrollSpring(s120, 1 / 120);
      const r120b = stepOverscrollSpring(
        { deformation: r120a.deformation, deformationVelocity: r120a.deformationVelocity },
        1 / 120
      );
      s120 = { deformation: r120b.deformation, deformationVelocity: r120b.deformationVelocity };
    }
    expect(s60.deformation).toBeCloseTo(s120.deformation, 5);
    expect(s60.deformationVelocity).toBeCloseTo(s120.deformationVelocity, 4);

    // Momentum boundary impact: outward velocity stretches proportionally, never exceeding maxDeformation
    const slopeAtZero = computeOverscrollSlopeAt(0, 400);
    const gentleImpact = { deformation: 0, deformationVelocity: slopeAtZero * 800 };
    const hardImpact = { deformation: 0, deformationVelocity: slopeAtZero * 2500 };

    const peakFor = (init: { deformation: number; deformationVelocity: number }) => {
      let cur = { ...init };
      let peak = 0;
      for (let i = 0; i < 40; i++) {
        const res = stepOverscrollSpring(cur, 1 / 120);
        cur = { deformation: res.deformation, deformationVelocity: res.deformationVelocity };
        if (cur.deformation > peak) peak = cur.deformation;
      }
      return peak;
    };

    const gentlePeak = peakFor(gentleImpact);
    const hardPeak = peakFor(hardImpact);
    expect(gentlePeak).toBeGreaterThan(0);
    expect(hardPeak).toBeGreaterThan(gentlePeak);
    expect(hardPeak).toBeLessThanOrEqual(HORIZONTAL_OVERSCROLL_CONFIG.maxDeformation);

    // Inward flick from overscroll crosses 0 with negative velocity for momentum handoff
    let flickState = { deformation: 0.03, deformationVelocity: -slopeAtZero * 1800 };
    let crossed = false;
    let handoffVelocity = 0;
    for (let i = 0; i < 20; i++) {
      const res = stepOverscrollSpring(flickState, 1 / 60, undefined, { stopAtZeroCrossing: true });
      if (res.crossedZero) {
        crossed = true;
        handoffVelocity = res.deformationVelocity;
        break;
      }
      flickState = { deformation: res.deformation, deformationVelocity: res.deformationVelocity };
    }
    expect(crossed).toBe(true);
    expect(handoffVelocity).toBeLessThan(0);
  });

  it('respects tunable resistance, stiffness, damping, and maxDeformation parameters', () => {
    const softPull = computeOverscrollDeformation(100, 400, { resistance: 0.12, maxDeformation: 0.08 });
    const stiffPull = computeOverscrollDeformation(100, 400, { resistance: 0.45, maxDeformation: 0.04 });
    expect(softPull).toBeGreaterThan(stiffPull);
    expect(stiffPull).toBeLessThan(0.04);

    const stiffSpring = stepOverscrollSpring(
      { deformation: 0.04, deformationVelocity: 0 },
      0.04,
      { stiffness: 520, damping: 45 }
    );
    const softSpring = stepOverscrollSpring(
      { deformation: 0.04, deformationVelocity: 0 },
      0.04,
      { stiffness: 180, damping: 25 }
    );
    expect(stiffSpring.deformation).toBeLessThan(softSpring.deformation);
  });

  it('computes consistent release velocity across polling rates and ignores stale releases', () => {
    // 60Hz drag moving +32px every 16ms (~2 px/ms before multiplier)
    const samples60Hz = [
      { x: 100, time: 100 },
      { x: 132, time: 116 },
      { x: 164, time: 132 },
      { x: 196, time: 148 },
    ];
    // 120Hz drag moving +16px every 8ms (same physical speed)
    const samples120Hz = [
      { x: 100, time: 100 },
      { x: 116, time: 108 },
      { x: 132, time: 116 },
      { x: 148, time: 124 },
      { x: 164, time: 132 },
      { x: 180, time: 140 },
      { x: 196, time: 148 },
    ];

    const v60 = computePointerReleaseVelocity(samples60Hz, 152, 3.5, 1);
    const v120 = computePointerReleaseVelocity(samples120Hz, 152, 3.5, 1);
    expect(v60).toBeCloseTo(2.0, 2);
    expect(v120).toBeCloseTo(2.0, 2);

    // Stale release (>= 80ms after last sample) drops to 0
    expect(computePointerReleaseVelocity(samples60Hz, 230, 3.5, 1)).toBe(0);
  });
});
