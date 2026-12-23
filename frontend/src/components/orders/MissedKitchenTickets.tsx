'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2, TriangleAlert, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import type { MissedKitchenTicketsState } from '@/hooks/useMissedKitchenTickets';
import {
  extractPrinterErrorMessage,
  extractPrintErrorToastOptions,
  formatKotErrorToast,
} from '@/lib/printer/warnings';

/** Stays on screen until every kitchen ticket that did not print is printed or dismissed. */
export function MissedKitchenTickets({ state }: { state: MissedKitchenTicketsState }) {
  const t = useTranslations('orders');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const tSounds = useTranslations('sounds');
  const [busy, setBusy] = useState<number | null>(null);
  if (state.tickets.length === 0) return null;

  const act = async (id: number, action: 'print' | 'dismiss') => {
    setBusy(id);
    try {
      await state.act(id, action);
      if (action === 'print') toast.success(t('reprintKitchenDone'));
    } catch (error) {
      toast.error(
        formatKotErrorToast(
          extractPrinterErrorMessage(error),
          tPos('kotPrintFailed'),
          extractPrintErrorToastOptions(error),
        ),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="alert"
      data-testid="missed-kitchen-tickets"
      className="max-h-40 shrink-0 divide-y divide-destructive/20 overflow-y-auto border-b border-destructive/30 bg-destructive/10 text-foreground"
    >
      {state.tickets.map((ticket) => (
        <div key={ticket.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5">
          <TriangleAlert size={18} className="shrink-0 text-destructive" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold">
              {t('missedKitchenTicket')} · <Ltr>#{ticket.order_number}</Ltr> ·{' '}
              <span dir="auto">{ticket.station_name}</span>
            </p>
            <p className="text-xs">
              {ticket.may_have_printed
                ? t('missedKitchenPartial')
                : ticket.retrying
                  ? t('missedKitchenRetrying')
                  : t('missedKitchenCheck')}
            </p>
          </div>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy !== null}
            onClick={() => void act(ticket.id, 'print')}
          >
            {busy === ticket.id && <Loader2 size={14} className="animate-spin" />}
            {tCommon('reprint')}
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 min-w-11"
            aria-label={tSounds('dismiss')}
            title={tSounds('dismiss')}
            disabled={busy !== null}
            onClick={() => void act(ticket.id, 'dismiss')}
          >
            <X size={18} />
          </Button>
        </div>
      ))}
    </div>
  );
}
