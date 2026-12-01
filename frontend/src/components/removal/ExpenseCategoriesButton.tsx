'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { ArchivedButton } from './ArchivedButton';
import { RemovalDialog, type RemovalTarget } from './RemovalDialog';

type Category = { id: string; name: string; is_active: number | boolean };

/** Delete or archive expense categories. Expenses themselves stay void or replace only. */
export function ExpenseCategoriesButton({
  categories,
  onChanged,
}: {
  categories: Category[];
  onChanged: () => void;
}) {
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<RemovalTarget | null>(null);
  if (!tenantCan(currentTenant, 'expenses.manage')) return null;
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {tRemoval('manageCategories')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tRemoval('manageCategories')}</DialogTitle>
            <DialogDescription>{tRemoval('hintArchive')}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {categories
              .filter((category) => Boolean(category.is_active))
              .map((category) => (
                <li
                  key={category.id}
                  className="flex items-center gap-2 rounded-lg border border-border p-3 text-sm"
                >
                  <span className="flex-1 truncate">{category.name}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setTarget({ entity: 'expense_category', id: category.id })}
                  >
                    {tCommon('delete')}
                  </Button>
                </li>
              ))}
          </ul>
          <div>
            <ArchivedButton entities={['expense_category']} onChanged={onChanged} />
          </div>
          <RemovalDialog target={target} onClose={() => setTarget(null)} onDone={onChanged} />
        </DialogContent>
      </Dialog>
    </>
  );
}
