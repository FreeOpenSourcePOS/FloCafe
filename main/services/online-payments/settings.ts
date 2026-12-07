import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { PAYMENT_PROVIDERS, visiblePaymentProviders } from '../../../shared/payment-providers';
import { getSettingValue, upsertSettings, withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { recordAudit } from '../audit-log';
import { notifyChannelSettingsChanged } from '../channel-orders';
import {
  credentialLastFour,
  deletePaymentCredentials,
  readPaymentCredentials,
  savePaymentCredentials,
  tryDeletePaymentCredentials,
} from './credentials';
import { readGatewaySettings } from '../gateway/settings';
import { simulatorAllowed } from './providers';

const developer = () =>
  !app.isPackaged || process.env.FLO_SHOW_UNVERIFIED_PAYMENT_PROVIDERS === '1';

function activeCredentialsFor(providerId: string | null) {
  if (!providerId) return null;
  const activeProvider = getSettingValue('online_payment_provider') || null;
  if (activeProvider !== providerId) return null;
  const stored = readPaymentCredentials();
  if (!stored || stored.providerId !== providerId) return null;
  const activeId = getSettingValue('online_payment_credential_id');
  if (activeId === '') return null;
  if (
    (activeId !== null || stored.credentialId !== undefined) &&
    stored.credentialId !== activeId
  ) {
    return null;
  }
  return stored;
}

export function readOnlinePaymentSettings() {
  const providerId = isDemoMode()
    ? 'simulator'
    : getSettingValue('online_payment_provider') || null;
  const credentials = isDemoMode() ? null : activeCredentialsFor(providerId);
  const gateway = readGatewaySettings();
  const secret = credentials?.secretKey ?? '';
  return {
    providerId,
    allowPayNow:
      isDemoMode() ||
      (getSettingValue('online_payment_enabled') === '1' &&
        (providerId !== 'simulator' || simulatorAllowed())),
    autoAcceptPaid: getSettingValue('online_payment_auto_accept') === '1',
    expiryMinutes: Math.min(
      120,
      Math.max(5, Number(getSettingValue('online_payment_expiry_minutes')) || 30),
    ),
    keyLastFour: credentials ? credentialLastFour(credentials.secretKey) : null,
    webhookLastFour: credentials ? credentialLastFour(credentials.webhookSecret) : null,
    keyMode: /(?:test|sandbox)/i.test(secret)
      ? 'test'
      : /(?:live|prod)/i.test(secret)
        ? 'live'
        : secret
          ? 'unknown'
          : null,
    webhookUrl:
      gateway.domain && gateway.storeId && providerId
        ? `https://${gateway.domain}/webhooks/${providerId}/${gateway.storeId}`
        : null,
  };
}

export function onlinePaymentProviders() {
  if (isDemoMode())
    return [
      {
        id: 'simulator',
        name: 'Simulator',
        status: 'verified',
        level: 'automated',
        currencies: ['*'],
        countries: ['*'],
        methods: ['simulator'],
      },
    ];
  return [
    ...(simulatorAllowed()
      ? [
          {
            id: 'simulator',
            name: 'Simulator',
            status: 'verified',
            level: 'automated',
            currencies: ['*'],
            countries: ['*'],
            methods: ['simulator'],
          },
        ]
      : []),
    ...visiblePaymentProviders({ developer: developer() }),
  ];
}

export function updateOnlinePaymentSettings(input: Record<string, unknown>) {
  if (isDemoMode())
    throw Object.assign(new Error('Demo mode uses the simulator'), { statusCode: 403 });
  const providerId = typeof input.providerId === 'string' ? input.providerId : '';
  if (providerId === '' && input.allowPayNow !== true) return clearOnlinePaymentSettings();
  const provider =
    providerId === 'simulator' && simulatorAllowed()
      ? { id: 'simulator', status: 'verified' as const }
      : PAYMENT_PROVIDERS.find((entry) => entry.id === providerId);
  if (!provider || (!developer() && provider.status !== 'verified'))
    throw Object.assign(new Error('Provider is not available'), { statusCode: 400 });
  const enabled = input.allowPayNow === true;
  if (enabled && provider.status !== 'verified')
    throw Object.assign(new Error('An unverified provider cannot be enabled'), { statusCode: 409 });
  const expiry = Number(input.expiryMinutes ?? 30);
  if (!Number.isInteger(expiry) || expiry < 5 || expiry > 120)
    throw Object.assign(new Error('Expiry must be 5 to 120 minutes'), { statusCode: 400 });
  const current = activeCredentialsFor(providerId);
  const secretKey =
    typeof input.secretKey === 'string' && input.secretKey ? input.secretKey : current?.secretKey;
  const webhookSecret =
    typeof input.webhookSecret === 'string' && input.webhookSecret
      ? input.webhookSecret
      : current?.webhookSecret;
  if (
    providerId !== 'simulator' &&
    (input.secretKey || input.webhookSecret) &&
    (!secretKey || !webhookSecret)
  )
    throw Object.assign(new Error('Both secrets are required'), { statusCode: 400 });
  const previousCredentials = readPaymentCredentials();
  let credentialId = '';
  let wroteCredentials = false;
  if (secretKey && webhookSecret) {
    const needsWrite = Boolean(input.secretKey || input.webhookSecret || !current?.credentialId);
    credentialId = needsWrite ? randomUUID() : (current!.credentialId as string);
    if (needsWrite) {
      savePaymentCredentials({ providerId, secretKey, webhookSecret, credentialId });
      wroteCredentials = true;
    }
  }
  try {
    withTxn(() => {
      upsertSettings({
        online_payment_provider: providerId,
        online_payment_enabled: enabled ? '1' : '0',
        online_payment_auto_accept: input.autoAcceptPaid === true ? '1' : '0',
        online_payment_expiry_minutes: String(expiry),
        online_payment_credential_id: credentialId,
      });
      recordAudit({
        action: 'online_payment.settings_updated',
        details: {
          provider_id: providerId,
          enabled,
          credentials_changed: Boolean(input.secretKey || input.webhookSecret),
        },
      });
    });
  } catch (error) {
    if (wroteCredentials) {
      try {
        if (previousCredentials) savePaymentCredentials(previousCredentials);
        else tryDeletePaymentCredentials();
      } catch (restoreError) {
        console.error(
          '[OnlinePayments] Failed to restore payment credentials after settings error:',
          restoreError,
        );
      }
    }
    throw error;
  }
  notifyChannelSettingsChanged();
  return readOnlinePaymentSettings();
}

/** Turns Pay now off and deletes the stored provider keys. */
function clearOnlinePaymentSettings() {
  withTxn(() => {
    upsertSettings({
      online_payment_provider: '',
      online_payment_enabled: '0',
      online_payment_auto_accept: '0',
      online_payment_credential_id: '',
    });
    recordAudit({
      action: 'online_payment.settings_updated',
      details: { provider_id: '', enabled: false, credentials_changed: true },
    });
  });
  notifyChannelSettingsChanged();
  deletePaymentCredentials();
  return readOnlinePaymentSettings();
}
