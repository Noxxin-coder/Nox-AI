import { useCallback, useEffect, useRef } from 'react';

export type ShortcutKey =
  | 'ctrl+k'
  | 'ctrl+1' | 'ctrl+2' | 'ctrl+3' | 'ctrl+4' | 'ctrl+5' | 'ctrl+6' | 'ctrl+7'
  | 'ctrl+,'
  | 'ctrl+b'
  | 'ctrl+\\'
  | 'escape';

export interface ShortcutHandler {
  key: ShortcutKey;
  handler: () => void;
  description: string;
}

const keyCombos: Record<ShortcutKey, string> = {
  'ctrl+k':    'ctrl+k',
  'ctrl+1':    'ctrl+1',
  'ctrl+2':    'ctrl+2',
  'ctrl+3':    'ctrl+3',
  'ctrl+4':    'ctrl+4',
  'ctrl+5':    'ctrl+5',
  'ctrl+6':    'ctrl+6',
  'ctrl+7':    'ctrl+7',
  'ctrl+,':    'ctrl+,',
  'ctrl+b':    'ctrl+b',
  'ctrl+\\':   'ctrl+\\',
  escape:      'escape',
};

function parseKey(event: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('ctrl');
  if (event.altKey) parts.push('alt');
  if (event.shiftKey) parts.push('shift');
  if (event.metaKey) parts.push('meta');

  const key = event.key.toLowerCase();
  if (['control', 'alt', 'shift', 'meta'].includes(key)) return null;

  if (key === 'backslash') parts.push('\\');
  else if (key === 'comma') parts.push(',');
  else parts.push(key);

  return parts.join('+');
}

function isInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || (el as HTMLElement).isContentEditable;
}

export function useGlobalShortcuts(handlers: ShortcutHandler[]): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const handleKeydown = useCallback((event: KeyboardEvent) => {
    const combo = parseKey(event);
    if (!combo) return;

    // Allow Ctrl+K and Escape even inside inputs; block other single-key shortcuts
    const isInsideInput = isInputFocused();
    if (isInsideInput && combo !== 'ctrl+k' && combo !== 'escape') return;

    const match = handlersRef.current.find((h) => keyCombos[h.key] === combo);
    if (match) {
      event.preventDefault();
      match.handler();
    }
  }, []);

  useEffect(() => {
    document.addEventListener('keydown', handleKeydown);
    return () => document.removeEventListener('keydown', handleKeydown);
  }, [handleKeydown]);
}
