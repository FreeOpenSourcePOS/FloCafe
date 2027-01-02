import { app } from 'electron';
import { getSettingValue } from '../../../db';
import { isDemoMode } from '../../../demo/runtime';
import { isCloudDeletionBlocking } from '../../cloud-deletion-status';
import { DEFAULT_CLOUD_SERVER_URL, normalizeCloudServerUrl } from '../../cloud-sync';
import { isOfflineMode } from '../../offline-mode';
import { getInstallSource } from '../../telemetry';
import { readCreditsFlag } from './state';

export const FLO_CREDITS_PROVIDER_ID = 'flo-credits';
export const FLO_CREDITS_PROVIDER_NAME = 'Flo Credits';

export type CreditsUnavailableReason =
  | 'demo'
  | 'offline'
  | 'cloud_off'
  | 'disabled'
  | 'update_required';

export type CreditsIdentity = { apiKey: string; posHash: string; baseUrl: string };

export function cloudOn(): boolean {
  return (
    getSettingValue('cloud_registration_status') === 'registered' &&
    Boolean(getSettingValue('cloud_api_key')) &&
    Boolean(getSettingValue('cloud_pos_hash')) &&
    getSettingValue('cloud_services_disabled_by_user') !== 'true' &&
    !isCloudDeletionBlocking(getSettingValue('cloud_deletion_status'))
  );
}

/**
 * Why Flo Credits cannot be used right now, or null. `ignoreServerFlag` is for the balance
 * refresh, which must still run to learn that the server turned credits back on.
 */
export function creditsBlocker(
  options: { ignoreServerFlag?: boolean } = {},
): CreditsUnavailableReason | null {
  if (isDemoMode()) return 'demo';
  if (isOfflineMode()) return 'offline';
  if (!cloudOn()) return 'cloud_off';
  if (!options.ignoreServerFlag) {
    const flag = readCreditsFlag();
    if (flag) return flag;
  }
  return null;
}

export function creditsAvailable(): boolean {
  return creditsBlocker() === null;
}

/** The gateway lives beside FloAdmin; only an unpackaged build or a test run honours the override. */
export function creditsBaseUrl(): string {
  const override = process.env.FLO_CREDITS_BASE_URL?.trim();
  if (override && (!app.isPackaged || process.env.NODE_ENV === 'test'))
    return normalizeCloudServerUrl(override);
  return normalizeCloudServerUrl(getSettingValue('cloud_server_url') || DEFAULT_CLOUD_SERVER_URL);
}

/** The FloAdmin identity the credits calls are signed with; null when cloud services are off. */
export function readCreditsIdentity(): CreditsIdentity | null {
  if (!cloudOn()) return null;
  return {
    apiKey: getSettingValue('cloud_api_key') ?? '',
    posHash: getSettingValue('cloud_pos_hash') ?? '',
    baseUrl: creditsBaseUrl(),
  };
}

/** Store builds hide purchase buttons and prices; existing balances and free grants still work. */
export function creditsPurchasesAllowed(): boolean {
  const source = getInstallSource();
  return source !== 'mac_app_store' && source !== 'ms_store';
}

/** The gateway address the owner agreed to; consent for another address is no consent. */
export const CREDITS_CONSENT_ADDRESS_KEY = 'ai_credits_consent_address';

export function creditsConsentAddressCurrent(): boolean {
  return getSettingValue(CREDITS_CONSENT_ADDRESS_KEY) === creditsBaseUrl();
}
