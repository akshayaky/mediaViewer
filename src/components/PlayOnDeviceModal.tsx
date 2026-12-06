import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Cast,
  Laptop,
  Loader2,
  Monitor,
  Server,
  Smartphone,
  X,
} from 'lucide-react';
import { getModalTheme } from '../helper/mediaDetailTheme';
import {
  LocalDeviceInfo,
  RemoteMediaFileInfo,
  RemotePeerAvailability,
} from '../sync/types';
import { LocalFile } from '../types/media';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { focusElementSafely, popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';

interface PlayOnDeviceModalProps {
  isOpen: boolean;
  onClose: () => void;
  mediaTitle: string;
  episodeTag?: string;
  accentColor?: string;
  localDevice: LocalDeviceInfo | null;
  localFile?: LocalFile;
  peerAvailabilities: RemotePeerAvailability[];
  isScanningPeers: boolean;
  onRefreshPeers: () => void;
  onPlayLocal: () => void;
  onStreamFromPeer: (peer: RemotePeerAvailability, file: RemoteMediaFileInfo) => void;
  onTriggerRemotePlay: (peer: RemotePeerAvailability, file?: RemoteMediaFileInfo) => Promise<void>;
  findMatchingPeerFile: (files: RemoteMediaFileInfo[]) => RemoteMediaFileInfo | undefined;
}

const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

function DeviceIcon({ name, className }: { name: string; className?: string }) {
  const lower = name.toLowerCase();
  if (lower.includes('android') || lower.includes('iphone') || lower.includes('phone')) {
    return <Smartphone className={className} />;
  }
  if (lower.includes('tv') || lower.includes('shield') || lower.includes('desktop') || lower.includes('windows') || lower.includes('pc')) {
    return <Monitor className={className} />;
  }
  return <Laptop className={className} />;
}

export const PlayOnDeviceModal: React.FC<PlayOnDeviceModalProps> = ({
  isOpen,
  onClose,
  mediaTitle,
  episodeTag,
  accentColor,
  localDevice,
  localFile,
  peerAvailabilities,
  isScanningPeers,
  onRefreshPeers,
  onPlayLocal,
  onStreamFromPeer,
  onTriggerRemotePlay,
  findMatchingPeerFile,
}) => {
  const hasLocalFile = Boolean(localFile?.exists);

  const peersWithFile = useMemo(
    () =>
      peerAvailabilities
        .map(p => ({ peer: p, file: p.online ? findMatchingPeerFile(p.files) : undefined }))
        .filter((item): item is { peer: RemotePeerAvailability; file: RemoteMediaFileInfo } => Boolean(item.file)),
    [peerAvailabilities, findMatchingPeerFile]
  );

  const [selectedTargetId, setSelectedTargetId] = useState<'local' | string>('local');
  const [selectedStreamSourceId, setSelectedStreamSourceId] = useState<string | null>(null);
  const [showSourcePicker, setShowSourcePicker] = useState(false);
  const [isTriggering, setIsTriggering] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Touch swipe-down-to-dismiss state for mobile bottom sheet
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const touchStartYRef = useRef<number | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setActionError(null);
    setShowSourcePicker(false);
    setSelectedTargetId('local');
    setDragOffsetY(0);
    setIsDraggingSheet(false);
    touchStartYRef.current = null;
  }, [isOpen]);

  useEffect(() => {
    if (hasLocalFile) {
      setSelectedStreamSourceId('__local__');
    } else if (peersWithFile.length > 0) {
      setSelectedStreamSourceId(prev =>
        prev && peersWithFile.some(p => p.peer.device.device_id === prev)
          ? prev
          : peersWithFile[0].peer.device.device_id
      );
    } else {
      setSelectedStreamSourceId(null);
    }
  }, [hasLocalFile, peersWithFile]);

  useTvBackHandler(isOpen, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    pushFocusSnapshot();
    const timer = setTimeout(() => {
      const target = document.querySelector<HTMLElement>('[aria-label="Play On Device"] button');
      focusElementSafely(target, 'auto');
    }, 30);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      requestAnimationFrame(() => popFocusSnapshot());
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // Match MediaDetailView's content background & light/dark tone
  const modalTheme = getModalTheme(accentColor);
  const surfaceStyle = modalTheme.surfaceStyle;

  const activeAccentHex = accentColor || '#E27D12';

  const selectedStreamPeer =
    selectedStreamSourceId && selectedStreamSourceId !== '__local__'
      ? peersWithFile.find(p => p.peer.device.device_id === selectedStreamSourceId)
      : undefined;

  const selectedRemotePeer =
    selectedTargetId !== 'local'
      ? peerAvailabilities.find(p => p.device.device_id === selectedTargetId)
      : undefined;
  const selectedRemoteFile = selectedRemotePeer
    ? findMatchingPeerFile(selectedRemotePeer.files)
    : undefined;

  const canPlayLocal =
    selectedTargetId === 'local' &&
    (selectedStreamSourceId === '__local__' ? hasLocalFile : Boolean(selectedStreamPeer));

  const canPlayRemote = Boolean(
    selectedRemotePeer && selectedRemotePeer.online && (selectedRemoteFile || hasLocalFile)
  );

  const canConfirm = !isTriggering && (canPlayLocal || canPlayRemote);

  const handleConfirm = async () => {
    setActionError(null);
    if (selectedTargetId === 'local') {
      if (selectedStreamSourceId === '__local__' && hasLocalFile) {
        onClose();
        onPlayLocal();
        return;
      }
      if (selectedStreamPeer) {
        onClose();
        onStreamFromPeer(selectedStreamPeer.peer, selectedStreamPeer.file);
        return;
      }
      return;
    }

    if (selectedRemotePeer && (selectedRemoteFile || hasLocalFile)) {
      setIsTriggering(true);
      try {
        await onTriggerRemotePlay(selectedRemotePeer, selectedRemoteFile);
        onClose();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to trigger playback on device.');
      } finally {
        setIsTriggering(false);
      }
    }
  };

  const handleCycleSource = () => {
    const options: string[] = [];
    if (hasLocalFile) options.push('__local__');
    for (const p of peersWithFile) {
      options.push(p.peer.device.device_id);
    }
    if (options.length <= 1) return;
    if (options.length === 2) {
      const idx = options.indexOf(selectedStreamSourceId || '');
      setSelectedStreamSourceId(options[(idx + 1) % options.length]);
    } else {
      setShowSourcePicker(prev => !prev);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const scrollEl = scrollBodyRef.current;
    const targetInsideScroll = scrollEl && scrollEl.contains(e.target as Node);
    if (targetInsideScroll && scrollEl.scrollTop > 2) {
      touchStartYRef.current = null;
      return;
    }
    touchStartYRef.current = e.touches[0].clientY;
    setIsDraggingSheet(true);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null) return;
    const deltaY = e.touches[0].clientY - touchStartYRef.current;
    if (deltaY > 0) {
      setDragOffsetY(deltaY);
    } else {
      setDragOffsetY(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    touchStartYRef.current = null;
    setIsDraggingSheet(false);
    if (dragOffsetY > 90) {
      setDragOffsetY(0);
      onClose();
    } else {
      setDragOffsetY(0);
    }
  };

  const actionLabel = (() => {
    const tag = episodeTag ? `${episodeTag} ` : '';
    if (selectedTargetId === 'local') {
      if (selectedStreamSourceId === '__local__' && hasLocalFile) {
        return `Play ${tag}on This Device`;
      }
      if (selectedStreamPeer) {
        return `Stream ${tag}from ${selectedStreamPeer.peer.device.device_name}`;
      }
      return 'No Source Available';
    }
    if (selectedRemotePeer) {
      if (!selectedRemoteFile && hasLocalFile) {
        return `Stream ${tag}to ${selectedRemotePeer.device.device_name}`;
      }
      return `Play ${tag}on ${selectedRemotePeer.device.device_name}`;
    }
    return 'Select a Device';
  })();

  const localSubtitle = hasLocalFile && selectedStreamSourceId === '__local__'
    ? 'Currently Selected • Local Playback'
    : selectedStreamPeer
      ? `Stream from ${selectedStreamPeer.peer.device.device_name}`
      : 'File not available on this device';

  const modalContent = (
    <div
      className="fixed inset-0 z-[60] flex flex-col justify-end sidebar:items-center sidebar:justify-center sidebar:p-4"
      role="dialog"
      aria-modal="true"
      data-focus-zone="modal"
      aria-label="Play On Device"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        style={{ opacity: dragOffsetY > 0 ? Math.max(0.2, 1 - dragOffsetY / 350) : 1 }}
        onClick={onClose}
      />

      {/* Bottom Sheet on Phone / Modal on Desktop */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className={`relative z-10 w-full sidebar:max-w-md border-t sidebar:border ${modalTheme.divider} rounded-t-3xl sidebar:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in slide-in-from-bottom sidebar:fade-in duration-200`}
        style={{
          ...surfaceStyle,
          paddingBottom: 'calc(1rem + var(--sab, 0px))',
          transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
          transition: isDraggingSheet ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* Drag Handle (Phone) */}
        <div className="sidebar:hidden flex justify-center pt-2.5 pb-1 touch-none">
          <div className={`w-10 h-1 rounded-full ${modalTheme.isLight ? 'bg-black/20' : 'bg-white/25'}`} />
        </div>

        {/* Header */}
        <div className="px-5 pt-3 pb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className={`text-lg font-bold ${modalTheme.textHeading} tracking-tight`}>Play On Device</h2>
            <p className={`text-xs ${modalTheme.textMuted} truncate`}>
              {episodeTag ? `${mediaTitle} · ${episodeTag}` : mediaTitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Play On Device modal"
            className={`w-8 h-8 rounded-full ${modalTheme.placeholderBox} ${modalTheme.closeBtn} flex items-center justify-center transition-colors cursor-pointer shrink-0`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div ref={scrollBodyRef} className="px-5 pb-3 overflow-y-auto space-y-4">
          {/* THIS DEVICE */}
          <div className="space-y-2">
            <div className={`text-[11px] font-bold uppercase tracking-wider ${modalTheme.textFaint}`}>
              This Device
            </div>
            <button
              type="button"
              onClick={() => setSelectedTargetId('local')}
              className={`w-full flex items-center justify-between gap-3 p-3 rounded-2xl border transition-all text-left cursor-pointer ${
                selectedTargetId === 'local'
                  ? (modalTheme.isLight ? 'bg-black/[0.08] border-black/25' : 'bg-white/12 border-white/25')
                  : `${modalTheme.surface} ${modalTheme.surfaceHover}`
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className={`w-10 h-10 rounded-xl ${modalTheme.placeholderBox} border ${modalTheme.divider} flex items-center justify-center shrink-0`}>
                  {isAndroid ? (
                    <Smartphone className={`w-5 h-5 ${modalTheme.textBody}`} />
                  ) : (
                    <Laptop className={`w-5 h-5 ${modalTheme.textBody}`} />
                  )}
                </div>
                <div className="min-w-0">
                  <div className={`text-sm font-semibold ${modalTheme.textHeading} truncate`}>
                    {localDevice?.deviceName || 'This Device'}
                  </div>
                  <div className={`text-xs ${modalTheme.textMuted} truncate`}>{localSubtitle}</div>
                </div>
              </div>
              <div
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                  selectedTargetId === 'local' ? 'border-emerald-400' : (modalTheme.isLight ? 'border-black/25' : 'border-white/35')
                }`}
              >
                {selectedTargetId === 'local' && (
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                )}
              </div>
            </button>
          </div>

          {/* PAIRED DEVICES */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className={`text-[11px] font-bold uppercase tracking-wider ${modalTheme.textFaint}`}>
                Paired Devices
              </span>
              <button
                type="button"
                onClick={onRefreshPeers}
                className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-500 hover:text-emerald-400 cursor-pointer"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isScanningPeers ? 'bg-emerald-400 animate-pulse' : 'bg-emerald-400'
                  }`}
                />
                <span>{isScanningPeers ? 'Scanning' : 'Refresh'}</span>
              </button>
            </div>

            {peerAvailabilities.length === 0 ? (
              <div className={`p-4 rounded-2xl ${modalTheme.surface} border text-center text-xs ${modalTheme.textFaint}`}>
                {isScanningPeers
                  ? 'Checking paired devices on your LAN...'
                  : 'No paired devices found. Pair a device in Settings → Local Wi-Fi Sync.'}
              </div>
            ) : (
              <div className="space-y-2">
                {peerAvailabilities.map(peer => {
                  const matchedFile = peer.online ? findMatchingPeerFile(peer.files) : undefined;
                  const isAvailable = Boolean(peer.online && (matchedFile || hasLocalFile));
                  const isSelected = selectedTargetId === peer.device.device_id;

                  const subtitle = !peer.online
                    ? 'Offline • Unavailable'
                    : matchedFile
                      ? 'Online • File available'
                      : hasLocalFile
                        ? 'Online • Stream from this device'
                        : 'Online • File not on device';

                  return (
                    <button
                      key={peer.device.device_id}
                      type="button"
                      disabled={!isAvailable}
                      onClick={() => setSelectedTargetId(peer.device.device_id)}
                      className={`w-full flex items-center justify-between gap-3 p-3 rounded-2xl border transition-all text-left ${
                        !isAvailable
                          ? 'bg-white/[0.03] border-white/5 opacity-50 cursor-not-allowed'
                          : isSelected
                            ? 'bg-emerald-500/15 border-emerald-400/50 cursor-pointer'
                            : 'bg-white/5 border-white/10 hover:bg-white/10 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                            isSelected
                              ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                              : 'bg-white/10 border-white/10 text-white/80'
                          }`}
                        >
                          <DeviceIcon name={peer.device.device_name} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className={`text-sm font-semibold ${modalTheme.textHeading} truncate`}>
                            {peer.device.device_name}
                          </div>
                          <div
                            className={`text-xs truncate ${
                              isSelected
                                ? 'text-emerald-400'
                                : isAvailable
                                  ? modalTheme.textMuted
                                  : modalTheme.textFaint
                            }`}
                          >
                            {subtitle}
                          </div>
                        </div>
                      </div>

                      {isAvailable && (
                        <div
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            isSelected ? 'border-emerald-400' : 'border-white/35'
                          }`}
                        >
                          {isSelected && (
                            <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Stream Source Bar (when playing on This Device and a network source is available) */}
          {selectedTargetId === 'local' && (selectedStreamPeer || (hasLocalFile && peersWithFile.length > 0)) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs">
                <div className="flex items-center gap-2 min-w-0 text-white/75">
                  <Server className="w-3.5 h-3.5 shrink-0 text-white/55" />
                  <span className="truncate">
                    Source:{' '}
                    <span className="font-semibold text-white">
                      {selectedStreamSourceId === '__local__'
                        ? 'This Device (Local)'
                        : selectedStreamPeer
                          ? `Local Network (${selectedStreamPeer.peer.device.device_name}${
                              selectedStreamPeer.peer.resolvedIp
                                ? ` · ${selectedStreamPeer.peer.resolvedIp}`
                                : ''
                            })`
                          : 'None'}
                    </span>
                  </span>
                </div>
                {(hasLocalFile ? 1 : 0) + peersWithFile.length > 1 && (
                  <button
                    type="button"
                    onClick={handleCycleSource}
                    className="font-semibold text-emerald-400 hover:text-emerald-300 shrink-0 cursor-pointer"
                  >
                    Change
                  </button>
                )}
              </div>

              {showSourcePicker && (
                <div className="p-2 rounded-xl bg-white/5 border border-white/10 space-y-1">
                  {hasLocalFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStreamSourceId('__local__');
                        setShowSourcePicker(false);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs cursor-pointer ${
                        selectedStreamSourceId === '__local__'
                          ? 'bg-white/15 text-white font-semibold'
                          : 'text-white/70 hover:bg-white/10'
                      }`}
                    >
                      This Device (Local file)
                    </button>
                  )}
                  {peersWithFile.map(({ peer }) => (
                    <button
                      key={peer.device.device_id}
                      type="button"
                      onClick={() => {
                        setSelectedStreamSourceId(peer.device.device_id);
                        setShowSourcePicker(false);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs cursor-pointer ${
                        selectedStreamSourceId === peer.device.device_id
                          ? 'bg-white/15 text-white font-semibold'
                          : 'text-white/70 hover:bg-white/10'
                      }`}
                    >
                      {peer.device.device_name}
                      {peer.resolvedIp ? ` (${peer.resolvedIp})` : ''}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {actionError && (
            <div className="px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-200">
              {actionError}
            </div>
          )}
        </div>

          {/* Footer Primary Action Button */}
        <div className="px-5 pt-2">
          <button
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirm}
            className={`w-full py-3.5 px-4 rounded-2xl font-bold text-sm ${canConfirm && modalTheme.isLight ? 'text-[#111827]' : 'text-white'} flex items-center justify-center gap-2 transition-all shadow-lg disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer hover:brightness-110 active:scale-[0.99]`}
            style={{
              backgroundColor: canConfirm ? activeAccentHex : (modalTheme.isLight ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.12)'),
            }}
          >
            {isTriggering ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Cast className="w-4 h-4" />
            )}
            <span>{actionLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
