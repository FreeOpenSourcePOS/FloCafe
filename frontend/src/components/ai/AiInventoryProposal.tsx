'use client';

import { useTranslations } from 'use-intl';
import type { AiConfirmationPreview } from '@shared/ai-confirmations';
import { useFormatNumber } from '@/hooks/useFormatNumber';

type Preview = Extract<AiConfirmationPreview, { kind: 'inventory.propose' }>;

function Badge({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded border border-brand px-1 text-[10px] font-medium text-brand">
      {children}
    </span>
  );
}

/** Supplies and recipes the assistant suggests; estimated figures carry a visible badge. */
export function InventoryProposalBody({ preview }: { preview: Preview }) {
  const t = useTranslations('ai');
  const number = useFormatNumber();
  return (
    <>
      <p className="text-muted-foreground">{t('confirmProposeIntro')}</p>
      {preview.supplies.length > 0 && (
        <section>
          <h4 className="font-medium">{t('confirmProposeSupplies')}</h4>
          <ul className="space-y-0.5">
            {preview.supplies.map((supply) => (
              <li key={supply.name} className="flex flex-wrap items-baseline gap-x-2">
                <span className="min-w-0 truncate">
                  {supply.name} ({supply.baseUnit})
                </span>
                {supply.lowStockThreshold !== null && (
                  <>
                    <span className="tabular-nums text-muted-foreground">
                      {t('confirmReorderLevel', {
                        qty: number(supply.lowStockThreshold),
                        unit: supply.baseUnit,
                      })}
                    </span>
                    <Badge>{t('confirmSuggested')}</Badge>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview.recipes.length > 0 && (
        <section>
          <h4 className="font-medium">{t('confirmProposeRecipes')}</h4>
          <ul className="space-y-1">
            {preview.recipes.map((recipe) => (
              <li key={recipe.product}>
                <p className="font-medium">{recipe.product}</p>
                <ul className="space-y-0.5 ps-3">
                  {recipe.lines.map((line) => (
                    <li key={line.supply} className="flex flex-wrap items-baseline gap-x-2">
                      <span className="tabular-nums">
                        {line.quantity === null
                          ? line.supply
                          : `${number(line.quantity)} ${line.unit} ${line.supply}`}
                      </span>
                      {line.suggested && <Badge>{t('confirmSuggested')}</Badge>}
                      {line.newSupply && line.quantity !== null && (
                        <Badge>{t('confirmNewSupply')}</Badge>
                      )}
                      {line.quantity === null && (
                        <span className="text-muted-foreground">{t('confirmQuantityBlank')}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview.skippedExisting.length > 0 && (
        <p className="text-muted-foreground">
          {t('confirmSkippedExisting', { names: preview.skippedExisting.join(', ') })}
        </p>
      )}
    </>
  );
}
