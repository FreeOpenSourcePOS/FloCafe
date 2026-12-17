'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import {
  PARTNER_CAPABILITY_CHOICES,
  type PartnerCard,
  type PartnerQueueStatus,
  type PendingMapping,
} from '@/lib/partners';
import { INPUT_CLASS, errorMessage } from './shared';
import { PartnerMappingList } from './PartnerMappingList';
import { PartnerDispatchSettings } from './PartnerDispatchSettings';
import { PartnerQueueLine } from './PartnerQueueLine';
import { PartnerOfflineNotice } from '@/components/orders/PartnerOfflineNotice';

function ConnectForm({ partner, onDone }: { partner: PartnerCard; onDone: () => void }) {
  const t = useTranslations('partners');
  const tCommon = useTranslations('common');
  const connection = partner.connection;
  const [values, setValues] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, boolean>>(connection?.capabilities ?? {});
  const [busy, setBusy] = useState(false);
  const connected = connection?.status === 'connected';

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onDone();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    } finally {
      setBusy(false);
    }
  };

  if (partner.level === 'manual-confirm') {
    return <p className="text-muted-foreground">{t('accessRequired')}</p>;
  }
  return (
    <div className="space-y-3">
      {!connected && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => api.post(`/partners/${partner.id}/connect`, { credentials: values }));
          }}
        >
          {partner.credentialFields.map((field) => (
            <label key={field.key} className="block">
              <span className="text-xs font-medium">{field.label}</span>
              <input
                className={INPUT_CLASS}
                name={field.key}
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                dir="ltr"
                value={values[field.key] ?? ''}
                onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
              />
            </label>
          ))}
          <Button type="submit" disabled={busy}>
            {t('testAndConnect')}
          </Button>
        </form>
      )}
      {connected && (
        <>
          <fieldset className="space-y-1">
            {PARTNER_CAPABILITY_CHOICES.filter(([key]) => partner.capabilities[key]).map(
              ([key, label]) => (
                <label key={key} className="flex min-h-9 items-center gap-2">
                  <input
                    type="checkbox"
                    name={key}
                    checked={choices[key] === true}
                    onChange={(e) => setChoices({ ...choices, [key]: e.target.checked })}
                  />
                  {t(label)}
                </label>
              ),
            )}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() => run(() => api.put(`/partners/${partner.id}/capabilities`, choices))}
            >
              {tCommon('save')}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run(() => api.delete(`/partners/${partner.id}`))}
            >
              {t('disconnect')}
            </Button>
            {partner.id === 'mock' && connection?.capabilities.inboundOrders && (
              <>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => run(() => api.post('/partners/mock/simulate-order', {}))}
                >
                  {t('simulate')}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    run(() => api.post('/partners/mock/simulate-order', { unmapped: true }))
                  }
                >
                  {t('simulateUnmatched')}
                </Button>
              </>
            )}
          </div>
          {connection?.last_error && (
            <p role="alert" className="text-xs text-red-600">
              {connection.last_error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Settings → Integrations: delivery and marketplace partners offered for the store's country. */
export function PartnersCard() {
  const t = useTranslations('partners');
  const [partners, setPartners] = useState<PartnerCard[]>([]);
  const [pending, setPending] = useState<PendingMapping[]>([]);
  const [queue, setQueue] = useState<PartnerQueueStatus[]>([]);

  const [tick, setTick] = useState(0);
  const load = useCallback(async () => setTick((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get('/partners'),
      api.get('/partners/mappings/pending'),
      api.get('/partners/queue'),
    ])
      .then(([list, held, waiting]) => {
        if (!alive) return;
        setPartners(list.data.partners);
        setPending(held.data.pending);
        setQueue(waiting.data.queue);
      })
      .catch(() => alive && setPartners([]));
    return () => {
      alive = false;
    };
  }, [tick]);

  if (partners.length === 0) return null;
  return (
    <SettingsSectionCard as="section" className="space-y-4 text-sm">
      <SettingsSectionHeader title={t('title')} description={t('description')} />
      <PartnerOfflineNotice />
      <PartnerMappingList pending={pending} onChange={load} />
      <PartnerDispatchSettings partners={partners} />
      <ul className="space-y-3">
        {partners.map((partner) => (
          <li key={partner.id} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{partner.name}</span>
              <span className="text-xs text-muted-foreground" dir="ltr">
                {partner.countries.includes('*') ? t('everywhere') : partner.countries.join(', ')}
                {partner.connection?.status === 'connected' ? ` · ${t('connectedBadge')}` : ''}
              </span>
            </div>
            <p className="text-muted-foreground">{partner.onboarding}</p>
            <PartnerQueueLine
              status={queue.find((q) => q.provider === partner.id)}
              onChange={load}
            />
            <ConnectForm partner={partner} onDone={load} />
          </li>
        ))}
      </ul>
    </SettingsSectionCard>
  );
}
