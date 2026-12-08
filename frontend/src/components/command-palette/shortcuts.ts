import { hasOpenBlockingDialog } from '@/lib/onboarding';
import { normalizePathname } from '@/lib/utils';

export interface CommandPaletteKeyEventLike {
  key?: string;
  code?: string;
  keyCode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

export interface CommandPaletteShortcutContext {
  pathname: string | null | undefined;
  isOpen: boolean;
  hasBlockingDialog: boolean;
  hasSettingsSearchInput?: boolean;
}

export type CommandPaletteShortcutMatch = 'toggle-j' | 'toggle-k' | null;

export type OpenPaletteKeyDisposition = 'passthrough' | 'close' | 'contain';

export const COMMAND_PALETTE_CMD_K_EVENT = 'flo:command-palette-cmd-k';
export const COMMAND_PALETTE_OPEN_EVENT = 'flo:command-palette-open';

/** Programmatically requests opening the global Command Palette from non-shortcut UI triggers. */
export function requestOpenCommandPalette(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(COMMAND_PALETTE_OPEN_EVENT)
        : ({ type: COMMAND_PALETTE_OPEN_EVENT } as unknown as Event);
    window.dispatchEvent(event);
  } catch {
    // Ignore dispatch failures in restricted environments.
  }
}

export type DesktopQuickSearchOutcome =
  | 'pos-search'
  | 'settings-search'
  | 'command-palette'
  | 'ignored';

export interface DesktopQuickSearchOptions {
  pathname?: string;
  doc?: Document | null;
  isAuthenticated: boolean;
  onPosQuickSearch: () => void;
  onDispatchCommandPalette?: () => void;
}

/** Detects whether an Explain guided tour (which captures keyboard input globally) is active. */
export function hasActiveExplainTour(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return Boolean(doc.querySelector('[data-tour="tour-blocker"]'));
}

/**
 * Route-aware handler for Electron's CmdOrCtrl+K ('quick-search') accelerator.
 * Reuses hasOpenBlockingDialog so Practice Guided Tours do not block search, while
 * active Explain tours, native <dialog open>, and modal dialogs do.
 */
export function handleDesktopQuickSearchAction(
  options: DesktopQuickSearchOptions,
): DesktopQuickSearchOutcome {
  const doc =
    options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null;
  const currentPath = normalizePathname(
    options.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );
  const isPaletteOpen = Boolean(
    doc?.querySelector?.('[data-testid="command-palette-dialog"]:not([data-state="closed"])'),
  );
  const hasBlockingOverlay = hasOpenBlockingDialog(doc) || hasActiveExplainTour(doc);

  if (currentPath === '/pos') {
    if (!isPaletteOpen && !hasBlockingOverlay) {
      options.onPosQuickSearch();
      return 'pos-search';
    }
    return 'ignored';
  }

  if (currentPath === '/settings' && !isPaletteOpen) {
    const settingsInput = doc?.querySelector?.<HTMLInputElement>(
      '[data-testid="settings-search-input"]',
    );
    if (settingsInput && !hasBlockingOverlay) {
      settingsInput.focus();
      settingsInput.select();
      return 'settings-search';
    }
  }

  if (!isPaletteOpen && hasBlockingOverlay) {
    return 'ignored';
  }

  if (options.isAuthenticated) {
    if (options.onDispatchCommandPalette) {
      options.onDispatchCommandPalette();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(COMMAND_PALETTE_CMD_K_EVENT));
    }
    return 'command-palette';
  }

  return 'ignored';
}

const INTERNAL_ERROR_CODE_RE = /^[a-z0-9]+(?:_[a-z0-9]+)+$/i;

export function canOpenPaletteWithCmdK(
  pathname: string | null | undefined,
  hasSettingsSearchInput: boolean = false,
): boolean {
  const normalizedPath = normalizePathname(pathname);
  if (normalizedPath === '/pos') {
    return false;
  }
  if (normalizedPath === '/settings' && hasSettingsSearchInput) {
    return false;
  }
  return true;
}

export function formatCommandPaletteShortcutBadge(
  pathname: string | null | undefined,
  isMac: boolean,
  hasSettingsSearchInput: boolean = false,
): string {
  if (!canOpenPaletteWithCmdK(pathname, hasSettingsSearchInput)) {
    return isMac ? '⌘J' : 'Ctrl+J';
  }
  return isMac ? '⌘K / ⌘J' : 'Ctrl+K / Ctrl+J';
}

/**
 * Determines whether a keydown event should open or close the Global Command Palette.
 *
 * - Cmd/Ctrl+J opens/toggles on every dashboard route (including /pos and /settings).
 * - Cmd/Ctrl+K opens/toggles outside /pos (and defers to /settings inline search when present)
 *   so POS product search (/pos Cmd/Ctrl+K and /) and Settings search never regress.
 */
export function matchCommandPaletteShortcut(
  event: CommandPaletteKeyEventLike,
  context: CommandPaletteShortcutContext,
): CommandPaletteShortcutMatch {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
    return null;
  }

  const hasPrimaryModifier = Boolean(event.metaKey || event.ctrlKey);
  if (!hasPrimaryModifier || event.altKey || event.shiftKey) {
    return null;
  }

  const key = (event.key ?? '').toLowerCase();
  const normalizedPath = normalizePathname(context.pathname);

  if (key === 'j') {
    if (!context.isOpen && context.hasBlockingDialog) {
      return null;
    }
    return 'toggle-j';
  }

  if (key === 'k') {
    if (normalizedPath === '/pos') {
      return null;
    }
    if (
      !context.isOpen &&
      !canOpenPaletteWithCmdK(normalizedPath, Boolean(context.hasSettingsSearchInput))
    ) {
      return null;
    }
    if (!context.isOpen && context.hasBlockingDialog) {
      return null;
    }
    return 'toggle-k';
  }

  return null;
}

export function resolveOpenPaletteKeyDisposition(
  event: CommandPaletteKeyEventLike,
  context: Omit<CommandPaletteShortcutContext, 'isOpen'>,
): OpenPaletteKeyDisposition {
  if (event.key === 'Escape') {
    return 'passthrough';
  }
  const match = matchCommandPaletteShortcut(event, { ...context, isOpen: true });
  return match ? 'close' : 'contain';
}

/** Prevents browser omnibox hijack when Cmd/Ctrl+K is contained by the open palette (e.g. on /pos). */
export function shouldPreventContainedKeyDefault(event: CommandPaletteKeyEventLike): boolean {
  return Boolean(
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    (event.key ?? '').toLowerCase() === 'k',
  );
}

export function resolveCommandPaletteActionError(
  error: unknown,
  fallbackMessage: string,
  knownErrorMessages: Readonly<Record<string, string>> = {},
): string {
  const raw =
    typeof error === 'string'
      ? error
      : (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  if (typeof raw !== 'string') {
    return fallbackMessage;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return fallbackMessage;
  }
  if (Object.prototype.hasOwnProperty.call(knownErrorMessages, trimmed)) {
    return knownErrorMessages[trimmed];
  }
  if (INTERNAL_ERROR_CODE_RE.test(trimmed)) {
    return fallbackMessage;
  }
  return trimmed;
}

export function resolveShortcutContext(
  pathname: string | null | undefined,
  isOpen: boolean,
  doc: Document | null | undefined,
): CommandPaletteShortcutContext {
  const hasSettingsSearchInput = Boolean(
    doc &&
    typeof doc.querySelector === 'function' &&
    doc.querySelector('[data-testid="settings-search-input"]'),
  );
  return {
    pathname,
    isOpen,
    hasBlockingDialog: isOpen ? false : hasOpenBlockingDialog(doc) || hasActiveExplainTour(doc),
    hasSettingsSearchInput,
  };
}

export interface FocusableElementLike {
  isConnected?: boolean;
  tagName?: string;
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
  focus?: (options?: { preventScroll?: boolean }) => void;
}

/** Captures the active element prior to opening the palette so focus can be restored on dismiss. */
export function captureFocusTarget(
  doc: { activeElement?: unknown } | null | undefined,
): FocusableElementLike | null {
  const active = doc?.activeElement as FocusableElementLike | null | undefined;
  if (!active || typeof active.focus !== 'function') {
    return null;
  }
  const tag = active.tagName?.toUpperCase();
  if (tag === 'BODY' || tag === 'HTML') {
    return null;
  }
  return active;
}

function isElementFocusable(el: FocusableElementLike): boolean {
  if (el.isConnected === false) return false;
  if (el.hasAttribute?.('disabled') || el.hasAttribute?.('inert') || el.hasAttribute?.('hidden')) {
    return false;
  }
  if (el.getAttribute?.('aria-hidden') === 'true') {
    return false;
  }
  return typeof el.focus === 'function';
}

/** Restores keyboard focus to the element captured before opening, if still connected and focusable. */
export function restoreFocusTarget(target: FocusableElementLike | null | undefined): boolean {
  if (!target || !isElementFocusable(target)) {
    return false;
  }
  try {
    target.focus?.({ preventScroll: true });
    return true;
  } catch {
    try {
      target.focus?.();
      return true;
    } catch {
      return false;
    }
  }
}
