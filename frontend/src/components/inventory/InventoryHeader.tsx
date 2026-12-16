'use client';

import { useState } from 'react';
import { FileSpreadsheet, Plus } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { InventoryCsvDialog } from '@/components/inventory/InventoryCsvDialog';
import { Button } from '@/components/ui/button';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

/** Title and per-tab actions of the Inventory page, including the CSV import and export. */
export function InventoryHeader({
  tab,
  onAddSupply,
  onAddRecipe,
  onChanged,
}: {
  tab: string;
  onAddSupply: () => void;
  onAddRecipe: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations('inventory');
  const tNav = useTranslations('nav');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [showCsv, setShowCsv] = useState(false);
  const csvKind = tab === 'supplies' || tab === 'recipes' ? tab : null;

  return (
    <div className="mb-6 flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-bold text-foreground">{tNav('inventory')}</h1>
      <div className="flex flex-wrap items-center gap-2">
        {csvKind && tenantCan(currentTenant, 'catalog.import-export') && (
          <Button variant="outline" onClick={() => setShowCsv(true)}>
            <FileSpreadsheet size={16} className="me-1" /> CSV
          </Button>
        )}
        {tab === 'supplies' && (
          <Button data-tour="inventory-add-supply" onClick={onAddSupply}>
            <Plus size={16} className="me-1" /> {t('addSupply')}
          </Button>
        )}
        {tab === 'recipes' && (
          <Button onClick={onAddRecipe}>
            <Plus size={16} className="me-1" /> {t('addRecipe')}
          </Button>
        )}
      </div>
      {showCsv && csvKind && (
        <InventoryCsvDialog
          kind={csvKind}
          onClose={() => setShowCsv(false)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}
