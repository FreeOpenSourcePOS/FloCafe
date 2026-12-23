'use client';

import { useTranslations } from 'use-intl';
import { ApproverSelect } from '@/components/ApproverSelect';
import type { useManagerApprovers } from '@/hooks/useManagerApprovers';

/** The manager and PIN that approve a manual discount. */
export function DiscountApprovalFields({
  id,
  approvers,
  approverId,
  onApproverChange,
  pin,
  onPinChange,
  disabled,
}: {
  id: string;
  approvers: ReturnType<typeof useManagerApprovers>;
  approverId: string | null;
  onApproverChange: (id: string) => void;
  pin: string;
  onPinChange: (pin: string) => void;
  disabled: boolean;
}) {
  const t = useTranslations('pos');
  return (
    <div className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/8 p-2.5 dark:border-amber-400/30 dark:bg-amber-500/10">
      <ApproverSelect
        id={id}
        approvers={approvers.approvers}
        selectedApproverId={approverId ?? approvers.selectedApproverId}
        onSelectApprover={(next) => {
          onApproverChange(next);
          onPinChange('');
        }}
        loading={approvers.loading}
        loadFailed={approvers.loadFailed}
        disabled={disabled}
      />
      <input
        type="password"
        value={pin}
        disabled={disabled}
        onChange={(e) => onPinChange(e.target.value)}
        placeholder={t('managerPin')}
        maxLength={6}
        className="min-h-11 w-full rounded-lg border border-amber-500/40 bg-card px-3 py-2 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:bg-muted"
      />
    </div>
  );
}
