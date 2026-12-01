'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { CLEAR_CATALOG_PHRASE, type RemovalBlocker } from '@shared/removal';
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

type Impact = { allowed: boolean; blockers: RemovalBlocker[] };

/** Empties the menu while nothing has been sold. */
export function ClearCatalogButton({ onCleared }: { onCleared: () => void }) {
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [typed, setTyped] = useState('');
  const [pinOpen, setPinOpen] = useState(false);
  if (!tenantCan(currentTenant, 'catalog.manage')) return null;

  const close = () => {
    setImpact(null);
    setTyped('');
    setPinOpen(false);
  };

  const open = async () => {
    try {
      setImpact((await api.get('/removal/catalog/clear')).data);
    } catch {
      toast.error(tRemoval('failed'));
    }
  };

  const clear = async (pin: string) => {
    try {
      await api.post(
        '/removal/catalog/clear',
        { confirmation: typed },
        { headers: { 'x-master-pin': pin }, skipAuthRedirect: true },
      );
      toast.success(tRemoval('clearDone'));
      close();
      onCleared();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: axios.isAxiosError(error) ? error.response?.data?.error : tRemoval('failed'),
      };
    }
  };

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => void open()}>
        {tRemoval('clearButton')}
      </Button>
      <Dialog open={Boolean(impact) && !pinOpen} onOpenChange={(next) => !next && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tRemoval('clearButton')}</DialogTitle>
            <DialogDescription>{tRemoval('clearDescription')}</DialogDescription>
          </DialogHeader>
          {impact && !impact.allowed && (
            <ul className="space-y-1 rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm">
              {impact.blockers.map((blocker) => (
                <li key={blocker.key}>
                  {tRemoval(`blocker.${blocker.key}`)} ({blocker.count})
                </li>
              ))}
            </ul>
          )}
          {impact?.allowed && (
            <div className="space-y-1">
              <Label htmlFor="clear-catalog-phrase">
                {tRemoval('typeToConfirm', { name: CLEAR_CATALOG_PHRASE })}
              </Label>
              <Input
                id="clear-catalog-phrase"
                dir="ltr"
                autoComplete="off"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {tCommon('cancel')}
            </Button>
            {impact?.allowed && (
              <Button
                variant="destructive"
                disabled={typed !== CLEAR_CATALOG_PHRASE}
                onClick={() => setPinOpen(true)}
              >
                {tRemoval('clearButton')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MasterPinPrompt
        open={pinOpen}
        mode="verify"
        title={tRemoval('clearButton')}
        description={tRemoval('clearDescription')}
        onCancel={close}
        onSubmit={clear}
      />
    </>
  );
}
