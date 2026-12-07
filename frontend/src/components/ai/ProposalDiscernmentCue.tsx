'use client';

import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { AiProposalChange } from '@shared/ai';
import { isConsequentialProposal } from './recipes';

type ProposalDiscernmentCueProps = {
  changes: readonly AiProposalChange[];
};

export function ProposalDiscernmentCue({ changes }: ProposalDiscernmentCueProps) {
  const t = useTranslations('ai');

  if (!isConsequentialProposal(changes)) return null;

  return (
    <div
      data-testid="ai-proposal-discernment"
      className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-start text-[11px] leading-relaxed text-foreground"
    >
      <div className="flex items-center gap-1.5 font-medium">
        <ShieldCheck
          size={13}
          aria-hidden="true"
          className="shrink-0 text-amber-600 dark:text-amber-400"
        />
        <span>{t('discernmentTitle')}</span>
      </div>
      <ul className="mt-1 list-disc space-y-0.5 ps-4 text-muted-foreground">
        <li>{t('discernmentCheckPrices')}</li>
        <li>{t('discernmentCheckAllergens')}</li>
        <li>{t('discernmentCheckCopy')}</li>
      </ul>
    </div>
  );
}
