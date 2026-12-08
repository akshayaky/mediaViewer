import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { useMobileBackHandler } from '../helper/mobileBackStack';
import { focusElementSafely, popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  alertOnly?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  alertOnly = false,
  onConfirm,
  onCancel,
}) => {
  useTvBackHandler(isOpen, () => {
    onCancel();
    return true;
  });
  useMobileBackHandler(isOpen, () => {
    onCancel();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    pushFocusSnapshot();
    const timer = setTimeout(() => {
      const target =
        document.querySelector<HTMLElement>('[data-confirm-modal="true"] [data-tv-autofocus="true"]') ||
        document.querySelector<HTMLElement>('[data-confirm-modal="true"] button');
      focusElementSafely(target, 'auto');
    }, 20);
    return () => {
      clearTimeout(timer);
      requestAnimationFrame(() => popFocusSnapshot());
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      data-focus-zone="modal"
      data-confirm-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 p-6 backdrop-blur-md"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-white/15 bg-[#141620] p-6 shadow-2xl space-y-5"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                destructive ? 'bg-red-500/15 text-red-400' : 'bg-[#E27D12]/15 text-[#E27D12]'
              }`}
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
            <h2 className="text-lg font-bold text-white">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-gray-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="text-sm text-gray-300 leading-relaxed">{message}</p>

        <div className="flex items-center justify-end gap-3 pt-1">
          {!alertOnly && (
            <button
              type="button"
              data-tv-autofocus={destructive ? 'true' : undefined}
              onClick={onCancel}
              className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-semibold text-gray-200 hover:bg-white/10 cursor-pointer"
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="button"
            data-tv-autofocus={!destructive || alertOnly ? 'true' : undefined}
            onClick={onConfirm}
            className={`rounded-xl px-5 py-2.5 text-sm font-semibold text-white cursor-pointer ${
              destructive
                ? 'bg-red-600 hover:bg-red-500'
                : 'bg-[#E27D12] hover:bg-[#f08b1e]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
