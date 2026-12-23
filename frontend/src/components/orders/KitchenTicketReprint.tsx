'use client';

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ChefHat, Loader2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { useFormatDate } from '@/hooks/useFormatDate';
import { isPrintCancelledOnTenantChangeError, usePrinterStore } from '@/hooks/usePrinter';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { groupKotBatches, selectKotItems, type KotStation } from '@/lib/printer/kot-reprint';
import {
  extractPrinterErrorMessage,
  extractPrintErrorToastOptions,
  formatKotErrorToast,
} from '@/lib/printer/warnings';
import { showPrintWarningsToast } from '@/lib/printer/warnings-toast';
import type { Order } from '@/lib/types';
import { parseDbTimestamp } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore } from '@/store/pos-settings';
import { isKotItemPending } from '@print/document';

const ALL_STATIONS = 'all';

/** Reprints a lost kitchen or bar ticket for an order, by station and by items sent. */
export default function KitchenTicketReprint({ order }: { order: Order }) {
  const t = useTranslations('orders');
  const kotPrintingEnabled = usePosSettingsStore((s) => s.kotPrintingEnabled);
  const canPrint = useAuthStore((s) => tenantCan(s.currentTenant, 'printing.execute'));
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
      {loaded && <ReprintDialog {...loaded} onClose={() => setLoaded(null)} />}
    </>
  );
}

function ReprintDialog({
  order,
  stations,
  onClose,
}: {
  order: Order;
  stations: KotStation[];
  onClose: () => void;
}) {
  const t = useTranslations('orders');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const { formatTime } = useFormatDate();
  const printKot = usePrinterStore((s) => s.printKot);
  const [stationIndex, setStationIndex] = useState(ALL_STATIONS);
  const [printing, setPrinting] = useState(false);
  const items = useMemo(() => selectKotItems(order.items, true) ?? [], [order.items]);
  // Items that already left the kitchen can be reprinted, but only when staff pick them.
  const [picked, setPicked] = useState<ReadonlySet<number>>(
    () => new Set(items.filter((item) => isKotItemPending(item.status)).map((item) => item.id)),
  );

  const station = stationIndex === ALL_STATIONS ? undefined : stations[Number(stationIndex)];
  const visible = station ? items.filter((item) => station.item_ids.includes(item.id)) : items;
  const batches = groupKotBatches(visible, (value) => parseDbTimestamp(value).getTime());
  const chosen = visible.filter((item) => picked.has(item.id));

  const toggle = (ids: number[], on: boolean) =>
    setPicked((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const print = async () => {
    setPrinting(true);
    try {
      const warnings = await printKot(order, {
        isReprint: true,
        items: chosen,
        stationId: station?.id,
        stationName: station?.name,
      });
      showPrintWarningsToast(warnings);
      toast.success(t('reprintKitchenDone'));
      onClose();
    } catch (error) {
      if (isPrintCancelledOnTenantChangeError(error)) return onClose();
      toast.error(
        formatKotErrorToast(
          extractPrinterErrorMessage(error),
          tPos('kotPrintFailed'),
          extractPrintErrorToastOptions(error),
        ),
      );
    } finally {
      setPrinting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !printing && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="reprint-kitchen-dialog">
        <DialogHeader>
          <DialogTitle>{t('reprintKitchenTicket')}</DialogTitle>
          <DialogDescription>{t('reprintKitchenHint')}</DialogDescription>
        </DialogHeader>
        {stations.length > 1 && (
          <div className="space-y-1.5">
            <Label htmlFor="reprint-station">{t('reprintKitchenStation')}</Label>
            <Select
              id="reprint-station"
              className="min-h-11"
              value={stationIndex}
              onChange={(event) => setStationIndex(event.target.value)}
            >
              <option value={ALL_STATIONS}>{t('reprintKitchenAllStations')}</option>
              {stations.map((entry, index) => (
                <option key={entry.id ?? 'default'} value={index}>
                  {entry.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="max-h-[50vh] space-y-3 overflow-y-auto">
          {batches.map((batch) => {
            const ids = batch.items.map((item) => item.id);
            return (
              <fieldset key={ids[0]} className="rounded-lg border border-border">
                {batches.length > 1 && (
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-border bg-muted px-3 text-sm font-semibold tabular-nums">
                    <input
                      type="checkbox"
                      className="size-5 accent-brand"
                      checked={ids.every((id) => picked.has(id))}
                      onChange={(event) => toggle(ids, event.target.checked)}
                    />
                    {t('reprintKitchenSentAt', { time: formatTime(batch.sentAt) })}
                  </label>
                )}
                {batch.items.map((item) => (
                  <label
                    key={item.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="size-5 accent-brand"
                      checked={picked.has(item.id)}
                      onChange={(event) => toggle([item.id], event.target.checked)}
                    />
                    <span className="tabular-nums">{item.quantity}×</span>
                    <span className="min-w-0 flex-1 break-words" dir="auto">
                      {formatItemHeading(item.product_name, item.variant_selection)}
                    </span>
                    {(item.status === 'ready' || item.status === 'served') && (
                      <span className="text-xs text-muted-foreground">{t(item.status)}</span>
                    )}
                  </label>
                ))}
              </fieldset>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onClose} disabled={printing}>
            {tCommon('cancel')}
          </Button>
          <Button
            className="min-h-11"
            onClick={() => void print()}
            disabled={printing || chosen.length === 0}
          >
            {printing && <Loader2 size={14} className="animate-spin" />}
            {tCommon('reprint')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
