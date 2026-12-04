'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { DemoSeedKind, DemoStatus } from '@shared/demo';
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import api from '@/lib/api';
import { clearDemoOnboardingState } from '@/lib/onboarding';

const SEED_LABELS = { copy: 'seedCopy', sample: 'seedSample', resume: 'seedResume' } as const;

export default function DemoSettingsTab({ isActive }: { isActive: boolean }) {
  const tDemo = useTranslations('demo');
  const { confirm, ConfirmDialog } = useConfirm();
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [seed, setSeed] = useState<DemoSeedKind>('copy');
  const [history, setHistory] = useState(true);
  const [agreed, setAgreed] = useState(false);
  const [pinFor, setPinFor] = useState<'enter' | 'delete' | null>(null);
  const [restarting, setRestarting] = useState(false);

  const load = useCallback(
    () =>
      api
        .get('/demo/status')
        .then(({ data }) => {
          setStatus(data);
          if (!data.has_demo_data) {
            setSeed((current) => (current === 'resume' ? 'copy' : current));
          }
        })
        .catch(() => toast.error(tDemo('failed'))),
    [tDemo],
  );

  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);

  const effectiveSeed: DemoSeedKind = seed === 'resume' && !status?.has_demo_data ? 'copy' : seed;

  const send = async (action: 'enter' | 'exit' | 'reset' | 'delete', pin?: string) => {
    try {
      const { data } = await api.post(
        `/demo/${action}`,
        action === 'enter'
          ? { seed: effectiveSeed, history: effectiveSeed !== 'resume' && history, confirm: true }
          : {},
        pin ? { headers: { 'x-master-pin': pin }, skipAuthRedirect: true } : undefined,
      );
      if (action !== 'enter') {
        clearDemoOnboardingState();
      }
      setPinFor(null);
      if (data.restarting) setRestarting(true);
      else {
        toast.success(tDemo('deleted'));
        await load();
      }
      return { success: true };
    } catch (error) {
      const body = axios.isAxiosError(error) ? error.response?.data : undefined;
      if (body?.blockers) {
        setPinFor(null);
        await load();
        return { success: true };
      }
      if (!pin) toast.error(body?.error ?? tDemo('failed'));
      return { success: false, error: body?.error ?? tDemo('failed') };
    }
  };

  const confirmed = async (action: 'reset' | 'delete') => {
    const accepted = await confirm(tDemo(action === 'reset' ? 'resetConfirm' : 'deleteConfirm'), {
      destructive: true,
    });
    if (accepted) await send(action);
  };

  const blockers = status?.blockers;
  const blocked = Boolean(blockers?.open_shifts.length || blockers?.active_orders.length);
  const choices: DemoSeedKind[] = status?.has_demo_data
    ? ['copy', 'sample', 'resume']
    : ['copy', 'sample'];

  return (
    <SettingsTabShell>
      <div className="space-y-4 rounded-xl border border-border bg-card p-6 text-sm">
        <div>
          <h2 className="font-semibold text-foreground">{tDemo('title')}</h2>
          <p className="text-muted-foreground">{tDemo('description')}</p>
        </div>

        {restarting && (
          <p role="status" className="font-medium">
            {tDemo('restarting')}
          </p>
        )}
        {status && !status.supported && <p>{tDemo('unsupported')}</p>}

        {status && !status.demo && !restarting && (
          <>
            {blocked && (
              <div className="rounded-lg border border-amber-500 bg-amber-500/10 p-3">
                <p className="font-medium">{tDemo('blocked')}</p>
                <ul>
                  {blockers!.open_shifts.map((shift) => (
                    <li key={shift.id}>{tDemo('openShift', { name: shift.opened_by })}</li>
                  ))}
                  {blockers!.active_orders.map((order) => (
                    <li key={order.id}>{tDemo('activeOrder', { number: order.order_number })}</li>
                  ))}
                </ul>
              </div>
            )}
            <fieldset className="space-y-2">
              <legend className="font-medium">{tDemo('seedLabel')}</legend>
              {choices.map((choice) => (
                <label key={choice} className="flex min-h-9 items-center gap-2">
                  <input
                    type="radio"
                    name="demo-seed"
                    checked={effectiveSeed === choice}
                    onChange={() => setSeed(choice)}
                  />
                  {tDemo(SEED_LABELS[choice])}
                </label>
              ))}
              {effectiveSeed !== 'resume' && (
                <label className="flex min-h-9 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={history}
                    onChange={(event) => setHistory(event.target.checked)}
                  />
                  {tDemo('history')}
                </label>
              )}
            </fieldset>
            <label className="flex min-h-11 items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
              />
              {tDemo('confirm')}
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!status.supported || blocked || !agreed}
                onClick={() => setPinFor('enter')}
              >
                {tDemo('start')}
              </Button>
              {status.has_demo_data && (
                <Button variant="outline" onClick={() => setPinFor('delete')}>
                  {tDemo('delete')}
                </Button>
              )}
            </div>
          </>
        )}

        {status?.demo && !restarting && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={!status.supported} onClick={() => void send('exit')}>
              {tDemo('exit')}
            </Button>
            <Button
              variant="outline"
              disabled={!status.supported}
              onClick={() => void confirmed('reset')}
            >
              {tDemo('reset')}
            </Button>
            <Button
              variant="destructive"
              disabled={!status.supported}
              onClick={() => void confirmed('delete')}
            >
              {tDemo('delete')}
            </Button>
          </div>
        )}
      </div>
      <MasterPinPrompt
        open={pinFor !== null}
        mode="verify"
        title={tDemo(pinFor === 'delete' ? 'delete' : 'start')}
        description={tDemo(pinFor === 'delete' ? 'deleteConfirm' : 'confirm')}
        onCancel={() => setPinFor(null)}
        onSubmit={(pin) => send(pinFor ?? 'enter', pin)}
      />
      {ConfirmDialog}
    </SettingsTabShell>
  );
}
