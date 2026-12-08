/**
 * Unit tests for canonical error recovery registry (shared/error-recovery.ts)
 * and permission-gated actionable toast/view helpers (frontend/src/lib/error-recovery-ui.ts).
 */

const Module = require('module');
const path = require('path');

interface CapturedToastCall {
  render: (toastInstance: { id: string; visible?: boolean }) => any;
  options: Record<string, unknown>;
}

const capturedToasts: CapturedToastCall[] = [];
const dismissedToastIds: string[] = [];
const loadingToastCalls: Array<{ message: string; options: Record<string, unknown> }> = [];
const removedToastIds: string[] = [];
const successToastMessages: string[] = [];

// Minimal hook harness used only when rendering MenuActionHandler in section 9 below.
let hookCursor = 0;
let hookSlots: any[] = [];
let pendingEffects: Array<() => void | (() => void)> = [];
let activeCleanups: Array<() => void> = [];
let activeLocale = 'en';
let menuRouterPushes: string[] = [];
let mockAuthState: {
  user: { id: number } | null;
  currentTenant: any;
  loading: boolean;
  lock: () => Promise<void>;
} = {
  user: { id: 1 },
  currentTenant: null,
  loading: false,
  lock: async () => {},
};
const MasterPinPromptStub = () => null;

const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'react/jsx-runtime' || request === 'react/jsx-dev-runtime') {
    const jsx = (type: unknown, props: Record<string, unknown> | null) => ({
      type,
      props: props ?? {},
    });
    return { jsx, jsxs: jsx, jsxDEV: jsx, Fragment: 'Fragment' };
  }
  if (request === 'react') {
    return {
      createElement: (
        type: unknown,
        props: Record<string, unknown> | null,
        ...children: unknown[]
      ) => ({
        type,
        props: { ...(props ?? {}), children },
      }),
      useState: (initial: unknown) => {
        const idx = hookCursor++;
        if (!(idx in hookSlots)) {
          hookSlots[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        }
        const setState = (next: unknown) => {
          hookSlots[idx] =
            typeof next === 'function'
              ? (next as (prev: unknown) => unknown)(hookSlots[idx])
              : next;
        };
        return [hookSlots[idx], setState];
      },
      useRef: (initial: unknown) => {
        const idx = hookCursor++;
        if (!(idx in hookSlots)) {
          hookSlots[idx] = { current: initial };
        }
        return hookSlots[idx];
      },
      useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
        const idx = hookCursor++;
        const prev = hookSlots[idx] as { deps?: unknown[] } | undefined;
        const changed =
          !prev ||
          !deps ||
          !prev.deps ||
          deps.length !== prev.deps.length ||
          deps.some((d, i) => !Object.is(d, prev.deps![i]));
        hookSlots[idx] = { deps };
        if (changed) {
          pendingEffects.push(effect);
        }
      },
    };
  }
  if (request === 'react-hot-toast') {
    const mockToast = Object.assign(() => 'toast-default', {
      error: (
        render: (toastInstance: { id: string; visible?: boolean }) => any,
        options: Record<string, unknown> = {},
      ) => {
        capturedToasts.push({ render, options });
        return String(options.id ?? `toast-${capturedToasts.length}`);
      },
      loading: (message: string, options: Record<string, unknown> = {}) => {
        loadingToastCalls.push({ message, options });
        return String(options.id ?? `loading-${loadingToastCalls.length}`);
      },
      success: (message: string) => {
        successToastMessages.push(message);
        return `success-${successToastMessages.length}`;
      },
      dismiss: (id?: string) => {
        if (id) dismissedToastIds.push(id);
      },
      remove: (id?: string) => {
        if (id) removedToastIds.push(id);
      },
    });
    return { __esModule: true, default: mockToast };
  }
  if (request === 'next/navigation') {
    return {
      useRouter: () => ({
        push: (href: string) => {
          menuRouterPushes.push(href);
        },
      }),
    };
  }
  if (request === 'use-intl') {
    return {
      useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
        const suffix = values ? `:${JSON.stringify(values)}` : '';
        return `${activeLocale}:${ns}.${key}${suffix}`;
      },
    };
  }
  if (request === '@/components/settings/MasterPinPrompt') {
    return { MasterPinPrompt: MasterPinPromptStub };
  }
  if (request === '@/lib/quick-search') {
    return { dispatchQuickSearchRequest: () => {} };
  }
  if (request === '@/store/auth') {
    return {
      useAuthStore: {
        getState: () => mockAuthState,
        subscribe: () => () => {},
      },
    };
  }
  if (request === '@/lib/api') {
    return { __esModule: true, default: { get: async () => ({ data: {} }) } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { assertEqualOrThrow, assertOrThrow } = require('./helpers/test-setup');
const {
  ERROR_RECOVERY_ACTION_LABEL_KEYS,
  ERROR_RECOVERY_CODES,
  ERROR_RECOVERY_REGISTRY,
  isErrorRecoveryCode,
  resolveErrorRecovery,
} = require('../shared/error-recovery') as typeof import('../shared/error-recovery');
const {
  executePermittedRecoveryAction,
  formatErrorRecoveryView,
  requiredPermissionForSettingsTab,
  resolvePermittedRecoveryAction,
  resolvePrinterPrerequisiteMessageKey,
  showErrorRecoveryToast,
} =
  require('../frontend/src/lib/error-recovery-ui') as typeof import('../frontend/src/lib/error-recovery-ui');
const { notifySessionBoundary } =
  require('../frontend/src/store/session-events') as typeof import('../frontend/src/store/session-events');
const en = require(path.resolve(__dirname, '../frontend/src/lib/i18n/messages/en.json'));

function lookupMessage(fullKey: string): string {
  const value = fullKey.split('.').reduce<any>((node, part) => node?.[part], en);
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing or empty message in en.json: ${fullKey}`);
  }
  return value;
}

function scopedTranslator(scopedKey: string): string {
  return lookupMessage(`errorRecovery.${scopedKey}`);
}

function collectNodeText(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectNodeText).join(' ');
  if (typeof node === 'object' && node.props?.children) {
    return collectNodeText(node.props.children);
  }
  return '';
}

function findButton(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findButton(child);
      if (hit) return hit;
    }
    return null;
  }
  if (node.type === 'button') return node;
  if (node.props?.children) return findButton(node.props.children);
  return null;
}

const OWNER_TENANT = {
  id: 1,
  name: 'Main Store',
  role: 'owner',
} as any;

const CASHIER_TENANT = {
  id: 1,
  name: 'Main Store',
  role: 'cashier',
  permission_ids: ['pos.use', 'orders.read', 'printing.execute', 'support.use'],
} as any;

const NO_SUPPORT_CASHIER_TENANT = {
  id: 1,
  name: 'Main Store',
  role: 'cashier',
  permission_ids: ['pos.use', 'orders.read'],
} as any;

const SPARSE_OFFLINE_ONLY_TENANT = {
  id: 1,
  name: 'Main Store',
  role: 'cashier',
  permission_ids: ['offline-mode.manage'],
} as any;

// 1. Registry completeness & i18n key coverage
for (const code of ERROR_RECOVERY_CODES) {
  assertEqualOrThrow(isErrorRecoveryCode(code), true, `isErrorRecoveryCode(${code})`);
  const entry = ERROR_RECOVERY_REGISTRY[code];
  assertEqualOrThrow(entry.code, code, `registry entry code matches ${code}`);
  assertOrThrow(lookupMessage(entry.titleKey).length > 0, `titleKey exists for ${code}`);
  assertOrThrow(lookupMessage(entry.causeKey).length > 0, `causeKey exists for ${code}`);
  assertOrThrow(lookupMessage(entry.nextStepKey).length > 0, `nextStepKey exists for ${code}`);
  assertOrThrow(entry.recoveryAction !== undefined, `recoveryAction defined for ${code}`);

  const direct = resolveErrorRecovery(code);
  assertEqualOrThrow(direct.code, code, `resolveErrorRecovery('${code}') returns exact code`);
  assertEqualOrThrow(direct.titleKey, entry.titleKey, `titleKey preserved for ${code}`);
  assertEqualOrThrow(direct.causeKey, entry.causeKey, `causeKey preserved for ${code}`);
  assertEqualOrThrow(direct.nextStepKey, entry.nextStepKey, `nextStepKey preserved for ${code}`);
  assertEqualOrThrow(
    JSON.stringify(direct.recoveryAction),
    JSON.stringify(entry.recoveryAction),
    `recoveryAction preserved for ${code}`,
  );
}

for (const labelKey of Object.values(ERROR_RECOVERY_ACTION_LABEL_KEYS)) {
  assertOrThrow(lookupMessage(labelKey).length > 0, `action label key exists: ${labelKey}`);
}

// 2. Operational error bucket classification across Axios, structured payloads, and Error objects
const classificationCases: Array<{
  label: string;
  input: unknown;
  options?: Parameters<typeof resolveErrorRecovery>[1];
  expectedCode: string;
  expectedActionType: string;
  expectedTab?: string;
}> = [
  {
    label: 'SQLite SQLITE_BUSY error',
    input: Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' }),
    expectedCode: 'db.locked',
    expectedActionType: 'retry',
  },
  {
    label: 'SQLite nested structuredOperationFailure busy_or_locked payload',
    input: {
      response: {
        status: 500,
        data: {
          error: 'Internal server error',
          correlation_id: '123e4567-e89b-42d3-a456-426614174000',
          facts: { failure_class: 'busy_or_locked' },
        },
      },
    },
    expectedCode: 'db.locked',
    expectedActionType: 'retry',
  },
  {
    label: 'SQLite nested structuredOperationFailure disk_full payload',
    input: {
      response: {
        status: 500,
        data: {
          error: 'Internal server error',
          facts: { failure_class: 'disk_full' },
        },
      },
    },
    expectedCode: 'db.disk_full',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'SQLite SQLITE_FULL / disk_full payload',
    input: {
      response: { status: 507, data: { code: 'SQLITE_FULL', error: 'database or disk is full' } },
    },
    expectedCode: 'db.disk_full',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'ENOSPC disk full error',
    input: Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
    expectedCode: 'db.disk_full',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'Unrecognized SQLite error in db domain falls back to unknown (Diagnostics)',
    input: Object.assign(new Error('SQLITE_CORRUPT: database disk image is malformed'), {
      code: 'SQLITE_CORRUPT',
    }),
    options: { domain: 'db' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Backup Master PIN missing message',
    input: {
      response: {
        status: 409,
        data: { error: 'Master PIN is not set on this device yet. Set one in Settings first.' },
      },
    },
    options: { domain: 'backup' },
    expectedCode: 'backup.pin_missing',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'Backup Master PIN invalid message',
    input: { success: false, error: 'Invalid Master PIN' },
    options: { domain: 'backup' },
    expectedCode: 'backup.pin_invalid',
    expectedActionType: 'retry',
  },
  {
    label: 'Generic backup failure via FloErrorCode',
    input: { code: 'backup.write_failed', error: 'EACCES' },
    expectedCode: 'backup.failed',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'Printer TCP timeout via Axios 502 nested facts',
    input: {
      response: {
        status: 502,
        data: {
          error: 'Network error: connect ETIMEDOUT 192.168.1.50:9100',
          facts: { failure_class: 'timeout', connection_type: 'network' },
        },
      },
    },
    options: { domain: 'print' },
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'WebUSB permission revoked via SecurityError',
    input: Object.assign(new Error('Access denied.'), { name: 'SecurityError' }),
    options: { domain: 'print' },
    expectedCode: 'print.webusb_permission_revoked',
    expectedActionType: 'open-settings',
    expectedTab: 'receipts-printers',
  },
  {
    label: 'WebUSB configured device missing message from StatusBar',
    input: new Error('WebUSB printer action is missing its configured printer.'),
    options: { domain: 'print' },
    expectedCode: 'print.webusb_permission_revoked',
    expectedActionType: 'open-settings',
    expectedTab: 'receipts-printers',
  },
  {
    label: 'WebUSB configured device mismatch from PrinterService.printToConfiguredDevice',
    input: new Error('Configured WebUSB printer does not match one available device.'),
    options: { domain: 'print' },
    expectedCode: 'print.webusb_permission_revoked',
    expectedActionType: 'open-settings',
    expectedTab: 'receipts-printers',
  },
  {
    label: 'WebUSB permissions policy string from PrinterService.connect',
    input:
      'USB device selection failed: Access to the feature "usb" is disallowed by permissions policy.',
    options: { domain: 'print' },
    expectedCode: 'print.webusb_permission_revoked',
    expectedActionType: 'open-settings',
    expectedTab: 'receipts-printers',
  },
  {
    label: 'WebUSB user gesture permission string from PrinterService.connect',
    input:
      'USB device selection failed: Must be handling a user gesture to show a permission request.',
    options: { domain: 'print' },
    expectedCode: 'print.webusb_permission_revoked',
    expectedActionType: 'open-settings',
    expectedTab: 'receipts-printers',
  },
  {
    label: 'Printer offline via failure_class',
    input: {
      response: { status: 502, data: { failure_class: 'offline', error: 'printer is offline' } },
    },
    options: { domain: 'print' },
    expectedCode: 'print.offline',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'HTTP 409 business rejection in print domain does not misfire as print.offline',
    input: {
      response: { status: 409, data: { error: 'open_cash_shift_required' } },
    },
    options: { domain: 'print' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'HTTP 403 authorization rejection in print domain does not misfire as print.offline',
    input: {
      response: { status: 403, data: { error: 'Forbidden' } },
    },
    options: { domain: 'print' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'LAN TLS certificate mismatch via ERR_CERT code',
    input: { code: 'ERR_CERT_AUTHORITY_INVALID', message: 'net::ERR_CERT_AUTHORITY_INVALID' },
    expectedCode: 'tls.cert_mismatch',
    expectedActionType: 'open-settings',
    expectedTab: 'server-app',
  },
  {
    label: 'LAN TLS certificate mismatch via diagnostic code',
    input: { code: 'certificate_attention' },
    expectedCode: 'tls.cert_mismatch',
    expectedActionType: 'open-settings',
    expectedTab: 'server-app',
  },
  {
    label: 'WhatsApp 503 not_connected payload in whatsapp domain',
    input: {
      response: { status: 503, data: { reason: 'not_connected', error: 'WhatsApp not connected' } },
    },
    options: { domain: 'whatsapp' },
    expectedCode: 'whatsapp.session_expired',
    expectedActionType: 'open-settings',
    expectedTab: 'whatsapp',
  },
  {
    label: 'WhatsApp status lastErrorReason logged_out payload',
    input: { lastErrorReason: 'logged_out', lastError: 'Logged out. Reconnect to continue.' },
    options: { domain: 'whatsapp' },
    expectedCode: 'whatsapp.session_expired',
    expectedActionType: 'open-settings',
    expectedTab: 'whatsapp',
  },
  {
    label: 'WhatsApp logged out code payload',
    input: { code: 'whatsapp_logged_out', error: 'WhatsApp logged out' },
    expectedCode: 'whatsapp.session_expired',
    expectedActionType: 'open-settings',
    expectedTab: 'whatsapp',
  },
  {
    label:
      'HTTP 401 POS JWT auth failure on whatsapp route does not misfire as whatsapp.session_expired',
    input: { response: { status: 401, data: { error: 'Unauthorized' } } },
    options: { domain: 'whatsapp' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Non-session whatsapp.invalid_phone code does not misfire as whatsapp.session_expired',
    input: { code: 'whatsapp.invalid_phone', error: 'Invalid phone number' },
    options: { domain: 'whatsapp' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Update signature invalid',
    input: { code: 'ERR_UPDATER_INVALID_SIGNATURE', message: 'Signature verification failed' },
    expectedCode: 'update.signature_invalid',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Update network failure',
    input: { code: 'ERR_NETWORK', message: 'Network Error' },
    options: { domain: 'update' },
    expectedCode: 'update.network_failed',
    expectedActionType: 'retry',
  },
  {
    label: 'Offline mode active via OfflineModeError',
    input: Object.assign(new Error('Cloud sync is unavailable while Offline mode is on'), {
      name: 'OfflineModeError',
      code: 'offline_mode',
    }),
    expectedCode: 'offline.mode_active',
    expectedActionType: 'open-settings',
    expectedTab: 'privacy',
  },
  {
    label: 'Browser offline / ERR_NETWORK connectivity failure',
    input: { code: 'ERR_NETWORK', message: 'Network Error' },
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'Local backend offline even during print request when no HTTP response arrived',
    input: { code: 'ERR_NETWORK', message: 'Network Error' },
    options: { domain: 'print', isOnline: false },
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'IPC backup failure stays backup.failed when offline (isOnline: false)',
    input: { success: false, error: 'EACCES' },
    options: { domain: 'backup', isOnline: false },
    expectedCode: 'backup.failed',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'IPC backup FloErrorCode stays backup.failed when offline (isOnline: false)',
    input: { code: 'backup.write_failed', error: 'EACCES' },
    options: { domain: 'backup', isOnline: false },
    expectedCode: 'backup.failed',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'WebUSB local error stays print.offline when offline (isOnline: false)',
    input: 'Unable to claim USB interface',
    options: { domain: 'print', isOnline: false },
    expectedCode: 'print.offline',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'Non-HTTP printer_tcp_timeout stays print.tcp_timeout when offline (isOnline: false)',
    input: { code: 'printer_tcp_timeout' },
    options: { isOnline: false },
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'Localhost HTTP 409 stays unknown when offline (isOnline: false)',
    input: { response: { status: 409, data: { error: 'open_cash_shift_required' } } },
    options: { domain: 'print', isOnline: false },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Localhost HTTP 404 stays unknown when offline (isOnline: false)',
    input: { response: { status: 404, data: { error: 'No default printer configured' } } },
    options: { domain: 'print', isOnline: false },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Unstructured local error stays unknown when offline (isOnline: false)',
    input: new Error('Unexpected local failure'),
    options: { isOnline: false },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Network domain without HTTP response classifies as network.offline when offline',
    input: new Error('Request failed'),
    options: { domain: 'network', isOnline: false },
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'Update domain without HTTP response classifies as update.network_failed when offline',
    input: new Error('Update check failed'),
    options: { domain: 'update', isOnline: false },
    expectedCode: 'update.network_failed',
    expectedActionType: 'retry',
  },
  {
    label: 'Message-only Chromium ERR_CERT_AUTHORITY_INVALID classifies as tls.cert_mismatch',
    input: new Error('net::ERR_CERT_AUTHORITY_INVALID'),
    expectedCode: 'tls.cert_mismatch',
    expectedActionType: 'open-settings',
    expectedTab: 'server-app',
  },
  {
    label: 'Message-only ERR_TLS_CERT_ALTNAME_INVALID classifies as tls.cert_mismatch',
    input: new Error('ERR_TLS_CERT_ALTNAME_INVALID'),
    expectedCode: 'tls.cert_mismatch',
    expectedActionType: 'open-settings',
    expectedTab: 'server-app',
  },
  {
    label: 'Message-only extended SQLITE_BUSY_SNAPSHOT classifies as db.locked',
    input: new Error('SQLITE_BUSY_SNAPSHOT'),
    expectedCode: 'db.locked',
    expectedActionType: 'retry',
  },
  {
    label: 'Message-only extended SQLITE_LOCKED_SHAREDCACHE classifies as db.locked',
    input: new Error('SQLITE_LOCKED_SHAREDCACHE'),
    expectedCode: 'db.locked',
    expectedActionType: 'retry',
  },
  {
    label: 'Message-only extended SQLITE_FULL_DISK classifies as db.disk_full',
    input: new Error('SQLITE_FULL_DISK'),
    expectedCode: 'db.disk_full',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'Tax pack signature verification failure does not misfire as update.signature_invalid',
    input: new Error('Tax pack signature verification failed'),
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Template checksum mismatch does not misfire as update.signature_invalid',
    input: new Error('Checksum mismatch for template 5: stored checksum does not match'),
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Update signature verification failure in text classifies as update.signature_invalid',
    input: new Error('Update signature verification failed'),
    expectedCode: 'update.signature_invalid',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Generic signature failure in update domain classifies as update.signature_invalid',
    input: new Error('Signature verification failed'),
    options: { domain: 'update' },
    expectedCode: 'update.signature_invalid',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Unrelated NotAllowedError does not misfire as print.webusb_permission_revoked',
    input: Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }),
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Unrelated SecurityError does not misfire as print.webusb_permission_revoked',
    input: Object.assign(new Error('Access denied'), { name: 'SecurityError' }),
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'HTTP 504 TCP socket timeout in backup domain stays backup.failed',
    input: { response: { status: 504, data: { error: 'Upstream TCP socket timed out' } } },
    options: { domain: 'backup' },
    expectedCode: 'backup.failed',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'HTTP 504 TCP socket timeout in whatsapp domain does not misfire as print.tcp_timeout',
    input: { response: { status: 504, data: { error: 'Upstream TCP socket timed out' } } },
    options: { domain: 'whatsapp' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label:
      'Network timeout with connection_type in whatsapp domain does not misfire as print.tcp_timeout',
    input: {
      response: {
        status: 504,
        data: { failure_class: 'timeout', connection_type: 'network' },
      },
    },
    options: { domain: 'whatsapp' },
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'Unreachable cause in whatsapp domain does not misfire as print.offline',
    input: { response: { status: 503, data: { cause: 'unreachable' } } },
    options: { domain: 'whatsapp' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Offline failure_class in network domain stays network.offline instead of print.offline',
    input: { response: { status: 503, data: { failure_class: 'offline', cause: 'offline' } } },
    options: { domain: 'network' },
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'Direct socket ETIMEDOUT to port 9100 without domain classifies as print.tcp_timeout',
    input: Object.assign(new Error('connect ETIMEDOUT 192.168.1.50:9100'), { code: 'ETIMEDOUT' }),
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label:
      'Direct ETIMEDOUT with network printer facts without domain classifies as print.tcp_timeout',
    input: { code: 'ETIMEDOUT', failure_class: 'timeout', connection_type: 'network' },
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'printer_tcp_timeout wrapping ETIMEDOUT cause classifies as print.tcp_timeout',
    input: {
      code: 'printer_tcp_timeout',
      message: 'Printer timed out',
      cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    },
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'print.network_failed wrapping EHOSTUNREACH cause classifies as print.offline',
    input: {
      code: 'print.network_failed',
      message: 'Printer unreachable',
      cause: Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }),
    },
    expectedCode: 'print.offline',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'backup.write_failed wrapping EPIPE cause classifies as backup.failed',
    input: {
      code: 'backup.write_failed',
      message: 'Backup write interrupted',
      cause: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
    },
    expectedCode: 'backup.failed',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  {
    label: 'Generic non-printer ECONNREFUSED without HTTP response classifies as network.offline',
    input: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3001'), {
      code: 'ECONNREFUSED',
    }),
    expectedCode: 'network.offline',
    expectedActionType: 'retry',
  },
  {
    label: 'reason unknown does not shadow offline mode error text',
    input: { status: 'offline', reason: 'unknown', error: 'Offline mode is on' },
    expectedCode: 'offline.mode_active',
    expectedActionType: 'open-settings',
    expectedTab: 'privacy',
  },
  {
    label:
      'Update state payload with reason unknown and ENOTFOUND classifies as update.network_failed',
    input: { state: 'offline', reason: 'unknown', detail: 'getaddrinfo ENOTFOUND github.com' },
    options: { domain: 'update' },
    expectedCode: 'update.network_failed',
    expectedActionType: 'retry',
  },
  {
    label:
      'Update state payload with reason unknown and ERR_UPDATER_INVALID_SIGNATURE classifies as update.signature_invalid',
    input: { state: 'check-failed', reason: 'unknown', detail: 'ERR_UPDATER_INVALID_SIGNATURE' },
    expectedCode: 'update.signature_invalid',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'reason unknown does not shadow busy_or_locked failure_class',
    input: { reason: 'unknown', facts: { failure_class: 'busy_or_locked' } },
    expectedCode: 'db.locked',
    expectedActionType: 'retry',
  },
  {
    label: 'Earlier data.reason unknown does not shadow canonical code in record.code',
    input: { response: { status: 409, data: { reason: 'unknown' } }, code: 'backup.pin_missing' },
    expectedCode: 'backup.pin_missing',
    expectedActionType: 'open-settings',
    expectedTab: 'data',
  },
  // Stage 1 Qodo regression cases: USB timeouts, update manifest-missing, WinUSB/HTTPS/unsupported print
  {
    label: 'Windows USB spooler timeout with connectionType usb does not get network TCP advice',
    input: {
      response: { status: 502, data: { error: 'Test print failed', failure_class: 'timeout' } },
    },
    options: { domain: 'print', connectionType: 'usb' },
    expectedCode: 'print.offline',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'Windows print helper timed out message does not get network TCP advice',
    input: {
      response: {
        status: 502,
        data: { error: 'Windows print command timed out', failure_class: 'timeout' },
      },
    },
    options: { domain: 'print' },
    expectedCode: 'print.offline',
    expectedActionType: 'open-printer-test',
  },
  {
    label:
      'Network printer timeout with connectionType network still classifies as print.tcp_timeout',
    input: {
      response: { status: 502, data: { error: 'Test print failed', failure_class: 'timeout' } },
    },
    options: { domain: 'print', connectionType: 'network' },
    expectedCode: 'print.tcp_timeout',
    expectedActionType: 'open-printer-test',
  },
  {
    label: 'Updater manifest-missing (404) does not claim a network connectivity failure',
    input: {
      status: 'check-failed',
      reason: 'manifest-missing',
      error: '404 Cannot find latest.yml',
    },
    options: { domain: 'update' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Updater non-network download-failed does not claim a connectivity failure',
    input: { state: 'check-failed', reason: 'download-failed', detail: 'HTTP 500 from CDN' },
    options: { domain: 'update' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'Updater offline state classifies as update.network_failed',
    input: { state: 'offline', reason: 'unknown', detail: 'offline' },
    options: { domain: 'update' },
    expectedCode: 'update.network_failed',
    expectedActionType: 'retry',
  },
  {
    label:
      'WinUSB driver conflict message is not misclassified as revoked browser WebUSB permission',
    input:
      'Could not connect to printer: access denied. On Windows, install the WinUSB driver for this printer (for example with Zadig) instead of the vendor driver. (Access denied)',
    options: { domain: 'print', connectionType: 'webusb' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'WebUSB insecure context message does not get hardware offline advice',
    input:
      'WebUSB needs a secure connection. Open FloCafe over HTTPS or on localhost, or have an administrator mark this address as secure in Chrome.',
    options: { domain: 'print', connectionType: 'webusb' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label: 'WebUSB unsupported browser message does not get hardware offline advice',
    input: 'WebUSB API is not supported in this browser. Use Chrome or Edge 89+.',
    options: { domain: 'print', connectionType: 'webusb' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
  {
    label:
      'Structured print failure with failure_class unsupported does not get hardware offline advice',
    input: {
      code: 'print.receipt.failed',
      failure_class: 'unsupported',
      connection_type: 'webusb',
      detail: 'Receipt cannot be printed because required financial characters are unsupported',
    },
    options: { domain: 'print' },
    expectedCode: 'unknown',
    expectedActionType: 'open-diagnostics',
  },
];

for (const tc of classificationCases) {
  const result = resolveErrorRecovery(tc.input, tc.options);
  assertEqualOrThrow(result.code, tc.expectedCode, `${tc.label}: code`);
  assertEqualOrThrow(
    result.recoveryAction?.type,
    tc.expectedActionType,
    `${tc.label}: action type`,
  );
  if (tc.expectedTab) {
    assertEqualOrThrow(
      result.recoveryAction?.type === 'open-settings' ? result.recoveryAction.tab : undefined,
      tc.expectedTab,
      `${tc.label}: settings tab`,
    );
  }
}

// 3. Unknown / unstructured errors safely fall back without exposing raw stack traces or PII
const leakyError = new Error(
  'Unexpected crash at /Users/alice/FloCafe/secret.ts:42 for owner@store.test (192.168.1.99)',
);
leakyError.stack =
  'Error: Unexpected crash\n    at secretFn (/Users/alice/FloCafe/secret.ts:42:13)\n    at main.js:9:1';
const circular: Record<string, unknown> = { message: 'opaque internal crash' };
circular.self = circular;

for (const weirdInput of [
  leakyError,
  null,
  undefined,
  42,
  {},
  circular,
  {
    response: {
      status: 500,
      data: {
        error: 'TypeError: cannot read x at /var/db/prod.sqlite',
        correlationId: 'not-a-uuid',
      },
    },
  },
]) {
  const resolved = resolveErrorRecovery(weirdInput);
  assertEqualOrThrow(resolved.code, 'unknown', 'unstructured error falls back to unknown');
  assertEqualOrThrow(resolved.correlationId, undefined, 'invalid correlationId is dropped');

  const view = formatErrorRecoveryView(weirdInput, { tenant: OWNER_TENANT, t: scopedTranslator });
  const serialized = JSON.stringify({ resolved, view });
  for (const forbidden of [
    '/Users/alice',
    'secret.ts',
    'owner@store.test',
    '192.168.1.99',
    'secretFn',
    '/var/db/prod.sqlite',
    'TypeError',
  ]) {
    assertEqualOrThrow(
      serialized.includes(forbidden),
      false,
      `unknown fallback must never expose "${forbidden}"`,
    );
  }
}

// Also verify English fallback works when no translator is supplied (via en.json cache)
const fallbackView = formatErrorRecoveryView('db.locked', { tenant: OWNER_TENANT });
assertEqualOrThrow(
  fallbackView.title,
  lookupMessage('errorRecovery.dbLocked.title'),
  'omitted translator falls back to bundled en.json message',
);

const validUuid = '123e4567-e89b-42d3-a456-426614174000';
const withCorrelation = resolveErrorRecovery({
  code: 'backup.failed',
  correlationId: validUuid,
});
assertEqualOrThrow(
  withCorrelation.correlationId,
  validUuid,
  'valid UUID correlationId is preserved',
);

// 4. Permission gating via tenantCan() suppresses forbidden Settings / route actions
assertEqualOrThrow(
  requiredPermissionForSettingsTab('data'),
  'database.manage',
  'data tab requires database.manage',
);
assertEqualOrThrow(
  requiredPermissionForSettingsTab('receipts-printers'),
  'printers.manage',
  'receipts-printers tab requires printers.manage',
);
assertEqualOrThrow(
  requiredPermissionForSettingsTab('server-app'),
  'settings.manage',
  'server-app tab requires settings.manage',
);

const ownerTlsView = formatErrorRecoveryView('tls.cert_mismatch', {
  tenant: OWNER_TENANT,
  t: scopedTranslator,
});
assertEqualOrThrow(
  ownerTlsView.action?.href,
  '/settings?tab=server-app',
  'owner gets /settings?tab=server-app deep-link for tls.cert_mismatch',
);

const mobileAccessOnlyTenant = {
  ...CASHIER_TENANT,
  permission_ids: ['mobile-access.manage'],
};
assertEqualOrThrow(
  formatErrorRecoveryView('tls.cert_mismatch', {
    tenant: mobileAccessOnlyTenant,
    t: scopedTranslator,
  }).action,
  null,
  'tenant with only mobile-access.manage cannot open server-app TLS settings without settings.manage',
);

// Owner gets deep-links to settings, printer-test, and diagnostics
const ownerBackupPinAction = resolvePermittedRecoveryAction(
  ERROR_RECOVERY_REGISTRY['backup.pin_missing'].recoveryAction,
  OWNER_TENANT,
);
assertEqualOrThrow(
  ownerBackupPinAction?.href,
  '/settings?tab=data&action=master-pin',
  'owner gets Master PIN settings deep-link',
);

const ownerUsbAction = resolvePermittedRecoveryAction(
  ERROR_RECOVERY_REGISTRY['print.webusb_permission_revoked'].recoveryAction,
  OWNER_TENANT,
);
assertEqualOrThrow(
  ownerUsbAction?.href,
  '/settings?tab=receipts-printers',
  'owner gets printers settings deep-link',
);

const ownerPrinterTestAction = resolvePermittedRecoveryAction(
  ERROR_RECOVERY_REGISTRY['print.tcp_timeout'].recoveryAction,
  OWNER_TENANT,
);
assertEqualOrThrow(ownerPrinterTestAction?.href, '/print-test', 'owner gets /print-test deep-link');

const ownerDiagnosticsAction = resolvePermittedRecoveryAction(
  ERROR_RECOVERY_REGISTRY['update.signature_invalid'].recoveryAction,
  OWNER_TENANT,
);
assertEqualOrThrow(
  ownerDiagnosticsAction?.href,
  '/support?tab=diagnostics',
  'owner gets /support?tab=diagnostics deep-link',
);

// Cashier without management permissions has ALL open-settings:* and open-printer-test suppressed
for (const code of [
  'db.disk_full',
  'backup.pin_missing',
  'backup.failed',
  'print.tcp_timeout',
  'print.webusb_permission_revoked',
  'print.offline',
  'tls.cert_mismatch',
  'whatsapp.session_expired',
  'offline.mode_active',
] as const) {
  const gated = resolvePermittedRecoveryAction(
    ERROR_RECOVERY_REGISTRY[code].recoveryAction,
    CASHIER_TENANT,
  );
  assertEqualOrThrow(gated, null, `cashier cannot access recovery action for ${code}`);
}

// Cashier with support.use still gets diagnostics
const cashierDiagnostics = resolvePermittedRecoveryAction(
  ERROR_RECOVERY_REGISTRY['update.signature_invalid'].recoveryAction,
  CASHIER_TENANT,
);
assertEqualOrThrow(
  cashierDiagnostics?.href,
  '/support?tab=diagnostics',
  'cashier with support.use can open diagnostics',
);

// Cashier without support.use gets no diagnostics button
assertEqualOrThrow(
  resolvePermittedRecoveryAction(
    ERROR_RECOVERY_REGISTRY['update.signature_invalid'].recoveryAction,
    NO_SUPPORT_CASHIER_TENANT,
  ),
  null,
  'user without support.use cannot open diagnostics',
);

// Sparse tenant with offline-mode.manage but without /settings entry permission is still blocked
assertEqualOrThrow(
  resolvePermittedRecoveryAction(
    ERROR_RECOVERY_REGISTRY['offline.mode_active'].recoveryAction,
    SPARSE_OFFLINE_ONLY_TENANT,
  ),
  null,
  'tenant without /settings entry permission cannot open privacy settings tab',
);

// Signed-out user (null tenant) never gets permission-gated route buttons
assertEqualOrThrow(
  resolvePermittedRecoveryAction({ type: 'open-settings', tab: 'data' }, null),
  null,
  'null tenant suppresses open-settings',
);
assertEqualOrThrow(
  resolvePermittedRecoveryAction({ type: 'open-diagnostics' }, undefined),
  null,
  'undefined tenant suppresses open-diagnostics',
);

// Retry action requires an onRetry callback when rendered
assertEqualOrThrow(
  resolvePermittedRecoveryAction({ type: 'retry' }, null, { hasRetryHandler: false }),
  null,
  'retry button suppressed when no onRetry handler is provided',
);
assertEqualOrThrow(
  resolvePermittedRecoveryAction({ type: 'retry' }, null, { hasRetryHandler: true })?.action.type,
  'retry',
  'retry button allowed when onRetry handler is provided',
);

// 5. Actionable toast rendering & execution
capturedToasts.length = 0;
dismissedToastIds.length = 0;
const navigated: string[] = [];

const ownerToastView = showErrorRecoveryToast('backup.pin_missing', {
  tenant: OWNER_TENANT,
  t: scopedTranslator,
  router: { push: (href) => navigated.push(href) },
  toastId: 'pin-missing-toast',
});
assertEqualOrThrow(ownerToastView.code, 'backup.pin_missing', 'toast returns resolved code');
assertEqualOrThrow(capturedToasts.length, 1, 'toast.error called once');
assertEqualOrThrow(capturedToasts[0].options.id, 'pin-missing-toast', 'toastId forwarded');

const renderedOwnerToast = capturedToasts[0].render({ id: 'pin-missing-toast' });
const ownerToastText = collectNodeText(renderedOwnerToast);
assertOrThrow(
  ownerToastText.includes(lookupMessage('errorRecovery.backupPinMissing.title')),
  'toast renders localized title',
);
assertOrThrow(
  ownerToastText.includes(lookupMessage('errorRecovery.backupPinMissing.nextStep')),
  'toast renders localized next step',
);
const ownerButton = findButton(renderedOwnerToast);
assertOrThrow(ownerButton !== null, 'owner toast renders actionable button');
ownerButton.props.onClick();
assertEqualOrThrow(dismissedToastIds[0], 'pin-missing-toast', 'clicking action dismisses toast');
assertEqualOrThrow(
  navigated[0],
  '/settings?tab=data&action=master-pin',
  'clicking action navigates to Master PIN settings',
);

// Cashier toast omits the forbidden Settings button
capturedToasts.length = 0;
showErrorRecoveryToast('backup.pin_missing', {
  tenant: CASHIER_TENANT,
  t: scopedTranslator,
  router: { push: (href) => navigated.push(href) },
});
const renderedCashierToast = capturedToasts[0].render({ id: 'cashier-toast' });
assertEqualOrThrow(
  findButton(renderedCashierToast),
  null,
  'cashier toast omits forbidden Open Settings button',
);

// Retry toast invokes onRetry callback on click
capturedToasts.length = 0;
let retried = 0;
showErrorRecoveryToast(Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' }), {
  tenant: CASHIER_TENANT,
  t: scopedTranslator,
  onRetry: () => {
    retried += 1;
  },
});
const retryBtn = findButton(capturedToasts[0].render({ id: 'retry-toast' }));
assertOrThrow(retryBtn !== null, 'db.locked toast renders Retry button when onRetry is passed');
retryBtn.props.onClick();
assertEqualOrThrow(retried, 1, 'clicking Retry button invokes onRetry callback');

// executePermittedRecoveryAction returns false safely on null
assertEqualOrThrow(executePermittedRecoveryAction(null, {}), false, 'null action is a safe no-op');

// 6. Session boundary auto-dismissal and click-time session/permission re-validation
capturedToasts.length = 0;
dismissedToastIds.length = 0;
let staleRetried = 0;
const staleNavigated: string[] = [];

showErrorRecoveryToast(Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' }), {
  tenant: OWNER_TENANT,
  t: scopedTranslator,
  onRetry: () => {
    staleRetried += 1;
  },
  toastId: 'session-retry-toast',
});
const staleRetryBtn = findButton(capturedToasts[0].render({ id: 'session-retry-toast' }));
assertOrThrow(staleRetryBtn !== null, 'retry toast renders button before session switch');

// Locking or switching sessions dismisses active recovery toasts and blocks late clicks.
notifySessionBoundary('lock');
assertOrThrow(
  dismissedToastIds.includes('session-retry-toast'),
  'session boundary automatically dismisses active recovery toasts',
);
staleRetryBtn.props.onClick();
assertEqualOrThrow(staleRetried, 0, 'stale retry click after session boundary is blocked');

// Switching tenant or dropping permission before click blocks stale navigation.
capturedToasts.length = 0;
let liveTenantForClick: any = OWNER_TENANT;
showErrorRecoveryToast('backup.pin_missing', {
  tenant: OWNER_TENANT,
  getCurrentTenant: () => liveTenantForClick,
  t: scopedTranslator,
  router: { push: (href) => staleNavigated.push(href) },
  toastId: 'tenant-switch-toast',
});
const tenantSwitchBtn = findButton(capturedToasts[0].render({ id: 'tenant-switch-toast' }));
assertOrThrow(tenantSwitchBtn !== null, 'owner toast renders settings button');
liveTenantForClick = CASHIER_TENANT;
tenantSwitchBtn.props.onClick();
assertEqualOrThrow(
  staleNavigated.length,
  0,
  'stale navigation click is blocked when live tenant loses database.manage',
);

// Stale async error when isSessionValid() is already false does not show a new toast.
capturedToasts.length = 0;
showErrorRecoveryToast('backup.pin_missing', {
  tenant: OWNER_TENANT,
  isSessionValid: () => false,
  t: scopedTranslator,
  router: { push: (href) => staleNavigated.push(href) },
  toastId: 'late-stale-toast',
});
assertEqualOrThrow(
  capturedToasts.length,
  0,
  'late error from an invalidated session does not render a recovery toast',
);

// 7. Focus-visible ring styling, tenant-switch boundary dismissal, and bounded toast ID tracking
capturedToasts.length = 0;
dismissedToastIds.length = 0;
showErrorRecoveryToast('backup.pin_missing', {
  tenant: OWNER_TENANT,
  t: scopedTranslator,
  router: { push: () => {} },
  toastId: 'focus-ring-toast',
});
const focusRingBtn = findButton(
  capturedToasts[0].render({ id: 'focus-ring-toast', visible: true }),
);
assertOrThrow(focusRingBtn !== null, 'recovery button renders for focus-visible check');
const buttonClassName = String(focusRingBtn.props.className ?? '');
for (const cls of [
  'focus-visible:outline-none',
  'focus-visible:ring-2',
  'focus-visible:ring-ring',
  'focus-visible:ring-offset-1',
]) {
  assertOrThrow(buttonClassName.includes(cls), `recovery action button includes ${cls}`);
}

// Rendering with visible: false prunes the toast ID before the next session boundary.
capturedToasts[0].render({ id: 'focus-ring-toast', visible: false });
notifySessionBoundary('tenant-switch');
assertOrThrow(
  !dismissedToastIds.includes('focus-ring-toast'),
  'hidden toast (visible: false) is pruned from activeRecoveryToastIds',
);

// Active recovery toasts dismiss on tenant-switch and tracked auto-generated IDs stay capped at 50.
capturedToasts.length = 0;
dismissedToastIds.length = 0;
for (let i = 1; i <= 60; i += 1) {
  showErrorRecoveryToast('db.locked', {
    tenant: OWNER_TENANT,
    t: scopedTranslator,
  });
}
notifySessionBoundary('tenant-switch');
assertEqualOrThrow(
  dismissedToastIds.length,
  50,
  'tenant-switch dismisses only the bounded newest 50 tracked recovery toasts',
);
assertOrThrow(
  !dismissedToastIds.includes('toast-1') && !dismissedToastIds.includes('toast-10'),
  'oldest unclicked auto-generated toast IDs are pruned above cap',
);
assertOrThrow(
  dismissedToastIds.includes('toast-11') && dismissedToastIds.includes('toast-60'),
  'newest 50 auto-generated toast IDs remain tracked and dismissed on tenant-switch',
);

// 8. StatusBar 4xx printer prerequisite message mapping
const prerequisiteCases: Array<{
  label: string;
  err: unknown;
  kind: 'test-print' | 'kick-drawer';
  expected: { namespace: 'pos' | 'settings'; key: string } | null;
}> = [
  {
    label: '409 open_cash_shift_required maps to pos.validationShiftRequiredGuidance',
    err: { response: { status: 409, data: { error: 'open_cash_shift_required' } } },
    kind: 'kick-drawer',
    expected: { namespace: 'pos', key: 'validationShiftRequiredGuidance' },
  },
  {
    label: '409 regional_not_configured maps to dedicated settings.storeTimezoneRequired',
    err: { response: { status: 409, data: { error: 'regional_not_configured' } } },
    kind: 'test-print',
    expected: { namespace: 'settings', key: 'storeTimezoneRequired' },
  },
  {
    label: '404 No default printer configured maps to settings.noPrintersConfigured',
    err: { response: { status: 404, data: { error: 'No default printer configured' } } },
    kind: 'test-print',
    expected: { namespace: 'settings', key: 'noPrintersConfigured' },
  },
  {
    label: '404 No printer configured for cash drawer kick maps to settings.noPrintersConfigured',
    err: {
      response: { status: 404, data: { error: 'No printer configured for cash drawer kick' } },
    },
    kind: 'kick-drawer',
    expected: { namespace: 'settings', key: 'noPrintersConfigured' },
  },
  {
    label: '400 No IP address configured maps to dedicated settings.printerConfigIncomplete',
    err: { response: { status: 400, data: { error: 'No IP address configured' } } },
    kind: 'test-print',
    expected: { namespace: 'settings', key: 'printerConfigIncomplete' },
  },
  {
    label:
      '400 Unsupported printer connection type maps to dedicated settings.printerConfigIncomplete',
    err: { response: { status: 400, data: { error: 'Unsupported printer connection type' } } },
    kind: 'kick-drawer',
    expected: { namespace: 'settings', key: 'printerConfigIncomplete' },
  },
  {
    label: '403 on test-print maps to settings.testPrintFailed',
    err: { response: { status: 403, data: { error: 'Forbidden' } } },
    kind: 'test-print',
    expected: { namespace: 'settings', key: 'testPrintFailed' },
  },
  {
    label: '403 on kick-drawer maps to settings.cashDrawerPulseFailed',
    err: { response: { status: 403, data: { error: 'Forbidden' } } },
    kind: 'kick-drawer',
    expected: { namespace: 'settings', key: 'cashDrawerPulseFailed' },
  },
  {
    label: '500 printer error falls through to canonical error recovery',
    err: { response: { status: 500, data: { error: 'ECONNREFUSED' } } },
    kind: 'test-print',
    expected: null,
  },
];

for (const testCase of prerequisiteCases) {
  const actual = resolvePrinterPrerequisiteMessageKey(testCase.err, testCase.kind);
  assertEqualOrThrow(
    actual ? `${actual.namespace}.${actual.key}` : null,
    testCase.expected ? `${testCase.expected.namespace}.${testCase.expected.key}` : null,
    testCase.label,
  );
  if (actual) {
    const localized = lookupMessage(`${actual.namespace}.${actual.key}`);
    assertOrThrow(localized.length > 0, `en.json defines ${actual.namespace}.${actual.key}`);
  }
}

// 9. MenuActionHandler backup redaction, toast dismissal, in-flight guard, and locale-safe retry
async function runMenuActionHandlerTests(): Promise<void> {
  const previousWindow = (globalThis as any).window;
  const previousReact = (globalThis as any).React;
  (globalThis as any).React = Module._load('react', module, false);

  let registeredMenuAction: ((action: string) => void) | null = null;
  let backupImpl: (
    pin: string,
  ) => Promise<{ success: boolean; path?: string; error?: string }> = async () => ({
    success: true,
    path: '/tmp/backup.db',
  });
  let masterPinStatusImpl: () => Promise<any> = async () => ({ available: true, isSet: true });

  (globalThis as any).window = {
    location: { pathname: '/dashboard' },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    electronAPI: {
      onMenuAction: (cb: (action: string) => void) => {
        registeredMenuAction = cb;
        return () => {
          registeredMenuAction = null;
        };
      },
      getMasterPinStatus: () => masterPinStatusImpl(),
      backupDatabase: (pin: string) => backupImpl(pin),
    },
  };

  mockAuthState = {
    user: { id: 42 },
    currentTenant: OWNER_TENANT,
    loading: false,
    lock: async () => {},
  };

  const MenuActionHandler = (
    require('../frontend/src/components/layout/MenuActionHandler') as {
      default: () => any;
    }
  ).default;

  hookSlots = [];
  pendingEffects = [];
  activeCleanups = [];
  menuRouterPushes = [];

  const renderMenuHandler = () => {
    hookCursor = 0;
    const element = MenuActionHandler();
    const toRun = pendingEffects.splice(0);
    for (const fn of toRun) {
      const cleanup = fn();
      if (typeof cleanup === 'function') activeCleanups.push(cleanup);
    }
    return element;
  };

  try {
    activeLocale = 'en';
    let tree = renderMenuHandler();
    assertOrThrow(registeredMenuAction !== null, 'MenuActionHandler registers menu listener');

    // 9a. Redacts raw filesystem path from MasterPinPrompt error return and preserves view.title
    capturedToasts.length = 0;
    dismissedToastIds.length = 0;
    backupImpl = async () => ({
      success: false,
      error: 'ENOSPC: no space left on device, write /Users/owner/FloCafe/backups/store.db',
    });
    const failedResult = await tree.props.onSubmit('1234');
    assertEqualOrThrow(failedResult.success, false, 'failed backup returns success: false');
    assertOrThrow(
      !String(failedResult.error).includes('/Users/owner'),
      'MenuActionHandler redacts raw filesystem paths before returning error to MasterPinPrompt',
    );
    assertEqualOrThrow(
      failedResult.error,
      'en:errorRecovery.dbDiskFull.title',
      'MenuActionHandler returns localized recovery title to MasterPinPrompt',
    );
    assertOrThrow(
      dismissedToastIds.includes('backup-error') &&
        dismissedToastIds.includes('backup-pin-missing'),
      'runBackup dismisses stale backup-error and backup-pin-missing toasts at start',
    );

    // 9b. Subsequent successful backup dismisses the previous backup-error toast
    dismissedToastIds.length = 0;
    successToastMessages.length = 0;
    backupImpl = async () => ({ success: true, path: '/safe/backup.db' });
    const okResult = await tree.props.onSubmit('1234');
    assertEqualOrThrow(okResult.success, true, 'retry backup succeeds');
    assertOrThrow(
      dismissedToastIds.includes('backup-error'),
      'successful backup dismisses prior backup-error toast',
    );
    assertEqualOrThrow(successToastMessages.length, 1, 'successful backup displays success toast');

    // 9c. Synchronous backupInFlightRef blocks overlapping concurrent runBackup invocations
    let resolveInFlight!: (res: { success: boolean; path?: string }) => void;
    let backupCalls = 0;
    removedToastIds.length = 0;
    backupImpl = () => {
      backupCalls += 1;
      return new Promise((resolve) => {
        resolveInFlight = resolve;
      });
    };
    const firstRun = tree.props.onSubmit('1234');
    const overlappingRun = await tree.props.onSubmit('1234');
    assertEqualOrThrow(
      backupCalls,
      1,
      'overlapping runBackup call is blocked while a backup is already in flight',
    );
    assertEqualOrThrow(
      overlappingRun.success,
      false,
      'overlapping runBackup returns non-success status',
    );
    assertEqualOrThrow(
      removedToastIds.length,
      0,
      'blocked overlapping runBackup does not remove the active loading toast',
    );
    resolveInFlight({ success: true, path: '/safe/backup-2.db' });
    await firstRun;
    assertOrThrow(
      removedToastIds.includes('backup'),
      'completing the active backup removes its loading toast',
    );

    // 9d. No-PIN retry invokes latest render translators via handlersRef after locale switch
    capturedToasts.length = 0;
    masterPinStatusImpl = async () => ({ available: false, isSet: false });
    backupImpl = async () => ({ success: false, error: 'SQLITE_BUSY: database is locked' });
    registeredMenuAction!('backup-database');
    await new Promise((resolve) => setImmediate(resolve));
    assertEqualOrThrow(
      capturedToasts.length,
      1,
      'no-PIN SQLITE_BUSY backup renders a retryable recovery toast',
    );
    const firstRetryBtn = findButton(
      capturedToasts[0].render({ id: 'backup-error', visible: true }),
    );
    assertOrThrow(firstRetryBtn !== null, 'no-PIN SQLITE_BUSY toast includes a Retry button');

    // Switch locale and re-render before clicking Retry on the earlier toast
    activeLocale = 'fr';
    tree = renderMenuHandler();
    capturedToasts.length = 0;
    firstRetryBtn.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assertEqualOrThrow(
      capturedToasts.length,
      1,
      'clicking Retry re-runs no-PIN backup through handlersRef',
    );
    const retriedText = collectNodeText(
      capturedToasts[0].render({ id: 'backup-error', visible: true }),
    );
    assertOrThrow(
      retriedText.includes('fr:errorRecovery.dbLocked.title'),
      'no-PIN retry uses the latest locale translator after language change',
    );
  } finally {
    for (const cleanup of activeCleanups) cleanup();
    if (previousWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = previousWindow;
    }
    if (previousReact === undefined) {
      delete (globalThis as any).React;
    } else {
      (globalThis as any).React = previousReact;
    }
    Module._load = originalLoad;
  }
}

runMenuActionHandlerTests()
  .then(() => {
    console.log('error recovery tests: all assertions passed');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
