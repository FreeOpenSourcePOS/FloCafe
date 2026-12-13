'use client';
import { useEffect, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useCashSession, type CashSessionModel } from '@/hooks/useCashSession';
import { ShiftOpenModal } from '@/components/dashboard/ShiftOpenModal';
import { ShiftCloseModal } from '@/components/dashboard/ShiftCloseModal';

/** Shift open/close entry point outside the POS menu. Renders the caller's
 *  trigger plus the shared shift modals; the trigger closes the caller's own
 *  open shift, otherwise opens a new one. */
export function ShiftQuickAction({
  children,
}: {
  children: (trigger: () => Promise<void>, model: CashSessionModel) => ReactNode;
}) {
  const shift = useCashSession();
  const { refresh } = shift;

  // Keep the trigger label in step with shifts opened or closed elsewhere.
  useEffect(() => {
    const handleShiftChange = () => void refresh();
    window.addEventListener('flo-shift-changed', handleShiftChange);
    return () => window.removeEventListener('flo-shift-changed', handleShiftChange);
  }, [refresh]);

  const trigger = async () => {
    const result = await shift.refresh();
    if (result.status !== 'ok') return;
    if (result.error) {
      toast.error(result.error || shift.shiftLoadFailedMessage);
      return;
    }
    if (result.session) shift.setCloseModalOpen(true);
    else shift.setOpenModalOpen(true);
  };

  return (
    <>
      {children(trigger, shift)}
      <ShiftOpenModal model={shift} />
      <ShiftCloseModal model={shift} />
    </>
  );
}
