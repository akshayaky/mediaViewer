import React, { useState, useEffect } from 'react';
import {
  Home,
  Film,
  Tv,
  Gamepad2,
  History,
  Settings,
  Tv2,
  Inbox,
  MoreHorizontal,
  X,
  ChevronLeft,
  ChevronRight,
  Search
} from 'lucide-react';
import { dbService } from '../services/DatabaseService';
import { getSidebarAccentColors } from '../helper/mediaDetailTheme';
import { useTvMode } from '../tv/TvModeContext';

export type NavTab = 'home' | 'movies' | 'tv' | 'games' | 'history' | 'inbox' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
  accentColor?: string;
  onOpenUniversalSearch: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  isCollapsed,
  setIsCollapsed,
  accentColor,
  onOpenUniversalSearch
}) => {
  const { isTvMode } = useTvMode();
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [isMoreSheetOpen, setIsMoreSheetOpen] = useState(false);
  const [isTvSidebarFocused, setIsTvSidebarFocused] = useState(false);
  const accentColors = accentColor ? getSidebarAccentColors(accentColor) : null;
  const effectiveCollapsed = isTvMode ? !isTvSidebarFocused : isCollapsed;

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

  // Listen to custom back event to close More sheet if open
  useEffect(() => {
    if (isMoreSheetOpen) {
      window.history.pushState({ isSheetOpen: true }, '');
    }
  }, [isMoreSheetOpen]);

  useEffect(() => {
    const handleCloseSheets = (e: CustomEvent) => {
      if (isMoreSheetOpen) {
        setIsMoreSheetOpen(false);
        e.preventDefault();
      }
    };
    window.addEventListener('close-mobile-sheets' as any, handleCloseSheets);
    return () => {
      window.removeEventListener('close-mobile-sheets' as any, handleCloseSheets);
    };
  }, [isMoreSheetOpen]);

  const primaryNavItems: Array<{ id: NavTab; label: string; icon: React.ElementType; badge?: number }> = [
    { id: 'home' as NavTab, label: 'Home', icon: Home },
    { id: 'movies' as NavTab, label: 'Movies', icon: Film },
    { id: 'tv' as NavTab, label: 'TV Shows', icon: Tv },
    { id: 'games' as NavTab, label: 'Games', icon: Gamepad2 }
  ];

  const secondaryNavItems: Array<{ id: NavTab; label: string; icon: React.ElementType; badge?: number }> = [
    { id: 'history' as NavTab, label: 'History', icon: History },
    { id: 'inbox' as NavTab, label: 'Unmatched Inbox', icon: Inbox, badge: unmatchedCount },
    { id: 'settings' as NavTab, label: 'Settings', icon: Settings }
  ];

  const allNavItems: Array<{ id: NavTab | 'search'; label: string; icon: React.ElementType; badge?: number }> = isTvMode
    ? [
        ...primaryNavItems,
        { id: 'search', label: 'Search', icon: Search },
        ...secondaryNavItems
      ]
    : [...primaryNavItems, ...secondaryNavItems];

  const handleMobileTabSelect = (tab: NavTab) => {
    onSelectTab(tab);
    setIsMoreSheetOpen(false);
  };

  const isSecondaryActive = secondaryNavItems.some(item => item.id === activeTab);

  const sidebarSurfaceStyle: React.CSSProperties | undefined = accentColors
    ? {
        backgroundColor: accentColors.background.startsWith('#')
          ? `${accentColors.background.slice(0, 7)}cc` // Strips existing alpha if present, appends 80%
          : accentColors.background,
        backdropFilter: 'blur(40px) saturate(180%)',
        WebkitBackdropFilter: 'blur(40px) saturate(180%)',
      }
    : undefined;

  return (
    <>
      {/* Desktop & TV Sidebar (>= 900px or TV Mode) */}
      <aside
        data-media-sidebar
        data-focus-zone="sidebar"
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
        } ${accentColors ? '' : 'bg-[#111319]/80 backdrop-blur-xl'} ${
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
 justify-center cursor-pointer transition-all duration-200 z-50 shadow-xl hover:scale-110 active:scale-95 ${
             accentColors
               ? 'hover:brightness-125'
               : 'bg-[#111319]/80 backdrop-blur-xl text-white/60 hover:text-white'
           }`}
           style={
             accentColors
               ? {
                   ...sidebarSurfaceStyle,
                   color: accentColors.inactiveForeground,
                 }
               : undefined
           }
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
                   className="font-semibold text-lg text-white tracking-tight leading-tight whitespace-nowrap"
                   style={accentColors ? { color: accentColors.inactiveForeground } : undefined}
                 >
                   My Media
                 </h1>
                 <p
                   className="text-[10px] text-white/40 font-bold tracking-[0.15em] uppercase"
                   style={accentColors ? { color: accentColors.inactiveForeground, opacity: 0.65 } : undefined}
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
              const isActive = item.id !== 'search' && activeTab === item.id;
              const hasBadge = item.badge !== undefined && item.badge > 0;

              return (
                <button
                  key={item.id}
                  onClick={event => {
                    if (item.id === 'search') {
                      onOpenUniversalSearch();
                    } else {
                      if (isTvMode) {
                        setIsTvSidebarFocused(false);
                        event.currentTarget.blur();
                      }
                      onSelectTab(item.id);
                    }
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
                    color: accentColors?.inactiveForeground,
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
                        className={`absolute -top-1.5 -right-1.5 z-10 text-white text-[9px] font-bold h-4 min-w-4 px-1 flex items-center justify-center rounded-full shadow-sm ring-1 ring-white/20 ${accentColors ? '' : 'bg-[#E27D12]'}`}
                        style={accentColors ? { backgroundColor: accentColors.activeBackground } : undefined}
                      >
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    )}

                    {!effectiveCollapsed && <span className="whitespace-nowrap transition-colors duration-300">{item.label}</span>}
                  </div>

                  {/* Expanded Badge (Right-aligned layout) */}
                  {!effectiveCollapsed && item.badge != undefined && hasBadge &&  (
                    <span className={`text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm ring-1 ring-white/20 ${accentColors ? '' : 'bg-[#E27D12]'}`}
                          style={accentColors ? { backgroundColor: accentColors.activeBackground } : undefined}>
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
             className="flex items-center space-x-2 text-white/40"
             style={accentColors ? { color: accentColors.inactiveForeground, opacity: 0.65 } : undefined}
           >
             <span className="relative flex h-2 w-2">
               <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
               <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
             </span>
             {!effectiveCollapsed && <span className="whitespace-nowrap font-medium transition-colors group-hover:text-white/60">SQLite Engine Ready</span>}
           </div>
           {!effectiveCollapsed && (
             <span
               className="font-mono text-[10px] text-white/30 tracking-tighter"
               style={accentColors ? { color: accentColors.inactiveForeground, opacity: 0.5 } : undefined}
             >
               v1.0.0
             </span>
           )}
         </div>
       </aside>

      {/* Mobile Bottom Navigation (< 900px) */}
      {!isTvMode && (
      <nav
        className="flex sidebar:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-white/10 shadow-2xl items-center justify-around px-2 py-2"
        style={
            accentColors
              ? {
                  // If accentColors.background is already rgba/hsla, use it directly. 
                  // Otherwise, we ensure a safe fallback color layer with solid contrast.
                  backgroundColor: accentColors.background.startsWith('#')
                    ? `${accentColors.background.slice(0, 7)}cc` // Strips existing alpha if present, appends 80%
                    : accentColors.background,
                  
                  // Unified heavy blur to squash background text-checkerboarding completely
                  backdropFilter: 'blur(40px) saturate(180%)',
                  WebkitBackdropFilter: 'blur(40px) saturate(180%)',
                }
              : {
                  backgroundColor: 'rgba(17, 19, 25, 0.58)',
                  backdropFilter: 'blur(24px) saturate(180%)',
                  WebkitBackdropFilter: 'blur(24px) saturate(180%)',
                  paddingBottom: 'calc(0.5rem + var(--sab, 0px))'
                }
          }
      >
        {primaryNavItems.map(item => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <React.Fragment key={item.id}>
              <button
                onClick={() => handleMobileTabSelect(item.id)}
                className={`flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl transition-all touch-target cursor-pointer ${
                  isActive ? 'text-[#E27D12] font-semibold' : 'text-gray-400 hover:text-white'
                }`}
                style={isActive ? {
                      backgroundColor: accentColors ? accentColors.activeBackground : 'rgba(255, 255, 255, 0.08)',
                    } : {
                      backgroundColor: 'transparent',
                      color: accentColors?.inactiveForeground,
                    }}
              >
                <Icon className={`w-5 h-5 mb-1 ${isActive ? 'text-[#E27D12] scale-110' : 'text-gray-400'}`}
                  style={accentColors
                    ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground }
                    : undefined}
                />
                <span
                  className="text-[10px] tracking-tight truncate max-w-[60px] text-center"
                  style={accentColors
                    ? { color: isActive ? '#FFFFFF' : accentColors.inactiveForeground }
                    : undefined}
                >
                  {item.label}
                </span>
              </button>
              {item.id === 'games' && (
                <button
                  type="button"
                  onClick={onOpenUniversalSearch}
                  aria-label="Search all media"
                  title="Search all media"
                  className="flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl transition-all touch-target cursor-pointer text-gray-400 hover:text-white"
                  style={{ backgroundColor: 'transparent', color: accentColors?.inactiveForeground }}
                >
                  <Search className="w-5 h-5 mb-1" />
                  <span className="text-[10px] tracking-tight truncate max-w-[60px] text-center">Search</span>
                </button>
              )}
            </React.Fragment>
          );
        })}

        {/* 6th Tab: More */}
        <button
          onClick={() => setIsMoreSheetOpen(true)}
          className={`relative flex flex-col items-center justify-center flex-1 py-1.5 px-1 rounded-xl transition-all touch-target cursor-pointer ${
            isSecondaryActive || isMoreSheetOpen ? 'text-[#E27D12] font-semibold' : 'text-gray-400 hover:text-white'
          }`}
          style={accentColors
                  ? { color: accentColors.inactiveForeground }
                  : undefined}
        >
          <div className="relative">
            <MoreHorizontal className={`w-5 h-5 mb-1 ${isSecondaryActive || isMoreSheetOpen ? 'text-[#E27D12] scale-110' : 'text-gray-400'}`} 
            style={
                    accentColors
                    ? { color: accentColors.inactiveForeground }
                    : undefined}
              />
            {unmatchedCount > 0 && (
              <span className="absolute -top-1 -right-2 bg-[#E27D12] text-white text-[9px] font-extrabold px-1.5 py-0.2 rounded-full ring-2 ring-[#111319]"
              style={accentColors
                  ? { 
                    color: '#ffffff',
                    backgroundColor: accentColors.activeBackground
                   }
                  : undefined}
              >
                {unmatchedCount}
              </span>
            )}
          </div>
          <span className="text-[10px] tracking-tight truncate text-center">More</span>
        </button>
      </nav>
      )}

      {/* Mobile "More" Bottom Sheet Overlay */}
      {!isTvMode && isMoreSheetOpen && (
        <div className="sidebar:hidden fixed inset-0 z-50 flex flex-col justify-end">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity"
            onClick={() => setIsMoreSheetOpen(false)}
          />

          {/* Sheet Drawer */}
          <div 
            className="relative z-50 border-t border-white/10 rounded-t-2xl p-5 shadow-2xl space-y-4 animate-in slide-in-from-bottom duration-250"
            style={{ 
              paddingBottom: 'calc(4.5rem + var(--sab, 0px))',
              backgroundColor: accentColors 
                ? (accentColors.background.startsWith('#')
                    ? `${accentColors.background.slice(0, 7)}cc`
                    : accentColors.background)
                : 'rgba(22, 24, 34, 0.8)',
              backdropFilter: 'blur(40px) saturate(180%)',
              WebkitBackdropFilter: 'blur(40px) saturate(180%)',
            }}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center space-x-2">
                <Tv2 className={`w-5 h-5 ${accentColors ? 'text-white' : 'text-[#E27D12]'}`} />
                <h3 className="text-base font-bold text-white tracking-tight">More Destinations</h3>
              </div>
              <button
                onClick={() => setIsMoreSheetOpen(false)}
                className="p-1.5 rounded-full bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2 py-1">
              {secondaryNavItems.map(item => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => handleMobileTabSelect(item.id)}
                    className={`w-full flex items-center justify-between p-3.5 rounded-xl font-medium text-sm transition-all cursor-pointer ${
                      isActive
                        ? (accentColors ? 'bg-white/10 border border-white/20 text-white' : 'bg-[#E27D12]/20 border border-[#E27D12]/40 text-[#E27D12]')
                        : (accentColors ? 'bg-white/5 hover:bg-white/10 text-white/70' : 'bg-[#1f2230] hover:bg-[#282c3f] text-gray-200')
                    }`}
                  >
                    <div className="flex items-center space-x-3.5">
                      <Icon className={`w-5 h-5 ${isActive ? (accentColors ? 'text-white' : 'text-[#E27D12]') : 'text-gray-400'}`} />
                      <span>{item.label}</span>
                    </div>

                    {item.badge !== undefined && item.badge > 0 && (
                      <span className={`text-white text-xs font-bold px-2 py-0.5 rounded-full ring-1 ring-white/20 ${accentColors ? '' : 'bg-[#E27D12]'}`}
                            style={accentColors ? { backgroundColor: accentColors.activeBackground } : undefined}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
};