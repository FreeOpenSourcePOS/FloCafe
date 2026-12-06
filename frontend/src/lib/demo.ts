/**
 * Whether the server behind this page is in Demo mode, and the browser half of the
 * virtual printer: in Demo mode nothing is sent to a physical printer.
 */
import { clearDemoProgress } from './tour/engine';

const STORAGE_KEY = 'flo-demo-mode';
export const DEMO_ONBOARDING_KEY = 'flo-onboarding-demo-v1';
export const DEMO_MODE_CHANGED_EVENT = 'flo:demo-mode-changed';

function remembered(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let known: boolean | null = null;
let loading: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

export function subscribeDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Until the server answers, a device that was last in Demo mode stays in it. */
export function isDemoMode(): boolean {
  return known ?? (typeof window !== 'undefined' && remembered());
}

export function setDemoMode(value: boolean): void {
  const previous = isDemoMode();
  known = value;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Without storage the answer is simply asked again after a reload.
  }
  if (previous && !value) {
    try {
      // Clear Demo walkthrough state on exit so re-entering Demo Mode triggers fresh guidance.
      window.localStorage.removeItem(DEMO_ONBOARDING_KEY);
    } catch {
      // Ignore removal errors in restricted storage contexts.
    }
    clearDemoProgress();
  }
  if (
    previous !== value &&
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function'
  ) {
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(DEMO_MODE_CHANGED_EVENT, { detail: { demo: value, previous } })
          : ({
              type: DEMO_MODE_CHANGED_EVENT,
              detail: { demo: value, previous },
            } as unknown as Event);
      window.dispatchEvent(event);
    } catch {
      // Ignore event dispatch failures in non-browser test stubs.
    }
  }
  for (const listener of listeners) listener();
}

export function canQueryDemoMode(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    window.location.origin.length > 0 &&
    typeof fetch === 'function'
  );
}

export function loadDemoMode(): Promise<boolean> {
  if (!canQueryDemoMode()) return Promise.resolve(isDemoMode());
  loading ??= fetch(`${window.location.origin}/api/health`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  })
    .then(async (response) => {
      if (response.ok === false) throw new Error('Mode unavailable');
      const body = (await response.json()) as { demo?: unknown };
      if (typeof body.demo !== 'boolean') throw new Error('Mode unavailable');
      setDemoMode(body.demo);
      return isDemoMode();
    })
    .catch(() => {
      if (isDemoMode()) return true;
      throw new Error('Cannot confirm printer mode. Check the connection and retry.');
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** Hands a print job to the virtual printer. A failure never falls back to a real device. */
export async function sendVirtualPrint(bytes: Uint8Array, target: string): Promise<void> {
  try {
    const token = window.localStorage.getItem('token');
    await fetch(`${window.location.origin}/api/demo/virtual-prints`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ data: base64(bytes), target }),
    });
  } catch (error) {
    console.warn('[Demo] The virtual printer did not accept the job:', error);
  }
}

/**
 * Replaces the browser print dialog in Demo mode. Returns false in live mode, when
 * the caller prints as usual.
 */
export function captureDemoPrint(target: Window, label: string): boolean {
  if (!isDemoMode()) return false;
  const text = target.document?.body?.innerText?.trim() || label;
  void sendVirtualPrint(new TextEncoder().encode(`${text}\n`), label);
  // The popup was only a staging area; a hidden print frame is removed by its owner.
  if (target !== window && !target.frameElement) target.close();
  return true;
}

/** Confirms server mode before deciding whether to divert browser printing. */
export async function captureDemoPrintAsync(target: Window, label: string): Promise<boolean> {
  if (!(await loadDemoMode())) return false;
  return captureDemoPrint(target, label);
}
