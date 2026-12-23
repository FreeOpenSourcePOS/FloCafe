import { create } from 'zustand';
import type { McpApprovalView } from '@shared/ai-mcp';
import api from '@/lib/api';
import { onSessionBoundary } from './session-events';

type AgentRequestState = {
  /** False until the local MCP server is switched on. */
  enabled: boolean;
  requests: McpApprovalView[] | null;
  refresh: () => Promise<void>;
  clear: () => void;
};

let generation = 0;

/** Requests outside agents left for this person: the sidebar shows how many, the page shows each. */
export const useAgentRequestStore = create<AgentRequestState>((set) => ({
  enabled: false,
  requests: null,
  refresh: async () => {
    const current = (generation += 1);
    try {
      const { data } = await api.get('/ai/mcp/approvals', { timeout: 15_000 });
      if (current === generation) set({ enabled: data.enabled, requests: data.approvals });
    } catch {
      // A failed poll keeps the last list; the next one corrects it.
    }
  },
  clear: () => {
    generation += 1;
    set({ enabled: false, requests: null });
  },
}));

onSessionBoundary(() => {
  useAgentRequestStore.getState().clear();
});
