'use client';

import {
  ArrowDownCircle,
  ArrowUpCircle,
  ClipboardList,
  Edit,
  PackageMinus,
  Scale,
  Utensils,
} from 'lucide-react';
import { useTranslations } from 'use-intl';

const TYPES = {
  receive: [ArrowUpCircle, 'receive'],
  count: [Scale, 'count'],
  adjustment: [Edit, 'adjustment'],
  waste: [PackageMinus, 'waste'],
  consumption: [Utensils, 'consumption'],
  recipe_depletion: [ArrowDownCircle, 'recipeDepletion'],
  recipe_restore: [ArrowUpCircle, 'recipeRestore'],
} as const;

export function SupplyMovementType({ type }: { type: string }) {
  const t = useTranslations('inventory');
  const [Icon, key] = TYPES[type as keyof typeof TYPES] ?? [ClipboardList, null];
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon size={14} className="text-muted-foreground" />
      {key ? t(key) : type}
    </span>
  );
}
