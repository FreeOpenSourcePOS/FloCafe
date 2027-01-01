import { useEffect, useRef } from 'react';
import { POS_SEARCH_ATTRIBUTE } from '@/lib/pos-search-focus';

/** Detects keyboard-wedge barcode scanner input based on rapid keystroke intervals. */
const MAX_INTER_KEY_MS = 60;
const MIN_CODE_LENGTH = 4;

export function useBarcodeScanner(
  onScan: (code: string) => void,
  enabled: boolean = true,
  /** A burst typed into the POS search. Return true to consume its Enter. */
  onSearchScan?: (code: string, value: string) => boolean,
) {
  const bufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);
  const onScanRef = useRef(onScan);
  const onSearchScanRef = useRef(onSearchScan);

  useEffect(() => {
    onScanRef.current = onScan;
    onSearchScanRef.current = onSearchScan;
  }, [onScan, onSearchScan]);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const now = Date.now();
      const gap = now - lastKeyTimeRef.current;
      lastKeyTimeRef.current = now;

      if (e.key === 'Enter') {
        const code = bufferRef.current;
        bufferRef.current = '';
        // Defer Enter handling when a text input is focused to avoid
        // firing duplicate scans.
        const target = e.target as HTMLElement | null;
        const isTextInput =
          target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA' ||
          target?.isContentEditable;
        if (!isTextInput && code.length >= MIN_CODE_LENGTH) {
          try {
            onScanRef.current(code);
          } catch (error) {
            console.error('[useBarcodeScanner] Scan handler failed:', error);
          }
        }
        return;
      }

      // Single printable character keys only — ignore Shift/Tab/Escape/etc,
      // and reject anything with modifiers (real shortcuts, not a scan).
      if (e.key === 'Shift') return;
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
        bufferRef.current = '';
        return;
      }

      // A gap this large means either the first keystroke of a new sequence,
      // or genuine human typing — either way, start a fresh buffer.
      bufferRef.current = gap > MAX_INTER_KEY_MS ? e.key : bufferRef.current + e.key;
    };

    // Capture phase, so a consumed scan never reaches the search field's own Enter handler.
    const handleSearchEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      const target = e.target as HTMLInputElement | null;
      if (target?.getAttribute?.(POS_SEARCH_ATTRIBUTE) == null) return;
      const code = bufferRef.current;
      if (code.length < MIN_CODE_LENGTH || Date.now() - lastKeyTimeRef.current > MAX_INTER_KEY_MS) {
        return;
      }
      try {
        if (!onSearchScanRef.current?.(code, target.value)) return;
      } catch (error) {
        console.error('[useBarcodeScanner] Scan handler failed:', error);
      }
      bufferRef.current = '';
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('keydown', handleSearchEnter, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleSearchEnter, true);
      window.removeEventListener('keydown', handleKeyDown);
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
    };
  }, [enabled]);
}
