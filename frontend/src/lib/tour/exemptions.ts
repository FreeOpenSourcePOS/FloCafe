import type { TourExemption } from './types';

export const TOUR_EXEMPTIONS: readonly TourExemption[] = [
  { route: '/print-test', reason: 'Developer print diagnostics, not part of staff workflows.' },
  { route: '/order-history-demo', reason: 'Fixture page used only by automated tests.' },
  { route: '/drive-through', reason: 'Opt-in waiting-car list with no setup steps.' },
  { route: '/my-reports', reason: 'Read-only personal report with no setup steps.' },
  { route: '/staff-comparison', reason: 'Read-only staff comparison table with no setup steps.' },
  {
    route: '/variance-review',
    reason: 'Review list with a single action per row, no setup steps.',
  },
  { route: '/agent-requests', reason: 'Opt-in decision list, no setup steps.' },
];
