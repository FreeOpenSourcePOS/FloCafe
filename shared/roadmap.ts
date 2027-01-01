/** The FloCafe roadmap as the POS backend serves it to its own screens. */

export const ROADMAP_GROUPS = ['vote', 'planned', 'shipped'] as const;
export type RoadmapGroup = (typeof ROADMAP_GROUPS)[number];

export type RoadmapStatus = 'under_review' | 'planned' | 'in_progress' | 'shipped' | 'declined';

export const ROADMAP_PAGE_SIZE = 50;
export const ROADMAP_SEARCH_MAX = 100;

/** Which statuses each tab lists; FloAdmin groups them the same way. */
export const ROADMAP_GROUP_STATUSES: Record<RoadmapGroup, readonly RoadmapStatus[]> = {
  vote: ['under_review'],
  planned: ['planned', 'in_progress'],
  shipped: ['shipped'],
};

/**
 * Whether staff can vote right now. Anything but `open` comes with the last known or bundled list
 * and locked voting.
 */
export type RoadmapAccess = 'open' | 'cloud_off' | 'offline' | 'unreachable';

export type RoadmapFeature = {
  id: string;
  title: string;
  summary: string;
  category: string;
  status: RoadmapStatus;
  note: string | null;
  issue_number: number | null;
  issue_url: string | null;
};

export type RoadmapItem = RoadmapFeature & {
  can_vote: boolean;
  voted: boolean;
  /** Null when the totals are not known, which is the case for the bundled list. */
  store_count: number | null;
};

/** `GET /api/roadmap?group=&q=&page=` */
export type RoadmapPage = {
  access: RoadmapAccess;
  items: RoadmapItem[];
  page: number;
  total: number;
  total_pages: number;
  /** ISO time from which this store's votes count; null when unknown. */
  votes_count_from: string | null;
};

/** `PUT /api/roadmap/:id/vote` with `{ "voted": boolean }` */
export type RoadmapVoteResult = { id: string; voted: boolean; store_count: number };

/** Codes in `{ error, code }` from both calls. */
export type RoadmapErrorCode =
  | 'invalid_request'
  | 'cloud_off'
  | 'offline'
  | 'unreachable'
  | 'feature_not_found'
  | 'voting_closed'
  | 'vote_limit_reached'
  | 'rate_limited';
