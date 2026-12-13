'use client';

import { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { apiErrorMessage, type PendingProposal, type UndoableBatch } from './panel-helpers';

/** Pending proposals, undoable batches and their apply, discard and undo actions. */
export function useAiProposals() {
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const [proposals, setProposals] = useState<PendingProposal[]>([]);
  const [batches, setBatches] = useState<UndoableBatch[]>([]);
  const [selectedByProposal, setSelectedByProposal] = useState<Record<string, string[]>>({});
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { data } = await api.get('/ai/proposals');
      const nextProposals = Array.isArray(data?.proposals)
        ? (data.proposals as PendingProposal[])
        : [];
      setProposals(nextProposals);
      setBatches(Array.isArray(data?.batches) ? (data.batches as UndoableBatch[]) : []);
      setSelectedByProposal((prev) => {
        const next: Record<string, string[]> = {};
        for (const proposal of nextProposals) {
          const validIds = new Set(proposal.changes.map((c) => c.id));
          const existing = prev[proposal.id];
          next[proposal.id] = existing
            ? existing.filter((id) => validIds.has(id))
            : proposal.changes.map((c) => c.id);
        }
        return next;
      });
    } catch {
      /* ignore background refresh failure */
    }
  }, []);

  const toggleChange = useCallback((proposalId: string, changeId: string) => {
    setSelectedByProposal((prev) => {
      const current = prev[proposalId] || [];
      const next = current.includes(changeId)
        ? current.filter((id) => id !== changeId)
        : [...current, changeId];
      return { ...prev, [proposalId]: next };
    });
  }, []);

  const act = useCallback(
    async (busyId: string, request: () => Promise<unknown>, failText: string, okText?: string) => {
      if (proposalBusy) return;
      setProposalBusy(busyId);
      try {
        await request();
        if (okText) toast.success(okText);
        await refresh();
      } catch (error: unknown) {
        toast.error(apiErrorMessage(error) || failText);
      } finally {
        setProposalBusy(null);
      }
    },
    [proposalBusy, refresh],
  );

  const apply = (proposalId: string) => {
    const selectedIds = selectedByProposal[proposalId] || [];
    if (selectedIds.length === 0) return;
    void act(
      proposalId,
      () => api.post(`/ai/proposals/${encodeURIComponent(proposalId)}/apply`, { selectedIds }),
      tCommon('saveFailed'),
      tSettings('allSaved'),
    );
  };
  const discard = (proposalId: string) =>
    void act(
      proposalId,
      () => api.post(`/ai/proposals/${encodeURIComponent(proposalId)}/discard`),
      tCommon('failedToDelete'),
    );
  const undo = (batchId: string) =>
    void act(
      batchId,
      () => api.post(`/ai/batches/${encodeURIComponent(batchId)}/undo`),
      tCommon('saveFailed'),
      tSettings('allSaved'),
    );

  return {
    proposals,
    batches,
    selectedByProposal,
    proposalBusy,
    refresh,
    toggleChange,
    apply,
    discard,
    undo,
  };
}
