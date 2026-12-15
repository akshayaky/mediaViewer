import { useEffect, useRef, useState } from 'react';

export type MobileBackHandler = () => boolean | void;

interface BackStackEntry {
  id: number;
  handler: MobileBackHandler;
}

const mobileBackStack: BackStackEntry[] = [];
let nextBackId = 1;
let isHandlingPopstate = false;
let suppressNextPopstateCount = 0;

function hasBrowserHistory(): boolean {
  return typeof window !== 'undefined' && typeof window.history !== 'undefined';
}

function pushSheetSentinelIfNeeded(): void {
  if (!hasBrowserHistory()) return;
  if (!window.history.state?.isSheetOpen) {
    window.history.pushState({ ...window.history.state, isSheetOpen: true }, '');
  }
}

export function registerMobileBackHandler(handler: MobileBackHandler): () => void {
  const id = nextBackId++;
  const wasEmpty = mobileBackStack.length === 0;
  mobileBackStack.push({ id, handler });

  if (wasEmpty && !isHandlingPopstate) {
    pushSheetSentinelIfNeeded();
  }

  return () => {
    const idx = mobileBackStack.findIndex(entry => entry.id === id);
    if (idx === -1) return;
    mobileBackStack.splice(idx, 1);

    if (
      mobileBackStack.length === 0 &&
      !isHandlingPopstate &&
      hasBrowserHistory() &&
      window.history.state?.isSheetOpen &&
      suppressNextPopstateCount === 0
    ) {
      suppressNextPopstateCount += 1;
      window.history.back();
    }
  };
}

export function useMobileBackHandler(enabled: boolean, handler: MobileBackHandler): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    return registerMobileBackHandler(() => handlerRef.current());
  }, [enabled]);
}

export function hasMobileBackHandlers(): boolean {
  return mobileBackStack.length > 0;
}

export function clearMobileBackStackForTests(): void {
  mobileBackStack.length = 0;
  isHandlingPopstate = false;
  suppressNextPopstateCount = 0;
}

/**
 * Executes the topmost registered mobile back handler (LIFO).
 * Returns true if an overlay/sheet consumed the back press or a synthetic popstate should be ignored.
 */
export function dispatchMobileBack(): boolean {
  if (suppressNextPopstateCount > 0) {
    suppressNextPopstateCount -= 1;
    if (mobileBackStack.length > 0) {
      pushSheetSentinelIfNeeded();
    }
    return true;
  }

  if (mobileBackStack.length === 0) {
    return false;
  }

  isHandlingPopstate = true;
  try {
    const top = mobileBackStack[mobileBackStack.length - 1];
    const result = top.handler();
    const consumed = result !== false;

    if (consumed) {
      // Remove top if handler didn't synchronously unregister itself (React state updates are async)
      const stillIdx = mobileBackStack.findIndex(entry => entry.id === top.id);
      if (stillIdx !== -1) {
        mobileBackStack.splice(stillIdx, 1);
      }
      if (mobileBackStack.length > 0) {
        pushSheetSentinelIfNeeded();
      }
      return true;
    }
    return false;
  } finally {
    isHandlingPopstate = false;
  }
}

/**
 * Detects whether a virtual soft keyboard (IME) is open on mobile devices.
 */
export function useIsVirtualKeyboardOpen(thresholdPx: number = 150): boolean {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const isMobileDevice =
      typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    let maxHeight = Math.max(window.innerHeight, vv.height);
    let lastWidth = window.innerWidth;

    const check = () => {
      if (!isMobileDevice) {
        setIsOpen(window.innerHeight - vv.height > thresholdPx);
        return;
      }

      if (Math.abs(window.innerWidth - lastWidth) > 50) {
        lastWidth = window.innerWidth;
        maxHeight = Math.max(window.innerHeight, vv.height);
      } else {
        maxHeight = Math.max(maxHeight, window.innerHeight);
      }

      const heightDiff = maxHeight - vv.height;
      setIsOpen(heightDiff > thresholdPx);
    };

    check();
    vv.addEventListener('resize', check);
    window.addEventListener('resize', check);
    return () => {
      vv.removeEventListener('resize', check);
      window.removeEventListener('resize', check);
    };
  }, [thresholdPx]);

  return isOpen;
}
