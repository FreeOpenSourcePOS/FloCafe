import { Router, Request, Response, RequestHandler } from 'express';
import expressRateLimit from 'express-rate-limit';
import { isAllowedPrivateIp } from '../middleware/security';
import { randomUUID } from 'crypto';
import {
  getDatabase,
  getSettingValue,
  invoiceNumberIncludesPeriod,
  now,
  orderNumberIncludesDate,
  parseBackupPaginationQuery,
  withTxn,
} from '../db';
import {
  CloudRequestError,
  cloudSync,
  DEFAULT_CLOUD_SERVER_URL,
  isCloudDeletionBlocking,
  normalizeCloudServerUrl,
} from '../services/cloud-sync';
import {
  DRIVE_RESTORE_CONFIRMATION,
  getGoogleDriveErrorCode,
  googleDrive,
} from '../services/google-drive';
import { DROPBOX_RESTORE_CONFIRMATION, dropbox, getDropboxErrorCode } from '../services/dropbox';
import {
  getCloudBackupStatus,
  suspendCloudBackupForOfflineMode,
  updateCloudBackupSchedule,
} from '../services/cloud-backup';
import {
  requireAnyPermission,
  requirePermission,
  resolveEffectivePermissions,
} from '../services/authorization';
import {
  CUSTOMER_DISPLAY_KEY,
  parseCustomerDisplayConfig,
  readStoredCustomerDisplayConfig,
} from '../services/customer-display-config';
import {
  createDisplayToken,
  hasReachedTokenLimit,
  listDisplayTokens,
  normalizeTokenLabel,
  revokeDisplayToken,
} from '../services/customer-display-tokens';
import { requireMasterPin } from '../middleware/master-pin';
import { resolveTaxIdFormat, validateTaxRegistrationNumber } from '../services/tax';
import { sendEvent, telemetry } from '../services/telemetry';
import { readProductAnalyticsChoice, saveAnswer } from '../services/product-analytics-choice';
import { syncPostHogIdentity } from '../services/posthog';
import {
  OFFLINE_MODE_SETTING,
  isOfflineMode,
  notifyOfflineModeDisabled,
  notifyOfflineModeEnabled,
} from '../services/offline-mode';
import { getRefundPolicySettings, isRefundManagerWindow } from '../services/refund';
import * as whatsapp from '../services/whatsapp';
import { parseProductAnalyticsLevel } from '../services/posthog-identity';
import {
  getCountryByCode,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  isValidTimeZone,
  isLocalePreferenceKey,
  isLocalePreferenceSupported,
  resolveStoredLocalePreference,
  type LocalePreferenceKey,
} from '../countries';
import { countryConfirmationPatch } from '../services/country-provenance';
import { getHttpRequestSignal, trackHttpRequestWork } from '../shutdown';
import { asyncHandler } from '../middleware/async-handler';
import { normalizeOptionalPhone } from '../lib/phone';
import { MAX_PDF_HTML_BYTES, renderHtmlToPdfBuffer } from '../services/html-to-pdf';
import { isPosCategorySort, isPosItemSort, readPosSortSettings } from '../lib/pos-sort';
import {
  CORE_BILL_TEMPLATES,
  isAvailableBillTemplate,
  listInstalledPrintTemplates,
  upgradeBillTemplateValue,
} from '../services/print-templates';
import { listMerchantPrintTemplates } from '../services/merchant-print-templates';
import { isSyntacticallyValidCurrencyCode } from '../../shared/print/currency';
import { parseReceiptLogoData } from '../../shared/print/image-raster';
import { INSTAGRAM_USERNAME_MESSAGE, isValidInstagramUsername } from '../../shared/instagram';
import {
  BILL_LANGUAGE_POLICY_KEY,
  KOT_LANGUAGE_POLICY_KEY,
  Z_REPORT_LANGUAGE_POLICY_KEY,
  LANGUAGE_POLICY_SETTING_KEYS,
  defaultLanguagePolicySettingJson,
  parseStoredLanguagePolicy,
  validateLanguagePolicySetting,
} from '../lib/print-language-settings';
import { isThemeMode } from '../title-bar-theme';
import { VALID_SERVICE_MODELS } from '../services/service-model';
import {
  ChargeValidationError,
  CUSTOM_CHARGES_SETTING_KEY,
  getChargeDefinitions,
  normalizeChargeDefinitions,
} from '../services/charges';
import { captureAuditActor, recordAudit, recordStandaloneAudit } from '../services/audit-log';
import { isPrivateSettingsKey, isSecretKey } from '../lib/audit-redaction';
import { auditedSettings } from '../services/settings-audit';

const router = Router();
const configuredSettingsReadLimit = Number.parseInt(
  process.env.FLO_SETTINGS_READ_RATE_LIMIT_MAX || '',
  10,
);
const settingsReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit:
    Number.isFinite(configuredSettingsReadLimit) && configuredSettingsReadLimit > 0
      ? configuredSettingsReadLimit
      : 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});
const configuredSettingsWriteLimit = Number.parseInt(
  process.env.FLO_SETTINGS_WRITE_RATE_LIMIT_MAX || '',
  10,
);
const settingsWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit:
    Number.isFinite(configuredSettingsWriteLimit) && configuredSettingsWriteLimit > 0
      ? configuredSettingsWriteLimit
      : 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});

// ── Helpers ────────────────────────────────────────────────────────────────

function getAllSettings(db: ReturnType<typeof getDatabase>): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s: Record<string, string> = {};
  for (const row of rows) s[(row as any).key] = (row as any).value;
  return s;
}

function upsertSettings(db: ReturnType<typeof getDatabase>, entries: Record<string, any>): void {
  const stmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  db.transaction(() => {
    for (const [key, val] of Object.entries(entries)) {
      if (val !== undefined) stmt.run(key, val === null ? '' : String(val), now());
    }
  })();
}

function validBusinessLocation(timezone: unknown, currency: unknown, country: unknown): boolean {
  if (timezone !== undefined && !isValidTimeZone(timezone)) return false;
  if (currency !== undefined && !isSyntacticallyValidCurrencyCode(currency)) return false;
  if (country !== undefined && (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)))
    return false;
  return true;
}

const SENSITIVE_SETTING_KEYS = new Set([
  'mobile_pairing_code',
  'jwt_secret',
  'auth_clock_high_water_ms',
  'cloud_api_key',
  'cloud_device_secret',
  'cloud_deletion_status_token',
  'cloud_last_error',
  'posthog_project_token',
  'posthog_host',
]);

const OPTIONAL_SETTING_DEFAULTS: Record<string, string> = {
  bill_template: 'classic',
  bill_footer_message: '',
  bill_show_logo: 'false',
  bill_show_large_order_number: 'true',
  bill_merge_identical_items: 'true',
  receipt_logo: '',
  receipt_logo_raster: '',
  printer_trim_decimals: 'false',
  auto_print_kot: 'false',
  printer_use_unicode: 'false',
  printer_arabic_shaping: 'false',
  split_checks_enabled: 'false',
  card_transaction_id_required: 'false',
  multi_counter_enabled: 'false',
  scheduled_orders_enabled: 'false',
  require_open_shift: 'false',
  one_shift_per_staff: 'false',
  // Print language policies (#441) — inherit store language, no second
  // language. Defaults preserve pre-policy behavior for existing tenants.
  [BILL_LANGUAGE_POLICY_KEY]: defaultLanguagePolicySettingJson(),
  [KOT_LANGUAGE_POLICY_KEY]: defaultLanguagePolicySettingJson(),
  // Iran locale display preferences (Batch G, Refs #241) — display-only.
  currency_display: 'rial',
  number_digits: 'locale',
  calendar: 'locale',
  // Returns 'system' if not yet explicitly saved by the user.
  theme_mode: 'system',
  // Orders screen layout (#639): master/detail split view is the default.
  orders_layout: 'split',
  // POS catalog ordering: 'saved' keeps the stored sort_order.
  pos_category_sort: 'saved',
  pos_item_sort: 'saved',
  // Idle auto-lock timeout in minutes ('0' = off).
  auto_lock_minutes: '0',
  refund_manager_enabled: 'true',
  refund_manager_window: '1h',
};

const VALID_AUTO_LOCK_MINUTES = new Set(['0', '1', '5', '15', '30']);

function normalizeAutoLockMinutes(value: unknown): string | null {
  if (value === 0 || value === '0' || value === 'off' || value === false || value === '') {
    return '0';
  }
  const str =
    typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  return VALID_AUTO_LOCK_MINUTES.has(str) ? str : null;
}

/** Single authority for the orders_layout enum; both write transports gate on it. */
export function isOrdersLayout(value: unknown): value is 'split' | 'cards' {
  return value === 'split' || value === 'cards';
}

function maskSetting(key: string, value: string): string {
  if (key === 'cloud_last_error') return value ? 'Cloud service request failed' : '';
  if (key === 'mobile_pairing_code') return value ? '****' : '';
  if (!SENSITIVE_SETTING_KEYS.has(key) && !isSecretKey(key)) return value;
  return !value ? '' : value.length < 8 ? '****' : `****${value.slice(-4)}`;
}

function publicSettingsShape(settings: Record<string, string>): Record<string, string> {
  const publicSettings: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (isPrivateSettingsKey(key) || key === 'auth_clock_high_water_ms') continue;
    publicSettings[key] = maskSetting(key, value);
  }
  if (publicSettings.bill_show_large_order_number === undefined) {
    publicSettings.bill_show_large_order_number = 'true';
  }
  if (publicSettings.bill_merge_identical_items === undefined) {
    publicSettings.bill_merge_identical_items = 'true';
  }
  return publicSettings;
}

function boolFlag(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()) ? 'true' : 'false';
  }
  return value ? 'true' : 'false';
}

// Flags stored as strict '1'/'0' to match cloud database conventions.
function bool01Flag(value: unknown): string | undefined {
  const flag = boolFlag(value);
  return flag === undefined ? undefined : flag === 'true' ? '1' : '0';
}

export function deriveCurrencySymbol(currency: string, country: string): string {
  return getCurrencySymbol(currency || '', getCountryByCode(country)?.locale) || currency || '';
}

function isMaskedSecret(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('****');
}

function businessShape(s: Record<string, string>) {
  return {
    business_name: s.business_name || '',
    // Regional fields degrade to empty rather than throw — Settings must
    // never fail to load for an authenticated user (should be unreachable
    // post-setup; see docs/reference/product-invariants.md).
    timezone: s.timezone || getCountryByCode(s.country ?? '')?.timezone || '',
    business_day_start_time: s.business_day_start_time || '00:00',
    currency: s.currency || '',
    country: s.country || '',
    language: s.language || 'en',
    tax_registration_number: s.tax_registration_number || '',
    state_code: s.state_code || '',
    business_address: s.business_address || '',
    business_phone: s.business_phone || '',
    instagram_handle: s.instagram_handle || '',
    billing_type: s.billing_type || 'postpaid',
    service_model: s.service_model || 'finedine',
    tables_required: s.tables_required !== 'false',
    pos_home_view: s.pos_home_view === 'tables' ? 'tables' : 'menu',
    pos_floor_layout: s.pos_floor_layout === 'floorplan' ? 'floorplan' : 'grid',
    tax_registered: s.tax_registered === 'true' || s.tax_registered === '1',
    bill_show_name: s.bill_show_name !== 'false',
    bill_show_address: s.bill_show_address !== 'false',
    bill_show_phone: s.bill_show_phone !== 'false',
    bill_show_tax_id: s.bill_show_tax_id === 'true',
    bill_show_tax_breakdown: s.bill_show_tax_breakdown !== 'false',
    bill_show_customer_name: s.bill_show_customer_name !== 'false',
    bill_show_customer_phone: s.bill_show_customer_phone !== 'false',
    bill_delivery_show_customer_phone_always:
      s.bill_delivery_show_customer_phone_always !== 'false',
    bill_show_table_number: s.bill_show_table_number !== 'false',
    bill_show_large_order_number: s.bill_show_large_order_number !== 'false',
    bill_merge_identical_items: s.bill_merge_identical_items !== 'false',
    bill_show_logo: s.bill_show_logo === 'true',
    receipt_logo: s.receipt_logo || '',
    receipt_logo_raster: s.receipt_logo_raster || '',
    bill_footer_message: s.bill_footer_message || '',
    bill_template: s.bill_template || 'classic',
    currency_display: resolveStoredLocalePreference(
      'currency_display',
      s.currency_display,
      s.country || '',
    ),
    number_digits: resolveStoredLocalePreference('number_digits', s.number_digits, s.country || ''),
    calendar: resolveStoredLocalePreference('calendar', s.calendar, s.country || ''),
    auto_lock_minutes: Number(normalizeAutoLockMinutes(s.auto_lock_minutes) || 0),
    // Non-blocking informational tax format description for the UI.
    tax_id_format: resolveTaxIdFormat(s.country || ''),
  };
}

function taxShape(s: Record<string, string>) {
  return {
    tax_registered: s.tax_registered === 'true',
    tax_registration_number: s.tax_registration_number || '',
    state_code: s.state_code || '',
    tax_scheme: s.tax_scheme || 'regular',
    country: s.country || '',
    tax_id_format: resolveTaxIdFormat(s.country || ''),
  };
}

// ── Specific routes (must come BEFORE /:key wildcard) ─────────────────────

const requireBusinessSettingsRead: RequestHandler = (req, res, next) => {
  const userId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
  if (!userId) {
    return res
      .status(401)
      .json({ error: 'Authentication required', code: 'authentication_required' });
  }
  const effective = resolveEffectivePermissions(userId);
  if (
    !effective ||
    !['settings.view', 'bills.read', 'bills.print', 'bills.generate'].some((permissionId) =>
      effective.permissionIds.has(permissionId as any),
    )
  ) {
    return res.status(403).json({
      error: 'Insufficient permissions',
      code: 'permission_denied',
      permission: 'settings.view',
    });
  }
  next();
};

router.get('/business', requireBusinessSettingsRead, (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json(businessShape(s));
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/business', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const {
      business_name,
      timezone,
      business_day_start_time,
      currency,
      country,
      language,
      tax_registration_number,
      state_code,
      business_address,
      business_phone,
      instagram_handle,
      billing_type,
      service_model,
      tables_required,
      pos_home_view,
      pos_floor_layout,
      tax_registered,
      bill_show_name,
      bill_show_address,
      bill_show_phone,
      bill_show_tax_id,
      bill_show_tax_breakdown,
      bill_show_customer_name,
      bill_show_customer_phone,
      bill_show_table_number,
      bill_show_large_order_number,
      bill_merge_identical_items,
      bill_delivery_show_customer_phone_always,
      receipt_logo,
      receipt_logo_raster,
      bill_show_logo,
      currency_display,
      number_digits,
      calendar,
    } = req.body;
    const normalizedCurrency =
      typeof currency === 'string' ? currency.trim().toUpperCase() : currency;
    const normalizedInstagramHandle =
      instagram_handle !== undefined ? String(instagram_handle || '').trim() : undefined;

    if (service_model !== undefined && !VALID_SERVICE_MODELS.has(service_model)) {
      return res.status(400).json({ error: 'Invalid service model' });
    }
    if (pos_home_view !== undefined && pos_home_view !== 'tables' && pos_home_view !== 'menu') {
      return res.status(400).json({ error: 'Invalid POS home screen' });
    }
    if (
      pos_floor_layout !== undefined &&
      pos_floor_layout !== 'grid' &&
      pos_floor_layout !== 'floorplan'
    ) {
      return res.status(400).json({ error: 'Invalid POS table layout' });
    }

    let normalizedReceiptLogo: string | undefined = undefined;
    if (receipt_logo !== undefined) {
      if (typeof receipt_logo !== 'string') {
        return res.status(400).json({ error: 'receipt_logo must be a string' });
      }
      if (receipt_logo.length > 250_000) {
        return res.status(400).json({ error: 'receipt_logo exceeds maximum size (250 KB)' });
      }
      if (receipt_logo.length > 0 && !receipt_logo.startsWith('data:image/')) {
        return res.status(400).json({ error: 'receipt_logo must be a valid data URI' });
      }
      normalizedReceiptLogo = receipt_logo;
    }

    let normalizedReceiptLogoRaster: string | undefined = undefined;
    if (receipt_logo_raster !== undefined) {
      if (typeof receipt_logo_raster !== 'string') {
        return res.status(400).json({ error: 'receipt_logo_raster must be a string' });
      }
      if (receipt_logo_raster.length > 250_000) {
        return res.status(400).json({ error: 'receipt_logo_raster exceeds maximum size (250 KB)' });
      }
      if (receipt_logo_raster.length > 0 && !parseReceiptLogoData(receipt_logo_raster)) {
        return res
          .status(400)
          .json({ error: 'receipt_logo_raster must contain valid raster data' });
      }
      normalizedReceiptLogoRaster = receipt_logo_raster;
    }

    if (!validBusinessLocation(timezone, normalizedCurrency, country)) {
      return res.status(400).json({ error: 'Invalid timezone, currency, or country' });
    }

    if (business_day_start_time !== undefined) {
      if (
        typeof business_day_start_time !== 'string' ||
        !/^(?:0\d|1[01]):[0-5]\d$/.test(business_day_start_time.trim())
      ) {
        return res.status(400).json({
          error: 'Invalid business_day_start_time format (must be HH:mm between 00:00 and 11:59)',
        });
      }
    }

    const db = getDatabase();
    const currentSettings = getAllSettings(db);
    if (normalizedCurrency !== undefined && normalizedCurrency !== currentSettings.currency) {
      return res.status(409).json({
        error: 'currency_change_requires_reset',
        current_currency: currentSettings.currency || '',
        requested_currency: normalizedCurrency,
      });
    }
    const effectiveCountry = country || currentSettings.country || '';
    const effectiveCurrency = normalizedCurrency || currentSettings.currency || '';

    // Validate locale preferences against country options, normalizing unsupported legacy values.
    const localeUpdates: Record<string, string> = {};
    for (const { key, submitted } of [
      { key: 'currency_display', submitted: currency_display },
      { key: 'number_digits', submitted: number_digits },
      { key: 'calendar', submitted: calendar },
    ] as Array<{ key: LocalePreferenceKey; submitted: unknown }>) {
      if (submitted !== undefined) {
        if (
          typeof submitted !== 'string' ||
          !isLocalePreferenceSupported(key, submitted, effectiveCountry)
        ) {
          return res.status(400).json({ error: `Invalid ${key} for country ${effectiveCountry}` });
        }
        localeUpdates[key] = submitted;
      } else {
        localeUpdates[key] = resolveStoredLocalePreference(
          key,
          currentSettings[key],
          effectiveCountry,
        );
      }
    }

    if (tax_registration_number) {
      const { valid, format } = validateTaxRegistrationNumber(
        effectiveCountry,
        tax_registration_number,
      );
      if (!valid && format) {
        return res.status(400).json({
          error: `Tax ID does not match the expected ${effectiveCountry} format: ${format.description}`,
          tax_id_format: format,
        });
      }
    }

    // A handle saved before validation existed must not block saving other fields.
    if (
      normalizedInstagramHandle !== undefined &&
      normalizedInstagramHandle !== (currentSettings.instagram_handle || '') &&
      !isValidInstagramUsername(normalizedInstagramHandle)
    ) {
      return res.status(400).json({ error: INSTAGRAM_USERNAME_MESSAGE });
    }

    let normalizedPhone: string | undefined = undefined;
    if (business_phone !== undefined) {
      const phoneRes = normalizeOptionalPhone(business_phone, effectiveCountry);
      if (!phoneRes.valid) {
        return res.status(400).json({ error: phoneRes.error || 'Invalid business phone number' });
      }
      normalizedPhone = phoneRes.e164 || '';
    }

    const effectiveServiceModel = service_model ?? currentSettings.service_model;

    auditedSettings('business', () =>
      upsertSettings(db, {
        business_name,
        timezone,
        business_day_start_time:
          business_day_start_time !== undefined ? business_day_start_time.trim() : undefined,
        currency: normalizedCurrency,
        country,
        language,
        currency_symbol:
          normalizedCurrency !== undefined || country !== undefined
            ? deriveCurrencySymbol(effectiveCurrency, effectiveCountry)
            : undefined,
        tax_registration_number,
        state_code,
        business_address,
        business_phone: normalizedPhone !== undefined ? normalizedPhone : undefined,
        instagram_handle: normalizedInstagramHandle,
        billing_type,
        service_model,
        tables_required: effectiveServiceModel === 'hybrid' ? true : tables_required,
        pos_home_view,
        pos_floor_layout,
        tax_registered,
        bill_show_name,
        bill_show_address,
        bill_show_phone,
        bill_show_tax_id,
        bill_show_tax_breakdown,
        bill_show_customer_name,
        bill_show_customer_phone,
        bill_show_table_number,
        bill_show_large_order_number,
        bill_merge_identical_items,
        bill_delivery_show_customer_phone_always,
        bill_show_logo: boolFlag(bill_show_logo),
        receipt_logo: normalizedReceiptLogo,
        receipt_logo_raster: normalizedReceiptLogoRaster,
        ...localeUpdates,
        // Only mark country as user-confirmed if it actually changed in this submission.
        ...countryConfirmationPatch(country, currentSettings.country, req.body.country_selected),
      }),
    );
    cloudSync.refreshRegistrationProfile();
    syncPostHogIdentity();

    res.json(businessShape(getAllSettings(db)));
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/tax', requirePermission('settings.view'), (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json(taxShape(s));
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/tax', requirePermission('tax-configuration.manage'), (req: Request, res: Response) => {
  try {
    const { tax_registered, tax_registration_number, state_code, tax_scheme, country } = req.body;

    if (!validBusinessLocation(undefined, undefined, country)) {
      return res.status(400).json({ error: 'Invalid country' });
    }

    const db = getDatabase();
    const currentSettings = getAllSettings(db);
    const effectiveCountry = country || currentSettings.country || '';
    if (tax_registration_number) {
      const { valid, format } = validateTaxRegistrationNumber(
        effectiveCountry,
        tax_registration_number,
      );
      if (!valid && format) {
        return res.status(400).json({
          error: `Tax ID does not match the expected ${effectiveCountry} format: ${format.description}`,
          tax_id_format: format,
        });
      }
    }
    auditedSettings('tax', () =>
      upsertSettings(db, {
        tax_registered,
        tax_registration_number,
        state_code,
        tax_scheme,
        country,
        currency_symbol:
          country !== undefined
            ? deriveCurrencySymbol(
                currentSettings.currency || '',
                country || currentSettings.country || '',
              )
            : undefined,
      }),
    );
    cloudSync.refreshRegistrationProfile();
    res.json(taxShape(getAllSettings(db)));
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/loyalty', requirePermission('settings.view'), (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json({
      loyalty_enabled: s.loyalty_enabled === 'true' || s.loyalty_enabled === '1',
      global_cashback_percent: parseFloat(s.global_cashback_percent || '0'),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/loyalty', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const { loyalty_enabled, global_cashback_percent } = req.body;

    let finalGlobalCb: number | undefined = undefined;
    if (global_cashback_percent !== undefined) {
      if (
        typeof global_cashback_percent !== 'number' ||
        !Number.isFinite(global_cashback_percent) ||
        global_cashback_percent < 0 ||
        global_cashback_percent > 100
      ) {
        return res
          .status(400)
          .json({ error: 'Global cashback percent must be a number between 0 and 100' });
      }
      finalGlobalCb = global_cashback_percent;
    }

    const db = getDatabase();
    auditedSettings('loyalty', () =>
      upsertSettings(db, {
        loyalty_enabled,
        ...(finalGlobalCb !== undefined && { global_cashback_percent: String(finalGlobalCb) }),
      }),
    );
    const s = getAllSettings(db);
    res.json({
      loyalty_enabled: s.loyalty_enabled === 'true' || s.loyalty_enabled === '1',
      global_cashback_percent: parseFloat(s.global_cashback_percent || '0'),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Discount settings ──────────────────────────────────────────────────────

router.get('/discount', requirePermission('settings.view'), (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json({
      discount_max_percentage: parseFloat(s.discount_max_percentage || '25'),
      discount_max_amount: parseFloat(s.discount_max_amount || '0'),
      discount_mode: s.discount_mode || 'percentage',
      discount_requires_approval:
        s.discount_requires_approval === 'true' || s.discount_requires_approval === '1',
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/discount', requirePermission('settings.manage'), (req: Request, res: Response) => {
  try {
    const {
      discount_max_percentage,
      discount_max_amount,
      discount_mode,
      discount_requires_approval,
    } = req.body;

    // Validate inputs
    if (discount_max_percentage !== undefined) {
      const val = parseFloat(discount_max_percentage);
      if (isNaN(val) || val < 1 || val > 100) {
        return res
          .status(400)
          .json({ error: 'discount_max_percentage must be a number between 1 and 100' });
      }
    }
    if (discount_max_amount !== undefined) {
      const val = parseFloat(discount_max_amount);
      if (isNaN(val) || val < 0 || val > 999999) {
        return res
          .status(400)
          .json({ error: 'discount_max_amount must be a number between 0 and 999999' });
      }
    }
    if (
      discount_mode !== undefined &&
      !['percentage', 'flat', 'both', 'none'].includes(discount_mode)
    ) {
      return res
        .status(400)
        .json({ error: 'discount_mode must be "percentage", "flat", "both", or "none"' });
    }

    const db = getDatabase();
    auditedSettings('discount', () =>
      upsertSettings(db, {
        discount_max_percentage,
        discount_max_amount,
        discount_mode,
        discount_requires_approval:
          discount_requires_approval === true || discount_requires_approval === 'true'
            ? 'true'
            : 'false',
      }),
    );
    const s = getAllSettings(db);
    res.json({
      discount_max_percentage: parseFloat(s.discount_max_percentage || '25'),
      discount_max_amount: parseFloat(s.discount_max_amount || '0'),
      discount_mode: s.discount_mode || 'percentage',
      discount_requires_approval:
        s.discount_requires_approval === 'true' || s.discount_requires_approval === '1',
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── KDS settings (must come BEFORE /:key wildcard) ─────────────────────────

// Mirrors KDS default view for the dashboard settings page.
router.get(
  '/kds',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'kitchen.use'),
  (_req: Request, res: Response) => {
    try {
      const s = getAllSettings(getDatabase());
      res.json({
        kds_default_view: s.kds_default_view === 'tabs' ? 'tabs' : 'kanban',
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/kds',
  settingsWriteRateLimit,
  requireAnyPermission('settings.manage', 'kitchen.use'),
  (req: Request, res: Response) => {
    try {
      const { kds_default_view } = req.body;
      if (kds_default_view !== undefined && !['tabs', 'kanban'].includes(kds_default_view)) {
        return res.status(400).json({ error: 'kds_default_view must be "tabs" or "kanban"' });
      }
      if (kds_default_view !== undefined) {
        auditedSettings('kds', () => upsertSettings(getDatabase(), { kds_default_view }));
      }
      const s = getAllSettings(getDatabase());
      res.json({
        kds_default_view: s.kds_default_view === 'tabs' ? 'tabs' : 'kanban',
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── Product analytics sharing level (must come BEFORE /:key wildcard) ──────

router.get(
  '/product-analytics',
  requirePermission('settings.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(readProductAnalyticsChoice());
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// `off` also stops the anonymous collector; the other levels keep it on.
router.put(
  '/product-analytics',
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const level = parseProductAnalyticsLevel(req.body?.level);
      if (!level) {
        return res.status(400).json({ error: 'level must be "full", "anonymous" or "off"' });
      }
      auditedSettings('product_analytics', () => saveAnswer(level, req.body));
      syncPostHogIdentity();
      res.json(readProductAnalyticsChoice());
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POS catalog sort (must come BEFORE /:key wildcard) ─────────────────────

// Every role that can ring up orders needs the ordering, not only settings.view.
router.get(
  '/pos-sort',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'orders.read', 'orders.create'),
  (_req: Request, res: Response) => {
    try {
      res.json(readPosSortSettings(getAllSettings(getDatabase())));
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── Customer display settings (must come BEFORE /:key wildcard) ────────────

// The board runs under any role that can see orders, so reads are not limited to settings.view.
router.get(
  '/customer-display',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'orders.read', 'orders.create'),
  (_req: Request, res: Response) => {
    try {
      res.json(
        readStoredCustomerDisplayConfig(getAllSettings(getDatabase())[CUSTOMER_DISPLAY_KEY]),
      );
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/customer-display',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const config = parseCustomerDisplayConfig(req.body);
      if (!config) {
        return res.status(400).json({ error: 'Invalid customer display settings' });
      }
      auditedSettings('customer_display', () =>
        upsertSettings(getDatabase(), { [CUSTOMER_DISPLAY_KEY]: JSON.stringify(config) }),
      );
      res.json(config);
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/customer-display/tokens',
  settingsReadRateLimit,
  requirePermission('settings.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json({ tokens: listDisplayTokens() });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// The plaintext token is returned once, on creation; only its hash is stored.
router.post(
  '/customer-display/tokens',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const label = normalizeTokenLabel(req.body?.label);
      if (!label) {
        return res.status(400).json({ error: 'A label of 1-60 characters is required' });
      }
      if (hasReachedTokenLimit()) {
        return res.status(409).json({ error: 'customer_display_token_limit' });
      }
      const actor = (req as Request & { user?: { userId?: string } }).user?.userId ?? null;
      const created = withTxn(() => {
        const token = createDisplayToken(label, actor);
        recordAudit({ action: 'display_token.created', entityName: label });
        return token;
      });
      res.status(201).json(created);
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.delete(
  '/customer-display/tokens/:id',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const revoked = withTxn(() => {
        const done = revokeDisplayToken(String(req.params.id));
        if (done) {
          recordAudit({ action: 'display_token.revoked', entityId: String(req.params.id) });
        }
        return done;
      });
      if (!revoked) {
        return res.status(404).json({ error: 'Display token not found' });
      }
      res.json({ success: true });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── Order numbering settings (must come BEFORE /:key wildcard) ─────────────

const INVOICE_RESET_PERIODS = new Set(['never', 'daily', 'monthly', 'financial_year']);

function orderNumberingShape(s: Record<string, string>) {
  const resetPeriod = INVOICE_RESET_PERIODS.has(s.invoice_number_reset_period)
    ? s.invoice_number_reset_period
    : 'daily';
  const orderResetDaily = s.order_number_reset_daily !== 'false';
  return {
    order_number_prefix: s.order_number_prefix ?? 'ORD',
    order_number_include_date: orderNumberIncludesDate(
      s.order_number_include_date !== 'false',
      orderResetDaily,
    ),
    order_number_reset_daily: orderResetDaily,
    invoice_number_prefix: s.invoice_number_prefix ?? 'INV',
    invoice_number_include_period: invoiceNumberIncludesPeriod(
      s.invoice_number_include_period !== 'false',
      resetPeriod,
    ),
    invoice_number_reset_period: resetPeriod,
    invoice_financial_year_start_month: parseBoundedInt(
      s.invoice_financial_year_start_month,
      1,
      12,
      4,
    ),
    invoice_financial_year_start_day: parseBoundedInt(s.invoice_financial_year_start_day, 1, 31, 1),
  };
}

// Alphanumeric only to avoid collisions with automatic hyphen separators.
const ORDER_NUMBER_PREFIX_PATTERN = /^[A-Za-z0-9]{0,12}$/;

function parseBoundedInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

router.get(
  '/order-numbering',
  requirePermission('settings.view'),
  (req: Request, res: Response) => {
    try {
      const s = getAllSettings(getDatabase());
      res.json(orderNumberingShape(s));
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/order-numbering',
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const {
        order_number_prefix,
        order_number_include_date,
        order_number_reset_daily,
        invoice_number_prefix,
        invoice_number_include_period,
        invoice_number_reset_period,
        invoice_financial_year_start_month,
        invoice_financial_year_start_day,
      } = req.body;

      if (
        order_number_prefix !== undefined &&
        !ORDER_NUMBER_PREFIX_PATTERN.test(order_number_prefix)
      ) {
        return res
          .status(400)
          .json({ error: 'order_number_prefix must be up to 12 letters and numbers only' });
      }
      if (
        invoice_number_prefix !== undefined &&
        !ORDER_NUMBER_PREFIX_PATTERN.test(invoice_number_prefix)
      ) {
        return res
          .status(400)
          .json({ error: 'invoice_number_prefix must be up to 12 letters and numbers only' });
      }
      if (
        invoice_number_reset_period !== undefined &&
        !INVOICE_RESET_PERIODS.has(invoice_number_reset_period)
      ) {
        return res.status(400).json({
          error: 'invoice_number_reset_period must be one of never, daily, monthly, financial_year',
        });
      }
      if (
        invoice_financial_year_start_month !== undefined &&
        parseBoundedInt(invoice_financial_year_start_month, 1, 12, NaN) !==
          Number(invoice_financial_year_start_month)
      ) {
        return res.status(400).json({
          error: 'invoice_financial_year_start_month must be a whole number between 1 and 12',
        });
      }
      if (
        invoice_financial_year_start_day !== undefined &&
        parseBoundedInt(invoice_financial_year_start_day, 1, 31, NaN) !==
          Number(invoice_financial_year_start_day)
      ) {
        return res.status(400).json({
          error: 'invoice_financial_year_start_day must be a whole number between 1 and 31',
        });
      }

      const db = getDatabase();
      auditedSettings('order_numbering', () => {
        upsertSettings(db, {
          order_number_prefix,
          order_number_include_date: boolFlag(order_number_include_date),
          order_number_reset_daily: boolFlag(order_number_reset_daily),
          invoice_number_prefix,
          invoice_number_include_period: boolFlag(invoice_number_include_period),
          invoice_number_reset_period,
          invoice_financial_year_start_month,
          invoice_financial_year_start_day,
        });
        // Persist the effective flags so a series that must carry its date or period never
        // stores a contradictory "off" that would resurface when the reset option changes.
        const effective = orderNumberingShape(getAllSettings(db));
        upsertSettings(db, {
          order_number_include_date: String(effective.order_number_include_date),
          invoice_number_include_period: String(effective.invoice_number_include_period),
        });
      });
      res.json(orderNumberingShape(getAllSettings(db)));
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

function publicDeletionRequest(
  request: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!request) return null;
  const safe: Record<string, unknown> = {};
  const requestId = request.request_id ?? request.id;
  if (typeof requestId === 'string' && requestId) safe.id = requestId;
  if (typeof request.status === 'string') safe.status = request.status;
  if (typeof request.requested_at === 'string') safe.requested_at = request.requested_at;
  if (typeof request.reviewed_at === 'string' || request.reviewed_at === null)
    safe.reviewed_at = request.reviewed_at;
  if (typeof request.decision_note === 'string') safe.decision_note = request.decision_note;
  return safe;
}

function publicEmailPreferences(data: Record<string, unknown>): Record<string, unknown> {
  return {
    email: typeof data.email === 'string' ? data.email : null,
    verified: data.verified === true,
    verified_at:
      typeof data.verified_at === 'string' || data.verified_at === null ? data.verified_at : null,
    verification_sent_at:
      typeof data.verification_sent_at === 'string' || data.verification_sent_at === null
        ? data.verification_sent_at
        : null,
    product_updates: data.product_updates === true,
    marketing: data.marketing === true,
  };
}

const CLOUD_ACCOUNT_UNAVAILABLE_ERROR =
  'Cloud account services are unavailable while Cloud services are stopped or unregistered';

// ─── Cloud Sync settings (must come BEFORE /:key wildcard) ──────────────────

router.get('/cloud', requirePermission('cloud.manage'), (req: Request, res: Response) => {
  try {
    res.json(cloudSync.getStatus());
  } catch (error: any) {
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/cloud', requirePermission('cloud.manage'), (req: Request, res: Response) => {
  try {
    const {
      cloud_server_url,
      cloud_api_key,
      cloud_store_id,
      cloud_sync_enabled,
      cloud_reports_enabled,
      cloud_command_polling_enabled,
    } = req.body;
    const isOwner = (req as Request & { user?: { role?: string } }).user?.role === 'owner';
    const hasUnmaskedApiKey = cloud_api_key !== undefined && !isMaskedSecret(cloud_api_key);
    if (
      !isOwner &&
      (cloud_server_url !== undefined || hasUnmaskedApiKey || cloud_store_id !== undefined)
    ) {
      return res
        .status(403)
        .json({ error: 'Only the store owner can modify cloud credentials or server URL' });
    }
    const db = getDatabase();
    const updates: Record<string, string | undefined> = {
      cloud_store_id: cloud_store_id === undefined ? undefined : String(cloud_store_id || ''),
      cloud_sync_enabled: bool01Flag(cloud_sync_enabled),
      cloud_reports_enabled: bool01Flag(cloud_reports_enabled),
      cloud_command_polling_enabled: bool01Flag(cloud_command_polling_enabled),
    };

    if (cloud_server_url !== undefined) {
      updates.cloud_server_url = normalizeCloudServerUrl(
        cloud_server_url || DEFAULT_CLOUD_SERVER_URL,
      );
    }
    if (hasUnmaskedApiKey) {
      updates.cloud_api_key = String(cloud_api_key || '');
    }
    const enablingCloud = [
      cloud_sync_enabled,
      cloud_reports_enabled,
      cloud_command_polling_enabled,
    ].some((value) => bool01Flag(value) === '1');
    const resumingStoppedCloud =
      cloudSync.getStatus().cloud_services_disabled_by_user && enablingCloud;
    if (resumingStoppedCloud) {
      // Stop All disables every cloud feature. Re-enabling the Cloud Services
      // control is a resume action, not just a sync preference change.
      updates.cloud_sync_enabled = '1';
      updates.cloud_reports_enabled = '1';
      updates.cloud_command_polling_enabled = '1';
    }
    if (enablingCloud) updates.cloud_services_disabled_by_user = 'false';
    if (enablingCloud && cloudSync.getStatus().cloud_deletion_blocked) {
      return res.status(409).json({
        error:
          'Cloud deletion is unresolved; retry or cancel it before re-enabling cloud services.',
      });
    }

    auditedSettings('cloud', () => upsertSettings(db, updates), 'cloud.updated');
    cloudSync.reload();
    cloudSync.refreshRegistrationProfile();
    res.json(cloudSync.getStatus());
  } catch (error: any) {
    console.error('[API] Cloud settings update failed:', error);
    res.status(400).json({ error: 'Invalid cloud settings' });
  }
});

router.post(
  '/cloud/register',
  requirePermission('cloud.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      let requestedUrl: string | undefined;
      if (req.body?.cloud_server_url !== undefined) {
        if ((req as Request & { user?: { role?: string } }).user?.role !== 'owner') {
          return res
            .status(403)
            .json({ error: 'Only the store owner can modify cloud credentials or server URL' });
        }
        requestedUrl = normalizeCloudServerUrl(
          req.body.cloud_server_url || DEFAULT_CLOUD_SERVER_URL,
        );
      }
      const deletionRequest = await cloudSync.getDeletionRequestStatus({
        allowRemote: cloudSync.isCloudAccountAvailable(),
        signal: getHttpRequestSignal(req),
      });
      if (deletionRequest?.status === 'pending') {
        return res.status(409).json({
          error:
            'A cloud deletion request is pending review. Cancel it before re-enabling cloud services.',
        });
      }
      const currentStatus = cloudSync.getStatus();
      if (currentStatus.cloud_services_disabled_by_user) {
        return res.status(409).json({ error: CLOUD_ACCOUNT_UNAVAILABLE_ERROR });
      }
      if (currentStatus.cloud_deletion_blocked) {
        return res.status(409).json({
          error:
            'Cloud deletion is unresolved; retry or cancel it before re-enabling cloud services.',
        });
      }
      if (requestedUrl !== undefined) {
        upsertSettings(getDatabase(), {
          cloud_server_url: requestedUrl,
        });
        cloudSync.reload();
      }
      // Registration sends contact metadata for FloAdmin support; it does not
      // create a cloud owner account or grant authentication access.
      await cloudSync.register(getHttpRequestSignal(req));
      upsertSettings(getDatabase(), {
        cloud_sync_enabled: '1',
        cloud_reports_enabled: '1',
        cloud_command_polling_enabled: '1',
        cloud_services_disabled_by_user: 'false',
      });
      cloudSync.reload();
      res.json(cloudSync.getStatus());
    } catch (error: any) {
      console.error('[API] Cloud registration failed:', error);
      res.status(502).json({ error: 'Cloud registration failed' });
    }
  }),
);

router.post(
  '/cloud/test',
  requirePermission('cloud.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await cloudSync.testConnection(getHttpRequestSignal(req));
      res.json(result);
    } catch (error: any) {
      console.error('[API] Cloud test failed:', error);
      res.status(502).json({ error: 'Cloud test failed' });
    }
  }),
);

router.get(
  '/cloud/account',
  requirePermission('cloud.account.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const cloudAccountAvailable = cloudSync.isCloudAccountAvailable();
      const signal = getHttpRequestSignal(req);
      const deletionRequest = await cloudSync.getDeletionRequestStatus({
        allowRemote: cloudAccountAvailable,
        signal,
      });
      const safeDeletionRequest = publicDeletionRequest(deletionRequest);
      if (deletionRequest?.status === 'approved' || !cloudSync.isCloudAccountAvailable()) {
        return res.json({
          email: null,
          verified: false,
          verified_at: null,
          verification_sent_at: null,
          product_updates: false,
          marketing: false,
          cloud_account_available: false,
          deletion_request: safeDeletionRequest,
        });
      }
      res.json({
        ...publicEmailPreferences(await cloudSync.getEmailPreferences(signal)),
        cloud_account_available: true,
        deletion_request: safeDeletionRequest,
      });
    } catch {
      res.status(502).json({ error: 'Could not load cloud account status' });
    }
  }),
);

router.put(
  '/cloud/account/preferences',
  requirePermission('cloud.account.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    if (!cloudSync.isCloudAccountAvailable()) {
      return res.status(409).json({ error: CLOUD_ACCOUNT_UNAVAILABLE_ERROR });
    }
    try {
      const preferences = await cloudSync.updateEmailPreferences(
        {
          product_updates: req.body?.product_updates,
          marketing: req.body?.marketing,
        },
        getHttpRequestSignal(req),
      );
      recordStandaloneAudit({
        action: 'cloud.updated',
        details: {
          operation: 'email_preferences',
          product_updates: req.body?.product_updates,
          marketing: req.body?.marketing,
        },
      });
      res.json(publicEmailPreferences(preferences));
    } catch {
      res.status(502).json({ error: 'Could not update email preferences' });
    }
  }),
);

function describeVerificationFailure(error: unknown): string {
  if (error instanceof CloudRequestError) {
    return `FloAdmin rejected the request (HTTP ${error.status}): ${error.message}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'FloAdmin did not respond in time';
  }
  if (error instanceof TypeError) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return `Could not reach FloAdmin${cause ? ` (${cause})` : ''}`;
  }
  return message;
}

router.post(
  '/cloud/account/verification',
  requirePermission('cloud.account.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    if (!cloudSync.isCloudAccountAvailable()) {
      return res.status(409).json({ error: CLOUD_ACCOUNT_UNAVAILABLE_ERROR });
    }
    try {
      res.json(
        publicEmailPreferences(
          await cloudSync.requestEmailVerification(
            { source: 'settings' },
            getHttpRequestSignal(req),
          ),
        ),
      );
    } catch (error) {
      console.error('[Cloud] Verification email request failed:', error);
      res.status(502).json({ error: describeVerificationFailure(error) });
    }
  }),
);

router.get(
  '/cloud/delete-data/status',
  requirePermission('cloud.account.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const deletionRequest = await cloudSync.getDeletionRequestStatus({
        allowRemote: true,
        signal: getHttpRequestSignal(req),
      });
      res.json({
        cloud_account_available: cloudSync.isCloudAccountAvailable(),
        deletion_request: publicDeletionRequest(deletionRequest),
      });
    } catch {
      res.status(502).json({ error: 'Could not refresh cloud deletion status' });
    }
  }),
);

router.post(
  '/cloud/stop-all',
  requirePermission('cloud.account.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const stopped = await cloudSync.stopAllCloudServices(getHttpRequestSignal(req));
    recordStandaloneAudit({ action: 'cloud.updated', details: { operation: 'stop_all' } });
    res.json(stopped);
  }),
);

router.post(
  '/cloud/delete-data',
  requirePermission('cloud.account.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    if (req.body?.confirmation !== 'DELETE CLOUD DATA') {
      return res.status(400).json({ error: 'Type DELETE CLOUD DATA to confirm' });
    }
    try {
      const deletion = await cloudSync.deleteCloudData(getHttpRequestSignal(req));
      recordStandaloneAudit({ action: 'cloud_data.deleted' });
      res.json(deletion);
    } catch {
      res.status(502).json({ error: 'Cloud data deletion failed' });
    }
  }),
);

router.post(
  '/cloud/delete-data/cancel',
  requirePermission('cloud.account.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const cancelled = await cloudSync.cancelDeletionRequest(getHttpRequestSignal(req));
      recordStandaloneAudit({
        action: 'cloud.updated',
        details: { operation: 'cancel_data_deletion' },
      });
      res.json(cancelled);
    } catch {
      res.status(502).json({ error: 'Could not cancel deletion request' });
    }
  }),
);

// Google Drive endpoints return only redacted status or an allowlisted error code.
function googleDriveErrorResponse(res: Response, error: unknown): Response {
  const code = getGoogleDriveErrorCode(error);
  let status = 502;
  if (code === 'menu_pdf_too_large') status = 413;
  else if (code === 'menu_not_published') status = 404;
  else if (code === 'permission_denied') status = 403;
  else if (code === 'conflict') status = 409;
  else if (
    [
      'warning_acknowledgement_required',
      'restore_validation_failed',
      'preferences_invalid',
      'menu_pdf_invalid',
    ].includes(code)
  )
    status = 400;
  else if (['offline', 'rate_limited'].includes(code)) status = 503;
  else if (
    [
      'configuration_unavailable',
      'secure_storage_unavailable',
      'not_connected',
      'reauth_required',
      'destination_required',
      'destination_invalid',
      'menu_file_invalid',
    ].includes(code)
  )
    status = 409;
  return res.status(status).json({ error: code });
}

function dropboxErrorResponse(res: Response, error: unknown): Response {
  const code = getDropboxErrorCode(error);
  const status =
    code === 'permission_denied'
      ? 403
      : code === 'conflict'
        ? 409
        : [
              'warning_acknowledgement_required',
              'restore_validation_failed',
              'preferences_invalid',
            ].includes(code)
          ? 400
          : ['offline', 'rate_limited'].includes(code)
            ? 503
            : [
                  'configuration_unavailable',
                  'secure_storage_unavailable',
                  'not_connected',
                  'reauth_required',
                ].includes(code)
              ? 409
              : 502;
  return res.status(status).json({ error: code });
}

const requireQrMenuPermission = requireAnyPermission('catalog.manage', 'google-drive.manage');

router.get(
  '/google-drive/qr-menu',
  requireQrMenuPermission,
  asyncHandler(async (_req: Request, res: Response) => {
    try {
      return res.json(await googleDrive.getQrMenuStatus());
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.put(
  '/google-drive/qr-menu/preferences',
  requireQrMenuPermission,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const saved = await googleDrive.saveQrMenuGeneratorPrefs(req.body);
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: { operation: 'qr_menu_preferences' },
      });
      return res.json(saved);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/qr-menu/generate',
  requireQrMenuPermission,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const html = req.body?.html;
      if (typeof html !== 'string' || html.length === 0)
        return res.status(400).json({ error: 'menu_pdf_invalid' });
      if (Buffer.byteLength(html, 'utf8') > MAX_PDF_HTML_BYTES)
        return res.status(413).json({ error: 'menu_pdf_too_large' });
      const pdfBuffer = await renderHtmlToPdfBuffer({ html, pageSize: req.body?.pageSize });
      const published = await googleDrive.publishQrMenuPdf({
        pdfBuffer,
        source: 'generated',
        generatorPrefs: req.body?.preferences,
      });
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: { operation: 'qr_menu_publish', source: 'generated' },
      });
      return res.json(published);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/qr-menu/upload',
  requireQrMenuPermission,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      if (
        req.body?.mimeType !== 'application/pdf' ||
        typeof req.body?.fileName !== 'string' ||
        !req.body.fileName.toLowerCase().endsWith('.pdf') ||
        typeof req.body?.data !== 'string'
      )
        return res.status(400).json({ error: 'menu_pdf_invalid' });
      const pdfBuffer = Buffer.from(req.body.data, 'base64');
      const published = await googleDrive.publishQrMenuPdf({ pdfBuffer, source: 'uploaded' });
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: { operation: 'qr_menu_publish', source: 'uploaded' },
      });
      return res.json(published);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.put(
  '/google-drive/qr-menu/sharing',
  requireQrMenuPermission,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      if (typeof req.body?.enabled !== 'boolean')
        return res.status(400).json({ error: 'preferences_invalid' });
      const shared = await googleDrive.setQrMenuSharing(req.body.enabled);
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: { operation: 'qr_menu_sharing', enabled: req.body.enabled },
      });
      return res.json(shared);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.get(
  '/google-drive',
  requirePermission('google-drive.manage'),
  (_req: Request, res: Response) => {
    try {
      return res.json(googleDrive.getStatus());
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  },
);

router.put(
  '/google-drive',
  requirePermission('google-drive.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const { frequency, retention_count, destination_folder_id, warning_acknowledged } =
        req.body || {};
      if (warning_acknowledged === true) googleDrive.acknowledgeWarning();
      let status = googleDrive.updatePreferences({ frequency, retention_count });
      if (destination_folder_id !== undefined)
        status = await googleDrive.setDestination(destination_folder_id);
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: {
          operation: 'preferences',
          frequency,
          retention_count,
          destination_changed: destination_folder_id !== undefined,
        },
      });
      return res.json(status);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.get(
  '/google-drive/destinations',
  requirePermission('google-drive.manage'),
  asyncHandler(async (_req: Request, res: Response) => {
    try {
      return res.json({ destinations: await googleDrive.listDestinations() });
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/destinations',
  requirePermission('google-drive.manage'),
  asyncHandler(async (_req: Request, res: Response) => {
    try {
      const destination = await googleDrive.createDestination();
      recordStandaloneAudit({
        action: 'google_drive.updated',
        details: { operation: 'create_destination' },
      });
      return res.json(destination);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/connect',
  requirePermission('google-drive.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const status = await trackHttpRequestWork(
        req,
        googleDrive.connect(
          getHttpRequestSignal(req),
          body.allow_switch === true,
          body.warning_acknowledged === true,
        ),
      );
      recordStandaloneAudit({ action: 'google_drive.connected' });
      return res.json(status);
    } catch (error) {
      res.locals.postHogError = error;
      if (getHttpRequestSignal(req)?.aborted) {
        if (!res.headersSent) res.status(503).end();
        else if (!res.writableEnded) res.destroy();
        return res;
      }
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/disconnect',
  requirePermission('google-drive.manage'),
  asyncHandler(async (_req: Request, res: Response) => {
    try {
      const disconnected = await googleDrive.disconnect();
      recordStandaloneAudit({ action: 'google_drive.disconnected' });
      return res.json(disconnected);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/backup-now',
  requirePermission('google-drive.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      if (req.body?.warning_acknowledged === true) googleDrive.acknowledgeWarning();
      return res
        .status(202)
        .json(googleDrive.startBackupJob('manual', req.body?.warning_acknowledged === true));
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.get(
  '/google-drive/jobs/:jobId',
  requirePermission('google-drive.manage'),
  (_req: Request, res: Response) => {
    const job = googleDrive.getJob(_req.params.jobId as string);
    if (!job) return res.status(404).json({ error: 'not_found' });
    return res.json({ job });
  },
);

router.post(
  '/google-drive/jobs/:jobId/cancel',
  requirePermission('google-drive.manage'),
  (_req: Request, res: Response) => {
    try {
      return res.json(googleDrive.cancelJob(_req.params.jobId as string));
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  },
);

router.get(
  '/google-drive/backups',
  requirePermission('google-drive.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const pagination = parseBackupPaginationQuery(req.query.limit, req.query.cursor);
      return res.json(await googleDrive.listRemoteBackupsPage(pagination));
    } catch (error: any) {
      if (error?.code === 'ERR_INVALID_BACKUP_PAGINATION') {
        return res.status(400).json({ error: error.message });
      }
      return googleDriveErrorResponse(res, error);
    }
  }),
);

router.post(
  '/google-drive/restore',
  requirePermission('google-drive.manage'),
  requireMasterPin,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      if (body.confirmation !== DRIVE_RESTORE_CONFIRMATION)
        return res.status(400).json({ error: 'confirmation_required' });
      const job = googleDrive.startRestoreJob({
        fileId: body.file_id,
        expectedSha256: body.expected_sha256,
        confirmation: body.confirmation,
      });
      recordStandaloneAudit({
        action: 'database.restored',
        details: { source: 'google_drive', stage: 'requested' },
      });
      return res.status(202).json(job);
    } catch (error) {
      return googleDriveErrorResponse(res, error);
    }
  }),
);

const requireCloudBackupPermission = requireAnyPermission(
  'database.manage',
  'google-drive.manage',
  'dropbox.manage',
);

router.get('/cloud-backup', requireCloudBackupPermission, (_req: Request, res: Response) => {
  try {
    return res.json(getCloudBackupStatus());
  } catch {
    return res.status(500).json({ error: 'cloud_backup_status_failed' });
  }
});

router.put('/cloud-backup', requirePermission('database.manage'), (req: Request, res: Response) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      return res.status(400).json({ error: 'preferences_invalid' });
    const schedule = updateCloudBackupSchedule(req.body);
    recordStandaloneAudit({
      action: 'settings.updated',
      entityId: 'cloud_backup_schedule',
      details: { operation: 'schedule_changed', schedule },
    });
    return res.json(getCloudBackupStatus());
  } catch (error: unknown) {
    if ((error as { message?: string })?.message === 'preferences_invalid')
      return res.status(400).json({ error: 'preferences_invalid' });
    return res.status(500).json({ error: 'cloud_backup_status_failed' });
  }
});

router.get('/dropbox', requirePermission('dropbox.manage'), (_req: Request, res: Response) => {
  try {
    return res.json(dropbox.getStatus());
  } catch (error) {
    return dropboxErrorResponse(res, error);
  }
});

router.put('/dropbox', requirePermission('dropbox.manage'), (req: Request, res: Response) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      return res.status(400).json({ error: 'preferences_invalid' });
    const status = dropbox.updatePreferences(req.body);
    recordStandaloneAudit({ action: 'dropbox.updated', details: { operation: 'preferences' } });
    return res.json(status);
  } catch (error) {
    return dropboxErrorResponse(res, error);
  }
});

router.post(
  '/dropbox/connect',
  requirePermission('dropbox.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const status = await trackHttpRequestWork(
        req,
        dropbox.connect(getHttpRequestSignal(req), req.body?.warning_acknowledged === true),
      );
      recordStandaloneAudit({ action: 'dropbox.connected' });
      return res.json(status);
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  }),
);

router.post(
  '/dropbox/disconnect',
  requirePermission('dropbox.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const status = await trackHttpRequestWork(req, dropbox.disconnect(getHttpRequestSignal(req)));
      recordStandaloneAudit({ action: 'dropbox.disconnected' });
      return res.json(status);
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  }),
);

router.post(
  '/dropbox/backup-now',
  requirePermission('dropbox.manage'),
  (req: Request, res: Response) => {
    try {
      return res
        .status(202)
        .json(dropbox.startBackupJob('manual', req.body?.warning_acknowledged === true));
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  },
);

router.get(
  '/dropbox/jobs/:jobId',
  requirePermission('dropbox.manage'),
  (req: Request, res: Response) => {
    const job = dropbox.getJob(req.params.jobId as string);
    return job ? res.json({ job }) : res.status(404).json({ error: 'not_found' });
  },
);

router.post(
  '/dropbox/jobs/:jobId/cancel',
  requirePermission('dropbox.manage'),
  (req: Request, res: Response) => {
    try {
      return res.json(dropbox.cancelJob(req.params.jobId as string));
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  },
);

router.get(
  '/dropbox/backups',
  requirePermission('dropbox.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const pagination = parseBackupPaginationQuery(req.query.limit, req.query.cursor);
      return res.json(
        await trackHttpRequestWork(
          req,
          dropbox.listRemoteBackupsPage(pagination, getHttpRequestSignal(req)),
        ),
      );
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === 'ERR_INVALID_BACKUP_PAGINATION')
        return res.status(400).json({ error: 'invalid_pagination' });
      return dropboxErrorResponse(res, error);
    }
  }),
);

router.delete(
  '/dropbox/backups',
  requirePermission('dropbox.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      if (typeof req.body?.path !== 'string')
        return res.status(400).json({ error: 'restore_validation_failed' });
      await trackHttpRequestWork(
        req,
        dropbox.deleteRemoteBackup(req.body.path, getHttpRequestSignal(req)),
      );
      recordStandaloneAudit({ action: 'backup.deleted', details: { destination: 'dropbox' } });
      return res.status(204).end();
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  }),
);

router.post(
  '/dropbox/restore',
  requirePermission('dropbox.manage'),
  requireMasterPin,
  (req: Request, res: Response) => {
    try {
      if (req.body?.confirmation !== DROPBOX_RESTORE_CONFIRMATION)
        return res.status(400).json({ error: 'confirmation_required' });
      const status = dropbox.startRestoreJob({
        path: req.body?.path,
        expectedSha256: req.body?.expected_sha256,
        confirmation: req.body.confirmation,
        actor: captureAuditActor((req as Request & { user?: { userId?: string } }).user?.userId),
      });
      recordStandaloneAudit({
        action: 'database.restored',
        details: { source: 'dropbox', stage: 'requested' },
      });
      return res.status(202).json(status);
    } catch (error) {
      return dropboxErrorResponse(res, error);
    }
  },
);

// ── Charges & fees (must come BEFORE /:key wildcard) ───────────────────────

/**
 * Dedicated, validated charges & fees endpoints. `custom_charges` is
 * deliberately unreachable from the generic wildcard route below: a charge
 * definition needs range, enum and order-type validation that the wildcard
 * handler does not perform, and PR #829 shipped exactly that gap.
 */
router.get(
  '/charges',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'orders.create', 'bills.discount.apply'),
  (_req: Request, res: Response) => {
    try {
      return res.json({ charges: getChargeDefinitions() });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/charges',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const payload = (req.body || {}).charges ?? req.body;
      let definitions;
      try {
        const currencyDecimals = getCurrencyFractionDigits(getSettingValue('currency') || 'USD');
        definitions = normalizeChargeDefinitions(payload, currencyDecimals);
      } catch (error: unknown) {
        if (error instanceof ChargeValidationError) {
          return res.status(400).json({ error: error.message });
        }
        throw error;
      }

      const db = getDatabase();
      auditedSettings(
        'charges',
        () =>
          db
            .prepare(`
            INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
          `)
            .run(CUSTOM_CHARGES_SETTING_KEY, JSON.stringify(definitions), now()),
        'charges.updated',
      );

      return res.json({ charges: definitions });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ── Orders screen layout (must come BEFORE /:key wildcard) ─────────────────

/**
 * The Orders layout is a tenant-wide display preference, so every role that can
 * open Orders has to read it — including roles denied `settings.view`. Writes
 * stay on the generic settings route, which requires `settings.manage`.
 */
router.get(
  '/orders_layout',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'orders.read', 'orders.create'),
  (_req: Request, res: Response) => {
    try {
      const setting = getDatabase()
        .prepare('SELECT * FROM settings WHERE key = ?')
        .get('orders_layout');
      if (setting) return res.json({ setting });
      return res.json({
        setting: {
          key: 'orders_layout',
          value: OPTIONAL_SETTING_DEFAULTS.orders_layout,
          updated_at: null,
        },
      });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/scheduled_orders_enabled',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'orders.read', 'orders.create'),
  (_req: Request, res: Response) => {
    try {
      const setting = getDatabase()
        .prepare('SELECT * FROM settings WHERE key = ?')
        .get('scheduled_orders_enabled');
      if (setting) return res.json({ setting });
      return res.json({
        setting: {
          key: 'scheduled_orders_enabled',
          value: OPTIONAL_SETTING_DEFAULTS.scheduled_orders_enabled,
          updated_at: null,
        },
      });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

const requireAuthenticatedStaff: RequestHandler = (req, res, next) => {
  const userId = String(
    (req as Request & { user?: { userId?: string; id?: string } }).user?.userId ||
      (req as any).user?.id ||
      '',
  );
  if (!userId) {
    return res
      .status(401)
      .json({ error: 'Authentication required', code: 'authentication_required' });
  }
  const db = getDatabase();
  const user = db.prepare('SELECT id, is_active FROM users WHERE id = ?').get(userId) as
    | { id: string; is_active: number }
    | undefined;
  if (!user || user.is_active !== 1) {
    return res.status(401).json({ error: 'Invalid or expired token', code: 'invalid_token' });
  }
  next();
};

router.get(
  '/auto_lock_minutes',
  settingsReadRateLimit,
  requireAuthenticatedStaff,
  (_req: Request, res: Response) => {
    try {
      const setting = getDatabase()
        .prepare('SELECT * FROM settings WHERE key = ?')
        .get('auto_lock_minutes');
      if (setting) return res.json({ setting });
      return res.json({
        setting: {
          key: 'auto_lock_minutes',
          value: OPTIONAL_SETTING_DEFAULTS.auto_lock_minutes,
          updated_at: null,
        },
      });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get('/offline-mode', requirePermission('settings.view'), (_req: Request, res: Response) => {
  res.json({ offline_mode: isOfflineMode() });
});

router.put(
  '/offline-mode',
  settingsWriteRateLimit,
  requirePermission('offline-mode.manage'),
  (req: Request, res: Response) => {
    try {
      const value = req.body?.offline_mode;
      if (typeof value !== 'boolean') {
        return res.status(400).json({ error: 'offline_mode must be a boolean' });
      }
      auditedSettings('offline_mode', () =>
        getDatabase()
          .prepare(
            `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .run(OFFLINE_MODE_SETTING, value ? 'true' : 'false', now()),
      );
      syncPostHogIdentity();
      if (value) {
        cloudSync.suspendForOfflineMode();
        whatsapp.suspendForOfflineMode();
        suspendCloudBackupForOfflineMode();
        notifyOfflineModeEnabled();
      } else {
        cloudSync.reload();
        cloudSync.refreshRegistrationProfile();
        whatsapp.initFromDb();
        telemetry.resumeDailyChecks();
        notifyOfflineModeDisabled();
      }
      res.json({ offline_mode: isOfflineMode() });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Offline mode update failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/card_transaction_id_required',
  settingsReadRateLimit,
  requireAnyPermission('settings.view', 'payments.take', 'orders.create', 'bills.read'),
  (_req: Request, res: Response) => {
    try {
      const setting = getDatabase()
        .prepare('SELECT * FROM settings WHERE key = ?')
        .get('card_transaction_id_required');
      if (setting) return res.json({ setting });
      return res.json({
        setting: {
          key: 'card_transaction_id_required',
          value: OPTIONAL_SETTING_DEFAULTS.card_transaction_id_required,
          updated_at: null,
        },
      });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/refunds',
  settingsReadRateLimit,
  requireAuthenticatedStaff,
  (_req: Request, res: Response) => {
    try {
      res.json(getRefundPolicySettings(getDatabase()));
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/refunds',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const callerUser = (req as Request & { user?: { role?: string } }).user;
      if (callerUser?.role !== 'owner') {
        return res.status(403).json({ error: 'Only the store owner can modify refund policy' });
      }
      const { refund_manager_enabled, refund_manager_window } = req.body ?? {};
      if (refund_manager_enabled === undefined && refund_manager_window === undefined) {
        return res
          .status(400)
          .json({ error: 'refund_manager_enabled or refund_manager_window is required' });
      }
      const entries: Record<string, string> = {};
      if (refund_manager_enabled !== undefined) {
        if (
          refund_manager_enabled !== true &&
          refund_manager_enabled !== false &&
          refund_manager_enabled !== 'true' &&
          refund_manager_enabled !== 'false'
        ) {
          return res.status(400).json({ error: 'refund_manager_enabled must be a boolean' });
        }
        entries.refund_manager_enabled =
          refund_manager_enabled === true || refund_manager_enabled === 'true' ? 'true' : 'false';
      }
      if (refund_manager_window !== undefined) {
        if (!isRefundManagerWindow(refund_manager_window)) {
          return res.status(400).json({
            error: 'refund_manager_window must be 30m, 1h, 2h, 4h, or same_business_day',
          });
        }
        entries.refund_manager_window = refund_manager_window;
      }
      const db = getDatabase();
      auditedSettings('refunds', () => upsertSettings(db, entries));
      return res.json(getRefundPolicySettings(db));
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ── Generic key-value routes (wildcard — must be last) ─────────────────────

// Only non-sensitive keys may be updated via the wildcard route.
// Sensitive keys (cloud_*, tax_registration_number, etc.) must use their explicit routes above.
const ALLOWED_WILDCARD_KEYS = new Set([
  'business_name',
  'timezone',
  'currency',
  'country',
  'state_code',
  'business_address',
  'business_phone',
  'billing_type',
  'tables_required',
  'tax_registered',
  'bill_show_name',
  'bill_show_address',
  'bill_show_phone',
  'bill_show_tax_id',
  'bill_show_tax_breakdown',
  'bill_show_customer_name',
  'bill_show_customer_phone',
  'bill_show_table_number',
  'bill_show_large_order_number',
  'bill_merge_identical_items',
  'tax_scheme',
  'taxes_enabled',
  'loyalty_enabled',
  'language',
  'kds_default_view',
  'printer_method',
  'paper_size',
  'bill_template',
  'bill_footer_message',
  'printer_trim_decimals',
  'cash_drawer_pulse_enabled',
  'cash_drawer_pulse_methods',
  'telemetry_enabled',
  'diagnostics_consent',
  'diagnostics_transmission_enabled',
  'kds_enabled',
  'require_kitchen_delivered_before_settlement',
  'server_app_enabled',
  'kot_printing_enabled',
  'server_app_bill_printing_enabled',
  'split_checks_enabled',
  'card_transaction_id_required',
  'multi_counter_enabled',
  'scheduled_orders_enabled',
  BILL_LANGUAGE_POLICY_KEY,
  KOT_LANGUAGE_POLICY_KEY,
  Z_REPORT_LANGUAGE_POLICY_KEY,
  'currency_display',
  'number_digits',
  'calendar',
  'theme_mode',
  'orders_layout',
  'pos_category_sort',
  'pos_item_sort',
  'require_open_shift',
  'one_shift_per_staff',
  'auto_lock_minutes',
  'refund_manager_enabled',
  'refund_manager_window',
]);

/**
 * Settings whose payload needs schema validation the wildcard route cannot do.
 * Listed as an explicit deny so widening ALLOWED_WILDCARD_KEYS can never
 * quietly reopen the unvalidated path.
 */
const DEDICATED_SETTING_KEYS = new Set<string>([CUSTOM_CHARGES_SETTING_KEY]);

function isAllowedWildcardKey(key: string): boolean {
  // Explicit deny: `custom_charges` is a validated JSON document owned by the
  // dedicated /charges routes, not a scalar the wildcard can write.
  if (DEDICATED_SETTING_KEYS.has(key)) return false;
  return ALLOWED_WILDCARD_KEYS.has(key) || /^tax_plugin_request:[A-Z]{2}$/.test(key);
}

router.get('/', requirePermission('settings.view'), (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json({ settings: publicSettingsShape(s) });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get(
  '/bill-templates',
  requirePermission('print-templates.view'),
  (_req: Request, res: Response) => {
    try {
      const plugins = listInstalledPrintTemplates().map((template) => {
        let storedWidths: string[] = [];
        try {
          const parsed = JSON.parse(template.paper_widths_json);
          storedWidths = Array.isArray(parsed)
            ? parsed.filter((width) => typeof width === 'string')
            : [];
        } catch {
          /* Ignore malformed rows; install validation owns the contract. */
        }
        const paperColumns = storedWidths
          .map((width) => /^cols-(\d+)$/.exec(width)?.[1])
          .filter((width): width is string => !!width)
          .map((width) => Number(width));
        return {
          id: template.template_id,
          displayName: template.display_name,
          country: template.country,
          jurisdiction: template.jurisdiction,
          paperColumns,
          status: template.status,
          packId: template.pack_id,
          packVersionId: template.pack_version_id,
        };
      });
      // Active merchant print templates for receipt formatting.
      const merchant = listMerchantPrintTemplates().map((template) => ({
        id: template.id,
        displayName: template.name,
        origin: template.origin,
        derivedFrom: template.derived_from ? JSON.parse(template.derived_from) : null,
        documentType: template.document_type,
        schemaVersion: template.schema_version,
        status: template.status,
        updatedAt: template.updated_at,
      }));
      res.json({ core: [...CORE_BILL_TEMPLATES], plugins, merchant });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

const PRINTING_BOOLEAN_KEYS = [
  'printer_trim_decimals',
  'bill_show_name',
  'bill_show_address',
  'bill_show_phone',
  'bill_show_tax_id',
  'bill_show_tax_breakdown',
  'bill_show_customer_name',
  'bill_show_customer_phone',
  'bill_show_table_number',
  'bill_delivery_show_customer_phone_always',
] as const;

const OPTIONAL_PRINTING_BOOLEAN_KEYS = [
  'bill_show_logo',
  'bill_show_large_order_number',
  'bill_merge_identical_items',
  'auto_print_kot',
  'printer_use_unicode',
  'printer_arabic_shaping',
] as const;

const PRINTING_BATCH_KEYS = new Set<string>([
  ...PRINTING_BOOLEAN_KEYS,
  ...OPTIONAL_PRINTING_BOOLEAN_KEYS,
  BILL_LANGUAGE_POLICY_KEY,
  KOT_LANGUAGE_POLICY_KEY,
  Z_REPORT_LANGUAGE_POLICY_KEY,
  'cash_drawer_pulse_enabled',
  'cash_drawer_pulse_methods',
]);

function parseCashDrawerPulseMethods(raw: string | undefined): string[] {
  if (!raw) return ['cash', 'card'];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return ['cash', 'card'];
    const valid = parsed.filter(
      (method: unknown): method is string => typeof method === 'string' && method.trim().length > 0,
    );
    return parsed.length > 0 && valid.length === 0 ? ['cash', 'card'] : valid;
  } catch {
    return ['cash', 'card'];
  }
}

function printingShape(s: Record<string, string>) {
  return {
    auto_print_kot: s.auto_print_kot === 'true',
    printer_use_unicode: s.printer_use_unicode === 'true',
    printer_arabic_shaping: s.printer_arabic_shaping === 'true',
    printer_trim_decimals: s.printer_trim_decimals === 'true',
    bill_language_policy: parseStoredLanguagePolicy(
      BILL_LANGUAGE_POLICY_KEY,
      s[BILL_LANGUAGE_POLICY_KEY],
    ),
    kot_language_policy: parseStoredLanguagePolicy(
      KOT_LANGUAGE_POLICY_KEY,
      s[KOT_LANGUAGE_POLICY_KEY],
    ),
    z_report_language_policy: s[Z_REPORT_LANGUAGE_POLICY_KEY]
      ? parseStoredLanguagePolicy(Z_REPORT_LANGUAGE_POLICY_KEY, s[Z_REPORT_LANGUAGE_POLICY_KEY])
      : null,
    bill_show_logo: s.bill_show_logo === 'true',
    bill_show_name: s.bill_show_name !== 'false',
    bill_show_address: s.bill_show_address !== 'false',
    bill_show_phone: s.bill_show_phone !== 'false',
    bill_show_tax_id: s.bill_show_tax_id === 'true',
    bill_show_tax_breakdown: s.bill_show_tax_breakdown !== 'false',
    bill_show_customer_name: s.bill_show_customer_name !== 'false',
    bill_show_customer_phone: s.bill_show_customer_phone !== 'false',
    bill_delivery_show_customer_phone_always:
      s.bill_delivery_show_customer_phone_always !== 'false',
    bill_show_table_number: s.bill_show_table_number !== 'false',
    bill_show_large_order_number: s.bill_show_large_order_number !== 'false',
    bill_merge_identical_items: s.bill_merge_identical_items !== 'false',
    cash_drawer_pulse_enabled:
      s.cash_drawer_pulse_enabled === 'true'
        ? true
        : s.cash_drawer_pulse_enabled === 'false'
          ? false
          : null,
    cash_drawer_pulse_methods: parseCashDrawerPulseMethods(s.cash_drawer_pulse_methods),
    kot_printing_enabled: s.kot_printing_enabled !== 'false',
    kds_enabled: s.kds_enabled !== 'false',
  };
}

router.get(
  '/printing',
  settingsReadRateLimit,
  requireAnyPermission('printers.manage', 'settings.view'),
  (_req: Request, res: Response) => {
    try {
      const s = getAllSettings(getDatabase());
      res.json(printingShape(s));
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/printing',
  settingsWriteRateLimit,
  requirePermission('printers.manage'),
  (req: Request, res: Response) => {
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return res.status(400).json({ error: 'Printing settings payload must be an object' });
      }

      const values = payload as Record<string, unknown>;
      const unknownKey = Object.keys(values).find((key) => !PRINTING_BATCH_KEYS.has(key));
      if (unknownKey) {
        return res.status(400).json({ error: `Unknown printing setting: ${unknownKey}` });
      }

      for (const key of PRINTING_BOOLEAN_KEYS) {
        if (typeof values[key] !== 'boolean') {
          return res.status(400).json({ error: `${key} must be a boolean` });
        }
      }
      for (const key of OPTIONAL_PRINTING_BOOLEAN_KEYS) {
        if (values[key] !== undefined && typeof values[key] !== 'boolean') {
          return res.status(400).json({ error: `${key} must be a boolean` });
        }
      }

      const billLanguagePolicy = validateLanguagePolicySetting(
        BILL_LANGUAGE_POLICY_KEY,
        values[BILL_LANGUAGE_POLICY_KEY],
      );
      if (!billLanguagePolicy.ok) {
        return res.status(400).json({ error: billLanguagePolicy.error });
      }
      const kotLanguagePolicy = validateLanguagePolicySetting(
        KOT_LANGUAGE_POLICY_KEY,
        values[KOT_LANGUAGE_POLICY_KEY],
      );
      if (!kotLanguagePolicy.ok) {
        return res.status(400).json({ error: kotLanguagePolicy.error });
      }
      const hasZReportLanguagePolicy = Object.prototype.hasOwnProperty.call(
        values,
        Z_REPORT_LANGUAGE_POLICY_KEY,
      );
      const zReportLanguagePolicy = hasZReportLanguagePolicy
        ? validateLanguagePolicySetting(
            Z_REPORT_LANGUAGE_POLICY_KEY,
            values[Z_REPORT_LANGUAGE_POLICY_KEY],
          )
        : null;
      if (zReportLanguagePolicy && !zReportLanguagePolicy.ok) {
        return res.status(400).json({ error: zReportLanguagePolicy.error });
      }

      const hasCashDrawerEnabled = Object.prototype.hasOwnProperty.call(
        values,
        'cash_drawer_pulse_enabled',
      );
      const hasCashDrawerMethods = Object.prototype.hasOwnProperty.call(
        values,
        'cash_drawer_pulse_methods',
      );
      if (hasCashDrawerEnabled !== hasCashDrawerMethods) {
        return res.status(400).json({ error: 'Cash drawer settings must be provided together' });
      }
      if (hasCashDrawerEnabled && typeof values.cash_drawer_pulse_enabled !== 'boolean') {
        return res.status(400).json({ error: 'cash_drawer_pulse_enabled must be a boolean' });
      }
      if (
        hasCashDrawerMethods &&
        (!Array.isArray(values.cash_drawer_pulse_methods) ||
          values.cash_drawer_pulse_methods.some(
            (method) => typeof method !== 'string' || method.trim().length === 0,
          ))
      ) {
        return res
          .status(400)
          .json({ error: 'cash_drawer_pulse_methods must be a non-empty string array' });
      }

      const entries: Record<string, string> = {
        printer_trim_decimals: values.printer_trim_decimals ? 'true' : 'false',
        [BILL_LANGUAGE_POLICY_KEY]: billLanguagePolicy.stored,
        [KOT_LANGUAGE_POLICY_KEY]: kotLanguagePolicy.stored,
      };
      if (zReportLanguagePolicy?.ok) {
        entries[Z_REPORT_LANGUAGE_POLICY_KEY] = zReportLanguagePolicy.stored;
      }
      for (const key of PRINTING_BOOLEAN_KEYS.slice(1)) {
        entries[key] = values[key] ? 'true' : 'false';
      }
      for (const key of OPTIONAL_PRINTING_BOOLEAN_KEYS) {
        if (values[key] !== undefined) {
          entries[key] = values[key] ? 'true' : 'false';
        }
      }
      if (hasCashDrawerEnabled) {
        entries.cash_drawer_pulse_enabled = values.cash_drawer_pulse_enabled ? 'true' : 'false';
        entries.cash_drawer_pulse_methods = JSON.stringify(values.cash_drawer_pulse_methods);
      }

      auditedSettings('printing', () => upsertSettings(getDatabase(), entries));
      res.json({ settings: entries });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/:key',
  settingsReadRateLimit,
  requirePermission('settings.view'),
  (req: Request, res: Response) => {
    try {
      const reqKey = req.params.key as string;
      if (
        SENSITIVE_SETTING_KEYS.has(reqKey) ||
        isSecretKey(reqKey) ||
        isPrivateSettingsKey(reqKey)
      ) {
        return res
          .status(403)
          .json({ error: 'This setting is sensitive and cannot be read directly' });
      }
      const key = String(req.params.key);
      const db = getDatabase();
      const setting = db.prepare('SELECT * FROM settings WHERE key = ?').get(key);
      if (!setting) {
        const defaultValue = OPTIONAL_SETTING_DEFAULTS[key];
        if (defaultValue !== undefined) {
          return res.json({ setting: { key, value: defaultValue, updated_at: null } });
        }
        return res.status(404).json({ error: 'Setting not found' });
      }
      res.json({ setting });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/:key',
  settingsWriteRateLimit,
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      if (!isAllowedWildcardKey(req.params.key as string)) {
        return res.status(403).json({ error: 'This setting cannot be updated via wildcard route' });
      }
      const { value } = req.body;
      if (value === undefined) {
        return res.status(400).json({ error: 'Value is required' });
      }
      // Upgrades legacy string values to canonical structured JSON on save.
      if (req.params.key === 'bill_template' && !isAvailableBillTemplate(value)) {
        return res.status(400).json({ error: 'Unsupported bill template' });
      }
      if (req.params.key === 'theme_mode' && !isThemeMode(value)) {
        return res.status(400).json({ error: 'Invalid theme_mode value' });
      }
      if (req.params.key === 'orders_layout' && !isOrdersLayout(value)) {
        return res.status(400).json({ error: 'orders_layout must be "split" or "cards"' });
      }
      if (req.params.key === 'pos_category_sort' && !isPosCategorySort(value)) {
        return res.status(400).json({ error: 'pos_category_sort must be "saved" or "name"' });
      }
      if (req.params.key === 'pos_item_sort' && !isPosItemSort(value)) {
        return res.status(400).json({
          error: 'pos_item_sort must be "saved", "name", "price_asc" or "price_desc"',
        });
      }
      let valueToPersist: unknown = value;
      if (req.params.key === 'auto_lock_minutes') {
        const normalizedAutoLock = normalizeAutoLockMinutes(value);
        if (!normalizedAutoLock) {
          return res.status(400).json({ error: 'auto_lock_minutes must be 0, 1, 5, 15, or 30' });
        }
        valueToPersist = normalizedAutoLock;
      }
      if (
        req.params.key === 'require_open_shift' ||
        req.params.key === 'one_shift_per_staff' ||
        req.params.key === 'card_transaction_id_required' ||
        req.params.key === 'multi_counter_enabled' ||
        req.params.key === 'scheduled_orders_enabled' ||
        req.params.key === 'refund_manager_enabled'
      ) {
        if (req.params.key === 'multi_counter_enabled') {
          const callerUser = (req as Request & { user?: { role?: string } }).user;
          if (callerUser?.role !== 'owner') {
            return res
              .status(403)
              .json({ error: 'Only the store owner can modify counter configuration' });
          }
        }
        if (req.params.key === 'refund_manager_enabled') {
          const callerUser = (req as Request & { user?: { role?: string } }).user;
          if (callerUser?.role !== 'owner') {
            return res.status(403).json({ error: 'Only the store owner can modify refund policy' });
          }
        }
        if (value !== true && value !== false && value !== 'true' && value !== 'false') {
          return res.status(400).json({ error: `${req.params.key} must be a boolean` });
        }
        valueToPersist = value === true || value === 'true' ? 'true' : 'false';
      }
      if (req.params.key === 'refund_manager_window') {
        const callerUser = (req as Request & { user?: { role?: string } }).user;
        if (callerUser?.role !== 'owner') {
          return res.status(403).json({ error: 'Only the store owner can modify refund policy' });
        }
        if (!isRefundManagerWindow(value)) {
          return res.status(400).json({
            error: 'refund_manager_window must be 30m, 1h, 2h, 4h, or same_business_day',
          });
        }
        valueToPersist = value;
      }
      const diagnosticsChoice =
        req.params.key === 'diagnostics_consent' ||
        req.params.key === 'diagnostics_transmission_enabled';
      if (diagnosticsChoice) valueToPersist = boolFlag(value);
      if (req.params.key === 'currency') {
        valueToPersist = typeof value === 'string' ? value.trim().toUpperCase() : value;
        if (!isSyntacticallyValidCurrencyCode(valueToPersist)) {
          return res.status(400).json({ error: 'Invalid currency' });
        }
      }
      if (req.params.key === 'bill_template') {
        valueToPersist = upgradeBillTemplateValue(value);
      }
      if (typeof req.params.key === 'string' && LANGUAGE_POLICY_SETTING_KEYS.has(req.params.key)) {
        const validation = validateLanguagePolicySetting(req.params.key, value);
        if (!validation.ok) {
          return res.status(400).json({ error: validation.error });
        }
        valueToPersist = validation.stored;
      }
      const db = getDatabase();
      if (req.params.key === 'one_shift_per_staff' && valueToPersist === 'false') {
        const openCount = db
          .prepare(`SELECT COUNT(*) AS n FROM cash_sessions WHERE status = 'open'`)
          .get() as { n: number } | undefined;
        if (Number(openCount?.n || 0) > 1) {
          return res.status(409).json({
            error: 'Cannot disable one shift per staff member while multiple shifts are open',
            code: 'multiple_shifts_open',
          });
        }
      }
      if (
        diagnosticsChoice &&
        valueToPersist === 'true' &&
        isCloudDeletionBlocking(getAllSettings(db).cloud_deletion_status)
      ) {
        return res.status(409).json({ error: 'cloud_deletion_pending' });
      }
      if (req.params.key === 'currency') {
        const currentCurrency = getAllSettings(db).currency || '';
        if (valueToPersist !== currentCurrency) {
          return res.status(409).json({
            error: 'currency_change_requires_reset',
            current_currency: currentCurrency,
            requested_currency: valueToPersist,
          });
        }
      }
      const wildcardKey = String(req.params.key);
      if (isLocalePreferenceKey(wildcardKey)) {
        const countryCode = getAllSettings(db).country || '';
        if (
          typeof value !== 'string' ||
          !isLocalePreferenceSupported(wildcardKey, value, countryCode)
        ) {
          return res
            .status(400)
            .json({ error: `Invalid ${wildcardKey} for country ${countryCode}` });
        }
      }

      if (req.params.key === 'business_phone') {
        const effectiveCountry = getAllSettings(db).country || '';
        const phoneRes = normalizeOptionalPhone(value, effectiveCountry);
        if (!phoneRes.valid) {
          return res.status(400).json({ error: phoneRes.error || 'Invalid business phone number' });
        }
        valueToPersist = phoneRes.e164 || '';
      }

      if (req.params.key === 'tables_required' && getAllSettings(db).service_model === 'hybrid') {
        valueToPersist = 'true';
      }

      auditedSettings(String(req.params.key), () => {
        // Invalidate outstanding pairing tokens when KDS is disabled.
        if (req.params.key === 'kds_enabled') {
          const wasEnabled = getAllSettings(db).kds_enabled !== 'false';
          const turningOff = boolFlag(value) === 'false';
          if (wasEnabled && turningOff) {
            db.prepare('DELETE FROM kds_pairing_tokens').run();
          }
        }

        const saveSetting = db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
        if (diagnosticsChoice) {
          const changeId = randomUUID();
          db.transaction(() => {
            saveSetting.run(req.params.key, valueToPersist as string, now());
            db.prepare(`
          INSERT INTO settings (key, value, updated_at) VALUES ('diagnostics_settings_explicit', 'true', ?)
          ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at
        `).run(now());
            db.prepare(`
          INSERT INTO settings (key, value, updated_at) VALUES ('diagnostics_consent_sync_pending', 'true', ?)
          ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at
        `).run(now());
            db.prepare(`
          INSERT INTO settings (key, value, updated_at) VALUES ('diagnostics_consent_change_id', ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `).run(changeId, now());
          })();
        } else {
          saveSetting.run(req.params.key, valueToPersist as string, now());
        }

        // Sync legacy anonymous_data_consent mirror with canonical telemetry_enabled.
        if (req.params.key === 'telemetry_enabled') {
          db.prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES ('anonymous_data_consent', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(value, now());
        }
      });

      // Best-effort push of the effective diagnostics permission to FloAdmin.
      if (diagnosticsChoice) {
        const settings = getAllSettings(db);
        const enabled =
          settings.diagnostics_consent !== 'false' &&
          settings.diagnostics_transmission_enabled === 'true';
        void cloudSync.setDiagnosticsConsent(enabled);
      }
      if (req.params.key === 'split_checks_enabled' && boolFlag(value) === 'true') {
        void sendEvent('feature_used', { feature: 'split_checks', action: 'enabled' });
      }
      if (
        req.params.key === 'telemetry_enabled' ||
        req.params.key === 'email' ||
        req.params.key === 'diagnostics_consent' ||
        req.params.key === 'diagnostics_transmission_enabled'
      ) {
        syncPostHogIdentity();
      }

      const setting = db.prepare('SELECT * FROM settings WHERE key = ?').get(req.params.key);
      res.json({ setting });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const settingsRoutes = router;
