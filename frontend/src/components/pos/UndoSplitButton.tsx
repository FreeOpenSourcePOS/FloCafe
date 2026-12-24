'use client';

import { useState } from 'react';
import { Loader2, Undo2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import type { Bill } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { isSettledCheck } from '../../../../shared/split-check';

/** Merges unpaid split checks back into one bill; hidden once any check has a payment. */
export default function UndoSplitButton({
  splitBills,
  onUndone,
  disabled = false,
  className,
}: {
  splitBills: Bill[];
  onUndone: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('pos');
  const currentTenant = useAuthStore((state) => state.currentTenant);
  const { confirm, ConfirmDialog } = useConfirm();
  const [undoing, setUndoing] = useState(false);

  if (
    splitBills.length === 0 ||
    splitBills.some(isSettledCheck) ||
    !tenantCan(currentTenant, 'bills.generate')
  )
    return null;

  const handleUndo = async () => {
    if (!(await confirm(t('undoSplitConfirm'), { title: t('undoSplit') }))) return;
    setUndoing(true);
    try {
      await api.post(`/bills/${splitBills[0].id}/undo-split`);
    } catch {
      toast.error(t('undoSplitFailed'));
    } finally {
      setUndoing(false);
      // A refused undo means the checks changed elsewhere, so reload either way.
      onUndone();
    }
  };

  return (
    <>
      <Button
        variant="outline"
        onClick={handleUndo}
        disabled={disabled || undoing}
        className={cn(
          'touch-target w-full shrink-0 rounded-xl bg-card dark:border-white/10',
          className,
        )}
      >
        {undoing ? (
          <Loader2 size={15} className="me-2 animate-spin" />
        ) : (
          <Undo2 size={15} className="me-2 rtl:-scale-x-100" />
        )}
        {t('undoSplit')}
      </Button>
      {ConfirmDialog}
    </>
  );
}
