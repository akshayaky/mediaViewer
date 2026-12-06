import { useEffect, useRef } from 'react';
import { FocusDirection, isEditableTextInput, moveFocus } from './spatialNavigation';
import { InputModality } from './TvModeContext';

type BackHandler = () => boolean;
const backHandlerStack: Array<{ id: number; handler: BackHandler }> = [];
let nextBackHandlerId = 1;

export function registerTvBackHandler(handler: BackHandler): () => void {
  const id = nextBackHandlerId++;
  backHandlerStack.push({ id, handler });
  return () => {
    const idx = backHandlerStack.findIndex(entry => entry.id === id);
    if (idx !== -1) backHandlerStack.splice(idx, 1);
  };
}

export function useTvBackHandler(enabled: boolean, handler: BackHandler): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    return registerTvBackHandler(() => handlerRef.current());
  }, [enabled]);
}

export function dispatchTvBack(fallback?: () => void): boolean {
  for (let i = backHandlerStack.length - 1; i >= 0; i--) {
    if (backHandlerStack[i].handler()) {
      return true;
    }
  }
  fallback?.();
  return false;
}

interface UseTvKeyboardNavigationOptions {
  enabled: boolean;
  onModalityChange: (modality: InputModality) => void;
  onBack: () => void;
}

const KEY_TO_DIRECTION: Record<string, FocusDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

function isEditableTextElement(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const nonTextTypes = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file']);
    return !nonTextTypes.has(el.type);
  }
  return el.isContentEditable;
}

export function useTvKeyboardNavigation({
  enabled,
  onModalityChange,
  onBack,
}: UseTvKeyboardNavigationOptions): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const onModalityRef = useRef(onModalityChange);
  onModalityRef.current = onModalityChange;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // Components like VideoPlayerModal, HighlightedFilterInput, or UniversalSearchOverlay
      // handle their own specialized keys and call preventDefault() when consumed.
      if (event.defaultPrevented) return;
      if (document.documentElement.getAttribute('data-tv-player-active') === 'true') return;

      const direction = KEY_TO_DIRECTION[event.key];
      const active = document.activeElement;

      if (direction) {
        if (active instanceof HTMLInputElement && active.type === 'range') {
          if (direction === 'left' || direction === 'right') return;
        }

        if (isEditableTextElement(active)) {
          // Box-focused text input: D-pad moves focus to other elements instead of moving text caret
          if (active.hasAttribute('data-tv-box-focus')) {
            event.preventDefault();
            onModalityRef.current('dpad');
            moveFocus(direction);
            return;
          }
          // Actively editing text: allow Left/Right caret movement, and let Up/Down move focus away
          if (direction === 'left' || direction === 'right') return;
          event.preventDefault();
          onModalityRef.current('dpad');
          moveFocus(direction);
          return;
        }

        if (active instanceof HTMLSelectElement) {
          return;
        }

        event.preventDefault();
        onModalityRef.current('dpad');
        moveFocus(direction);
        return;
      }

      if (event.key === 'Enter' && active instanceof HTMLElement && active.hasAttribute('data-tv-box-focus')) {
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
          event.preventDefault();
          active.readOnly = false;
          active.removeAttribute('data-tv-box-focus');
          active.focus();
          return;
        }
      }

      if (event.key === 'Escape' || event.key === 'BrowserBack') {
        if (isEditableTextElement(active)) {
          event.preventDefault();
          active.blur();
          return;
        }
        event.preventDefault();
        onModalityRef.current('dpad');
        dispatchTvBack(onBackRef.current);
        return;
      }

      if (event.key === 'Backspace' && !isEditableTextElement(active)) {
        event.preventDefault();
        onModalityRef.current('dpad');
        dispatchTvBack(onBackRef.current);
      }
    };

    const handleNativeTvBack = () => {
      if (document.documentElement.getAttribute('data-tv-player-active') === 'true') return;
      onModalityRef.current('dpad');
      dispatchTvBack(onBackRef.current);
    };

    const handleBoxFocusClick = (event: MouseEvent) => {
      const target = event.target;
      if (
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        isEditableTextInput(target) &&
        target.hasAttribute('data-tv-box-focus')
      ) {
        target.readOnly = false;
        target.removeAttribute('data-tv-box-focus');
        target.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('click', handleBoxFocusClick, true);
    window.addEventListener('tv-back', handleNativeTvBack);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('click', handleBoxFocusClick, true);
      window.removeEventListener('tv-back', handleNativeTvBack);
    };
  }, [enabled]);
}
