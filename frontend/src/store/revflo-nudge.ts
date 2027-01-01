import { create } from 'zustand';
import api from '@/lib/api';

export type RevfloEligibility = { activated: boolean; show: boolean; buttonVisible: boolean };

interface RevfloNudgeStore {
  userId: string | null;
  eligibility: RevfloEligibility | null;
  /** Re-reads eligibility. A request made while one is out runs again after it. */
  refresh: (userId: string) => Promise<RevfloEligibility | null>;
}

let inFlight: Promise<RevfloEligibility | null> | null = null;
let again = false;

export const useRevfloNudgeStore = create<RevfloNudgeStore>((set, get) => ({
  userId: null,
  eligibility: null,
  refresh: (userId) => {
    if (get().userId !== userId) set({ userId, eligibility: null });
    if (inFlight) {
      again = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        again = false;
        const asked = get().userId;
        try {
          const { data } = await api.get<RevfloEligibility>('/revflo-nudge/eligibility', {
            skipAuthRedirect: true,
          });
          if (get().userId !== asked) again = true;
          else if (typeof data?.buttonVisible === 'boolean') set({ eligibility: data });
        } catch {
          // Locked, refused or unreachable: keep what is known.
        }
      } while (again);
      inFlight = null;
      return get().eligibility;
    })();
    return inFlight;
  },
}));
