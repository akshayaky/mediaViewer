import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { dbService } from '../services/DatabaseService';
import { TvModePreference } from '../types/media';

export type InputModality = 'dpad' | 'gamepad' | 'pointer';

export interface TvModeContextValue {
  isTvMode: boolean;
  isNativeAndroidTv: boolean;
  tvPreference: TvModePreference;
  overscanPadding: number;
  fullscreenOnDesktop: boolean;
  inputModality: InputModality;
  setTvPreference: (pref: TvModePreference) => Promise<void>;
  setOverscanPadding: (px: number) => Promise<void>;
  setFullscreenOnDesktop: (enabled: boolean) => Promise<void>;
  setInputModality: (modality: InputModality) => void;
}

declare global {
  interface Window {
    __VEYVIEW_IS_TV__?: boolean;
  }
}

const DEFAULT_OVERSCAN_PX = 40;

const TvModeContext = createContext<TvModeContextValue>({
  isTvMode: false,
  isNativeAndroidTv: false,
  tvPreference: 'auto',
  overscanPadding: DEFAULT_OVERSCAN_PX,
  fullscreenOnDesktop: true,
  inputModality: 'pointer',
  setTvPreference: async () => {},
  setOverscanPadding: async () => {},
  setFullscreenOnDesktop: async () => {},
  setInputModality: () => {},
});

const isTauriEnv = (): boolean =>
  typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

const isAndroidEnv = (): boolean =>
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

function detectHeuristicTv(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__VEYVIEW_IS_TV__ === true) return true;
  if (typeof window.matchMedia === 'function') {
    const noPointer = window.matchMedia('(pointer: none)').matches;
    const largeScreen = window.innerWidth >= 960;
    if (noPointer && largeScreen) return true;
  }
  return false;
}

export const TvModeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isNativeAndroidTv, setIsNativeAndroidTv] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(window.__VEYVIEW_IS_TV__) : false
  );
  const [tvPreference, setTvPreferenceState] = useState<TvModePreference>('auto');
  const [overscanPadding, setOverscanPaddingState] = useState<number>(DEFAULT_OVERSCAN_PX);
  const [fullscreenOnDesktop, setFullscreenOnDesktopState] = useState<boolean>(true);
  const [inputModality, setInputModality] = useState<InputModality>(() =>
    detectHeuristicTv() ? 'dpad' : 'pointer'
  );
  const [heuristicTv, setHeuristicTv] = useState<boolean>(() => detectHeuristicTv());
  const appliedDesktopFullscreenRef = useRef(false);

  const isTvMode = useMemo(() => {
    if (tvPreference === 'on') return true;
    if (tvPreference === 'off') return false;
    return isNativeAndroidTv || heuristicTv;
  }, [tvPreference, isNativeAndroidTv, heuristicTv]);

  useEffect(() => {
    let active = true;

    if (isTauriEnv()) {
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke<boolean>('is_tv_device'))
        .then(nativeTv => {
          if (!active) return;
          if (nativeTv) {
            window.__VEYVIEW_IS_TV__ = true;
            setIsNativeAndroidTv(true);
            setInputModality(prev => (prev === 'pointer' ? 'dpad' : prev));
          }
        })
        .catch(() => {});
    }

    dbService
      .getSettings()
      .then(settings => {
        if (!active) return;
        if (settings.tv_mode === 'auto' || settings.tv_mode === 'on' || settings.tv_mode === 'off') {
          setTvPreferenceState(settings.tv_mode);
        }
        if (typeof settings.tv_overscan_padding === 'number' && Number.isFinite(settings.tv_overscan_padding)) {
          setOverscanPaddingState(Math.max(0, Math.min(80, settings.tv_overscan_padding)));
        }
        if (typeof settings.tv_fullscreen_on_desktop === 'boolean') {
          setFullscreenOnDesktopState(settings.tv_fullscreen_on_desktop);
        }
      })
      .catch(() => {});

    const handleResize = () => {
      setHeuristicTv(detectHeuristicTv());
    };
    window.addEventListener('resize', handleResize);
    return () => {
      active = false;
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (isTvMode) {
      root.setAttribute('data-tv-mode', 'true');
      root.style.setProperty('--tv-safe-x', `${overscanPadding}px`);
      root.style.setProperty('--tv-safe-y', `${Math.round(overscanPadding * 0.58)}px`);
    } else {
      root.removeAttribute('data-tv-mode');
      root.style.setProperty('--tv-safe-x', '0px');
      root.style.setProperty('--tv-safe-y', '0px');
    }
  }, [isTvMode, overscanPadding]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-tv-input', inputModality);
  }, [inputModality]);

  // Track pointer vs keyboard/D-pad modality automatically
  useEffect(() => {
    if (!isTvMode) return;
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || event.pointerType === 'touch') {
        setInputModality('pointer');
      }
    };
    window.addEventListener('pointerdown', handlePointerMove, { passive: true });
    return () => window.removeEventListener('pointerdown', handlePointerMove);
  }, [isTvMode]);

  // Desktop 10-foot fullscreen convenience
  useEffect(() => {
    if (!isTauriEnv() || isAndroidEnv()) return;
    if (isTvMode && fullscreenOnDesktop) {
      appliedDesktopFullscreenRef.current = true;
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_fullscreen', { fullscreen: true }))
        .catch(() => {});
    } else if (!isTvMode && appliedDesktopFullscreenRef.current) {
      appliedDesktopFullscreenRef.current = false;
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_fullscreen', { fullscreen: false }))
        .catch(() => {});
    }
  }, [isTvMode, fullscreenOnDesktop]);

  const setTvPreference = useCallback(async (pref: TvModePreference) => {
    setTvPreferenceState(pref);
    if (pref === 'on') {
      setInputModality(prev => (prev === 'pointer' ? 'dpad' : prev));
    }
    await dbService.saveSetting('tv_mode', pref);
  }, []);

  const setOverscanPadding = useCallback(async (px: number) => {
    const clamped = Math.max(0, Math.min(80, Math.round(px)));
    setOverscanPaddingState(clamped);
    await dbService.saveSetting('tv_overscan_padding', clamped);
  }, []);

  const setFullscreenOnDesktop = useCallback(async (enabled: boolean) => {
    setFullscreenOnDesktopState(enabled);
    await dbService.saveSetting('tv_fullscreen_on_desktop', enabled);
  }, []);

  const value = useMemo<TvModeContextValue>(
    () => ({
      isTvMode,
      isNativeAndroidTv,
      tvPreference,
      overscanPadding,
      fullscreenOnDesktop,
      inputModality,
      setTvPreference,
      setOverscanPadding,
      setFullscreenOnDesktop,
      setInputModality,
    }),
    [
      isTvMode,
      isNativeAndroidTv,
      tvPreference,
      overscanPadding,
      fullscreenOnDesktop,
      inputModality,
      setTvPreference,
      setOverscanPadding,
      setFullscreenOnDesktop,
    ]
  );

  return <TvModeContext.Provider value={value}>{children}</TvModeContext.Provider>;
};

export function useTvMode(): TvModeContextValue {
  return useContext(TvModeContext);
}
