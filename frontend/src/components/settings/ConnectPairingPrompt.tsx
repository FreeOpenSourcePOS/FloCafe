'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Loader2 } from 'lucide-react';
import type { ConnectStatus } from '@shared/connect-protocol';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { isPairingActive, useConnectStore } from '@/store/connect';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const POLL_MS = 2000;

/**
 * Mounted once for the whole signed-in app so a pairing request is seen on any screen.
 * It asks for the status only while a code is shown or a phone is waiting.
 */
export default function ConnectPairingPrompt() {
  const tc = useTranslations('connect');
  const allowed = useAuthStore((s) => tenantCan(s.currentTenant, 'mobile-access.manage'));
  const status = useConnectStore((s) => s.status);
  const setStatus = useConnectStore((s) => s.setStatus);
  const refresh = useConnectStore((s) => s.refresh);
  const stale = useConnectStore((s) => s.stale);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const polling = allowed && isPairingActive(status);

  useEffect(() => {
    if (!polling) return;
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [polling, refresh]);

  if (!allowed) return null;
  const attempt = status?.attempt ?? null;

  const decide = async (approve: boolean) => {
    if (!attempt || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post<ConnectStatus>('/connect/pairing/decision', {
        attempt_id: attempt.attempt_id,
        approve,
      });
      setStatus(data);
    } catch {
      toast.error(tc('errors.action'));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={attempt !== null && dismissed !== attempt.attempt_id}
      onOpenChange={(open) => {
        if (!open && stale && attempt) setDismissed(attempt.attempt_id);
      }}
    >
      <DialogContent
        showCloseButton={stale}
        onEscapeKeyDown={(event) => {
          if (!stale) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (!stale) event.preventDefault();
        }}
        data-testid="connect-pairing-prompt"
      >
        <DialogHeader>
          <DialogTitle>{tc('request.title')}</DialogTitle>
          <DialogDescription>
            {attempt
              ? tc('request.from', {
                  name: attempt.device_name,
                  platform: attempt.platform,
                })
              : ''}
          </DialogDescription>
        </DialogHeader>
        {attempt?.sas ? (
          <div className="space-y-2 text-center">
            <p
              className="font-mono text-4xl font-bold tracking-[0.3em] text-foreground"
              data-testid="connect-pairing-number"
            >
              <Ltr>{attempt.sas}</Ltr>
            </p>
            <p className="text-sm text-muted-foreground">{tc('request.compare')}</p>
          </div>
        ) : (
          <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={16} className="animate-spin" />
            {tc('request.waiting')}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void decide(false)}>
            {tc('request.reject')}
          </Button>
          <Button
            disabled={busy || !attempt?.sas}
            onClick={() => void decide(true)}
            data-testid="connect-pairing-approve"
          >
            {tc('request.approve')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
