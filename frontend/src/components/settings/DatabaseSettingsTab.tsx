'use client';

import { useState } from 'react';
import {
  FileText,
  Database,
  RefreshCw,
  HardDrive,
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  UploadCloud,
  Wrench,
  KeyRound,
  Trash2,
  Folder,
  Info,
  Copy,
  Calendar,
  History,
  RotateCcw,
  Check,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { LocalBackupCard } from '@/components/settings/LocalBackupCard';
import { CloudBackupCard } from '@/components/settings/CloudBackupCard';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import toast from 'react-hot-toast';

export type BackupInfo = {
  fileName: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
  kind: 'manual' | 'auto';
  schemaVersion: number | null;
};

export type GoogleDriveStatus = {
  configured: boolean;
  auth_state:
    | 'configuration_unavailable'
    | 'storage_unavailable'
    | 'disconnected'
    | 'connected'
    | 'reauth_required';
  connected: boolean;
  account_email: string | null;
  frequency: 'daily' | 'weekly';
  retention_count: number;
  destination_folder_id: string | null;
  destination_folder_name: string | null;
  last_backup_at: string | null;
  last_backup_status: 'success' | 'error' | null;
  last_error: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_success_kind: 'automatic' | 'manual' | null;
  next_retry_at: string | null;
  retention_status: 'ok' | 'pending' | 'error' | null;
  revoke_status: 'confirmed' | 'unconfirmed' | null;
  warning_acknowledged: boolean;
  warning_required: boolean;
  job: {
    id: string;
    operation: 'backup' | 'restore';
    state: string;
    error_code?: string;
    bytes_sent?: number;
    total_bytes?: number;
  } | null;
  secure_storage_available: boolean;
};

export type GoogleDriveRemoteBackup = {
  id: string;
  name: string;
  kind: 'automatic' | 'manual';
  created_at: string;
  bytes: number;
  sha256: string;
  schema_version: number;
  app_version: string;
  compatible: boolean;
};

export type GoogleDriveDestination = {
  id: string;
  name: string;
  current: boolean;
};

export type MasterPinStatus = {
  available: boolean;
  isSet: boolean;
  schemaVersion: number | null;
};

export type ImportPayload = {
  app: string;
  schema_version?: string;
  data: Record<string, unknown[]>;
};

export type PinGate =
  | { mode: 'set' }
  | { mode: 'backup' }
  | { mode: 'backup-custom' }
  | { mode: 'import'; payload: { data: ImportPayload; overwrite: boolean } }
  | { mode: 'restore'; payload: { backupPath: string } }
  | { mode: 'restore-google-drive'; payload: { fileId: string; sha256: string } }
  | { mode: 'delete-backup'; payload: { fileName: string } }
  | { mode: 'delete-cloud' }
  | { mode: 'cancel-cloud-deletion' }
  | null;

export interface DatabaseSettingsTabProps {
  isOwner: boolean;
  canManageGoogleDrive?: boolean;
  canManageDropbox?: boolean;
  masterPinStatus: MasterPinStatus;
  backups: BackupInfo[];
  backupsLoading: boolean;
  backupsHasMore?: boolean;
  backupsLoadingMore?: boolean;
  backupsLoadMoreError?: string | null;
  googleDriveStatus: GoogleDriveStatus;
  googleDriveDestinations?: GoogleDriveDestination[];
  googleDriveDestinationsLoading?: boolean;
  remoteBackups: GoogleDriveRemoteBackup[];
  remoteBackupsLoading: boolean;
  remoteBackupsHasMore?: boolean;
  remoteBackupsLoadingMore?: boolean;
  remoteBackupsLoadMoreError?: string | null;
  setGoogleDriveStatus: React.Dispatch<React.SetStateAction<GoogleDriveStatus>>;
  connectingGoogleDrive: boolean;
  disconnectingGoogleDrive: boolean;
  savingGoogleDrivePrefs: boolean;
  managingGoogleDriveDestination?: boolean;
  backingUpGoogleDrive: boolean;
  onFetchBackups: () => void;
  onLoadMoreBackups?: () => void;
  onCreateBackup: () => void;
  onChooseBackupLocation: () => void;
  onRestoreFromHistory: (backup: BackupInfo) => void;
  onRestoreFromFile: () => void;
  onDeleteBackup: (backup: BackupInfo) => void;
  onConnectGoogleDrive: () => void;
  onDisconnectGoogleDrive: () => void;
  onCreateGoogleDriveDestination?: () => void;
  onSelectGoogleDriveDestination?: (folderId: string) => void;
  onUpdateGoogleDrivePrefs: (prefs: {
    frequency?: 'daily' | 'weekly';
    retention_count?: number;
  }) => void;
  onBackupToGoogleDriveNow: () => void;
  onFetchRemoteBackups: () => void;
  onLoadMoreRemoteBackups?: () => void;
  onRestoreRemoteBackup: (backup: GoogleDriveRemoteBackup) => void;
  onRunImport: (
    data: ImportPayload,
    overwrite: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  onRequestPinGate: (gate: PinGate) => void;
  onRunHealthCheck: () => void;
  onRequestInitializeDb: () => void;
  confirm: (
    message: string,
    options?: { title?: string; confirmLabel?: string; destructive?: boolean },
  ) => Promise<boolean>;
}

function GoogleDriveIcon({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 800 741.37"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <mask id="drive-mask" width="168" height="154" x="12" y="18" maskUnits="userSpaceOnUse">
        <path
          fill="#fff"
          d="M63.09 37c14.626-25.333 51.193-25.334 65.819 0l45.033 78c14.626 25.334-3.657 57.001-32.91 57.001H50.967c-29.253 0-47.536-31.667-32.91-57.001Z"
        />
      </mask>
      <g mask="url(#drive-mask)" transform="matrix(4.8140532,0,0,4.8140532,-62.146701,-86.652356)">
        <path fill="url(#drive-b)" d="M206.905 172.02h-91.888l-19.015-32.934 45.944-79.578Z" />
        <path
          fill="url(#drive-c)"
          d="M-14.919 172.006 50.04 59.494v.002L31.032 92.422h38.02L115 172.004l-129.918.001Z"
        />
        <path fill="url(#drive-d)" d="M96.007-20.085 141.954 59.5l-19.011 32.928H31.048Z" />
      </g>
      <defs>
        <linearGradient
          id="drive-b"
          x1="193.6"
          x2="103.09"
          y1="165.6"
          y2="111.21"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset=".09" stopColor="#ffe921" />
          <stop offset="1" stopColor="#fec700" />
        </linearGradient>
        <linearGradient
          id="drive-c"
          x1="114.4"
          x2="15.53"
          y1="181.61"
          y2="121.8"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset=".15" stopColor="#a9a8ff" />
          <stop offset=".33" stopColor="#6d97ff" />
          <stop offset=".48" stopColor="#3186ff" />
        </linearGradient>
        <linearGradient
          id="drive-d"
          x1="128.88"
          x2="28.7"
          y1="37.88"
          y2="84.64"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset=".55" stopColor="#0ebc5f" />
          <stop offset=".85" stopColor="#78c9ff" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DatabaseSettingsTab({
  isOwner,
  canManageGoogleDrive = isOwner,
  canManageDropbox = false,
  masterPinStatus,
  backups,
  backupsLoading,
  backupsHasMore = false,
  backupsLoadingMore = false,
  backupsLoadMoreError = null,
  googleDriveStatus,
  remoteBackups,
  remoteBackupsLoading,
  remoteBackupsHasMore = false,
  remoteBackupsLoadingMore = false,
  remoteBackupsLoadMoreError = null,
  setGoogleDriveStatus,
  connectingGoogleDrive,
  disconnectingGoogleDrive,
  savingGoogleDrivePrefs,
  backingUpGoogleDrive,
  onFetchBackups,
  onLoadMoreBackups,
  onCreateBackup,
  onChooseBackupLocation,
  onRestoreFromHistory,
  onRestoreFromFile,
  onDeleteBackup,
  onConnectGoogleDrive,
  onDisconnectGoogleDrive,
  onUpdateGoogleDrivePrefs,
  onBackupToGoogleDriveNow,
  onFetchRemoteBackups,
  onLoadMoreRemoteBackups,
  onRestoreRemoteBackup,
  onRunImport,
  onRequestPinGate,
  onRunHealthCheck,
  onRequestInitializeDb,
  confirm,
}: DatabaseSettingsTabProps) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const { formatDateTime } = useFormatDate();
  const googleDriveJobActive = ['queued', 'snapshot_created', 'uploading', 'restoring'].includes(
    googleDriveStatus.job?.state || '',
  );
  const googleDriveRevokePending = googleDriveStatus.revoke_status === 'unconfirmed';

  const [tableInfoOpen, setTableInfoOpen] = useState(false);
  const [tableInfo, setTableInfo] = useState<Array<{ name: string; rows: number }>>([]);
  const [retentionInput, setRetentionInput] = useState<string | null>(null);
  const [copiedFolder, setCopiedFolder] = useState(false);

  const handleCopyFolder = () => {
    if (!googleDriveStatus.destination_folder_name) return;
    navigator.clipboard.writeText(googleDriveStatus.destination_folder_name);
    setCopiedFolder(true);
    setTimeout(() => setCopiedFolder(false), 2000);
  };

  if (!isOwner) {
    return (
      <div
        data-testid="database-access-denied"
        className="flex flex-col items-center justify-center py-24 text-center"
      >
        <h1 className="text-xl font-bold text-foreground mb-2">{t('tabBackupData')}</h1>
        <p className="text-muted-foreground">{t('noAccessDatabase')}</p>
      </div>
    );
  }

  return (
    <SettingsTabShell title={t('tabBackupData')}>
      <CloudBackupCard canManageDropbox={canManageDropbox} />
      <LocalBackupCard />

      {/* Database Export */}
      <div
        data-setting-section="export-database"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <FileText size={20} className="text-muted-foreground" />
          <h2 className="font-semibold text-foreground">{t('exportDatabase')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('exportDatabaseHint')}</p>
        <button
          onClick={async () => {
            try {
              const response = await api.get('/db/export', { responseType: 'blob' });
              const blob = new Blob([response.data], { type: 'application/json' });
              const url = window.URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `flo-export-${new Date().toISOString().split('T')[0]}.json`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              window.URL.revokeObjectURL(url);
              toast.success(t('databaseExported'));
            } catch {
              toast.error(t('exportFailed'));
            }
          }}
          className="px-5 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 font-medium"
        >
          {t('exportToJson')}
        </button>
      </div>

      {/* Database Backup */}
      <div
        data-setting-section="database-backup"
        className="bg-card rounded-xl border border-blue-100 bg-blue-50/30 p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <Database size={20} className="text-blue-600" />
          <h2 className="font-semibold text-foreground">{t('createBackup')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('createBackupHint')}</p>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={onCreateBackup}
            className="px-5 py-2 text-sm bg-gray-600 text-white rounded-lg hover:opacity-90 font-medium"
          >
            {t('createBackup')}
          </button>
          <button
            onClick={onChooseBackupLocation}
            className="px-5 py-2 text-sm bg-muted text-foreground rounded-lg hover:bg-muted font-medium"
          >
            {t('chooseBackupLocation')}
          </button>
          <button
            onClick={onRestoreFromFile}
            data-testid="restore-backup-from-file"
            className="px-5 py-2 text-sm bg-muted text-foreground rounded-lg hover:bg-muted font-medium"
          >
            {t('restoreFromFile')}
          </button>
        </div>
        <p className="text-xs text-muted-foreground mt-3">{t('restoreFromFileHint')}</p>
      </div>

      {/* Backup History */}
      <div
        data-setting-section="backup-history"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Database size={20} className="text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t('backupHistory')}</h2>
          </div>
          <button
            onClick={onFetchBackups}
            disabled={backupsLoading}
            className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg hover:bg-muted disabled:opacity-50"
            title={t('refresh')}
          >
            <RefreshCw size={16} className={backupsLoading ? 'animate-spin' : ''} />
          </button>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('backupHistoryHint')}</p>
        {backups.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">
            {backupsLoading ? tCommon('loading') : t('backupHistoryEmpty')}
          </p>
        ) : (
          <>
            <div className="divide-y divide-border">
              {backups.map((backup) => (
                <div
                  key={backup.path}
                  data-testid="local-backup-row"
                  data-backup-filename={backup.fileName}
                  className="flex items-center justify-between py-3 gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {formatDateTime(backup.createdAt)}
                      </span>
                      {backup.kind === 'auto' && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-100">
                          {t('backupKindAuto')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {formatBackupSize(backup.sizeBytes)}
                      {backup.schemaVersion != null &&
                        ` · ${t('backupSchemaVersion', { version: backup.schemaVersion })}`}
                    </p>
                  </div>
                  <div className="shrink-0 flex items-center gap-2">
                    <button
                      onClick={() => onRestoreFromHistory(backup)}
                      className="px-3 py-1.5 text-xs bg-muted text-foreground rounded-lg hover:bg-muted font-medium"
                    >
                      {t('restoreBackup')}
                    </button>
                    <button
                      onClick={() => onDeleteBackup(backup)}
                      className="p-1.5 text-muted-foreground hover:text-red-600 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40"
                      title={t('deleteBackup')}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {backupsLoadMoreError && (
              <div
                role="alert"
                data-testid="local-backups-load-more-error"
                className="mt-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
              >
                <AlertTriangle size={14} className="shrink-0" />
                <span>{backupsLoadMoreError}</span>
              </div>
            )}
            {backupsHasMore && onLoadMoreBackups && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  data-testid="local-backups-load-more"
                  onClick={onLoadMoreBackups}
                  disabled={backupsLoading || backupsLoadingMore}
                  className="px-4 py-2 text-xs font-medium border border-border rounded-lg bg-card hover:bg-muted disabled:opacity-50 transition-colors"
                >
                  {backupsLoadingMore ? tCommon('loading') : tCommon('loadMore')}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Google Drive - automated off-device backups */}
      {isOwner && canManageGoogleDrive && (
        <div
          data-setting-section="google-drive-backup"
          className="bg-card rounded-2xl border border-border p-6 space-y-6"
        >
          <div className="flex items-center gap-3">
            <GoogleDriveIcon className="w-10 h-10 shrink-0" />
            <div>
              <h2 className="text-xl font-bold text-foreground">{t('googleDrive')}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t('googleDriveHint')}</p>
            </div>
          </div>

          {!googleDriveStatus.configured ? (
            <div className="bg-muted rounded-xl p-6 flex flex-col items-center justify-center text-center space-y-2">
              <div className="p-3 bg-card rounded-full shadow-sm">
                <HardDrive className="w-6 h-6 text-muted-foreground" />
              </div>
              <p className="text-sm font-medium text-foreground">{t('googleDriveNotConfigured')}</p>
              <p className="text-xs text-muted-foreground max-w-sm">
                {t('googleDriveNotConfiguredHint')}
              </p>
            </div>
          ) : !googleDriveStatus.secure_storage_available ? (
            <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-950/40 border border-amber-100 dark:border-amber-800/40 rounded-lg px-4 py-3">
              <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0" />
              <p className="text-sm text-amber-800 dark:text-amber-300">
                {t('googleDriveSecureStorageUnavailable')}
              </p>
            </div>
          ) : (
            <>
              {/* Not Encrypted Banner */}
              <div className="flex items-start gap-3 bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 rounded-xl p-4">
                <AlertTriangle
                  size={18}
                  className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"
                />
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                    {t('googleDrivePrivacyWarningTitle')}
                  </p>
                  <p className="text-xs text-amber-800/90 dark:text-amber-300/90 leading-relaxed">
                    {t('googleDriveUnencryptedWarning')}
                  </p>
                </div>
              </div>

              {/* Allow Google Drive file access banner */}
              <div className="flex items-start gap-3 bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/50 rounded-xl p-4">
                <Info size={18} className="text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <p className="text-xs text-blue-900/90 dark:text-blue-300/90 leading-relaxed font-medium">
                  {t('googleDrivePermissionNotice')}
                </p>
              </div>

              {/* Status Box: Connected vs Not Connected */}
              {!googleDriveStatus.connected ? (
                <div className="rounded-xl border border-border bg-card p-5 flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center shrink-0">
                      <CloudOff size={22} className="text-muted-foreground" />
                    </div>
                    <div>
                      <h3 className="text-base font-semibold text-foreground">
                        {t('googleDriveNotConnected')}
                      </h3>
                      <p className="text-xs text-muted-foreground mt-0.5">{t('googleDriveHint')}</p>
                    </div>
                  </div>
                  {isOwner &&
                    (googleDriveRevokePending ? (
                      <button
                        onClick={onDisconnectGoogleDrive}
                        disabled={disconnectingGoogleDrive}
                        className="px-4 py-2 text-sm border border-border bg-card hover:bg-muted text-foreground rounded-lg disabled:opacity-50 font-medium shrink-0 shadow-sm transition-colors"
                      >
                        {disconnectingGoogleDrive
                          ? t('googleDriveDisconnecting')
                          : t('googleDriveRetryDisconnect')}
                      </button>
                    ) : (
                      <button
                        onClick={onConnectGoogleDrive}
                        disabled={connectingGoogleDrive}
                        className="px-5 py-2.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50 font-medium shrink-0 transition-colors shadow-sm"
                      >
                        {connectingGoogleDrive
                          ? t('googleDriveConnecting')
                          : googleDriveStatus.auth_state === 'reauth_required'
                            ? t('googleDriveReauthenticate')
                            : t('googleDriveConnect')}
                      </button>
                    ))}
                </div>
              ) : (
                <div className="rounded-xl border border-green-200 dark:border-green-800/50 bg-green-50/60 dark:bg-green-950/20 p-5 flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-full bg-green-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                      <CheckCircle2 size={22} className="text-white" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-green-800 dark:text-green-300">
                        {t('googleDriveConnected')}
                      </h3>
                      {googleDriveStatus.account_email && (
                        <p className="text-xs text-muted-foreground mt-0.5 font-medium">
                          <Ltr>{googleDriveStatus.account_email}</Ltr>
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
                        <span>{t('googleDriveDestination')}:</span>
                        <Folder size={13} className="text-muted-foreground" />
                        <span className="font-mono text-[11px] text-foreground font-medium">
                          {googleDriveStatus.destination_folder_name || 'flocafe_backups'}
                        </span>
                        {googleDriveStatus.destination_folder_name && (
                          <button
                            type="button"
                            onClick={handleCopyFolder}
                            className="p-1 text-muted-foreground hover:text-foreground transition-colors"
                            aria-label="Copy"
                          >
                            {copiedFolder ? (
                              <Check size={13} className="text-green-600" />
                            ) : (
                              <Copy size={13} />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {isOwner && (
                    <button
                      onClick={onDisconnectGoogleDrive}
                      disabled={disconnectingGoogleDrive}
                      className="px-4 py-2 text-sm border border-border bg-card hover:bg-muted text-foreground rounded-lg disabled:opacity-50 font-medium shrink-0 shadow-sm transition-colors"
                    >
                      {disconnectingGoogleDrive
                        ? t('googleDriveDisconnecting')
                        : googleDriveRevokePending
                          ? t('googleDriveRetryDisconnect')
                          : t('googleDriveDisconnect')}
                    </button>
                  )}
                </div>
              )}

              {googleDriveRevokePending && (
                <p className="text-xs text-red-600">{t('googleDriveRevokePending')}</p>
              )}

              {/* Preferences & Destination Grid */}
              <div className="rounded-xl border border-border p-5 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  {/* Backup frequency */}
                  <div>
                    <div className="flex items-center gap-1.5 mb-2">
                      <Calendar size={16} className="text-muted-foreground" />
                      <label className="text-sm font-semibold text-foreground">
                        {t('googleDriveFrequency')}
                      </label>
                    </div>
                    {googleDriveStatus.connected ? (
                      <select
                        value={googleDriveStatus.frequency}
                        disabled={savingGoogleDrivePrefs}
                        onChange={(e) =>
                          onUpdateGoogleDrivePrefs({
                            frequency: e.target.value as 'daily' | 'weekly',
                          })
                        }
                        className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card focus:ring-2 focus:ring-brand outline-none disabled:opacity-50"
                      >
                        <option value="daily">{t('googleDriveFrequencyDaily')}</option>
                        <option value="weekly">{t('googleDriveFrequencyWeekly')}</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        disabled
                        value="—"
                        className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-muted/40 text-muted-foreground cursor-not-allowed"
                      />
                    )}
                  </div>

                  {/* Keep last N backups */}
                  <div>
                    <div className="flex items-center gap-1.5 mb-2">
                      <Database size={16} className="text-muted-foreground" />
                      <label className="text-sm font-semibold text-foreground">
                        {t('googleDriveRetention')}
                      </label>
                    </div>
                    {googleDriveStatus.connected ? (
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={
                          retentionInput !== null
                            ? retentionInput
                            : (googleDriveStatus.retention_count ?? 7)
                        }
                        disabled={savingGoogleDrivePrefs}
                        onChange={(e) => setRetentionInput(e.target.value)}
                        onBlur={() => {
                          if (retentionInput === null) return;
                          const n = Number(retentionInput);
                          if (Number.isInteger(n) && n >= 1 && n <= 100) {
                            setGoogleDriveStatus((prev) => ({ ...prev, retention_count: n }));
                            onUpdateGoogleDrivePrefs({ retention_count: n });
                          }
                          setRetentionInput(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card focus:ring-2 focus:ring-brand outline-none disabled:opacity-50"
                      />
                    ) : (
                      <input
                        type="text"
                        disabled
                        value="—"
                        className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-muted/40 text-muted-foreground cursor-not-allowed"
                      />
                    )}
                  </div>
                </div>

                <p className="text-xs text-muted-foreground">{t('googleDriveRetentionHint')}</p>

                {/* Drive destination */}
                <div className="pt-3 border-t border-border">
                  <div className="flex items-center gap-1.5 mb-2">
                    <Folder size={16} className="text-muted-foreground" />
                    <label className="text-sm font-semibold text-foreground">
                      {t('googleDriveDestination')}
                    </label>
                  </div>
                  <div className="flex items-center gap-2 px-3 py-2 border border-border rounded-lg bg-muted/40 text-foreground text-sm font-mono justify-between">
                    <span
                      className={
                        googleDriveStatus.connected
                          ? 'text-foreground font-medium'
                          : 'text-muted-foreground text-xs'
                      }
                    >
                      {googleDriveStatus.connected
                        ? googleDriveStatus.destination_folder_name || 'flocafe_backups'
                        : '—'}
                    </span>
                    {googleDriveStatus.connected && googleDriveStatus.destination_folder_name && (
                      <button
                        type="button"
                        onClick={handleCopyFolder}
                        className="p-1 text-muted-foreground hover:text-foreground transition-colors"
                        aria-label="Copy"
                      >
                        {copiedFolder ? (
                          <Check size={14} className="text-green-600" />
                        ) : (
                          <Copy size={14} />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {googleDriveStatus.last_error &&
                googleDriveStatus.last_error !== 'retention_pending' && (
                  <p className="text-xs text-red-600">
                    {t('googleDriveLastError', { code: googleDriveStatus.last_error })}
                  </p>
                )}
              {(googleDriveStatus.job?.state === 'retention_pending' ||
                googleDriveStatus.last_error === 'retention_pending' ||
                googleDriveStatus.retention_status === 'pending') && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t('googleDriveRetentionPending')}
                </p>
              )}
              {googleDriveStatus.job && googleDriveStatus.job.state !== 'retention_pending' && (
                <p className="text-xs text-muted-foreground">
                  {googleDriveStatus.job.state === 'offline_pending'
                    ? t('googleDriveBackupRetryPending')
                    : t('googleDriveJobStatus', { state: googleDriveStatus.job.state })}
                </p>
              )}

              {/* Action row when connected */}
              {googleDriveStatus.connected && (
                <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {googleDriveStatus.last_backup_at ? (
                      googleDriveStatus.last_backup_status === 'error' ? (
                        <span className="flex items-center gap-1.5 text-red-600 font-medium">
                          <AlertTriangle size={15} />
                          {t('googleDriveLastBackupErrorAt', {
                            time: formatDateTime(googleDriveStatus.last_backup_at),
                          })}
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-foreground font-medium">
                          <CheckCircle2 size={15} className="text-green-600" />
                          {t('googleDriveLastBackupSuccessAt', {
                            time: formatDateTime(googleDriveStatus.last_backup_at),
                          })}
                        </span>
                      )
                    ) : (
                      <span>
                        {t('googleDriveLastBackup')}: {t('googleDriveLastBackupNever')}
                      </span>
                    )}
                  </div>
                  {isOwner && (
                    <button
                      onClick={onBackupToGoogleDriveNow}
                      disabled={backingUpGoogleDrive}
                      className="flex items-center gap-2 px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50 font-medium shrink-0 transition-colors shadow-sm"
                    >
                      <UploadCloud size={16} />
                      {backingUpGoogleDrive ? t('googleDriveBackingUp') : t('googleDriveBackupNow')}
                    </button>
                  )}
                </div>
              )}

              {/* Recent Drive backups list */}
              <div className="rounded-xl border border-border p-5 space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2">
                    <History size={18} className="text-muted-foreground" />
                    <h3 className="text-sm font-semibold text-foreground">
                      {t('googleDriveRemoteHistory')}
                    </h3>
                  </div>
                  {googleDriveStatus.connected && (
                    <button
                      onClick={onFetchRemoteBackups}
                      disabled={remoteBackupsLoading}
                      className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-border rounded-lg bg-card hover:bg-muted disabled:opacity-50 font-medium transition-colors"
                    >
                      <RefreshCw size={13} className={remoteBackupsLoading ? 'animate-spin' : ''} />
                      {t('googleDriveRefreshRemoteHistory')}
                    </button>
                  )}
                </div>

                {!googleDriveStatus.connected || remoteBackups.length === 0 ? (
                  <div className="py-8 flex flex-col items-center justify-center text-center space-y-2 text-muted-foreground">
                    <Database size={24} className="opacity-40" />
                    <p className="text-xs">{t('googleDriveNoRemoteBackups')}</p>
                  </div>
                ) : remoteBackupsLoading && remoteBackups.length === 0 ? (
                  <div className="py-8 flex items-center justify-center text-xs text-muted-foreground">
                    <RefreshCw size={16} className="animate-spin mr-2" />
                    {t('googleDriveLoadingRemoteHistory')}
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-border border border-border rounded-lg overflow-hidden">
                      {remoteBackups.map((backup) => (
                        <div
                          key={backup.id}
                          data-testid="remote-backup-row"
                          data-backup-id={backup.id}
                          className="p-3 bg-card hover:bg-muted/30 transition-colors flex items-center justify-between gap-4 flex-wrap"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                              <Database size={16} className="text-muted-foreground" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold text-foreground">
                                  {backup.created_at
                                    ? formatDateTime(backup.created_at)
                                    : backup.name}
                                </span>
                                <span
                                  className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
                                    backup.kind === 'automatic'
                                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                                      : 'bg-muted text-muted-foreground'
                                  }`}
                                >
                                  {backup.kind === 'automatic'
                                    ? t('googleDriveAutomaticBadge')
                                    : t('googleDriveManualBadge')}
                                </span>
                              </div>
                              <p className="text-[11px] font-mono text-muted-foreground truncate mt-0.5">
                                {backup.name}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-xs text-muted-foreground">
                              {formatBackupSize(backup.bytes)}
                            </span>
                            <button
                              onClick={() => onRestoreRemoteBackup(backup)}
                              disabled={!backup.compatible || googleDriveJobActive}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-border rounded-lg bg-card hover:bg-muted disabled:opacity-50 transition-colors"
                            >
                              <RotateCcw size={13} />
                              {t('googleDriveRestore')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {remoteBackupsLoadMoreError && (
                      <div
                        role="alert"
                        data-testid="remote-backups-load-more-error"
                        className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
                      >
                        <AlertTriangle size={14} className="shrink-0" />
                        <span>{remoteBackupsLoadMoreError}</span>
                      </div>
                    )}
                    {remoteBackupsHasMore && onLoadMoreRemoteBackups && (
                      <div className="flex justify-center pt-1">
                        <button
                          type="button"
                          data-testid="remote-backups-load-more"
                          onClick={onLoadMoreRemoteBackups}
                          disabled={remoteBackupsLoading || remoteBackupsLoadingMore}
                          className="px-4 py-2 text-xs font-medium border border-border rounded-lg bg-card hover:bg-muted disabled:opacity-50 transition-colors"
                        >
                          {remoteBackupsLoadingMore ? tCommon('loading') : tCommon('loadMore')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Database Import */}
      <div
        data-setting-section="import-database"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <FileText size={20} className="text-muted-foreground" />
          <h2 className="font-semibold text-foreground">{t('importDatabase')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('importDatabaseHint')}</p>
        <input
          type="file"
          accept=".json"
          id="import-file"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (event) => {
              try {
                const data = JSON.parse(event.target?.result as string) as ImportPayload;
                if (!data.app || data.app !== 'FloDesktop') {
                  toast.error(t('invalidExportFile'));
                  return;
                }

                const overwrite = await confirm(t('importOverwriteConfirm'), {
                  confirmLabel: t('replaceAll'),
                });

                const rawImportVersion = String(data.schema_version ?? '');
                const importVersion = /^(?:0|[1-9]\d*)$/.test(rawImportVersion)
                  ? Number(rawImportVersion)
                  : null;
                const schemaMismatch =
                  masterPinStatus.schemaVersion != null &&
                  (importVersion === null || importVersion !== masterPinStatus.schemaVersion);
                const destructive = overwrite || schemaMismatch;

                if (destructive && masterPinStatus.available) {
                  if (!masterPinStatus.isSet) {
                    toast.error(t('masterPinRequiredForReplace'));
                    return;
                  }
                  onRequestPinGate({ mode: 'import', payload: { data, overwrite } });
                  return;
                }

                await onRunImport(data, overwrite);
              } catch {
                toast.error(t('importFailed'));
              }
            };
            reader.readAsText(file);
            e.target.value = '';
          }}
        />
        <div className="flex gap-2">
          <label
            htmlFor="import-file"
            className="px-5 py-2 text-sm bg-muted text-foreground rounded-lg hover:bg-muted cursor-pointer font-medium"
          >
            {t('selectFileAndImport')}
          </label>
        </div>
      </div>

      {/* Database Info */}
      <div
        data-setting-section="database-info"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <Database size={20} className="text-muted-foreground" />
          <h2 className="font-semibold text-foreground">{t('databaseInformation')}</h2>
        </div>
        <button
          onClick={async () => {
            try {
              const response = await api.get('/db/tables');
              const { tables } = response.data;
              setTableInfo(tables);
              setTableInfoOpen(true);
            } catch {
              toast.error(t('tableInfoFailed'));
            }
          }}
          className="px-5 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium"
        >
          {t('viewTableInfo')}
        </button>
      </div>

      {/* Database Health Check */}
      <div
        data-setting-section="database-health-check"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <Wrench size={20} className="text-muted-foreground" />
          <h2 className="font-semibold text-foreground">{t('databaseHealthCheck')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('databaseHealthCheckDescription')}</p>
        <button
          onClick={onRunHealthCheck}
          className="px-5 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium"
        >
          {t('databaseHealthCheck')}
        </button>
      </div>

      {/* Master PIN */}
      <div
        data-setting-section="master-pin"
        className="bg-card rounded-xl border border-border p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <KeyRound size={20} className="text-muted-foreground" />
          <h2 className="font-semibold text-foreground">{t('masterPin')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('masterPinDataDescription')}</p>
        {!masterPinStatus.available ? (
          <p className="text-sm text-amber-600">{t('notAvailableOnDevice')}</p>
        ) : (
          <div className="flex items-center gap-3">
            <span
              className={`text-sm font-medium ${masterPinStatus.isSet ? 'text-green-600' : 'text-amber-600'}`}
            >
              {masterPinStatus.isSet ? t('masterPinStatusSet') : t('masterPinStatusNotSet')}
            </span>
            <button
              onClick={() => onRequestPinGate({ mode: 'set' })}
              className="px-5 py-2 text-sm border border-border text-muted-foreground rounded-lg hover:bg-muted font-medium"
            >
              {masterPinStatus.isSet ? t('masterPinChangeButton') : t('masterPinSetButton')}
            </button>
          </div>
        )}
      </div>

      {/* Danger Zone: Initialize Database */}
      <div
        data-setting-section="initialize-database"
        className="bg-card rounded-xl border border-red-200 p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <AlertTriangle size={20} className="text-red-600" />
          <h2 className="font-semibold text-red-600">{t('initializeDatabase')}</h2>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{t('initializeDatabaseDescription')}</p>
        <button
          onClick={onRequestInitializeDb}
          className="px-5 py-2 text-sm bg-red-600 text-white rounded-lg hover:opacity-90 font-medium"
        >
          {t('initializeDatabaseButton')}
        </button>
      </div>

      {/* Table Info Dialog */}
      <Dialog open={tableInfoOpen} onOpenChange={setTableInfoOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('databaseTables')}</DialogTitle>
            <DialogDescription>{t('rowCountsForAll')}</DialogDescription>
          </DialogHeader>
          <div className="max-h-60 overflow-y-auto space-y-1.5">
            {tableInfo.map((row) => (
              <div key={row.name} className="flex justify-between text-sm">
                <span className="text-foreground font-mono">{row.name}</span>
                <span className="text-muted-foreground">
                  {row.rows.toLocaleString()} {t('rows')}
                </span>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTableInfoOpen(false)}>
              {t('close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsTabShell>
  );
}
