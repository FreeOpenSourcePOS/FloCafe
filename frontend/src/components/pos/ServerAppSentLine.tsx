import { Bell, CheckCircle2, Circle, Flame } from 'lucide-react';
import { useTranslations, type AppConfig } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { isUnchargedItem } from '@/lib/server-app-line-totals';

type ServerAppKey = keyof AppConfig['Messages']['serverApp'];

function itemStatusIcon(status: string, t: (key: ServerAppKey) => string) {
  if (status === 'preparing')
    return (
      <Flame
        size={15}
        className="text-orange-500 dark:text-orange-400"
        aria-label={t('statusPreparing')}
      />
    );
  if (status === 'ready')
    return (
      <Bell
        size={15}
        className="text-emerald-600 dark:text-emerald-400"
        aria-label={t('statusReady')}
      />
    );
  if (status === 'served')
    return (
      <CheckCircle2
        size={15}
        className="text-blue-600 dark:text-blue-400"
        aria-label={t('statusServed')}
      />
    );
  return (
    <Circle
      size={15}
      className="text-gray-400 dark:text-gray-500"
      aria-label={t('statusWaiting')}
    />
  );
}

/** A line already sent to the kitchen, priced with the server's own amount. */
export default function ServerAppSentLine({
  item,
  formatPrice,
}: {
  item: {
    product_name: string;
    quantity: number;
    status: string;
    variant_selection?: unknown;
    total?: number;
  };
  formatPrice: (amount: number) => string;
}) {
  const t = useTranslations('serverApp');
  const uncharged = isUnchargedItem(item.status);
  return (
    <div className="flex items-center gap-2 text-sm">
      {itemStatusIcon(item.status, t)}
      <span
        className={`min-w-0 flex-1 truncate ${uncharged ? 'text-muted-foreground line-through' : ''}`}
      >
        <Ltr>{item.quantity}</Ltr> x {formatItemHeading(item.product_name, item.variant_selection)}
      </span>
      {item.total != null && !uncharged && (
        <span className="shrink-0 tabular-nums" data-testid="server-app-sent-total">
          <Ltr>{formatPrice(item.total)}</Ltr>
        </span>
      )}
    </div>
  );
}
