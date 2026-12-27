'use client';

import { useState } from 'react';
import { AlertTriangle, Eraser } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { TEST_DATA_PURGE_PHRASE, type TestDataPurgeImpact } from '@shared/test-data-purge';
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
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
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import api from '@/lib/api';

export function ClearTestDataCard() {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const { formatDate } = useFormatDate();
  const formatNumber = useFormatNumber();
  const [impact, setImpact] = useState<TestDataPurgeImpact | null>(null);
  const [loading, setLoading] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [step, setStep] = useState<'closed' | 'confirm' | 'pin'>('closed');

  const open = async () => {
    setLoading(true);
    try {
      const { data } = await api.get<TestDataPurgeImpact>('/db-tools/purge-transactions-impact');
      setImpact(data);
      setPhrase('');
      setStep('confirm');
    } catch {
      toast.error(t('clearTestDataFailed'));
    } finally {
      setLoading(false);
    }
  };

  const submitPin = async (pin: string) => {
    try {
      const { data } = await api.post('/db-tools/purge-transactions', {
        confirmation_phrase: TEST_DATA_PURGE_PHRASE,
        master_pin: pin,
      });
      setStep('closed');
      toast.success(t('clearTestDataDone'));
      const localBackupFailed = data.localBackupFailed === true;
      if (localBackupFailed) toast.error(t('clearTestDataLocalBackupFailed'), { duration: 6000 });
      // Every open screen may still hold a deleted order or shift.
      setTimeout(() => window.location.reload(), localBackupFailed ? 6000 : 1500);
      return { success: true };
    } catch (error: unknown) {
      const message = (error as { response?: { data?: { error?: string } } }).response?.data?.error;
      return { success: false, error: message || t('clearTestDataFailed') };
    }
  };

  return (
    <SettingsSectionCard
      data-setting-section="clear-test-data"
      data-testid="clear-test-data-card"
      className="border-red-200 dark:border-red-900/60"
    >
      <SettingsSectionHeader
        icon={<Eraser size={20} className="text-red-600 dark:text-red-400" />}
        title={<span className="text-red-600 dark:text-red-400">{t('clearTestData')}</span>}
        description={t('clearTestDataDescription')}
        className="mb-4"
      />
      <Button variant="destructive" disabled={loading} onClick={() => void open()}>
        {t('clearTestData')}
      </Button>

      <Dialog open={step === 'confirm'} onOpenChange={(next) => !next && setStep('closed')}>
        <DialogContent className="sm:max-w-lg" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle size={18} />
              {t('clearTestData')}
            </DialogTitle>
            <DialogDescription className="space-y-3 pt-2 text-start">
              {impact ? (
                <span
                  data-testid="clear-test-data-counts"
                  className="block font-semibold text-foreground"
                >
                  {t('clearTestDataCounts', {
                    orders: formatNumber(impact.orders),
                    bills: formatNumber(impact.bills),
                    date: impact.first_order_at ? formatDate(impact.first_order_at) : '-',
                  })}
                </span>
              ) : null}
              <span className="block">{t('clearTestDataCleared')}</span>
              <span className="block">{t('clearTestDataKept')}</span>
              <span className="block font-medium">{t('initializeDialogBackup')}</span>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="clear-test-data-confirm">
              {t('initializeTypeConfirm', { phrase: TEST_DATA_PURGE_PHRASE })}
            </Label>
            <Input
              id="clear-test-data-confirm"
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
              placeholder={TEST_DATA_PURGE_PHRASE}
              autoComplete="off"
              autoFocus
            />
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setStep('closed')}>
              {tCommon('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={phrase !== TEST_DATA_PURGE_PHRASE}
              onClick={() => setStep('pin')}
            >
              {tCommon('continue')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MasterPinPrompt
        open={step === 'pin'}
        mode="verify"
        title={t('masterPin')}
        description={t('clearTestDataPin')}
        onCancel={() => setStep('confirm')}
        onSubmit={submitPin}
      />
    </SettingsSectionCard>
  );
}
