import { useSyncExternalStore } from 'react';
import { isTauri } from '@tauri-apps/api/core';

const subscribers = new Set<() => void>();
let focused: boolean | undefined;
let detach: (() => void) | undefined;

export function isWindowActive() {
  return typeof document !== 'undefined' && !document.hidden && (focused ?? document.hasFocus());
}

// A desktop WebView can still be "visible" while another app is in front.
// Listen to native focus too, including when the window goes to the tray.
export function subscribeWindowActivity(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    const update = (value: boolean) => {
      focused = value;
      subscribers.forEach(listener => listener());
    };
    const focus = () => update(true);
    const blur = () => update(false);
    const visibility = () => update(document.hasFocus());
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauri() && !/Android/i.test(navigator.userAgent)) {
      void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const stop = await getCurrentWindow().onFocusChanged(({ payload }) => {
          if (!disposed) update(payload);
        });
        if (disposed) stop();
        else unlisten = stop;
      }).catch(() => { /* DOM focus and visibility still work. */ });
    }
    detach = () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      focused = undefined;
    };
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      detach?.();
      detach = undefined;
    }
  };
}

export function useWindowActive() {
  return useSyncExternalStore(subscribeWindowActivity, isWindowActive, () => false);
}
