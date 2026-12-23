'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  INTEGRATION_SCOPES,
  SCOPE_PERMISSIONS,
  SENSITIVE_SCOPES,
  type ApiKeySummary,
  type IntegrationScope,
} from '@shared/integrations';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SelectAllControl } from '@/components/settings/SelectAllControl';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { INPUT_CLASS, SecretNotice, errorMessage } from './shared';

const SCOPE_LABELS = {
  'menu:read': 'scopeMenuRead',
  'menu:write': 'scopeMenuWrite',
  'orders:read': 'scopeOrdersRead',
  'orders:write': 'scopeOrdersWrite',
  'payments:record': 'scopePaymentsRecord',
  'inventory:read': 'scopeInventoryRead',
  'inventory:write': 'scopeInventoryWrite',
  'customers:read': 'scopeCustomersRead',
  'tables:read': 'scopeTablesRead',
  'events:read': 'scopeEventsRead',
  'tables:write': 'scopeTablesWrite',
  'coupons:read': 'scopeCouponsRead',
  'coupons:write': 'scopeCouponsWrite',
  'customers:write': 'scopeCustomersWrite',
  'reports:read': 'scopeReportsRead',
  'webhooks:manage': 'scopeWebhooksManage',
} as const satisfies Record<IntegrationScope, string>;

export function ApiKeysCard({
  keys,
  onChange,
}: {
  keys: ApiKeySummary[];
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('integrations');
  const { formatDate } = useFormatDate();
  const { confirm, ConfirmDialog } = useConfirm();
  const tenant = useAuthStore((state) => state.currentTenant);
  // The server refuses a key with a scope its creator may not use themselves.
  const grantable = INTEGRATION_SCOPES.filter((scope) => {
    const permission = SCOPE_PERMISSIONS[scope];
    return !permission || tenantCan(tenant, permission);
  });
  const [label, setLabel] = useState('');
  const [system, setSystem] = useState('');
  const [scopes, setScopes] = useState<IntegrationScope[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      setBusy(true);
      try {
        const { data } = await api.post('/integrations/keys', {
          label,
          external_system: system,
          scopes,
        });
        setSecret(data.secret);
        setLabel('');
        setSystem('');
        setScopes([]);
        await onChange();
      } catch (error) {
        toast.error(errorMessage(error, t('failed')));
      } finally {
        setBusy(false);
      }
    },
    [label, system, scopes, onChange, t],
  );

  const revoke = async (key: ApiKeySummary) => {
    const accepted = await confirm(t('revokeConfirm', { name: key.label }), { destructive: true });
    if (!accepted) return;
    try {
      await api.delete(`/integrations/keys/${key.id}`);
      await onChange();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  // A secret left on screen would outlive the reason it was shown.
  useEffect(() => () => setSecret(null), []);

  return (
    <SettingsSectionCard as="section" className="space-y-4 text-sm">
      <SettingsSectionHeader headingAs="h3" title={t('keys')} description={t('keysHint')} />
      {secret && <SecretNotice secret={secret} onDone={() => setSecret(null)} />}
      {keys.length === 0 ? (
        <p className="text-muted-foreground">{t('noKeys')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {keys.map((key) => (
            <li key={key.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
              <div className="min-w-0">
                <p className="font-medium">
                  {key.label}{' '}
                  <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                    {key.external_system} · {key.hint}
                  </span>
                </p>
                <p dir="ltr" className="break-words font-mono text-xs text-muted-foreground">
                  {key.scopes.join(', ')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {key.last_used_at
                    ? t('lastUsed', { date: formatDate(key.last_used_at) })
                    : t('neverUsed')}
                </p>
              </div>
              <Button size="sm" variant="destructive" onClick={() => void revoke(key)}>
                {t('revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form className="space-y-3 border-t border-border pt-4" onSubmit={create}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="font-medium">{t('name')}</span>
            <input
              required
              maxLength={60}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium">{t('system')}</span>
            <input
              required
              dir="ltr"
              maxLength={40}
              pattern="[a-z0-9][a-z0-9_\-]*"
              value={system}
              onChange={(event) => setSystem(event.target.value.toLowerCase())}
              className={INPUT_CLASS}
            />
            <span className="block text-xs text-muted-foreground">{t('systemHint')}</span>
          </label>
        </div>
        <fieldset>
          <legend className="font-medium">{t('scopes')}</legend>
          <SelectAllControl
            options={grantable}
            sensitive={SENSITIVE_SCOPES}
            selected={scopes}
            onChange={setScopes}
          />
          <div className="grid sm:grid-cols-2">
            {INTEGRATION_SCOPES.map((scope) => (
              <label key={scope} className="flex min-h-9 items-center gap-2">
                <input
                  type="checkbox"
                  name={scope}
                  disabled={!grantable.includes(scope)}
                  checked={scopes.includes(scope)}
                  onChange={(event) =>
                    setScopes((current) =>
                      event.target.checked
                        ? [...current, scope]
                        : current.filter((entry) => entry !== scope),
                    )
                  }
                />
                <span>
                  {t(SCOPE_LABELS[scope])}
                  {SENSITIVE_SCOPES.includes(scope) && (
                    <span className="ms-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                      {t('sensitive')}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="submit" disabled={busy || scopes.length === 0}>
          {t('createKey')}
        </Button>
      </form>
      {ConfirmDialog}
    </SettingsSectionCard>
  );
}
