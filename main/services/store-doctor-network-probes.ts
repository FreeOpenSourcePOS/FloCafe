/**
 * Read-only network, LAN TLS, companion, and optional-integration probe evaluators
 * for Store Doctor.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, safeStorage } from 'electron';
import type { SecureNetworkStatus } from '../security/lan-tls/secure-network';
import { isDropboxConfigured } from './dropbox';
import {
  STORE_DOCTOR_ACTION_PERMISSIONS,
  type StoreDoctorCheck,
  type StoreDoctorIntegrationAttention,
  type StoreDoctorServiceStatus,
  type StoreDoctorStatus,
} from '../../shared/store-doctor';
import type { DropboxReadiness, StoreDoctorProbeDeps } from './store-doctor-probes';

function sameStringSet(a: string[], b: string[]): boolean {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

/** Side-effect-free Dropbox readiness check (never runs pending restore cleanup or deletes files). */
export function readDropboxReadiness(settings: Record<string, string>): DropboxReadiness {
  const configured = isDropboxConfigured();
  let storageOk = false;
  try {
    if (safeStorage?.isEncryptionAvailable?.()) {
      const backend = safeStorage.getSelectedStorageBackend?.();
      storageOk = !backend || !['basic_text', ''].includes(backend);
    }
  } catch {
    storageOk = false;
  }
  if (!configured || !storageOk) {
    return { configured, secureStorageAvailable: storageOk, connected: false };
  }
  try {
    const dropboxDir = path.join(app.getPath('userData'), 'dropbox');
    if (fs.existsSync(path.join(dropboxDir, 'restore-cleanup-pending'))) {
      return { configured, secureStorageAvailable: storageOk, connected: false };
    }
    const tokenFile = path.join(dropboxDir, 'tokens.enc');
    if (!fs.existsSync(tokenFile)) {
      return { configured, secureStorageAvailable: storageOk, connected: false };
    }
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(tokenFile))) as {
      refresh_token?: string;
      account_id?: string;
    };
    const connected = Boolean(
      parsed?.refresh_token &&
      parsed?.account_id &&
      parsed.account_id === settings.dropbox_account_id &&
      settings.dropbox_last_error_code !== 'reauth_required',
    );
    return { configured, secureStorageAvailable: storageOk, connected };
  } catch {
    return { configured, secureStorageAvailable: storageOk, connected: false };
  }
}

export function evaluateLanTlsState(d: StoreDoctorProbeDeps) {
  const secure = d.getSecureNetworkStatus();
  if (!secure) {
    return {
      available: false,
      enabled: false,
      certIpDrift: false,
      ipChangeNotice: false,
      ipChanged: false,
      needsAttention: false,
      severity: 'pass' as StoreDoctorStatus,
      status: null as SecureNetworkStatus | null,
      certifiedIps: [] as string[],
    };
  }
  const { status, certifiedLanIps } = secure;
  const activeLanIps = status.lan_ips;
  const certIpDrift =
    status.enabled && activeLanIps.length > 0 && !sameStringSet(activeLanIps, certifiedLanIps);
  const ipChangeNotice = status.enabled && status.ip_change !== null;
  const ipChanged = certIpDrift || ipChangeNotice;
  const certSevere =
    status.enabled &&
    (status.certificate.status === 'attention' || status.certificate.status === 'missing');
  const certExpiring = status.enabled && status.certificate.status === 'expiring';
  const serviceSevere =
    status.enabled &&
    (status.error_code === 'secure_storage_unavailable' ||
      status.state === 'unavailable' ||
      status.state === 'partial');
  const caRegenerated = status.enabled && status.ca_regenerated !== null;
  const severity: StoreDoctorStatus =
    certSevere || serviceSevere
      ? 'fail'
      : certIpDrift || ipChangeNotice || certExpiring || caRegenerated
        ? 'warn'
        : 'pass';
  return {
    available: true,
    enabled: status.enabled,
    certIpDrift,
    ipChangeNotice,
    ipChanged,
    needsAttention: severity !== 'pass',
    severity,
    status,
    certifiedIps: certifiedLanIps,
  };
}

export function buildLanChecks(
  d: StoreDoctorProbeDeps,
  services: StoreDoctorServiceStatus[],
  lan: ReturnType<typeof evaluateLanTlsState>,
): StoreDoctorCheck[] {
  const checks: StoreDoctorCheck[] = [];
  if (!lan.available || !lan.status) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: 'LAN HTTPS service is not active in this runtime.',
      summaryKey: 'summaryLanNotActive',
    });
  } else if (!lan.enabled) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: 'Secure Network (LAN HTTPS) is disabled.',
      summaryKey: 'summaryLanDisabled',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        labelKey: 'remediateOpenSecureNetwork',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else if (lan.status.error_code === 'secure_storage_unavailable') {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'fail',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: 'OS secure storage is unavailable for the LAN TLS certificate authority.',
      summaryKey: 'summaryLanNoSecureStorage',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        labelKey: 'remediateOpenSecureNetwork',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else if (
    lan.status.state === 'unavailable' ||
    lan.status.state === 'partial' ||
    lan.status.certificate.status === 'attention' ||
    lan.status.certificate.status === 'missing'
  ) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'fail',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: 'LAN HTTPS is degraded or its leaf certificate needs reissuing.',
      summaryKey: 'summaryLanDegraded',
      detail: `Service state: ${lan.status.state}; certificate: ${lan.status.certificate.status}.`,
      detailKey: 'detailLanState',
      detailParams: { state: lan.status.state, cert: lan.status.certificate.status },
      remediation: {
        id: 'reissue_lan_tls_cert',
        label: 'Reissue LAN TLS certificate',
        labelKey: 'remediateReissueLanTls',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.reissue_lan_tls_cert,
      },
    });
  } else if (lan.certIpDrift || lan.status.certificate.status === 'expiring') {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'warn',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: lan.certIpDrift
        ? 'Active LAN IP addresses differ from the current TLS leaf certificate.'
        : 'LAN TLS leaf certificate is approaching expiration.',
      summaryKey: lan.certIpDrift ? 'summaryLanCertDrift' : 'summaryLanCertExpiring',
      remediation: {
        id: 'reissue_lan_tls_cert',
        label: 'Reissue LAN TLS certificate',
        labelKey: 'remediateReissueLanTls',
        kind: 'action',
        permission: STORE_DOCTOR_ACTION_PERMISSIONS.reissue_lan_tls_cert,
      },
    });
  } else if (lan.ipChangeNotice) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'warn',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary:
        'Store LAN IP changed - review updated companion addresses in Secure Network settings.',
      summaryKey: 'summaryLanIpNotice',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        labelKey: 'remediateOpenSecureNetwork',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else if (lan.status.ca_regenerated) {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'warn',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary:
        'LAN certificate authority was regenerated - companion devices may need to re-trust it.',
      summaryKey: 'summaryLanCaRegenerated',
      remediation: {
        id: 'open_secure_network_settings',
        label: 'Open Secure Network settings',
        labelKey: 'remediateOpenSecureNetwork',
        kind: 'navigate',
        target: '/settings?tab=server-app',
        permission: 'settings.manage',
      },
    });
  } else {
    checks.push({
      id: 'lan.tls',
      group: 'lan',
      status: 'pass',
      title: 'LAN HTTPS certificate',
      titleKey: 'checkTitleLanTls',
      summary: 'LAN HTTPS is running with a valid certificate matching current LAN addresses.',
      summaryKey: 'summaryLanHealthy',
    });
  }

  const [, kdsSvc, serverAppSvc] = services;
  const lanIps = d.getLanIps().filter((ip) => ip !== '127.0.0.1');
  const companionEnabled = kdsSvc.enabled || serverAppSvc.enabled;
  const totalCompanions = (kdsSvc.connectedClients ?? 0) + (serverAppSvc.connectedClients ?? 0);
  checks.push({
    id: 'lan.companions',
    group: 'lan',
    status: companionEnabled && lanIps.length === 0 ? 'warn' : 'pass',
    title: 'Companion devices',
    titleKey: 'checkTitleCompanions',
    summary:
      companionEnabled && lanIps.length === 0
        ? 'No non-loopback LAN IPv4 address detected for KDS or Server App devices.'
        : `${kdsSvc.connectedClients ?? 0} KDS display(s) and ${serverAppSvc.connectedClients ?? 0} active Server App client(s).`,
    summaryKey:
      companionEnabled && lanIps.length === 0
        ? 'summaryCompanionsNoLanIp'
        : 'summaryCompanionsCount',
    summaryParams:
      companionEnabled && lanIps.length === 0
        ? undefined
        : { kds: kdsSvc.connectedClients ?? 0, serverApp: serverAppSvc.connectedClients ?? 0 },
    detail:
      lanIps.length > 0
        ? `LAN addresses detected: ${lanIps.length} (${totalCompanions} connected).`
        : undefined,
    detailKey: lanIps.length > 0 ? 'detailLanAddresses' : undefined,
    detailParams:
      lanIps.length > 0 ? { addresses: lanIps.length, connected: totalCompanions } : undefined,
  });

  return checks;
}

export function evaluateIntegrations(
  d: StoreDoctorProbeDeps,
  settings: Record<string, string>,
  offlineMode: boolean,
): {
  checks: StoreDoctorCheck[];
  attention: StoreDoctorIntegrationAttention[];
} {
  const checks: StoreDoctorCheck[] = [];
  const attention: StoreDoctorIntegrationAttention[] = [];

  checks.push({
    id: 'integrations.offline_mode',
    group: 'integrations',
    status: offlineMode ? 'warn' : 'pass',
    title: 'Offline mode',
    titleKey: 'checkTitleOfflineMode',
    summary: offlineMode
      ? 'Offline mode is active - optional outbound integrations are paused.'
      : 'Online mode is active for enabled optional integrations.',
    summaryKey: offlineMode ? 'summaryOfflineActive' : 'summaryOfflineInactive',
    remediation: offlineMode
      ? {
          id: 'open_privacy_settings',
          label: 'Open Offline Mode settings',
          labelKey: 'remediateOpenOfflineMode',
          kind: 'navigate',
          target: '/settings?tab=privacy',
          permission: 'offline-mode.manage',
        }
      : undefined,
  });

  // WhatsApp (pure in-memory status; never include connectedPhone)
  const wa = (() => {
    try {
      return d.getWhatsAppStatus();
    } catch {
      return null;
    }
  })();
  if (!wa || !wa.enabled) {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'pass',
      title: 'WhatsApp integration',
      titleKey: 'checkTitleWhatsapp',
      summary: 'WhatsApp integration is disabled.',
      summaryKey: 'summaryWhatsappDisabled',
    });
  } else if (offlineMode) {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'warn',
      title: 'WhatsApp integration',
      titleKey: 'checkTitleWhatsapp',
      summary: 'WhatsApp is enabled but paused while Offline mode is active.',
      summaryKey: 'summaryWhatsappPaused',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        labelKey: 'remediateOpenOfflineMode',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'offline-mode.manage',
      },
    });
  } else if (wa.state === 'connected') {
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status: 'pass',
      title: 'WhatsApp integration',
      titleKey: 'checkTitleWhatsapp',
      summary: 'WhatsApp session is connected.',
      summaryKey: 'summaryWhatsappConnected',
    });
  } else {
    const failed =
      wa.lastErrorReason === 'logged_out' || wa.state === 'cooldown' || Boolean(wa.lastError);
    const status: StoreDoctorStatus = failed ? 'fail' : 'warn';
    attention.push({ id: 'whatsapp', target: '/settings?tab=whatsapp', status });
    checks.push({
      id: 'integrations.whatsapp',
      group: 'integrations',
      status,
      title: 'WhatsApp integration',
      titleKey: 'checkTitleWhatsapp',
      summary: failed
        ? 'WhatsApp session requires attention or re-linking.'
        : 'WhatsApp is enabled but not currently connected.',
      summaryKey: failed ? 'summaryWhatsappFailed' : 'summaryWhatsappDisconnected',
      detail: `Current state: ${wa.state}`,
      detailKey: 'detailIntegrationState',
      detailParams: { state: wa.state },
      remediation: {
        id: 'open_whatsapp_settings',
        label: 'Open WhatsApp settings',
        labelKey: 'remediateOpenWhatsapp',
        kind: 'navigate',
        target: '/settings?tab=whatsapp',
        permission: 'whatsapp.manage',
      },
    });
  }

  // FloCloud (read directly from settings table; never call ensureCloudIdentity)
  const cloudRegistration = settings.cloud_registration_status || 'unregistered';
  const cloudLinkedOrFailed =
    cloudRegistration === 'registered' || cloudRegistration === 'registration_failed';
  const cloudEnabled =
    cloudLinkedOrFailed &&
    (settings.cloud_sync_enabled === '1' || settings.cloud_reports_enabled === '1') &&
    settings.cloud_services_disabled_by_user !== 'true';
  const deletionPending = ['pending', 'processing', 'failed'].includes(
    settings.cloud_deletion_status || '',
  );
  if (!cloudEnabled && !deletionPending) {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'pass',
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'FloCloud sync is not enabled.',
      summaryKey: 'summaryCloudDisabled',
    });
  } else if (deletionPending) {
    attention.push({ id: 'cloud', target: '/settings?tab=privacy', status: 'warn' });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'A cloud account deletion request needs review.',
      summaryKey: 'summaryCloudDeletion',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Privacy settings',
        labelKey: 'remediateOpenPrivacy',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'cloud.manage',
      },
    });
  } else if (offlineMode) {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'FloCloud sync is paused while Offline mode is active.',
      summaryKey: 'summaryCloudPaused',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        labelKey: 'remediateOpenOfflineMode',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'offline-mode.manage',
      },
    });
  } else if (
    settings.cloud_registration_status === 'registration_failed' ||
    Boolean(settings.cloud_last_error)
  ) {
    const status: StoreDoctorStatus =
      settings.cloud_registration_status === 'registration_failed' ? 'fail' : 'warn';
    attention.push({ id: 'cloud', target: '/settings?tab=account', status });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status,
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'FloCloud reported a sync or registration error.',
      summaryKey: 'summaryCloudError',
      remediation: {
        id: 'open_cloud_settings',
        label: 'Open Cloud Account settings',
        labelKey: 'remediateOpenCloud',
        kind: 'navigate',
        target: '/settings?tab=account',
        permission: 'cloud.manage',
      },
    });
  } else if (settings.cloud_connected === 'true') {
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'pass',
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'FloCloud is connected.',
      summaryKey: 'summaryCloudConnected',
    });
  } else {
    attention.push({ id: 'cloud', target: '/settings?tab=account', status: 'warn' });
    checks.push({
      id: 'integrations.cloud',
      group: 'integrations',
      status: 'warn',
      title: 'FloCloud sync',
      titleKey: 'checkTitleCloud',
      summary: 'FloCloud sync is enabled but currently disconnected.',
      summaryKey: 'summaryCloudDisconnected',
      remediation: {
        id: 'open_cloud_settings',
        label: 'Open Cloud Account settings',
        labelKey: 'remediateOpenCloud',
        kind: 'navigate',
        target: '/settings?tab=account',
        permission: 'cloud.manage',
      },
    });
  }

  // FloConnect (pure read of settings + connector in-memory state)
  const connect = (() => {
    try {
      return d.getConnectStatus();
    } catch {
      return null;
    }
  })();
  if (!connect || !connect.enabled) {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'pass',
      title: 'FloConnect remote access',
      titleKey: 'checkTitleConnect',
      summary: 'FloConnect remote access is disabled.',
      summaryKey: 'summaryConnectDisabled',
    });
  } else if (offlineMode || connect.connection === 'offline_mode') {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'warn',
      title: 'FloConnect remote access',
      titleKey: 'checkTitleConnect',
      summary: 'FloConnect is paused while Offline mode is active.',
      summaryKey: 'summaryConnectPaused',
      remediation: {
        id: 'open_privacy_settings',
        label: 'Open Offline Mode settings',
        labelKey: 'remediateOpenOfflineMode',
        kind: 'navigate',
        target: '/settings?tab=privacy',
        permission: 'offline-mode.manage',
      },
    });
  } else if (connect.connection === 'connected') {
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status: 'pass',
      title: 'FloConnect remote access',
      titleKey: 'checkTitleConnect',
      summary: 'FloConnect tunnel is connected.',
      summaryKey: 'summaryConnectConnected',
    });
  } else {
    const severe =
      connect.connection === 'blocked' ||
      connect.connection === 'update_required' ||
      connect.connection === 'secure_storage_unavailable';
    const status: StoreDoctorStatus = severe ? 'fail' : 'warn';
    attention.push({ id: 'connect', target: '/settings?tab=mobile-access', status });
    checks.push({
      id: 'integrations.connect',
      group: 'integrations',
      status,
      title: 'FloConnect remote access',
      titleKey: 'checkTitleConnect',
      summary: severe
        ? 'FloConnect requires attention before remote devices can connect.'
        : 'FloConnect is enabled but not currently connected.',
      summaryKey: severe ? 'summaryConnectSevere' : 'summaryConnectDisconnected',
      detail: `Current state: ${connect.connection}`,
      detailKey: 'detailIntegrationState',
      detailParams: { state: connect.connection },
      remediation: {
        id: 'open_connect_settings',
        label: 'Open Mobile Access settings',
        labelKey: 'remediateOpenConnect',
        kind: 'navigate',
        target: '/settings?tab=mobile-access',
        permission: 'mobile-access.manage',
      },
    });
  }

  return { checks, attention };
}
