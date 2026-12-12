import React, { useState, useEffect } from 'react';
import {
  Home,
  Film,
  Tv,
  Gamepad2,
  History,
  Settings,
  Inbox,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  BarChart3,
  Power
} from 'lucide-react';
import { dbService } from '../services/DatabaseService';
import { gameTrackingService } from '../services/GameTrackingService';
import { getSidebarAccentColors } from '../helper/mediaDetailTheme';
import { useIsVirtualKeyboardOpen, useMobileBackHandler } from '../helper/mobileBackStack';
import { useTvMode } from '../tv/TvModeContext';

export type NavTab = 'home' | 'movies' | 'tv' | 'games' | 'search' | 'analytics' | 'history' | 'inbox' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
  accentColor?: string;
  disableAccentCssTransition?: boolean;
  onOpenUniversalSearch: () => void;
  onMobileDrawerOpenChange?: (isOpen: boolean) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  isCollapsed,
  setIsCollapsed,
  accentColor,
  disableAccentCssTransition = false,
  onOpenUniversalSearch,
  onMobileDrawerOpenChange,
}) => {
  const { isTvMode } = useTvMode();
  const isVirtualKeyboardOpen = useIsVirtualKeyboardOpen();
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [isMoreSheetOpen, setIsMoreSheetOpen] = useState(false);
  const [isTvSidebarFocused, setIsTvSidebarFocused] = useState(false);
  const accentColors = accentColor ? getSidebarAccentColors(accentColor) : null;
  const effectiveCollapsed = isTvMode ? !isTvSidebarFocused : isCollapsed;

  useEffect(() => {
    onMobileDrawerOpenChange?.(isMoreSheetOpen);
  }, [isMoreSheetOpen, onMobileDrawerOpenChange]);

  useMobileBackHandler(isMoreSheetOpen && !isTvMode, () => {
    setIsMoreSheetOpen(false);
    return true;
  });

  useEffect(() => {
    let isMounted = true;
    const refreshUnmatchedCount = async () => {
      const files = await dbService.getUnmatchedLocalFiles();
      if (isMounted) setUnmatchedCount(files.length);
    };
    const handleLibraryUpdate = () => { void refreshUnmatchedCount(); };

    void refreshUnmatchedCount();
    window.addEventListener('library-scanned', handleLibraryUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener('library-scanned', handleLibraryUpdate);
    };
  }, []);

  const primaryNavItems: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ElementType; badge?: number }> = [
    { id: 'home', label: 'Home', shortLabel: 'Home', icon: Home },
    { id: 'movies', label: 'Movies', shortLabel: 'Movies', icon: Film },
    { id: 'tv', label: 'TV Shows', shortLabel: 'TV', icon: Tv },
    { id: 'games', label: 'Games', shortLabel: 'Games', icon: Gamepad2 }
  ];

  const secondaryNavItems: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ElementType; badge?: number }> = [
    { id: 'analytics', label: 'Analytics', shortLabel: 'Stats', icon: BarChart3 },
    { id: 'history', label: 'History', shortLabel: 'History', icon: History },
    { id: 'inbox', label: 'Unmatched Inbox', shortLabel: 'Inbox', icon: Inbox, badge: unmatchedCount },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings }
  ];

  const allNavItems: Array<{ id: NavTab; label: string; icon: React.ElementType; badge?: number }> = [
    ...primaryNavItems,
    { id: 'search', label: 'Search', icon: Search },
    ...secondaryNavItems
  ];

  const handleMobileTabSelect = (tab: NavTab) => {
    onSelectTab(tab);
    setIsMoreSheetOpen(false);
  };

  const isSecondaryActive = secondaryNavItems.some(item => item.id === activeTab);

  const sidebarSurfaceStyle: React.CSSProperties = accentColors
    ? {
        backgroundColor: accentColors.background.startsWith('#')
          ? `${accentColors.background.slice(0, 7)}cc`
          : accentColors.background,
        backdropFilter: 'blur(40px) saturate(180%)',
        WebkitBackdropFilter: 'blur(40px) saturate(180%)',
      }
    : {
        backgroundColor: 'rgba(17, 19, 25, 0.8)',
        backdropFilter: 'blur(24px) saturate(180%)',
        WebkitBackdropFilter: 'blur(24px) saturate(180%)',
      };

  const colorTransitionClass = disableAccentCssTransition
    ? ''
    : 'transition-colors duration-300 ease-[cubic-bezier(0.2,0,0,1)]';

  const mobileGlassStyle: React.CSSProperties = accentColors
    ? {
        backgroundColor: accentColors.background.startsWith('#')
          ? `${accentColors.background.slice(0, 7)}cc`
          : accentColors.background,
        backdropFilter: 'blur(28px) saturate(180%)',
        WebkitBackdropFilter: 'blur(28px) saturate(180%)',
      }
    : {
        backgroundColor: 'rgba(17, 19, 25, 0.72)',
        backdropFilter: 'blur(28px) saturate(180%)',
        WebkitBackdropFilter: 'blur(28px) saturate(180%)',
      };

  return (
    <>
      {/* Desktop & TV Sidebar (>= 900px or TV Mode) */}
      <aside
        data-media-sidebar
        data-focus-zone="sidebar"
        data-accent-js-driven={disableAccentCssTransition ? 'true' : undefined}
        onFocusCapture={() => {
          if (isTvMode) setIsTvSidebarFocused(true);
        }}
        onBlurCapture={event => {
          if (isTvMode && !event.currentTarget.contains(event.relatedTarget as Node)) {
            setIsTvSidebarFocused(false);
          }
        }}
        className={`${isTvMode ? 'flex' : 'hidden sidebar:flex'} fixed inset-y-0 left-0 flex-col justify-between select-none z-40 transition-[width] duration-500
          ease-[cubic-bezier(0.16,1,0.3,1)] ${
          effectiveCollapsed ? 'w-20' : 'w-64'
        } ${
          // Hide sidebar when in detail view unless hovered
          'mdv-sidebar-detail-hidden'
        }`}
          style={sidebarSurfaceStyle}
        >
         {/* Collapse Toggle Button */}
         {!isTvMode && (
         <button
           onClick={() => setIsCollapsed(!isCollapsed)}
           data-tauri-drag-region="false"
           className={`absolute -right-3 top-[52px] w-6 h-6 border border-white/10 rounded-full flex items-center
 justify-center cursor-pointer transition-[transform,background-color,color] duration-300 z-50 shadow-xl hover:scale-110 active:scale-95 ${
             accentColors
               ? 'hover:brightness-125'
               : 'hover:text-white'
           }`}
           style={{
             ...sidebarSurfaceStyle,
             color: accentColors ? accentColors.inactiveForeground : 'rgba(255, 255, 255, 0.6)',
           }}
           title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
         >
           {isCollapsed ? (
             <ChevronRight className="w-3 h-3" />
           ) : (
             <ChevronLeft className="w-3 h-3" />
           )}
         </button>
         )}

         <div className="flex flex-col h-full">
           {/* App Title Header */}
           <div className={`p-4 flex items-center border-b border-white/5 transition-all duration-300 ${effectiveCollapsed ? 'justify-center' :
 'space-x-3 p-6'}`}>
             <div
               className={`w-10 h-10 min-w-10 rounded-xl flex items-center justify-center shadow-lg ring-1 ring-white/20 transition-transform
 duration-300 ${accentColors ? '' : ''}`}
             >
               <img src = "/img-logo.png" />

             </div>

             {!effectiveCollapsed && (
               <div className="animate-in fade-in slide-in-from-left-2 duration-500 fill-mode-forwards">
                 <h1
                   className={`font-semibold text-lg tracking-tight leading-tight whitespace-nowrap ${colorTransitionClass}`}
                   style={{ color: accentColors ? accentColors.inactiveForeground : '#ffffff' }}
                 >
                   My Media
                 </h1>
                 <p
                   className={`text-[10px] font-bold tracking-[0.15em] uppercase ${colorTransitionClass}`}
                   style={{
                     color: accentColors ? accentColors.inactiveForeground : 'rgba(255, 255, 255, 0.4)',
                     opacity: accentColors ? 0.65 : 1,
                   }}
                 >
                   Library
                 </p>
               </div>
             )}
           </div>

           {/* Navigation Items */}
           <nav className="p-3 space-y-1.5 flex-1 overflow-y-auto overflow-x-hidden scrollbar-hide">
            {allNavItems.map(item => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const hasBadge = item.badge !== undefined && item.badge > 0;

              return (
                <button
                  key={item.id}
                  onClick={event => {
                    if (isTvMode) {
                      setIsTvSidebarFocused(false);
                      event.currentTarget.blur();
                    }
                    onSelectTab(item.id);
                  }}
                  aria-current={isActive ? 'page' : undefined}
                  title={effectiveCollapsed ? item.label : undefined}
                  className={`group relative w-full flex items-center rounded-xl ${isTvMode ? 'text-base py-3' : 'text-sm'} font-medium transition-all duration-300 cursor-pointer ${
                    effectiveCollapsed ? 'justify-center p-3' : 'justify-between px-4 py-2.5'
                  } ${
                    isActive
                      ? 'text-white ring-1 ring-white/10 shadow-[0_4px_12px_rgba(0,0,0,0.2),inset_0_0_0_1px_rgba(255,255,255,0.1)]'
                      : 'text-white/70 hover:text-white hover:translate-x-1 active:scale-[0.98]'
                  }`}
                  style={isActive ? {
                    backgroundColor: accentColors ? accentColors.activeBackground : 'rgba(255, 255, 255, 0.08)',
                  } : {
                    backgroundColor: 'transparent',
                    color: accentColors?.inactiveForeground ?? 'rgba(255, 255, 255, 0.7)',
                  }}
                >
                  {/* Icon & Label Container */}
                  <div className={`flex items-center ${effectiveCollapsed ? 'relative' : 'space-x-3.5'}`}>
                    <Icon
                      className={`w-5 h-5 min-w-5 transition-colors duration-300 ${
                        isActive
                          ? (accentColors ? 'text-white' : 'text-[#E27D12]')
                          : 'text-white/40 group-hover:text-white'
                      }`}
                      style={accentColors
                        ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground }
                        : undefined}
                    />
                    
                    {/* Collapsed Badge (Overlays the top-right of the icon) */}
                    {effectiveCollapsed && hasBadge && item.badge != undefined && (
                      <span 
                        className={`absolute -top-1.5 -right-1.5 z-10 text-white text-[9px] font-bold h-4 min-w-4 px-1 flex items-center justify-center rounded-full shadow-sm ring-1 ring-white/20 ${colorTransitionClass}`}
                        style={{ backgroundColor: accentColors ? accentColors.activeBackground : '#E27D12' }}
                      >
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    )}

                    {!effectiveCollapsed && <span className="whitespace-nowrap transition-colors duration-300">{item.label}</span>}
                  </div>

                  {/* Expanded Badge (Right-aligned layout) */}
                  {!effectiveCollapsed && item.badge != undefined && hasBadge &&  (
                    <span className={`text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm ring-1 ring-white/20 ${colorTransitionClass}`}
                          style={{ backgroundColor: accentColors ? accentColors.activeBackground : '#E27D12' }}>
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
         </div>

         {/* Footer System Status */}
         <div className={`p-4 border-t border-white/5 text-xs flex items-center transition-all duration-300 ${effectiveCollapsed ? 'justify-center' : 'justify-between'}`}>
           <div
             className={`flex items-center space-x-2 ${colorTransitionClass}`}
             style={{
               color: accentColors ? accentColors.inactiveForeground : 'rgba(255, 255, 255, 0.4)',
               opacity: accentColors ? 0.65 : 1,
             }}
           >
             <span className="relative flex h-2 w-2">
               <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
               <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
             </span>
             {!effectiveCollapsed && <span className="whitespace-nowrap font-medium transition-colors group-hover:text-white/60">SQLite Engine Ready</span>}
           </div>
           {!effectiveCollapsed && (
             <div className="flex items-center gap-2">
               <span
                 className={`font-mono text-[10px] tracking-tighter ${colorTransitionClass}`}
                 style={{
                   color: accentColors ? accentColors.inactiveForeground : 'rgba(255, 255, 255, 0.3)',
                   opacity: accentColors ? 0.5 : 1,
                 }}
               >
                 v1.0.0
               </span>
               {typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !/Android/i.test(navigator.userAgent) && (
                 <button
                   type="button"
                   onClick={() => void gameTrackingService.quitApplication()}
                   title="Quit Veyview Completely"
                   aria-label="Quit Veyview Completely"
                   className="p-1.5 rounded-lg text-white/40 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                 >
                   <Power className="w-3.5 h-3.5" />
                 </button>
               )}
             </div>
           )}
         </div>
       </aside>

      {/* Mobile Floating Expanding Glass Pill + Detached Search Circle (< 900px) */}
      {!isTvMode && !isVirtualKeyboardOpen && (
        <>
          {isMoreSheetOpen && (
            <div
              className="sidebar:hidden fixed inset-0 z-30"
              aria-hidden="true"
              onPointerDown={() => setIsMoreSheetOpen(false)}
            />
          )}
          <nav
            data-mobile-nav="true"
            aria-label="Mobile navigation"
            className="flex sidebar:hidden fixed bottom-[calc(0.75rem+var(--sab,0px))] left-[calc(0.75rem+var(--sal,0px))] right-[calc(0.75rem+var(--sar,0px))] z-40 items-end gap-2.5 pointer-events-none"
          >
            {/* Main Expanding Glass Pill */}
            <div
              className={`pointer-events-auto flex-1 min-w-0 rounded-[26px] border border-white/15 shadow-2xl shadow-black/50 overflow-hidden ${colorTransitionClass}`}
              style={mobileGlassStyle}
            >
              {/* Expandable Secondary Row (History, Inbox, Settings) */}
              <div
                className={`grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                  isMoreSheetOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                }`}
              >
                <div className="overflow-hidden">
                  <div className="grid grid-cols-4 gap-1 p-1.5 pb-1 border-b border-white/10">
                    {secondaryNavItems.map(item => {
                      const Icon = item.icon;
                      const isActive = activeTab === item.id;
                      const hasBadge = item.badge !== undefined && item.badge > 0;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleMobileTabSelect(item.id)}
                          className={`relative flex flex-col items-center justify-center min-h-[46px] py-1.5 px-1 rounded-2xl transition-colors cursor-pointer ${
                            isActive ? 'text-white font-semibold' : 'text-gray-300 hover:text-white'
                          }`}
                          style={
                            isActive
                              ? { backgroundColor: accentColors ? accentColors.activeBackground : 'rgba(226, 125, 18, 0.25)' }
                              : { color: accentColors?.inactiveForeground }
                          }
                        >
                          <div className="relative">
                            <Icon
                              className="w-4 h-4 mb-0.5"
                              style={accentColors ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground } : undefined}
                            />
                            {hasBadge && item.badge !== undefined && (
                              <span
                                className={`absolute -top-1.5 -right-2.5 text-white text-[9px] font-extrabold px-1 py-0.2 rounded-full ring-1 ring-[#111319] ${
                                  accentColors ? '' : 'bg-[#E27D12]'
                                }`}
                                style={accentColors ? { backgroundColor: accentColors.activeBackground } : undefined}
                              >
                                {item.badge > 99 ? '99+' : item.badge}
                              </span>
                            )}
                          </div>
                          <span
                            className="text-[10px] tracking-tight truncate max-w-full"
                            style={accentColors ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground } : undefined}
                          >
                            {item.shortLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Primary Bottom Pill Row */}
              <div className="flex items-center p-1 gap-0.5">
                {primaryNavItems.map(item => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleMobileTabSelect(item.id)}
                      className={`flex flex-col items-center justify-center flex-1 min-w-0 min-h-[44px] py-1 px-0.5 rounded-[20px] transition-[background-color,color] duration-300 cursor-pointer ${
                        isActive ? 'text-white font-semibold' : 'text-gray-300 hover:text-white'
                      }`}
                      style={
                        isActive
                          ? { backgroundColor: accentColors ? accentColors.activeBackground : 'rgba(255, 255, 255, 0.12)' }
                          : { backgroundColor: 'transparent', color: accentColors?.inactiveForeground }
                      }
                    >
                      <Icon
                        className={`w-[18px] h-[18px] mb-0.5 transition-transform ${
                          isActive ? 'scale-105 text-[#E27D12]' : ''
                        }`}
                        style={accentColors ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground } : undefined}
                      />
                      <span
                        className="text-[10px] leading-tight tracking-tight truncate max-w-full"
                        style={accentColors ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground } : undefined}
                      >
                        {item.shortLabel}
                      </span>
                    </button>
                  );
                })}

                {/* Expand / Collapse Tray Toggle */}
                <button
                  type="button"
                  onClick={() => setIsMoreSheetOpen(prev => !prev)}
                  aria-label={isMoreSheetOpen ? 'Collapse extra navigation' : 'Expand extra navigation'}
                  aria-expanded={isMoreSheetOpen}
                  className={`relative flex items-center justify-center w-11 min-h-[44px] shrink-0 rounded-[20px] transition-all cursor-pointer ${
                    isMoreSheetOpen || isSecondaryActive ? 'text-white' : 'text-gray-300 hover:text-white'
                  }`}
                  style={
                    isMoreSheetOpen || isSecondaryActive
                      ? { backgroundColor: accentColors ? accentColors.activeBackground : 'rgba(226, 125, 18, 0.28)' }
                      : { backgroundColor: 'transparent', color: accentColors?.inactiveForeground }
                  }
                >
                  {isMoreSheetOpen ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronUp className="w-4 h-4" />
                  )}
                  {!isMoreSheetOpen && unmatchedCount > 0 && (
                    <span
                      className={`absolute top-1 right-1 text-white text-[9px] font-extrabold min-w-[15px] h-[15px] px-1 flex items-center justify-center rounded-full ring-1 ring-[#111319] ${
                        accentColors ? '' : 'bg-[#E27D12]'
                      }`}
                      style={accentColors ? { backgroundColor: accentColors.activeBackground } : undefined}
                    >
                      {unmatchedCount > 99 ? '99+' : unmatchedCount}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Detached Circular Search Glass Button */}
            <button
              type="button"
              onClick={() => {
                setIsMoreSheetOpen(false);
                onOpenUniversalSearch();
              }}
              aria-label="Search library"
              title="Search library"
              aria-current={activeTab === 'search' ? 'page' : undefined}
              className={`pointer-events-auto flex items-center justify-center w-[52px] h-[52px] shrink-0 rounded-full border border-white/15 shadow-2xl shadow-black/50 transition-[background-color,color,transform] duration-300 active:scale-95 cursor-pointer ${
                activeTab === 'search' ? 'text-white ring-1 ring-white/25' : 'text-gray-200 hover:text-white'
              }`}
              style={
                activeTab === 'search'
                  ? {
                      ...mobileGlassStyle,
                      backgroundColor: accentColors ? accentColors.activeBackground : '#E27D12',
                    }
                  : mobileGlassStyle
              }
            >
              <Search className="w-5 h-5" />
            </button>
          </nav>
        </>
      )}
    </>
  );
};