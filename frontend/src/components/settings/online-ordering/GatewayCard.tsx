'use client';

import axios from 'axios';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { DEFAULT_GATEWAY_URL, type CheckState, type GatewayStatus } from '@shared/gateway-protocol';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { INPUT_CLASS } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

const ERROR_LABELS: Record<string, string> = {
  invalid_domain: 'errInvalidDomain',
  domain_taken: 'errDomainTaken',
  invalid_gateway_url: 'errInvalidUrl',
  setup_code_required: 'errSetupCode',
  gateway_rejected: 'errSetupCode',
  gateway_unreachable: 'errUnreachable',
  secure_storage_unavailable: 'errNoStorage',
  offline_mode: 'errOffline',
};

function Chip({ label, value, good }: { label: string; value: string; good?: boolean }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-2 font-medium">
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${good ? 'bg-green-500' : 'bg-amber-500'}`}
        />
        {value}
      </dd>
    </div>
  );
}

function DnsRecord({ title, name, value }: { title: string; name: string; value: string }) {
  const t = useTranslations('gateway');
  const tIntegrations = useTranslations('integrations');
  const tSettings = useTranslations('settings');
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(tIntegrations('copied'));
    } catch {
      toast.error(t('errGeneric'));
    }
  };
  return (
    <div className="space-y-1 rounded-lg border border-border p-3">
      <p className="font-medium">{title}</p>
      {[
        [tSettings('name'), name],
        [tSettings('chargeValue'), value],
      ].map(([label, text]) => (
        <div key={label} className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-xs text-muted-foreground">{label}</span>
          <code dir="ltr" className="min-w-0 flex-1 break-all text-xs">
            {text}
          </code>
          <Button size="sm" variant="outline" onClick={() => void copy(text)}>
            {tIntegrations('copy')}
          </Button>
        </div>
      ))}
    </div>
  );
}

function mergeLocalStatus(current: GatewayStatus | null, next: GatewayStatus): GatewayStatus {
  if (
    next.remote != null ||
    next.remote_error != null ||
    !current ||
    !next.domain ||
    next.domain !== current.domain ||
    next.gateway_url !== current.gateway_url
  ) {
    return next;
  }
  return { ...next, remote: current.remote, remote_error: current.remote_error };
}

export function GatewayCard({
  isActive,
  onDomainChange,
}: {
  isActive: boolean;
  onDomainChange?: () => void;
}) {
  const t = useTranslations('gateway');
  const tCommon = useTranslations('common');
  const tWhatsapp = useTranslations('whatsapp');
  const tIntegrations = useTranslations('integrations');
  const tDisplay = useTranslations('customerDisplay');
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [url, setUrl] = useState<string>(DEFAULT_GATEWAY_URL);
  const [domain, setDomain] = useState('');
  const [code, setCode] = useState('');

  const fail = useCallback(
    (error: unknown) => {
      const found = axios.isAxiosError(error) ? error.response?.data?.code : undefined;
      toast.error(t((ERROR_LABELS[found as string] ?? 'errGeneric') as 'errGeneric'));
    },
    [t],
  );

  const load = useCallback(
    (refresh: boolean) =>
      api
        .get(`/gateway/status${refresh ? '?refresh=1' : ''}`)
        .then(({ data }) => {
          const next = data as GatewayStatus;
          setStatus((current) => (refresh ? next : mergeLocalStatus(current, next)));
        })
        .catch(fail),
    [fail],
  );

  useEffect(() => {
    if (!isActive) return;
    void load(true);
    const timer = setInterval(() => void load(true), 20_000);
    return () => clearInterval(timer);
  }, [isActive, load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    act(async () => {
      const { data } = await api.post('/gateway/enroll', { url, domain, setup_code: code });
      setCode('');
      setStatus(data as GatewayStatus);
      onDomainChange?.();
      await load(true);
    });

  const verify = () =>
    act(async () => {
      const { data } = await api.post('/gateway/verify');
      setStatus(data as GatewayStatus);
    });

  const disconnect = () =>
    act(async () => {
      const { data } = await api.delete('/gateway');
      setConfirming(false);
      if (!data.remote_revoked) toast(t('disconnectRemote'));
      await load(false);
      onDomainChange?.();
    });

  const changeApiAccess = (enabled: boolean) =>
    act(async () => {
      const { data } = await api.put('/gateway/api-access', { enabled });
      setStatus((current) => mergeLocalStatus(current, data as GatewayStatus));
    });

  if (!status) return null;

  const checkLabel = (state: CheckState | undefined) => {
    switch (state) {
      case 'ok':
        return tDisplay('statusReady');
      case 'pending':
        return tIntegrations('statusPending');
      case 'failed':
        return t('stateFailed');
      default:
        return t('stateUnchecked');
    }
  };
  const connectionLabel = (): string => {
    switch (status.connection) {
      case 'connected':
        return tWhatsapp('state.connected');
      case 'disconnected':
        return tWhatsapp('state.disconnected');
      case 'connecting':
        return tWhatsapp('connect.connecting');
      case 'offline_mode':
        return t('connOffline');
      case 'demo':
        return t('connDemo');
      case 'secure_storage_unavailable':
        return t('connNoStorage');
      default:
        return t('connNotConfigured');
    }
  };
  const orderingLabel = {
    accepting: t('orderingAccepting'),
    paused: t('orderingPaused'),
    off: t('orderingOff'),
  }[status.ordering];

  const configured = Boolean(status.domain);
  const remote = status.remote;
  const detail =
    remote?.dns === 'failed'
      ? t('detailRecords')
      : remote?.detail === 'tls_pending'
        ? t('detailTls')
        : null;

  let body: ReactNode;
  if (!configured) {
    body = (
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <label className="block space-y-1">
          <span className="font-medium">{t('gatewayUrl')}</span>
          <input
            dir="ltr"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className={INPUT_CLASS}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="block space-y-1">
          <span className="font-medium">{t('domain')}</span>
          <input
            dir="ltr"
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            className={INPUT_CLASS}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="block text-xs text-muted-foreground">
            {t('domainHint')} {t('domainFree')}
          </span>
        </label>
        <label className="block space-y-1">
          <span className="font-medium">{t('setupCode')}</span>
          <input
            dir="ltr"
            type="password"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            className={INPUT_CLASS}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="block text-xs text-muted-foreground">{t('codeOptional')}</span>
        </label>
        <Button type="submit" disabled={busy || !url}>
          {t('connect')}
        </Button>
      </form>
    );
  } else {
    body = (
      <div className="space-y-4">
        <p dir="ltr" className="font-medium" data-testid="gateway-domain">
          {status.domain}
        </p>
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <Chip
            label={t('statusDomain')}
            value={checkLabel(remote?.dns)}
            good={remote?.dns === 'ok'}
          />
          {remote?.plan && (
            <Chip
              label={t('statusPlan')}
              value={remote.plan === 'free' ? t('planFree') : t('planPaid')}
              good={remote.plan === 'paid'}
            />
          )}
          <Chip
            label={t('statusSecure')}
            value={checkLabel(remote?.tls)}
            good={remote?.tls === 'ok'}
          />
          <Chip
            label={t('statusGateway')}
            value={connectionLabel()}
            good={status.connection === 'connected'}
          />
          <Chip
            label={t('statusContact')}
            value={
              status.last_heartbeat ? new Date(status.last_heartbeat).toLocaleTimeString() : '—'
            }
            good={status.connection === 'connected'}
          />
          <Chip
            label={t('statusOrdering')}
            value={orderingLabel}
            good={status.ordering === 'accepting'}
          />
        </dl>
        {detail && <p className="text-amber-600 dark:text-amber-400">{detail}</p>}
        {status.remote_error && (
          <p className="text-amber-600 dark:text-amber-400">
            {t((ERROR_LABELS[status.remote_error] ?? 'errGeneric') as 'errGeneric')}
          </p>
        )}
        {status.dns_instructions && remote !== null && remote.dns !== 'ok' && (
          <div className="space-y-2">
            <h3 className="font-medium">{t('dnsTitle')}</h3>
            <p className="text-xs text-muted-foreground">{t('dnsHint')}</p>
            <DnsRecord
              title={t('recordCname')}
              name={status.dns_instructions.cname.name}
              value={status.dns_instructions.cname.value}
            />
            <DnsRecord
              title={t('recordTxt')}
              name={status.dns_instructions.txt.name}
              value={status.dns_instructions.txt.value}
            />
          </div>
        )}
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium">{t('apiAccess')}</p>
            <p className="text-xs text-muted-foreground">{t('apiAccessHint')}</p>
          </div>
          <Toggle
            value={status.expose_api}
            onChange={(next) => void changeApiAccess(next)}
            label={t('apiAccess')}
            disabled={busy}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void verify()} disabled={busy}>
            {t('verify')}
          </Button>
          {confirming ? (
            <>
              <span className="self-center text-destructive">{t('disconnectConfirm')}</span>
              <Button variant="destructive" onClick={() => void disconnect()} disabled={busy}>
                {t('disconnect')}
              </Button>
              <Button variant="outline" onClick={() => setConfirming(false)}>
                {tCommon('cancel')}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setConfirming(true)} disabled={busy}>
              {t('disconnect')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <SettingsSectionCard
      as="section"
      data-setting-section="online-ordering-gateway"
      className="space-y-4 text-sm"
      data-testid="gateway-card"
    >
      <SettingsSectionHeader title={t('title')} description={t('hint')} />
      {body}
    </SettingsSectionCard>
  );
}
