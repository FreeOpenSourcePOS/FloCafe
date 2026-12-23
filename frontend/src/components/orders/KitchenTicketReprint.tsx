'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { ChefHat, Loader2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { KitchenTicketReprintDialog } from './KitchenTicketReprintDialog';
import { useFormatDate } from '@/hooks/useFormatDate';
import { isPrintCancelledOnTenantChangeError, usePrinterStore } from '@/hooks/usePrinter';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { selectKotItems, type KotStation } from '@/lib/printer/kot-reprint';
import type { Order } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore } from '@/store/pos-settings';

/** Reprints a lost kitchen or bar ticket for an order, by station and by items sent. */
export default function KitchenTicketReprint({ order }: { order: Order }) {
  const t = useTranslations('orders');
  const kotPrintingEnabled = usePosSettingsStore((s) => s.kotPrintingEnabled);
  const canPrint = useAuthStore((s) => tenantCan(s.currentTenant, 'printing.execute'));
  const { formatTime } = useFormatDate();
  const printKot = usePrinterStore((s) => s.printKot);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<{ order: Order; stations: KotStation[] } | null>(null);

  const released = !order.release_status || order.release_status === 'released';
  const hasItems = !order.items || (selectKotItems(order.items, true)?.length ?? 0) > 0;
  if (!kotPrintingEnabled || !canPrint || !released || order.status === 'cancelled' || !hasItems) {
    return null;
  }

  const open = async () => {
    setLoading(true);
    try {
      const [fresh, routing] = await Promise.all([
        api.get<{ order: Order }>(`/orders/${order.id}`),
        api.get<{ stations: KotStation[] }>(`/printers/kot-stations/${order.id}`),
      ]);
      setLoaded({ order: fresh.data.order, stations: routing.data.stations });
    } catch {
      toast.error(t('reprintKitchenLoadFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        onClick={() => void open()}
        disabled={loading}
        data-testid="reprint-kitchen-ticket"
        className="mt-2 min-h-11 h-auto w-full shrink-0 whitespace-normal border-border py-2 text-center text-xs font-semibold text-foreground hover:bg-muted"
      >
        {loading ? (
          <Loader2 size={15} className="me-1.5 animate-spin" />
        ) : (
          <ChefHat size={15} className="me-1.5 text-muted-foreground" />
        )}
        {t('reprintKitchenTicket')}
      </Button>
      {loaded && (
        <KitchenTicketReprintDialog
          items={selectKotItems(loaded.order.items, true) ?? []}
          stations={loaded.stations}
          formatTime={formatTime}
          print={async (items, station) => {
            const ids = new Set(items.map((item) => item.id));
            try {
              return await printKot(loaded.order, {
                isReprint: true,
                items: loaded.order.items?.filter((item) => ids.has(item.id)),
                stationId: station?.id,
                stationName: station?.name,
              });
            } catch (error) {
              if (isPrintCancelledOnTenantChangeError(error)) return undefined;
              throw error;
            }
          }}
          onClose={() => setLoaded(null)}
        />
      )}
    </>
  );
}
