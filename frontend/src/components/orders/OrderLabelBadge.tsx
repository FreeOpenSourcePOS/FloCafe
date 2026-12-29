import { Tag } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';

/** The order's temporary label; renders nothing without one. */
export function OrderLabelBadge({ label }: { label?: string | null }) {
  const t = useTranslations('pos');
  if (!label) return null;
  return (
    <Badge
      variant="outline"
      title={t('orderLabel')}
      data-testid="order-label-badge"
      className="max-w-full gap-1 border-brand bg-brand-light text-sm font-bold text-brand"
    >
      <Tag size={13} className="shrink-0" aria-label={t('orderLabel')} />
      <span dir="auto" className="min-w-0 break-all whitespace-normal">
        {label}
      </span>
    </Badge>
  );
}
