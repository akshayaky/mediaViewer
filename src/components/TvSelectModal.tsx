import { useEffect } from 'react';
import { Check, X } from 'lucide-react';
import { useTvBackHandler } from '../tv/useTvNavigation';
import { focusElementSafely, popFocusSnapshot, pushFocusSnapshot } from '../tv/spatialNavigation';

export interface TvSelectOption<T extends string> {
  value: T;
  label: string;
}

interface TvSelectModalProps<T extends string> {
  isOpen: boolean;
  title: string;
  options: TvSelectOption<T>[];
  value: T;
  onSelect: (value: T) => void;
  onClose: () => void;
}

export function TvSelectModal<T extends string>({
  isOpen,
  title,
  options,
  value,
  onSelect,
  onClose,
}: TvSelectModalProps<T>) {
  useTvBackHandler(isOpen, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    pushFocusSnapshot();
    const timer = setTimeout(() => {
      const selectedBtn =
        document.querySelector<HTMLElement>('[data-tv-select-modal="true"] [aria-selected="true"]') ||
        document.querySelector<HTMLElement>('[data-tv-select-modal="true"] button[data-tv-option="true"]');
      focusElementSafely(selectedBtn, 'auto');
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
      data-tv-select-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-6 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-2xl border border-white/15 bg-[#141620] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <h2 className="text-lg font-bold text-white">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="rounded-xl p-2 text-gray-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="max-h-[65vh] space-y-1.5 overflow-y-auto p-3">
          {options.map(option => {
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                data-tv-option="true"
                aria-selected={isSelected}
                onClick={() => {
                  onSelect(option.value);
                  onClose();
                }}
                className={`flex w-full items-center justify-between rounded-xl px-4 py-3 text-left text-base font-medium transition-colors ${
                  isSelected
                    ? 'bg-[#E27D12]/20 text-[#E27D12] border border-[#E27D12]/40'
                    : 'text-gray-200 hover:bg-white/10 border border-transparent'
                }`}
              >
                <span>{option.label}</span>
                {isSelected && <Check className="h-5 w-5 shrink-0" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
