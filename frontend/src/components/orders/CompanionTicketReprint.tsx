'use client';

import { useEffect, useRef, useState } from 'react';
import type { AxiosInstance } from 'axios';
import toast from 'react-hot-toast';
import { ChefHat } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useMissedKitchenTickets } from '@/hooks/useMissedKitchenTickets';
import { formatDateForTenant } from '@/lib/countries';
import type { KotReprintItem, KotStation } from '@/lib/printer/kot-reprint';
import type { PrintWarning } from '@/lib/printer/warnings';
import { parseDbTimestamp } from '@/lib/utils';
import { KitchenTicketReprintDialog } from './KitchenTicketReprintDialog';
import { MissedKitchenTickets } from './MissedKitchenTickets';

type Routing = {
  stations: KotStation[];
  items: KotReprintItem[];
  country: string | null;
  timezone: string | null;
};

type Props = {
  client: AxiosInstance;
  /** Empty for the dashboard client, `/api` for standalone pages. */
  prefix: string;
  orderId: number;
  /** Offers only these items, such as the ones a kitchen display shows. */
  itemIds?: number[];
  onClose: () => void;
};

/** Kitchen ticket reprint on a companion device. The main app prints on its own printers. */
export function CompanionTicketReprint({ client, prefix, orderId, itemIds, onClose }: Props) {
  const t = useTranslations('orders');
  const locale = useLocale();
  const [routing, setRouting] = useState<Routing | null>(null);
  const latest = useRef({ itemIds, onClose, t });
  useEffect(() => {
    latest.current = { itemIds, onClose, t };
  });

  useEffect(() => {
    let stopped = false;
    client
      .get<Routing>(`${prefix}/printers/kot-stations/${orderId}`)
      .then(({ data }) => {
        if (stopped) return;
        const offered = latest.current.itemIds;
        const items = offered ? data.items.filter((item) => offered.includes(item.id)) : data.items;
        const stations = data.stations.filter((station) =>
          items.some((item) => station.item_ids.includes(item.id)),
        );
        setRouting({ ...data, items, stations });
      })
      .catch(() => {
        if (stopped) return;
        toast.error(latest.current.t('reprintKitchenLoadFailed'));
        latest.current.onClose();
      });
    return () => {
      stopped = true;
    };
  }, [client, prefix, orderId]);

  if (!routing) return null;
  return (
    <KitchenTicketReprintDialog
      items={routing.items}
      stations={routing.stations}
      formatTime={(value) =>
        value
          ? formatDateForTenant(
              parseDbTimestamp(value),
              routing.country ?? '',
              routing.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
              {},
              { hour: '2-digit', minute: '2-digit' },
              locale,
            )
          : ''
      }
      print={async (items, station) => {
        const { data } = await client.post<{ warnings?: PrintWarning[] }>(
          `${prefix}/printers/print-kot`,
          { orderId, reprint: true, itemIds: items.map((item) => item.id), stationId: station?.id },
        );
        return data.warnings ?? [];
      }}
      onClose={onClose}
    />
  );
}

/** The Server App's reprint button. */
export function ServerAppReprintButton({
  client,
  orderId,
}: {
  client: AxiosInstance;
  orderId: number;
}) {
  const t = useTranslations('orders');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        className="mt-3 min-h-11 w-full"
        data-testid="reprint-kitchen-ticket"
        onClick={() => setOpen(true)}
      >
        <ChefHat size={15} />
        {t('reprintKitchenTicket')}
      </Button>
      {open && (
        <CompanionTicketReprint
          client={client}
          prefix="/api"
          orderId={orderId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** The Server App's banner for kitchen tickets that did not print. */
export function ServerAppMissedTickets({ client }: { client: AxiosInstance }) {
  return <MissedKitchenTickets state={useMissedKitchenTickets(client, '/api')} />;
}
