import { create } from 'zustand';
import api from '@/lib/api';
import { onSessionBoundary } from '@/store/session-events';
import type { PermissionId } from '@shared/permissions';
import type {
  StoreDoctorIntegrationAttention,
  StoreDoctorRuntimeSummary,
  StoreDoctorServiceStatus,
} from '@shared/store-doctor';

export const DEFAULT_ATTENTION_SNOOZE_MS = 30 * 60 * 1000;
export const STORE_HEALTH_STALE_ERROR_THRESHOLD = 2;
const DISMISSED_STORAGE_KEY = 'flo:attention-dismissed:v1';

function integrationPermission(id: StoreDoctorIntegrationAttention['id']): PermissionId {
  if (id === 'whatsapp') return 'whatsapp.manage';
  if (id === 'cloud') return 'cloud.manage';
  return 'mobile-access.manage';
}

export interface ElectronStatusLite {
  server?: string;
  kdsServer?: string;
  serverApp?: string;
  port?: number;
  kdsPort?: number;
  serverAppPort?: number;
  kdsClients?: number;
  serverAppClients?: number;
}

export interface ServicesPillState {
  status: 'healthy' | 'warn' | 'fail' | 'unknown';
  stale?: boolean;
  degradedCount: number;
  lanAttention: boolean;
  lanSeverity: 'warn' | 'fail' | null;
  connectedCompanions: number;
  services: StoreDoctorServiceStatus[];
}

export type StatusBarAttentionPill =
  | {
      kind: 'backup_failed';
      status: 'fail';
      target: string;
      opensDoctor: true;
      requiredPermission?: PermissionId;
    }
  | {
      kind: 'offline';
      status: 'warn';
      target: '/settings?tab=privacy';
      opensDoctor: false;
      requiredPermission: PermissionId;
    }
  | {
      kind: 'backup_overdue';
      status: 'warn';
      target: string;
      opensDoctor: true;
      requiredPermission?: PermissionId;
    }
  | {
      kind: 'integration';
      status: 'warn' | 'fail';
      integrationId: StoreDoctorIntegrationAttention['id'];
      target: string;
      opensDoctor: false;
      requiredPermission: PermissionId;
    };

export interface StatusBarHealthPills {
  servicesPill: ServicesPillState;
  attentionPill: StatusBarAttentionPill | null;
}

export type AttentionBannerId =
  | 'services_degraded'
  | 'backup_failed'
  | 'lan_ip_changed'
  | 'lan_tls_attention'
  | 'invalid_phones'
  | 'backup_overdue'
  | 'integration_attention'
  | 'offline_mode';

export interface AttentionBannerCandidate {
  id: AttentionBannerId;
  /** Dismissal/snooze key scoped to the incident kind + dynamic fingerprint. */
  dismissKey: string;
  severity: 'fail' | 'warn';
  priority: number;
  actionKind: 'doctor' | 'navigate';
  target?: string;
  requiredPermission?: PermissionId;
  invalidPhonesCount?: number;
  integrationId?: StoreDoctorIntegrationAttention['id'];
}

export function mergeRuntimeServicesWithElectron(
  summary: StoreDoctorRuntimeSummary | null,
  electronStatus?: ElectronStatusLite | null,
): StoreDoctorServiceStatus[] {
  if (summary?.services?.length) {
    return summary.services.map((svc) => {
      if (!electronStatus) return svc;
      if (svc.id === 'api') {
        return {
          ...svc,
          running: electronStatus.server ? electronStatus.server === 'running' : svc.running,
          port: electronStatus.port ?? svc.port,
        };
      }
      if (svc.id === 'kds') {
        return {
          ...svc,
          running: electronStatus.kdsServer ? electronStatus.kdsServer === 'running' : svc.running,
          port: electronStatus.kdsPort ?? svc.port,
          connectedClients: electronStatus.kdsClients ?? svc.connectedClients,
        };
      }
      return {
        ...svc,
        running: electronStatus.serverApp ? electronStatus.serverApp === 'running' : svc.running,
        port: electronStatus.serverAppPort ?? svc.port,
        connectedClients: electronStatus.serverAppClients ?? svc.connectedClients,
      };
    });
  }

  if (!electronStatus) return [];
  return [
    {
      id: 'api',
      running: electronStatus.server === 'running',
      enabled: true,
      port: electronStatus.port ?? 0,
      httpsPort: null,
      connectedClients: null,
    },
    {
      id: 'kds',
      running: electronStatus.kdsServer === 'running',
      enabled: electronStatus.kdsServer === 'running',
      port: electronStatus.kdsPort ?? 0,
      httpsPort: null,
      connectedClients: electronStatus.kdsClients ?? 0,
    },
    {
      id: 'server_app',
      running: electronStatus.serverApp === 'running',
      enabled: electronStatus.serverApp === 'running',
      port: electronStatus.serverAppPort ?? 0,
      httpsPort: null,
      connectedClients: electronStatus.serverAppClients ?? 0,
    },
  ];
}

function resolveLanSeverity(
  att: StoreDoctorRuntimeSummary['attention'] | undefined,
): 'warn' | 'fail' | null {
  if (!att) return null;
  if (att.lanTlsSeverity === 'fail') return 'fail';
  if (att.lanTlsSeverity === 'warn' || att.lanTlsAttention || att.lanIpChanged) return 'warn';
  return null;
}

/**
 * Pure derivation of the compact Status Bar right-rail pills.
 * Returns `attentionPill: null` whenever offline mode, backups, and enabled integrations are clean.
 */
export function deriveStatusBarHealthPills(
  summary: StoreDoctorRuntimeSummary | null,
  electronStatus?: ElectronStatusLite | null,
  options?: { stale?: boolean },
): StatusBarHealthPills {
  const stale = Boolean(options?.stale);
  const services = mergeRuntimeServicesWithElectron(summary, electronStatus);
  const degradedCount = services.filter((svc) => svc.enabled && !svc.running).length;
  const connectedCompanions = services.reduce(
    (sum, svc) => sum + (svc.enabled && svc.connectedClients ? svc.connectedClients : 0),
    0,
  );
  const lanSeverity = resolveLanSeverity(summary?.attention);
  const lanAttention = lanSeverity !== null;

  let serviceStatus: ServicesPillState['status'] = 'unknown';
  if (services.length > 0 && !(stale && !electronStatus)) {
    if (degradedCount > 0 || lanSeverity === 'fail') serviceStatus = 'fail';
    else if (lanSeverity === 'warn') serviceStatus = 'warn';
    else serviceStatus = 'healthy';
  }

  let attentionPill: StatusBarAttentionPill | null = null;
  if (summary) {
    const att = summary.attention;
    const failedIntegration = att.integrationAttention.find((item) => item.status === 'fail');
    const warnIntegration = att.integrationAttention[0];
    if (att.backupFailed) {
      attentionPill = {
        kind: 'backup_failed',
        status: 'fail',
        target: '/settings?tab=data',
        opensDoctor: true,
        requiredPermission: 'support.use',
      };
    } else if (att.offlineMode) {
      attentionPill = {
        kind: 'offline',
        status: 'warn',
        target: '/settings?tab=privacy',
        opensDoctor: false,
        requiredPermission: 'offline-mode.manage',
      };
    } else if (failedIntegration) {
      attentionPill = {
        kind: 'integration',
        status: 'fail',
        integrationId: failedIntegration.id,
        target: failedIntegration.target,
        opensDoctor: false,
        requiredPermission: integrationPermission(failedIntegration.id),
      };
    } else if (att.backupOverdue) {
      attentionPill = {
        kind: 'backup_overdue',
        status: 'warn',
        target: '/settings?tab=data',
        opensDoctor: true,
        requiredPermission: 'support.use',
      };
    } else if (warnIntegration) {
      attentionPill = {
        kind: 'integration',
        status: warnIntegration.status,
        integrationId: warnIntegration.id,
        target: warnIntegration.target,
        opensDoctor: false,
        requiredPermission: integrationPermission(warnIntegration.id),
      };
    }
  }

  return {
    servicesPill: {
      status: serviceStatus,
      stale,
      degradedCount,
      lanAttention,
      lanSeverity,
      connectedCompanions,
      services,
    },
    attentionPill,
  };
}

/**
 * Derives priority-ordered high-urgency attention banners for GlobalNotifications.
 * Use `selectTopAttentionBanner` to enforce the max-1-visible-banner invariant.
 */
export function deriveAttentionStripCandidates(input: {
  summary: StoreDoctorRuntimeSummary | null;
  invalidPhonesCount: number;
}): AttentionBannerCandidate[] {
  const candidates: AttentionBannerCandidate[] = [];
  const att = input.summary?.attention;

  if (att?.servicesDegraded) {
    const downIds = (input.summary?.services ?? [])
      .filter((svc) => svc.enabled && !svc.running)
      .map((svc) => svc.id)
      .sort()
      .join(',');
    candidates.push({
      id: 'services_degraded',
      dismissKey: `services_degraded:${downIds || 'any'}`,
      severity: 'fail',
      priority: 100,
      actionKind: 'doctor',
      requiredPermission: 'support.use',
    });
  }

  if (att?.backupFailed) {
    candidates.push({
      id: 'backup_failed',
      dismissKey: 'backup_failed',
      severity: 'fail',
      priority: 90,
      actionKind: 'doctor',
      target: '/settings?tab=data',
      requiredPermission: 'support.use',
    });
  }

  const lanSeverity = resolveLanSeverity(att);
  if (lanSeverity === 'fail') {
    candidates.push({
      id: 'lan_tls_attention',
      dismissKey: 'lan_tls_attention:fail',
      severity: 'fail',
      priority: 80,
      actionKind: 'doctor',
      target: '/settings?tab=server-app',
      requiredPermission: 'support.use',
    });
  } else if (att?.lanIpChanged) {
    candidates.push({
      id: 'lan_ip_changed',
      dismissKey: 'lan_ip_changed',
      severity: 'warn',
      priority: 80,
      actionKind: 'doctor',
      target: '/settings?tab=server-app',
      requiredPermission: 'support.use',
    });
  } else if (att?.lanTlsAttention) {
    candidates.push({
      id: 'lan_tls_attention',
      dismissKey: 'lan_tls_attention:warn',
      severity: 'warn',
      priority: 75,
      actionKind: 'doctor',
      target: '/settings?tab=server-app',
      requiredPermission: 'support.use',
    });
  }

  if (input.invalidPhonesCount > 0) {
    candidates.push({
      id: 'invalid_phones',
      dismissKey: `invalid_phones:${input.invalidPhonesCount}`,
      severity: 'fail',
      priority: 70,
      actionKind: 'navigate',
      target: '/customers?filter=invalid_phones',
      requiredPermission: 'customers.view',
      invalidPhonesCount: input.invalidPhonesCount,
    });
  }

  if (att?.backupOverdue && !att.backupFailed) {
    candidates.push({
      id: 'backup_overdue',
      dismissKey: 'backup_overdue',
      severity: 'warn',
      priority: 60,
      actionKind: 'doctor',
      target: '/settings?tab=data',
      requiredPermission: 'support.use',
    });
  }

  for (const item of att?.integrationAttention ?? []) {
    candidates.push({
      id: 'integration_attention',
      dismissKey: `integration_attention:${item.id}:${item.status}`,
      severity: item.status,
      priority: item.status === 'fail' ? 65 : 45,
      actionKind: 'navigate',
      target: item.target,
      requiredPermission: integrationPermission(item.id),
      integrationId: item.id,
    });
  }

  if (att?.offlineMode) {
    candidates.push({
      id: 'offline_mode',
      dismissKey: 'offline_mode',
      severity: 'warn',
      priority: 30,
      actionKind: 'navigate',
      target: '/settings?tab=privacy',
      requiredPermission: 'offline-mode.manage',
    });
  }

  return candidates.sort((a, b) => b.priority - a.priority);
}

/** Selects at most 1 non-dismissed, non-snoozed attention banner. */
export function selectTopAttentionBanner(input: {
  summary: StoreDoctorRuntimeSummary | null;
  invalidPhonesCount: number;
  dismissedUntil: Readonly<Record<string, number>>;
  nowMs?: number;
}): AttentionBannerCandidate | null {
  const now = input.nowMs ?? Date.now();
  const candidates = deriveAttentionStripCandidates({
    summary: input.summary,
    invalidPhonesCount: input.invalidPhonesCount,
  });
  for (const candidate of candidates) {
    const until = input.dismissedUntil[candidate.dismissKey];
    if (until !== undefined && (until === Infinity || until > now)) continue;
    return candidate;
  }
  return null;
}

function readStoredDismissed(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number | 'session'>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'session') out[k] = Infinity;
      else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredDismissed(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    const serialized: Record<string, number | 'session'> = {};
    for (const [k, v] of Object.entries(map)) {
      serialized[k] = v === Infinity ? 'session' : v;
    }
    window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    /* sessionStorage may be blocked */
  }
}

interface StoreHealthState {
  summary: StoreDoctorRuntimeSummary | null;
  loading: boolean;
  lastFetchedAt: number | null;
  consecutiveErrors: number;
  stale: boolean;
  doctorOpen: boolean;
  dismissedUntil: Record<string, number>;
  fetchSummary: () => Promise<void>;
  setSummary: (summary: StoreDoctorRuntimeSummary | null) => void;
  openDoctor: () => void;
  closeDoctor: () => void;
  dismissBanner: (dismissKey: string) => void;
  snoozeBanner: (dismissKey: string, durationMs?: number) => void;
  reset: () => void;
}

let summaryInFlight: Promise<void> | null = null;
let summaryGeneration = 0;
let sessionBound = false;

export const useStoreHealthStore = create<StoreHealthState>((set, get) => ({
  summary: null,
  loading: false,
  lastFetchedAt: null,
  consecutiveErrors: 0,
  stale: false,
  doctorOpen: false,
  dismissedUntil: readStoredDismissed(),

  fetchSummary: async () => {
    if (summaryInFlight) return summaryInFlight;
    const generation = summaryGeneration;
    set({ loading: true });
    const request = api
      .get<StoreDoctorRuntimeSummary>('/diagnostics/runtime-summary')
      .then((res) => {
        if (generation !== summaryGeneration) return;
        if (res.data && typeof res.data === 'object' && Array.isArray(res.data.services)) {
          set({
            summary: res.data,
            loading: false,
            lastFetchedAt: Date.now(),
            consecutiveErrors: 0,
            stale: false,
          });
        } else {
          const consecutiveErrors = get().consecutiveErrors + 1;
          set({
            loading: false,
            consecutiveErrors,
            stale: consecutiveErrors >= STORE_HEALTH_STALE_ERROR_THRESHOLD,
          });
        }
      })
      .catch(() => {
        if (generation !== summaryGeneration) return;
        const consecutiveErrors = get().consecutiveErrors + 1;
        set({
          loading: false,
          consecutiveErrors,
          stale: consecutiveErrors >= STORE_HEALTH_STALE_ERROR_THRESHOLD,
        });
      })
      .finally(() => {
        if (summaryInFlight === request) summaryInFlight = null;
      });
    summaryInFlight = request;
    return request;
  },

  setSummary: (summary) => {
    summaryGeneration += 1;
    summaryInFlight = null;
    if (summary === null) {
      set({
        summary: null,
        loading: false,
        lastFetchedAt: null,
        consecutiveErrors: 0,
        stale: false,
        doctorOpen: false,
      });
      return;
    }
    set({
      summary,
      loading: false,
      lastFetchedAt: Date.now(),
      consecutiveErrors: 0,
      stale: false,
    });
  },

  openDoctor: () => set({ doctorOpen: true }),

  closeDoctor: () => set({ doctorOpen: false }),

  dismissBanner: (dismissKey) => {
    const next = { ...get().dismissedUntil, [dismissKey]: Infinity };
    writeStoredDismissed(next);
    set({ dismissedUntil: next });
  },

  snoozeBanner: (dismissKey, durationMs = DEFAULT_ATTENTION_SNOOZE_MS) => {
    const next = { ...get().dismissedUntil, [dismissKey]: Date.now() + durationMs };
    writeStoredDismissed(next);
    set({ dismissedUntil: next });
  },

  reset: () => {
    summaryGeneration += 1;
    summaryInFlight = null;
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(DISMISSED_STORAGE_KEY);
      } catch {}
    }
    set({
      summary: null,
      loading: false,
      lastFetchedAt: null,
      consecutiveErrors: 0,
      stale: false,
      doctorOpen: false,
      dismissedUntil: {},
    });
  },
}));

if (!sessionBound) {
  sessionBound = true;
  onSessionBoundary(() => {
    useStoreHealthStore.getState().reset();
  });
}

/** Shared entry point for Status Bar, Diagnostics, and GlobalNotifications. */
export function requestOpenStoreDoctor(): void {
  useStoreHealthStore.getState().openDoctor();
}
