import { useEffect, useRef } from 'react';
import { FocusDirection, moveFocus, triggerFocusedAction } from './spatialNavigation';
import { InputModality } from './TvModeContext';
import { useWindowActive } from '../hooks/useWindowActive';

export type GamepadAction =
  | 'quick-play'
  | 'search'
  | 'prev-section'
  | 'next-section'
  | 'play-pause';

interface UseGamepadNavigationOptions {
  enabled: boolean;
  onModalityChange: (modality: InputModality) => void;
  onBack: () => void;
  onAction?: (action: GamepadAction) => void;
}

const INITIAL_REPEAT_DELAY_MS = 380;
const REPEAT_INTERVAL_MS = 125;
const AXIS_DEADZONE = 0.55;

export function useGamepadNavigation({
  enabled,
  onModalityChange,
  onBack,
  onAction,
}: UseGamepadNavigationOptions): void {
  const active = useWindowActive();
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onModalityRef = useRef(onModalityChange);
  onModalityRef.current = onModalityChange;

  useEffect(() => {
    if (!enabled || !active || typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return;
    }

    let rafId: number | null = null;
    let hasConnectedGamepad = false;
    const prevButtons = new Map<number, boolean[]>();
    let activeDir: FocusDirection | null = null;
    let dirPressedAt = 0;
    let lastRepeatAt = 0;

    const readDirection = (gp: Gamepad): FocusDirection | null => {
      const up = gp.buttons[12]?.pressed || (gp.axes[1] ?? 0) < -AXIS_DEADZONE;
      const down = gp.buttons[13]?.pressed || (gp.axes[1] ?? 0) > AXIS_DEADZONE;
      const left = gp.buttons[14]?.pressed || (gp.axes[0] ?? 0) < -AXIS_DEADZONE;
      const right = gp.buttons[15]?.pressed || (gp.axes[0] ?? 0) > AXIS_DEADZONE;

      if (up) return 'up';
      if (down) return 'down';
      if (left) return 'left';
      if (right) return 'right';
      return null;
    };

    const tick = (now: number) => {
      const gamepads = navigator.getGamepads();
      let anyConnected = false;
      let frameDir: FocusDirection | null = null;

      for (const gp of gamepads) {
        if (!gp || !gp.connected) continue;
        anyConnected = true;

        const dir = readDirection(gp);
        if (dir && !frameDir) {
          frameDir = dir;
        }

        const prev = prevButtons.get(gp.index) || [];
        const pressedNow = gp.buttons.map(b => Boolean(b.pressed));

        const justPressed = (idx: number) => Boolean(pressedNow[idx] && !prev[idx]);

        if (justPressed(0)) {
          onModalityRef.current('gamepad');
          triggerFocusedAction();
        } else if (justPressed(1)) {
          onModalityRef.current('gamepad');
          onBackRef.current();
        } else if (justPressed(2)) {
          onModalityRef.current('gamepad');
          onActionRef.current?.('quick-play');
        } else if (justPressed(3)) {
          onModalityRef.current('gamepad');
          onActionRef.current?.('search');
        } else if (justPressed(4)) {
          onModalityRef.current('gamepad');
          onActionRef.current?.('prev-section');
        } else if (justPressed(5)) {
          onModalityRef.current('gamepad');
          onActionRef.current?.('next-section');
        } else if (justPressed(9)) {
          onModalityRef.current('gamepad');
          onActionRef.current?.('play-pause');
        }

        prevButtons.set(gp.index, pressedNow);
      }

      if (frameDir) {
        if (frameDir !== activeDir) {
          activeDir = frameDir;
          dirPressedAt = now;
          lastRepeatAt = now;
          onModalityRef.current('gamepad');
          moveFocus(frameDir);
        } else if (
          now - dirPressedAt >= INITIAL_REPEAT_DELAY_MS &&
          now - lastRepeatAt >= REPEAT_INTERVAL_MS
        ) {
          lastRepeatAt = now;
          onModalityRef.current('gamepad');
          moveFocus(frameDir);
        }
      } else {
        activeDir = null;
      }

      hasConnectedGamepad = anyConnected;
      if (anyConnected) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };

    const startLoop = () => {
      if (rafId === null) {
        rafId = requestAnimationFrame(tick);
      }
    };

    // Check if a gamepad is already connected on mount
    try {
      const initial = navigator.getGamepads();
      hasConnectedGamepad = Array.from(initial).some(gp => Boolean(gp?.connected));
      if (hasConnectedGamepad) startLoop();
    } catch {
      // Ignore environments restricting getGamepads()
    }

    const onConnect = () => startLoop();
    const onDisconnect = () => {
      if (!hasConnectedGamepad && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('gamepaddisconnected', onDisconnect);
    return () => {
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('gamepaddisconnected', onDisconnect);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [active, enabled]);
}
