import * as path from 'node:path';
import { Router, Request, Response } from 'express';
import {
  resetDatabaseWithBackup,
  resetDatabaseForCurrencyChange,
  getCurrencyResetImpact,
  listBackupsPage,
  parseBackupPaginationQuery,
  deleteBackup,
  getCurrentSchemaVersion,
} from '../db';
import { clearInMemoryRevokedTokens, clearUserAuthCache } from '../middleware/security';
import { requirePermission } from '../services/authorization';
import { requireMasterPin } from '../middleware/master-pin';
import { asyncHandler } from '../middleware/async-handler';
import { runHealthCheck, applySafeFixes } from '../services/schema-health';
import { isMasterPinAvailable, isMasterPinSet, resetMasterPin } from '../services/master-pin';
import { clearJWTSecretCache } from '../security/jwt-secret';
import { getHttpRequestSignal } from '../shutdown';
import {
  completeCloudBackupDatabaseRestore,
  prepareCloudBackupForDatabaseRestore,
  releaseCloudBackupDatabaseRestore,
} from '../services/cloud-backup';
import { isSupportedCurrencyCode } from '../../shared/currencies';
import {
  LOCAL_BACKUP_RETENTION,
  getLastLocalBackupAt,
  getLocalBackupDir,
  isLocalBackupEnabled,
  retainBackupLocally,
  setLocalBackupEnabled,
} from '../services/local-backup';
import { captureAuditActor, recordStandaloneAudit } from '../services/audit-log';
import { auditedSettings } from '../services/settings-audit';
import {
  getTestDataPurgeImpact,
  OnlinePaymentsOpenError,
  purgeTestData,
} from '../services/test-data-purge';
import { notifyKdsUpdate } from '../services/kds';
import { TEST_DATA_PURGE_PHRASE } from '../../shared/test-data-purge';
import { tryClearAiCredential } from '../services/ai-credentials';
import { tryDeletePaymentCredentials } from '../services/online-payments/credentials';

const router = Router();

// Read-only / additive-only — not master-PIN gated, only owner-gated.
router.get(
  '/health-check',
  requirePermission('database.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(runHealthCheck());
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[DB Tools] health-check error:', error);
      res.status(500).json({ error: 'Health check failed' });
    }
  },
);

router.post(
  '/apply-safe-fixes',
  requirePermission('database.manage'),
  (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        findingIds?: unknown;
      };
      const { findingIds } = body;
      if (
        findingIds !== undefined &&
        (!Array.isArray(findingIds) || findingIds.some((id) => typeof id !== 'string'))
      ) {
        return res.status(400).json({ error: 'findingIds must be an array of finding id strings' });
      }
      const outcome = applySafeFixes(findingIds as string[] | undefined);
      recordStandaloneAudit({
        action: 'database.repaired',
        details: { finding_ids: findingIds, applied: outcome.applied?.length },
      });
      res.json(outcome);
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[DB Tools] apply-safe-fixes error:', error);
      res.status(500).json({ error: 'Applying fixes failed' });
    }
  },
);

router.get('/backups', requirePermission('database.manage'), (req: Request, res: Response) => {
  try {
    const pagination = parseBackupPaginationQuery(req.query.limit, req.query.cursor);
    res.json(listBackupsPage(pagination));
  } catch (error: any) {
    res.locals.postHogError = error;
    if (error?.code === 'ERR_INVALID_BACKUP_PAGINATION') {
      return res.status(400).json({ error: error.message });
    }
    console.error('[DB Tools] list backups error:', error);
    res.status(500).json({ error: 'Listing backups failed' });
  }
});

// Deletes one backup from the managed backups directory, protected by Master PIN.
router.post(
  '/backups/:fileName/delete',
  requirePermission('database.manage'),
  requireMasterPin,
  (req: Request, res: Response) => {
    try {
      deleteBackup(req.params.fileName as string);
      recordStandaloneAudit({
        action: 'backup.deleted',
        entityName: String(req.params.fileName),
      });
      res.json({ success: true });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[DB Tools] delete backup error:', error);
      if (error?.code === 'ERR_INVALID_BACKUP_NAME') {
        return res.status(400).json({ error: 'Invalid backup file name' });
      }
      if (error?.code === 'ERR_BACKUP_NOT_FOUND') {
        return res.status(404).json({ error: 'Backup not found' });
      }
      res.status(500).json({ error: 'Deleting backup failed' });
    }
  },
);

function localBackupStatus() {
  return {
    enabled: isLocalBackupEnabled(),
    directory: getLocalBackupDir(),
    retention: LOCAL_BACKUP_RETENTION,
    lastBackupAt: getLastLocalBackupAt(),
  };
}

router.get(
  '/local-backup',
  requirePermission('database.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(localBackupStatus());
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[DB Tools] local backup status error:', error);
      res.status(500).json({ error: 'Could not read local backup status' });
    }
  },
);

router.put('/local-backup', requirePermission('database.manage'), (req: Request, res: Response) => {
  if (typeof req.body?.enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean' });
  }
  try {
    auditedSettings('local_backup', () => setLocalBackupEnabled(req.body.enabled));
    res.json(localBackupStatus());
  } catch (error: unknown) {
    res.locals.postHogError = error;
    console.error('[DB Tools] local backup update error:', error);
    res.status(500).json({ error: 'Could not update local backup setting' });
  }
});

router.get(
  '/master-pin/status',
  requirePermission('database.manage'),
  (_req: Request, res: Response) => {
    res.json({
      available: isMasterPinAvailable(),
      isSet: isMasterPinSet(),
      schemaVersion: getCurrentSchemaVersion(),
    });
  },
);

router.post(
  '/master-pin/reset',
  requirePermission('database.manage'),
  (req: Request, res: Response, next) => {
    if (isMasterPinSet()) {
      requireMasterPin(req, res, next);
      return;
    }
    next();
  },
  (req: Request, res: Response) => {
    const { pin, confirm_pin } = req.body as { pin?: string; confirm_pin?: string };
    const cleanPin = String(pin || '').trim();
    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'PIN must be exactly 4 digits' });
    }
    if (cleanPin !== confirm_pin) {
      return res.status(400).json({ error: 'PINs do not match' });
    }
    if (!isMasterPinAvailable()) {
      return res.status(409).json({ error: 'Master PIN is not available on this device' });
    }
    try {
      resetMasterPin(cleanPin);
      recordStandaloneAudit({ action: 'master_pin.changed' });
      res.json({ success: true });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[DB Tools] set Master PIN error:', error);
      res.status(500).json({ error: 'Failed to set Master PIN' });
    }
  },
);

const INITIALIZE_CONFIRM_PHRASE = 'INITIALIZE';

function requestUserId(req: Request): string | undefined {
  return (req as Request & { user?: { userId?: string } }).user?.userId;
}

router.get(
  '/currency-reset-impact',
  requirePermission('database.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(getCurrencyResetImpact());
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[DB Tools] currency reset impact error:', error);
      res.status(500).json({ error: 'Could not inspect currency reset impact' });
    }
  },
);

router.post(
  '/currency-reset',
  requirePermission('database.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    const currency =
      typeof req.body?.currency === 'string' ? req.body.currency.trim().toUpperCase() : '';
    if (!isSupportedCurrencyCode(currency)) {
      return res.status(400).json({ error: 'Invalid or unsupported currency' });
    }

    const impact = getCurrencyResetImpact();
    if (!impact.currentCurrency) {
      return res.status(409).json({ error: 'Store currency is not configured' });
    }
    if (impact.currentCurrency === currency) {
      return res.status(409).json({ error: 'The selected currency is already active' });
    }
    if (req.body?.current_currency !== impact.currentCurrency) {
      return res
        .status(409)
        .json({ error: 'The active currency changed. Reload settings and try again.' });
    }

    const confirmationPhrase = `CHANGE TO ${currency}`;
    if (req.body?.confirmation_phrase !== confirmationPhrase) {
      return res.status(400).json({ error: `Type "${confirmationPhrase}" to confirm` });
    }

    let restorePrepared = false;
    try {
      await prepareCloudBackupForDatabaseRestore();
      restorePrepared = true;
      const actor = captureAuditActor(requestUserId(req));
      const keepLocalBackup = isLocalBackupEnabled();
      const result = await resetDatabaseForCurrencyChange(
        currency,
        impact.currentCurrency,
        getHttpRequestSignal(req),
      );
      let localBackupFailed = false;
      if (keepLocalBackup) {
        localBackupFailed = retainBackupLocally(result.backupPath) === null;
      } else {
        setLocalBackupEnabled(false);
      }
      const cleanup = completeCloudBackupDatabaseRestore();
      clearUserAuthCache();
      clearInMemoryRevokedTokens();
      clearJWTSecretCache();
      const aiCredentialsCleared = tryClearAiCredential();
      const paymentCredentialsCleared = tryDeletePaymentCredentials();
      recordStandaloneAudit({
        action: 'database.currency_reset',
        actor,
        details: { from: impact.currentCurrency, to: currency },
      });
      res.json({
        success: true,
        currency,
        backupPath: result.backupPath,
        cleanupPending:
          result.cleanupPending ||
          cleanup.cleanupPending ||
          !paymentCredentialsCleared ||
          !aiCredentialsCleared,
        localBackupFailed,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ERR_CURRENCY_CHANGED'
      ) {
        return res
          .status(409)
          .json({ error: 'The active currency changed. Reload settings and try again.' });
      }
      console.error('[DB Tools] currency reset error:', error);
      res.status(500).json({ error: 'Currency reset failed' });
    } finally {
      if (restorePrepared) releaseCloudBackupDatabaseRestore();
    }
  }),
);

router.post(
  '/initialize',
  requirePermission('database.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    if (req.body?.confirmation_phrase !== INITIALIZE_CONFIRM_PHRASE) {
      return res.status(400).json({ error: `Type "${INITIALIZE_CONFIRM_PHRASE}" to confirm` });
    }
    let restorePrepared = false;
    try {
      // The owner's typed INITIALIZE may discard a Drive restore boundary that can
      // never resolve on its own; the reset invalidates Drive state either way.
      await prepareCloudBackupForDatabaseRestore({ discardUnresolvedBoundary: true });
      restorePrepared = true;
      const actor = captureAuditActor(requestUserId(req));
      const keepLocalBackup = isLocalBackupEnabled();
      const { backupPath, cleanupPending: resetCleanupPending } = await resetDatabaseWithBackup(
        getHttpRequestSignal(req),
      );
      let localBackupFailed = false;
      if (keepLocalBackup) {
        localBackupFailed = retainBackupLocally(backupPath) === null;
      } else {
        setLocalBackupEnabled(false);
      }
      const cleanup = completeCloudBackupDatabaseRestore();
      clearUserAuthCache();
      clearInMemoryRevokedTokens();
      clearJWTSecretCache();
      const aiCredentialsCleared = tryClearAiCredential();
      const paymentCredentialsCleared = tryDeletePaymentCredentials();
      recordStandaloneAudit({ action: 'database.initialized', actor });
      res.json({
        success: true,
        backupPath,
        cleanupPending:
          resetCleanupPending ||
          cleanup.cleanupPending ||
          !paymentCredentialsCleared ||
          !aiCredentialsCleared,
        localBackupFailed,
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[DB Tools] initialize error:', error);
      res.status(500).json({ error: 'Initialize failed' });
    } finally {
      if (restorePrepared) releaseCloudBackupDatabaseRestore();
    }
  }),
);

router.get(
  '/purge-transactions-impact',
  requirePermission('database.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(getTestDataPurgeImpact());
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[DB Tools] purge impact error:', error);
      res.status(500).json({ error: 'Could not count the test transactions' });
    }
  },
);

router.post(
  '/purge-transactions',
  requirePermission('database.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    if (req.body?.confirmation_phrase !== TEST_DATA_PURGE_PHRASE) {
      return res.status(400).json({ error: `Type "${TEST_DATA_PURGE_PHRASE}" to confirm` });
    }
    const actor = captureAuditActor(requestUserId(req));
    if (!actor.id) return res.status(403).json({ error: 'A signed-in staff member is required' });
    try {
      const { backupPath, cleared } = await purgeTestData(
        { ...actor, id: actor.id },
        getHttpRequestSignal(req),
      );
      notifyKdsUpdate();
      res.json({
        success: true,
        filename: path.basename(backupPath),
        cleared,
        localBackupFailed: isLocalBackupEnabled() && retainBackupLocally(backupPath) === null,
      });
    } catch (error: unknown) {
      if (error instanceof OnlinePaymentsOpenError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      res.locals.postHogError = error;
      console.error('[DB Tools] purge transactions error:', error);
      res.status(500).json({ error: 'Clearing the test transactions failed' });
    }
  }),
);

export const databaseToolsRoutes = router;
