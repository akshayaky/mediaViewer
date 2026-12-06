import { useState, useEffect } from 'react';
import { SIDEBAR_BREAKPOINT } from '../constants/appConstants';
import { useTvMode } from '../tv/TvModeContext';

export interface UseSidebarPaddingResult {
  isDesktop: boolean;
  pagePadding: string;
  windowWidth: number;
}

export function useSidebarPadding(isCollapsed: boolean = false, sidebarHideEnabled: boolean = false): UseSidebarPaddingResult {
  const { isTvMode } = useTvMode();
  const [windowWidth, setWindowWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 0
  );

  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isDesktop = isTvMode || windowWidth >= SIDEBAR_BREAKPOINT;
  const pagePadding = isTvMode
    ? (sidebarHideEnabled ? 'calc(1rem + var(--tv-safe-x, 40px))' : 'calc(5rem + var(--tv-safe-x, 40px))')
    : isDesktop
      ? (sidebarHideEnabled ? '1rem' : (isCollapsed ? '6rem' : '18rem'))
      : '1rem';

  return { isDesktop, pagePadding, windowWidth };
}
