'use client';

import { useTranslations } from 'use-intl';
import type { FelCheckoutProblem } from '@/lib/fel';

/** Checkout FEL choice: invoice here (with the customer's NIT) or invoiced on the SAT portal. */
export function FelCheckoutFields({
  nitInputId,
  nit,
  onNitChange,
  external,
  onExternalChange,
  disabled,
  problem,
}: {
  nitInputId: string;
  nit: string;
  onNitChange: (value: string) => void;
  external: boolean;
  onExternalChange: (external: boolean) => void;
  disabled: boolean;
  /** Why the typed NIT/CUI blocks checkout, if it does. */
  problem: FelCheckoutProblem | null;
}) {
  const tFel = useTranslations('fel');
  const option = (value: boolean, testId: string, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={external === value}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onExternalChange(value)}
      className={`min-h-9 flex-1 rounded-lg border px-2 py-1.5 text-xs font-medium disabled:opacity-60 ${external === value ? 'border-brand bg-brand/10 text-brand' : 'border-border text-muted-foreground'}`}
    >
      {label}
    </button>
  );
  return (
    <div className="shrink-0 space-y-1">
      <div
        role="radiogroup"
        aria-label={tFel('statusLabel')}
        data-testid="fel-invoice-choice"
        className="flex gap-2"
      >
        {option(false, 'fel-invoice-here', tFel('invoiceHere'))}
        {option(true, 'fel-invoice-external', tFel('invoicedExternally'))}
      </div>
      {external ? (
        <p className="text-xs text-muted-foreground">{tFel('externalHint')}</p>
      ) : (
        <>
          <label htmlFor={nitInputId} className="block text-xs font-medium text-muted-foreground">
            {tFel('nitPaymentLabel')}
          </label>
          <input
            id={nitInputId}
            data-testid="fel-nit-input"
            value={nit}
            maxLength={20}
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => onNitChange(event.target.value)}
            className="min-h-10 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-60"
          />
          {problem && (
            <p
              data-testid={
                problem === 'nit_required' ? 'fel-nit-required-hint' : 'fel-nit-invalid-hint'
              }
              className="text-xs font-medium text-red-600 dark:text-red-400"
            >
              {problem === 'nit_required'
                ? tFel('nitRequiredHint')
                : tFel(
                    problem === 'invalid_cui' ? 'errors.fel_invalid_cui' : 'errors.fel_invalid_nit',
                  )}
            </p>
          )}
        </>
      )}
    </div>
  );
}
