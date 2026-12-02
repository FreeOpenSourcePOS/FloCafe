'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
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
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';

export function AuditPruneDialog({
  open,
  onClose,
  onPruned,
}: {
  open: boolean;
  onClose: () => void;
  onPruned: () => void;
}) {
  const t = useTranslations('audit');
  const tCommon = useTranslations('common');
  const [months, setMonths] = useState('12');
  const [confirming, setConfirming] = useState(false);
  const valid = /^\d{1,4}$/.test(months) && Number(months) >= 1;

  const close = () => {
    setConfirming(false);
    onClose();
  };

  const prune = async (pin: string) => {
    try {
      const { data } = await api.post(
        '/audit/prune',
        { older_than_months: Number(months) },
        { headers: { 'x-master-pin': pin }, skipAuthRedirect: true },
      );
      toast.success(
        data.pruned > 0
          ? t('pruneDone', { count: data.pruned, path: data.archivePath })
          : t('pruneNothing'),
        { duration: 10_000 },
      );
      close();
      onPruned();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: axios.isAxiosError(error) ? error.response?.data?.error : tCommon('somethingWrong'),
      };
    }
  };

  return (
    <>
      <Dialog open={open && !confirming} onOpenChange={(next) => !next && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('prune')}</DialogTitle>
            <DialogDescription>{t('pruneDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="audit-prune-months">{t('pruneMonths')}</Label>
            <Input
              id="audit-prune-months"
              type="number"
              min={1}
              value={months}
              onChange={(event) => setMonths(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" disabled={!valid} onClick={() => setConfirming(true)}>
              {tCommon('continue')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MasterPinPrompt
        open={open && confirming}
        mode="verify"
        title={t('prune')}
        description={t('pruneDescription')}
        onCancel={close}
        onSubmit={prune}
      />
    </>
  );
}
