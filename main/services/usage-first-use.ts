/**
 * First activation, told once per feature. On each daily ping, every feature whose number has gone
 * from zero to more than zero sends one `feature_used` with `action: 'first_used'`. One settings row
 * remembers what was already sent, so a feature reports once per installation and never again.
 *
 * A store that was already running a day before its first ping has used its features already, so
 * that first report carries `backfilled: true` and stays out of live first-use funnels. A fresh
 * install reports without it.
 *
 * The ping's numbers cover the last 24 hours, so a feature used inside a window the ping skipped
 * reports on its next use. That is a later date, not a wrong one, and it costs no extra read.
 *
 * The sender is passed in, so this module never imports the PostHog service that calls it.
 */

import { getSettingValue, upsertSettings } from '../db';
import type { UsageFeatureCounts } from './usage-feature-counts';
import { featuresInUse } from './usage-feature-counts';

const FIRST_SEEN_SETTING = 'telemetry_features_first_seen';

export type FirstUseSender = (
  event: 'feature_used',
  properties: { feature: string; action: 'first_used'; backfilled?: true },
) => void;

export type FirstUseFacts = { installOlderThanDay: boolean };

function reportedFeatures(): Set<string> {
  try {
    const parsed = JSON.parse(getSettingValue(FIRST_SEEN_SETTING) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * Sends one event per feature seen for the first time, then records the full set in one settings
 * row. A second ping with the same counts sends nothing; a feature that appears later sends once.
 */
export function reportFeatureFirstUse(
  counts: UsageFeatureCounts,
  send: FirstUseSender,
  facts: FirstUseFacts,
): void {
  const stored = getSettingValue(FIRST_SEEN_SETTING);
  const alreadyReported = reportedFeatures();
  const fresh = featuresInUse(counts).filter((feature) => !alreadyReported.has(feature));
  // Only the first ping ever can be backfilled, and it must leave the row behind even when the
  // store uses nothing yet, or a live first use on day 2 would be tagged as an old fact.
  const backfilled = stored === null && facts.installOlderThanDay;
  if (!fresh.length) {
    if (stored === null) upsertSettings({ [FIRST_SEEN_SETTING]: '[]' });
    return;
  }
  // Written before the sends: if the row cannot be stored, nothing is sent and the next ping retries.
  upsertSettings({ [FIRST_SEEN_SETTING]: JSON.stringify([...alreadyReported, ...fresh]) });
  for (const feature of fresh) {
    send('feature_used', {
      feature,
      action: 'first_used',
      ...(backfilled ? { backfilled: true } : {}),
    });
  }
}
