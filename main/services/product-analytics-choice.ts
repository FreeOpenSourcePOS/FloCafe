/**
 * The product analytics question: the sharing level the dialog shows, the answer the owner gives,
 * and the one event a 30-day re-ask sends when it ends in an on level. It lives apart from the
 * PostHog service so that service stays under its file cap.
 */

import {
  PRODUCT_ANALYTICS_LEVEL_SETTING,
  parseProductAnalyticsLevel,
  productAnalyticsChoicePending,
  readProductAnalyticsLevel,
  type ProductAnalyticsLevel,
} from './posthog-identity';
import { postHogNetworkSuppressed, readPostHogConfig } from './posthog-config';
import { ANSWERED_AT_SETTING, productAnalyticsReaskDue } from './product-analytics-reask';
import {
  capturePostHogUsage,
  invalidatePostHogConsentCache,
  readInstallationEmail,
} from './posthog';
import {
  getSettingValue,
  isDiagnosticsTransmissionEnabled,
  isTelemetryEnabled,
  now,
  upsertSettings,
} from '../db';

export interface ProductAnalyticsChoice {
  level: ProductAnalyticsLevel;
  /** The question is shown: the first one, or the 30-day one for a store that chose `off`. */
  choice_pending: boolean;
  /** True for the 30-day question, which uses other wording. */
  reask: boolean;
  /** A stored level or an answer date exists, so this install has seen the question. */
  asked_before: boolean;
  email: string | null;
  diagnostics_enabled: boolean;
}

/**
 * The sharing level for Settings and the question, asked only where PostHog can send.
 */
export function readProductAnalyticsChoice(): ProductAnalyticsChoice {
  invalidatePostHogConsentCache();
  const canAsk = !postHogNetworkSuppressed() && readPostHogConfig() !== null;
  const reask = canAsk && productAnalyticsReaskDue();
  return {
    level: readProductAnalyticsLevel(),
    choice_pending: canAsk && (productAnalyticsChoicePending() || reask),
    reask,
    asked_before: Boolean(
      parseProductAnalyticsLevel(getSettingValue(PRODUCT_ANALYTICS_LEVEL_SETTING)) ??
      getSettingValue(ANSWERED_AT_SETTING),
    ),
    email: readInstallationEmail() ?? null,
    diagnostics_enabled: isDiagnosticsTransmissionEnabled(),
  };
}

/**
 * Saves the owner's answer, stamps the date so the 30-day question restarts, and counts one
 * `product_analytics_opted_in` when a re-ask ends in an on level.
 */
export function saveAnswer(level: ProductAnalyticsLevel, body?: { via?: unknown }): void {
  // Read before the write: this is the store that was off and turns sharing on.
  const wasOff = !isTelemetryEnabled();
  const via = body?.via === 'reask' ? 'reask' : 'settings';
  const telemetry = level === 'off' ? 'false' : 'true';
  upsertSettings({
    [PRODUCT_ANALYTICS_LEVEL_SETTING]: level,
    telemetry_enabled: telemetry,
    anonymous_data_consent: telemetry,
    [ANSWERED_AT_SETTING]: now(),
  });
  if (!wasOff || level === 'off') return;
  // The write above bumps the settings revision, so this capture reads the new consent, not `off`.
  capturePostHogUsage('product_analytics_opted_in', { from: 'off', via });
}
