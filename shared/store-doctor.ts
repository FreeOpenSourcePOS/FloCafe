/**
 * Shared Store Doctor and runtime health summary contracts.
 *
 * Dependency-free so Electron main, Express routes, Next.js renderer, and tests
 * share identical payload shapes, localization keys, and action identifiers.
 */

import type { PermissionId } from './permissions';

export type StoreDoctorStatus = 'pass' | 'warn' | 'fail';

export type StoreDoctorGroup = 'runtime' | 'printers' | 'database' | 'lan' | 'integrations';

export const STORE_DOCTOR_GROUPS: readonly StoreDoctorGroup[] = [
  'runtime',
  'printers',
  'database',
  'lan',
  'integrations',
] as const;

export const STORE_DOCTOR_ACTION_IDS = [
  'apply_safe_db_fixes',
  'reissue_lan_tls_cert',
  'send_test_print',
  'create_local_backup',
] as const;

export type StoreDoctorActionId = (typeof STORE_DOCTOR_ACTION_IDS)[number];

export const STORE_DOCTOR_ACTION_PERMISSIONS: Readonly<Record<StoreDoctorActionId, PermissionId>> =
  {
    apply_safe_db_fixes: 'database.manage',
    reissue_lan_tls_cert: 'settings.manage',
    send_test_print: 'printing.execute',
    create_local_backup: 'database.manage',
  };

export function isStoreDoctorActionId(value: unknown): value is StoreDoctorActionId {
  return (
    typeof value === 'string' && (STORE_DOCTOR_ACTION_IDS as readonly string[]).includes(value)
  );
}

export type StoreDoctorMessageParams = Readonly<Record<string, string | number>>;

export interface StoreDoctorRemediation {
  id: string;
  label: string;
  labelKey?: string;
  kind: 'action' | 'navigate';
  target?: string;
  permission?: PermissionId;
}

export interface StoreDoctorCheck {
  id: string;
  group: StoreDoctorGroup;
  status: StoreDoctorStatus;
  title: string;
  titleKey?: string;
  summary: string;
  summaryKey?: string;
  summaryParams?: StoreDoctorMessageParams;
  detail?: string;
  detailKey?: string;
  detailParams?: StoreDoctorMessageParams;
  remediation?: StoreDoctorRemediation;
}

export type RuntimeServiceId = 'api' | 'kds' | 'server_app';

export interface StoreDoctorServiceStatus {
  id: RuntimeServiceId;
  running: boolean;
  enabled: boolean;
  port: number;
  httpsPort: number | null;
  connectedClients: number | null;
}

export interface StoreDoctorIntegrationAttention {
  id: 'whatsapp' | 'cloud' | 'connect';
  target: string;
  status: 'warn' | 'fail';
}

export interface StoreDoctorAttentionSummary {
  offlineMode: boolean;
  backupOverdue: boolean;
  backupFailed: boolean;
  lanIpChanged: boolean;
  lanTlsAttention: boolean;
  lanTlsSeverity?: 'warn' | 'fail' | null;
  servicesDegraded: boolean;
  integrationAttention: StoreDoctorIntegrationAttention[];
}

export interface StoreDoctorRuntimeSummary {
  generatedAt: string;
  overallStatus: StoreDoctorStatus;
  services: StoreDoctorServiceStatus[];
  attention: StoreDoctorAttentionSummary;
}

export interface StoreDoctorReport extends StoreDoctorRuntimeSummary {
  counts: {
    pass: number;
    warn: number;
    fail: number;
  };
  checks: StoreDoctorCheck[];
}

export interface StoreDoctorActionResult {
  ok: boolean;
  actionId: StoreDoctorActionId;
  message: string;
  messageKey?: string;
  messageParams?: StoreDoctorMessageParams;
  code?: string;
  /** Present when send_test_print targets a WebUSB printer handled in the renderer. */
  webusb?: boolean;
  bytes?: number[];
  printerName?: string;
  details?: Record<string, unknown>;
}
