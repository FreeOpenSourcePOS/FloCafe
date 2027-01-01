/** Where both RevFlo nudges lead, and what taking one records. */
import api from '@/lib/api';

export const REVFLO_SETUP_HREF = '/settings?tab=mobile-access&section=revflo-mobile';
export const REVFLO_SETUP_EVENT = 'flo:revflo-setup';

export function startRevfloSetup(navigate: (href: string) => void): void {
  // Best effort: navigation must not wait on the record.
  void api.post('/revflo-nudge/events', { event: 'accepted' }).catch(() => {});
  window.dispatchEvent(new Event(REVFLO_SETUP_EVENT));
  navigate(REVFLO_SETUP_HREF);
}
