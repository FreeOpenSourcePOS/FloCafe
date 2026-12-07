/**
 * Canonical plain-language error recovery registry shared across main process and frontend.
 *
 * Dependency-free: safe to import from Electron main, Express API, Next.js static export,
 * and unit tests without pulling in Node, Electron, or React modules.
 */

export const ERROR_RECOVERY_CODES = [
  'db.locked',
  'db.disk_full',
  'backup.pin_missing',
  'backup.pin_invalid',
  'backup.failed',
  'print.tcp_timeout',
  'print.webusb_permission_revoked',
  'print.offline',
  'tls.cert_mismatch',
  'whatsapp.session_expired',
  'update.signature_invalid',
  'update.network_failed',
  'offline.mode_active',
  'network.offline',
  'unknown',
] as const;

export type ErrorRecoveryCode = (typeof ERROR_RECOVERY_CODES)[number];

export type FloErrorCode =
  | ErrorRecoveryCode
  | `db.${string}`
  | `print.${string}`
  | `tax.${string}`
  | `migration.${string}`
  | `backup.${string}`
  | `cloud.${string}`
  | `update.${string}`
  | `tls.${string}`
  | `whatsapp.${string}`
  | `offline.${string}`
  | `network.${string}`;

export type ErrorRecoverySettingsTab =
  | 'data'
  | 'receipts-printers'
  | 'mobile-access'
  | 'whatsapp'
  | 'privacy';

export type ErrorRecoveryAction =
  | {
      readonly type: 'open-settings';
      readonly tab: ErrorRecoverySettingsTab;
      readonly action?: string;
    }
  | { readonly type: 'open-diagnostics' }
  | { readonly type: 'open-printer-test' }
  | { readonly type: 'retry' };

export const ERROR_RECOVERY_ACTION_LABEL_KEYS = {
  'open-settings': 'errorRecovery.actions.openSettings',
  'open-diagnostics': 'errorRecovery.actions.openDiagnostics',
  'open-printer-test': 'errorRecovery.actions.openPrinterTest',
  retry: 'errorRecovery.actions.retry',
} as const;

export type ErrorRecoveryActionLabelKey =
  (typeof ERROR_RECOVERY_ACTION_LABEL_KEYS)[keyof typeof ERROR_RECOVERY_ACTION_LABEL_KEYS];

export interface ErrorRecoveryEntry {
  readonly code: ErrorRecoveryCode;
  readonly titleKey: `errorRecovery.${string}.title`;
  readonly causeKey: `errorRecovery.${string}.cause`;
  readonly nextStepKey: `errorRecovery.${string}.nextStep`;
  readonly recoveryAction?: ErrorRecoveryAction;
}

export const ERROR_RECOVERY_REGISTRY = {
  'db.locked': {
    code: 'db.locked',
    titleKey: 'errorRecovery.dbLocked.title',
    causeKey: 'errorRecovery.dbLocked.cause',
    nextStepKey: 'errorRecovery.dbLocked.nextStep',
    recoveryAction: { type: 'retry' },
  },
  'db.disk_full': {
    code: 'db.disk_full',
    titleKey: 'errorRecovery.dbDiskFull.title',
    causeKey: 'errorRecovery.dbDiskFull.cause',
    nextStepKey: 'errorRecovery.dbDiskFull.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'data' },
  },
  'backup.pin_missing': {
    code: 'backup.pin_missing',
    titleKey: 'errorRecovery.backupPinMissing.title',
    causeKey: 'errorRecovery.backupPinMissing.cause',
    nextStepKey: 'errorRecovery.backupPinMissing.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'data', action: 'master-pin' },
  },
  'backup.pin_invalid': {
    code: 'backup.pin_invalid',
    titleKey: 'errorRecovery.backupPinInvalid.title',
    causeKey: 'errorRecovery.backupPinInvalid.cause',
    nextStepKey: 'errorRecovery.backupPinInvalid.nextStep',
    recoveryAction: { type: 'retry' },
  },
  'backup.failed': {
    code: 'backup.failed',
    titleKey: 'errorRecovery.backupFailed.title',
    causeKey: 'errorRecovery.backupFailed.cause',
    nextStepKey: 'errorRecovery.backupFailed.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'data' },
  },
  'print.tcp_timeout': {
    code: 'print.tcp_timeout',
    titleKey: 'errorRecovery.printTcpTimeout.title',
    causeKey: 'errorRecovery.printTcpTimeout.cause',
    nextStepKey: 'errorRecovery.printTcpTimeout.nextStep',
    recoveryAction: { type: 'open-printer-test' },
  },
  'print.webusb_permission_revoked': {
    code: 'print.webusb_permission_revoked',
    titleKey: 'errorRecovery.printWebusbPermissionRevoked.title',
    causeKey: 'errorRecovery.printWebusbPermissionRevoked.cause',
    nextStepKey: 'errorRecovery.printWebusbPermissionRevoked.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'receipts-printers' },
  },
  'print.offline': {
    code: 'print.offline',
    titleKey: 'errorRecovery.printOffline.title',
    causeKey: 'errorRecovery.printOffline.cause',
    nextStepKey: 'errorRecovery.printOffline.nextStep',
    recoveryAction: { type: 'open-printer-test' },
  },
  'tls.cert_mismatch': {
    code: 'tls.cert_mismatch',
    titleKey: 'errorRecovery.tlsCertMismatch.title',
    causeKey: 'errorRecovery.tlsCertMismatch.cause',
    nextStepKey: 'errorRecovery.tlsCertMismatch.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'mobile-access' },
  },
  'whatsapp.session_expired': {
    code: 'whatsapp.session_expired',
    titleKey: 'errorRecovery.whatsappSessionExpired.title',
    causeKey: 'errorRecovery.whatsappSessionExpired.cause',
    nextStepKey: 'errorRecovery.whatsappSessionExpired.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'whatsapp' },
  },
  'update.signature_invalid': {
    code: 'update.signature_invalid',
    titleKey: 'errorRecovery.updateSignatureInvalid.title',
    causeKey: 'errorRecovery.updateSignatureInvalid.cause',
    nextStepKey: 'errorRecovery.updateSignatureInvalid.nextStep',
    recoveryAction: { type: 'open-diagnostics' },
  },
  'update.network_failed': {
    code: 'update.network_failed',
    titleKey: 'errorRecovery.updateNetworkFailed.title',
    causeKey: 'errorRecovery.updateNetworkFailed.cause',
    nextStepKey: 'errorRecovery.updateNetworkFailed.nextStep',
    recoveryAction: { type: 'retry' },
  },
  'offline.mode_active': {
    code: 'offline.mode_active',
    titleKey: 'errorRecovery.offlineModeActive.title',
    causeKey: 'errorRecovery.offlineModeActive.cause',
    nextStepKey: 'errorRecovery.offlineModeActive.nextStep',
    recoveryAction: { type: 'open-settings', tab: 'privacy' },
  },
  'network.offline': {
    code: 'network.offline',
    titleKey: 'errorRecovery.networkOffline.title',
    causeKey: 'errorRecovery.networkOffline.cause',
    nextStepKey: 'errorRecovery.networkOffline.nextStep',
    recoveryAction: { type: 'retry' },
  },
  unknown: {
    code: 'unknown',
    titleKey: 'errorRecovery.unknown.title',
    causeKey: 'errorRecovery.unknown.cause',
    nextStepKey: 'errorRecovery.unknown.nextStep',
    recoveryAction: { type: 'open-diagnostics' },
  },
} as const satisfies Record<ErrorRecoveryCode, ErrorRecoveryEntry>;

export type RegisteredErrorRecoveryEntry = (typeof ERROR_RECOVERY_REGISTRY)[ErrorRecoveryCode];

export type ErrorRecoveryMessageKey =
  | ErrorRecoveryActionLabelKey
  | RegisteredErrorRecoveryEntry['titleKey']
  | RegisteredErrorRecoveryEntry['causeKey']
  | RegisteredErrorRecoveryEntry['nextStepKey'];

export type ErrorRecoveryDomain =
  | 'db'
  | 'backup'
  | 'print'
  | 'tls'
  | 'whatsapp'
  | 'update'
  | 'network';

export interface ResolveErrorRecoveryOptions {
  domain?: ErrorRecoveryDomain;
  connectionType?: string | null;
  fallbackCode?: ErrorRecoveryCode;
  isOnline?: boolean;
}

export type ResolvedErrorRecovery = RegisteredErrorRecoveryEntry & {
  readonly correlationId?: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_CERT_AUTHORITY_INVALID',
  'ERR_CERT_COMMON_NAME_INVALID',
  'ERR_CERT_DATE_INVALID',
  'certificate_attention',
  'certificate_missing',
  'lan_tls_cert_mismatch',
]);

const TIMEOUT_ERROR_CODES = new Set(['ETIMEDOUT', 'ECONNABORTED', 'ERR_TIMEOUT']);

const NETWORK_TRANSPORT_CODES = new Set([
  'ERR_NETWORK',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ERR_TIMEOUT',
  'ECONNRESET',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

const PRINT_FAILURE_CLASSES = new Set([
  'offline',
  'queue_offline',
  'queue_unavailable',
  'driver_error',
  'spooler_error',
  'permission_denied',
  'timeout',
  'needs_attention',
]);

const PRINT_FAILURE_CAUSES = new Set([
  'paper_out',
  'cover_open',
  'printer_error',
  'offline',
  'unreachable',
  'queue_offline',
  'queue_offline_snmp',
  'queue_missing',
]);

const NETWORK_FAILURE_CLASSES = new Set([
  'offline',
  'unreachable',
  'dns',
  'connection_refused',
  'connection_reset',
  'timeout',
]);

export function isErrorRecoveryCode(value: unknown): value is ErrorRecoveryCode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(ERROR_RECOVERY_REGISTRY, value)
  );
}

interface ExtractedErrorSignals {
  codes: string[];
  failureClass: string | null;
  cause: string | null;
  connectionType: string | null;
  errorName: string | null;
  state: string | null;
  status: number | null;
  hasHttpResponse: boolean;
  text: string;
  correlationId?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readCorrelationId(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (UUID_RE.test(trimmed)) return trimmed;
    }
  }
  return undefined;
}

function extractSignals(errorOrCode: unknown): ExtractedErrorSignals {
  const codes: string[] = [];
  const texts: string[] = [];

  if (typeof errorOrCode === 'string') {
    const trimmed = errorOrCode.trim();
    if (trimmed) {
      codes.push(trimmed);
      texts.push(trimmed);
    }
    return {
      codes,
      failureClass: null,
      cause: null,
      connectionType: null,
      errorName: null,
      state: null,
      status: null,
      hasHttpResponse: false,
      text: texts.join(' '),
    };
  }

  const record = asRecord(errorOrCode);
  if (!record) {
    return {
      codes,
      failureClass: null,
      cause: null,
      connectionType: null,
      errorName: null,
      state: null,
      status: null,
      hasHttpResponse: false,
      text: '',
    };
  }

  const response = asRecord(record.response);
  const data = asRecord(response?.data);
  const dataFacts = asRecord(data?.facts);
  const recordFacts = asRecord(record.facts);
  const causeObj = asRecord(record.cause);

  for (const candidate of [
    data?.code,
    data?.reason,
    data?.lastErrorReason,
    data?.last_error_reason,
    dataFacts?.code,
    dataFacts?.reason,
    record.code,
    record.reason,
    record.lastErrorReason,
    record.last_error_reason,
    recordFacts?.code,
    recordFacts?.reason,
    causeObj?.code,
  ]) {
    const str = readString(candidate);
    if (str) codes.push(str);
  }

  // Only inspect single-line message fields; never read stack traces.
  for (const candidate of [
    data?.error,
    data?.detail,
    data?.message,
    data?.lastError,
    record.error,
    record.detail,
    record.message,
    record.lastError,
    causeObj?.message,
  ]) {
    const str = readString(candidate);
    if (str) texts.push(str.split('\n', 1)[0] ?? str);
  }

  const failureClass =
    readString(data?.failure_class) ??
    readString(dataFacts?.failure_class) ??
    readString(record.failure_class) ??
    readString(recordFacts?.failure_class);
  const cause =
    readString(data?.cause) ??
    readString(dataFacts?.cause) ??
    readString(record.cause) ??
    readString(recordFacts?.cause);
  const connectionType =
    readString(data?.connection_type) ??
    readString(dataFacts?.connection_type) ??
    readString(record.connection_type) ??
    readString(recordFacts?.connection_type);
  const errorName = readString(record.name);
  const state =
    readString(data?.state) ??
    readString(record.state) ??
    (typeof data?.status === 'string' ? readString(data.status) : null) ??
    (typeof record.status === 'string' ? readString(record.status) : null);
  const status =
    typeof response?.status === 'number'
      ? response.status
      : typeof record.status === 'number'
        ? record.status
        : null;

  const correlationId = readCorrelationId(
    data?.correlationId,
    data?.correlation_id,
    record.correlationId,
    record.correlation_id,
  );

  return {
    codes,
    failureClass,
    cause,
    connectionType,
    errorName,
    state,
    status,
    hasHttpResponse: response !== null || (status !== null && status >= 100 && status <= 599),
    text: texts.join(' '),
    correlationId,
  };
}

function classifyErrorCode(
  signals: ExtractedErrorSignals,
  options?: ResolveErrorRecoveryOptions,
): ErrorRecoveryCode {
  const domain = options?.domain;
  const {
    codes,
    failureClass,
    cause,
    connectionType: signalConnectionType,
    errorName,
    state,
    status,
    hasHttpResponse,
    text,
  } = signals;
  const connectionType = signalConnectionType ?? readString(options?.connectionType);

  // 1. Direct canonical error recovery codes always win.
  for (const code of codes) {
    if (code !== 'unknown' && isErrorRecoveryCode(code)) return code;
  }

  const hasCode = (predicate: (code: string) => boolean) => codes.some(predicate);
  const hasExactCode = (expected: string) => codes.some((c) => c.toLowerCase() === expected);

  // 2. Offline mode explicitly enabled by store owner.
  if (
    hasExactCode('offline_mode') ||
    hasCode((c) => c.startsWith('offline.')) ||
    errorName === 'OfflineModeError' ||
    /while offline mode is on|offline mode is (?:on|enabled|active)/i.test(text)
  ) {
    return 'offline.mode_active';
  }

  // 3. SQLite persistence buckets: locked/busy and disk full.
  if (
    failureClass === 'busy_or_locked' ||
    hasCode(
      (c) =>
        c === 'SQLITE_BUSY' ||
        c.startsWith('SQLITE_BUSY_') ||
        c === 'SQLITE_LOCKED' ||
        c.startsWith('SQLITE_LOCKED_'),
    ) ||
    /\b(?:sqlite_busy(?:_[a-z0-9_]+)?|sqlite_locked(?:_[a-z0-9_]+)?|database is locked|database table is locked)\b/i.test(
      text,
    )
  ) {
    return 'db.locked';
  }

  if (
    failureClass === 'disk_full' ||
    hasCode((c) => c === 'SQLITE_FULL' || c.startsWith('SQLITE_FULL_') || c === 'ENOSPC') ||
    /\b(?:sqlite_full(?:_[a-z0-9_]+)?|enospc|database or disk is full|no space left on device)\b/i.test(
      text,
    )
  ) {
    return 'db.disk_full';
  }

  // 4. Backup Master PIN missing / invalid.
  if (
    hasExactCode('master_pin_not_set') ||
    hasExactCode('pin_missing') ||
    /master pin is not set|set (?:a |one )?master pin.*first/i.test(text)
  ) {
    return 'backup.pin_missing';
  }

  if (
    hasExactCode('invalid_master_pin') ||
    hasExactCode('master_pin_invalid') ||
    hasExactCode('master_pin_rate_limited') ||
    /invalid master pin|incorrect master pin|too many incorrect master pin/i.test(text)
  ) {
    return 'backup.pin_invalid';
  }

  // 5. LAN TLS certificate mismatch / untrusted certificate.
  if (
    hasCode((c) => TLS_ERROR_CODES.has(c) || c.startsWith('tls.') || c.startsWith('ERR_CERT_')) ||
    /\b(?:err_cert_[a-z0-9_]+|err_tls_cert_[a-z0-9_]+|cert_has_expired|self[- ]signed certificate|certificate (?:mismatch|invalid|untrusted|expired)|unable to verify (?:the )?(?:first|leaf) certificate|hostname\/ip does not match certificate)\b/i.test(
      text,
    )
  ) {
    return 'tls.cert_mismatch';
  }

  // 6. WhatsApp session expired / logged out / disconnected.
  // Note: HTTP 401 on /api/whatsapp/* is POS staff JWT auth, not a WhatsApp session expiry.
  if (
    hasExactCode('whatsapp_logged_out') ||
    hasExactCode('whatsapp_session_expired') ||
    hasExactCode('whatsapp.logged_out') ||
    hasExactCode('whatsapp.disconnected') ||
    (domain === 'whatsapp' &&
      (hasExactCode('logged_out') ||
        hasExactCode('not_connected') ||
        hasExactCode('session_expired'))) ||
    ((hasExactCode('logged_out') || /logged out\.?\s*reconnect/i.test(text)) &&
      (domain === 'whatsapp' || /\bwhatsapp\b/i.test(text))) ||
    /whatsapp.*(?:session expired|logged out|disconnected|re-?link|scan qr)|(?:session expired|logged out).*whatsapp/i.test(
      text,
    )
  ) {
    return 'whatsapp.session_expired';
  }

  // 7. Auto-update signature/integrity vs network failures.
  const isUpdateContext =
    domain === 'update' || (domain === undefined && /\b(?:update|updater)\b/i.test(text));
  if (
    hasExactCode('update_signature_invalid') ||
    hasExactCode('err_updater_invalid_signature') ||
    /\berr_updater_invalid_signature\b/i.test(text) ||
    (isUpdateContext &&
      /\b(?:signature|checksum|sha512|integrity|tamper)\b/i.test(text) &&
      (domain === 'update' ||
        /\b(?:invalid|mismatch|failed|verification|tamper|corrupt)\b/i.test(text)))
  ) {
    return 'update.signature_invalid';
  }

  const isUpdateNonNetworkReason =
    hasExactCode('manifest-missing') || hasExactCode('download-failed');
  if (
    (!isUpdateNonNetworkReason && hasCode((c) => c.startsWith('update.'))) ||
    (domain === 'update' &&
      !isUpdateNonNetworkReason &&
      (state === 'offline' ||
        hasCode((c) => NETWORK_TRANSPORT_CODES.has(c)) ||
        (!hasHttpResponse && options?.isOnline === false) ||
        /\b(?:network|fetch|enotfound|econnrefused|etimedout|offline|unreachable)\b/i.test(text)))
  ) {
    return 'update.network_failed';
  }

  // 8. WebUSB permission revoked / access denied / configured device unavailable.
  // Exclude Windows WinUSB/Zadig driver conflicts so they are not mislabeled as revoked browser access.
  const canInferPrint = domain === undefined || domain === 'print';
  const mentionsUsbOrPrinter = /\b(?:webusb|usb|printer)\b/i.test(text);
  const isWinUsbDriverConflict = /\b(?:winusb driver|zadig)\b/i.test(text);
  if (
    hasExactCode('webusb_permission_revoked') ||
    (canInferPrint &&
      !isWinUsbDriverConflict &&
      (((errorName === 'SecurityError' || errorName === 'NotAllowedError') &&
        (domain === 'print' || mentionsUsbOrPrinter)) ||
        /configured webusb printer does not match one available device|webusb.*(?:permission|denied|revoked|missing its configured printer)|usb device selection failed:.*(?:permission|disallowed|denied|revoked|user gesture|not allowed)|usb.*(?:permission revoked|access denied|disallowed by permissions policy)|(?:permission|access) (?:was )?(?:revoked|denied).*(?:usb|printer)/i.test(
          text,
        )))
  ) {
    return 'print.webusb_permission_revoked';
  }

  // 9. Transport-level browser/server offline check before generic print fallback.
  const hasTransportNetworkSignal =
    hasExactCode('err_network') ||
    hasCode((c) => c.startsWith('network.')) ||
    /\b(?:failed to fetch|load failed)\b/i.test(text);
  if (
    !hasHttpResponse &&
    (hasTransportNetworkSignal || (domain === 'network' && options?.isOnline === false))
  ) {
    return domain === 'update' ? 'update.network_failed' : 'network.offline';
  }

  // 10. Printer TCP timeout (requires network transport evidence; USB/spooler timeouts fall through to print.offline).
  const isTimeout =
    failureClass === 'timeout' ||
    hasCode((c) => TIMEOUT_ERROR_CODES.has(c)) ||
    /\b(?:timed?\s*out|etimedout)\b/i.test(text);
  const isNonNetworkPrintTimeout =
    connectionType === 'usb' ||
    connectionType === 'webusb' ||
    /\b(?:windows print command timed out|cups|spooler|winusb|usb)\b/i.test(text);
  const hasNetworkPrintTimeoutEvidence =
    connectionType === 'network' ||
    hasCode((c) => TIMEOUT_ERROR_CODES.has(c)) ||
    /\b(?:network|tcp|9100|socket|etimedout)\b/i.test(text);
  if (
    hasExactCode('printer_tcp_timeout') ||
    (isTimeout &&
      !isNonNetworkPrintTimeout &&
      ((domain === 'print' && hasNetworkPrintTimeoutEvidence) ||
        (domain === undefined &&
          (connectionType === 'network' ||
            (hasNetworkPrintTimeoutEvidence && /\b(?:printer|9100|esc\/?pos)\b/i.test(text))))))
  ) {
    return 'print.tcp_timeout';
  }

  // 11. Printer offline / queue / hardware failures.
  // Never misclassify HTTP 4xx rejections, unsupported capabilities, or browser/driver compatibility errors as offline hardware.
  const isClientHttpRejection = status !== null && status >= 400 && status < 500;
  const isPrintCompatibilityOrCapabilityError =
    failureClass === 'unsupported' ||
    isWinUsbDriverConflict ||
    /webusb needs a secure connection|webusb api is not supported|in use by another tab or application|browser print mode is active/i.test(
      text,
    );
  if (
    !isPrintCompatibilityOrCapabilityError &&
    (hasCode((c) => c.startsWith('print.') || c.startsWith('printer.')) ||
      (canInferPrint &&
        ((failureClass !== null &&
          PRINT_FAILURE_CLASSES.has(failureClass) &&
          (domain === 'print' || connectionType !== null || mentionsUsbOrPrinter)) ||
          (cause !== null &&
            PRINT_FAILURE_CAUSES.has(cause) &&
            (domain === 'print' ||
              connectionType !== null ||
              mentionsUsbOrPrinter ||
              (cause !== 'offline' && cause !== 'unreachable'))) ||
          (domain === 'print' && !isClientHttpRejection))))
  ) {
    return 'print.offline';
  }

  // 12. General backup failure bucket.
  if (hasCode((c) => c.startsWith('backup.')) || domain === 'backup') {
    return 'backup.failed';
  }

  // 13. Connectivity / network failure bucket.
  if (
    hasCode((c) => NETWORK_TRANSPORT_CODES.has(c) || c.startsWith('network.')) ||
    (failureClass !== null && NETWORK_FAILURE_CLASSES.has(failureClass)) ||
    (!hasHttpResponse && /\b(?:network error|connection refused|offline)\b/i.test(text))
  ) {
    return domain === 'update' ? 'update.network_failed' : 'network.offline';
  }

  // 14. Domain prefix fallback for domains with unambiguous defaults.
  if (domain === 'tls') return 'tls.cert_mismatch';
  if (domain === 'network') return 'network.offline';

  return options?.fallbackCode ?? 'unknown';
}

/**
 * Classifies an unknown error, Axios rejection, structured `{ code, error }` payload,
 * or `FloErrorCode` into a canonical plain-language recovery entry without exposing
 * raw stack traces, file paths, or PII.
 */
export function resolveErrorRecovery(
  errorOrCode: unknown,
  options?: ResolveErrorRecoveryOptions,
): ResolvedErrorRecovery {
  const signals = extractSignals(errorOrCode);
  const code = classifyErrorCode(signals, options);
  const entry = ERROR_RECOVERY_REGISTRY[code];
  return signals.correlationId ? { ...entry, correlationId: signals.correlationId } : { ...entry };
}
