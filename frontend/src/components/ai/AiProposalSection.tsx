'use client';

import { Check, RotateCcw } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { ProposalDiscernmentCue } from './ProposalDiscernmentCue';
import type { PendingProposal, UndoableBatch } from './panel-helpers';
import { ProposalChangeRow, changeSummary } from './ProposalChangeRow';

type AiProposalSectionProps = {
  proposals: readonly PendingProposal[];
  batches: readonly UndoableBatch[];
  selectedByProposal: Readonly<Record<string, string[]>>;
  proposalBusy: string | null;
  onToggleChange: (proposalId: string, changeId: string) => void;
  onApplyProposal: (proposalId: string) => void;
  onDiscardProposal: (proposalId: string) => void;
  onUndoBatch: (batchId: string) => void;
};

export function AiProposalSection({
  proposals,
  batches,
  selectedByProposal,
  proposalBusy,
  onToggleChange,
  onApplyProposal,
  onDiscardProposal,
  onUndoBatch,
}: AiProposalSectionProps) {
  const t = useTranslations('ai');
  const tPos = useTranslations('pos');
  const tSettings = useTranslations('settings');

  return (
    <>
      {proposals.map((proposal) => {
        const selectedIds = selectedByProposal[proposal.id] || [];
        const isProposalBusy = proposalBusy === proposal.id;
        return (
          <section
            key={proposal.id}
            data-testid="ai-proposal-card"
            className="space-y-2 rounded-xl border border-border bg-background p-3 text-xs"
          >
            <div className="font-semibold">{proposal.modelId}</div>
            <ul className="space-y-1.5">
              {proposal.changes.map((change) => (
                <li key={change.id} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(change.id)}
                    onChange={() => onToggleChange(proposal.id, change.id)}
                    aria-label={changeSummary(t, change)}
                  />
                  <ProposalChangeRow change={change} />
                </li>
              ))}
            </ul>
            <ProposalDiscernmentCue changes={proposal.changes} />
            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                disabled={isProposalBusy || selectedIds.length === 0}
                onClick={() => onApplyProposal(proposal.id)}
              >
                <Check size={14} className="me-1" />
                {tPos('applyCharge')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isProposalBusy}
                onClick={() => onDiscardProposal(proposal.id)}
              >
                {tSettings('discard')}
              </Button>
            </div>
          </section>
        );
      })}

      {batches.map((batch) => (
        <div
          key={batch.id}
          data-testid="ai-batch-undo-card"
          className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 p-2.5 text-xs"
        >
          <span className="truncate">
            {batch.changes.map((change) => changeSummary(t, change)).join(', ')}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={proposalBusy === batch.id}
            onClick={() => onUndoBatch(batch.id)}
          >
            <RotateCcw size={13} className="me-1" />
            {t('proposalUndo')}
          </Button>
        </div>
      ))}
    </>
  );
}
