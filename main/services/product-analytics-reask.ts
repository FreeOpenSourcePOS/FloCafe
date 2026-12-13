/**
 * Asking again about product analytics. A store that turned usage data off answers once and is
 * asked again after 30 days, because a refusal is kept but the choice can change. The answer date
 * is a settings row; a store that never stored one falls back to the owner row, which setup writes,
 * so an install that chose off at setup is due 30 days later and an old one is due now.
 */

import { getSettingValue, isTelemetryEnabled, parseDbTimestamp } from '../db';
import { installStartedAt } from './install-age';
import { PRODUCT_ANALYTICS_LEVEL_SETTING, parseProductAnalyticsLevel } from './posthog-identity';

export const ANSWERED_AT_SETTING = 'product_analytics_answered_at';
export const REASK_AFTER_DAYS = 30;

/** The stored answer, or the start of this install when no answer was ever stored. */
export function productAnalyticsAnswerAt(): string | null {
  return getSettingValue(ANSWERED_AT_SETTING) ?? installStartedAt();
}

/**
 * True when usage data is off and 30 days have passed since the answer. A store that never stored a
 * level counts as off, because it turned telemetry off before the level setting existed. A store
 * that stopped all cloud services is not asked: that was a deliberate stop, not a sharing answer.
 */
export function productAnalyticsReaskDue(nowMs: number = Date.now()): boolean {
  if (isTelemetryEnabled()) return false;
  if (getSettingValue('onboarding_completed') !== 'true') return false;
  if (getSettingValue('cloud_services_disabled_by_user') === 'true') return false;
  const stored = parseProductAnalyticsLevel(getSettingValue(PRODUCT_ANALYTICS_LEVEL_SETTING));
  if (stored !== null && stored !== 'off') return false;
  const answeredAt = parseDbTimestamp(productAnalyticsAnswerAt()).getTime();
  if (!Number.isFinite(answeredAt)) return false;
  return nowMs - answeredAt >= REASK_AFTER_DAYS * 24 * 60 * 60_000;
}
