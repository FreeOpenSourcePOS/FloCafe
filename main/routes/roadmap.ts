/** The roadmap every signed-in staff member can read and vote on. */

import { Router, type Request, type Response } from 'express';
import {
  ROADMAP_GROUPS,
  ROADMAP_SEARCH_MAX,
  type RoadmapErrorCode,
  type RoadmapGroup,
} from '../../shared/roadmap';
import { asyncHandler } from '../middleware/async-handler';
import {
  readRoadmap,
  ROADMAP_ID_RE,
  RoadmapError,
  voteRoadmap,
  type RoadmapQuery,
} from '../services/roadmap';
import { getHttpRequestSignal } from '../shutdown';

export const roadmapRoutes = Router();

const ERRORS: Record<RoadmapErrorCode, [number, string]> = {
  invalid_request: [400, 'That request was not valid.'],
  cloud_off: [409, 'Turn on cloud services to vote.'],
  offline: [409, 'Voting is off while Offline mode is on.'],
  unreachable: [502, 'Your vote could not be saved. Check the internet and try again.'],
  feature_not_found: [404, 'This feature is no longer on the list.'],
  voting_closed: [409, 'Voting has closed for this feature.'],
  vote_limit_reached: [409, 'This store cannot add more votes to this feature.'],
  rate_limited: [429, 'Too many tries. Wait a moment and try again.'],
};

function fail(res: Response, error: RoadmapError): void {
  const [status, message] = ERRORS[error.code];
  if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
  res.status(status).json({ error: message, code: error.code });
}

const userId = (req: Request) =>
  String((req as Request & { user?: { userId?: string } }).user?.userId ?? '');

function parseQuery(query: Request['query']): RoadmapQuery | null {
  const { group = 'vote', q = '', page = '1' } = query;
  if (typeof group !== 'string' || !ROADMAP_GROUPS.includes(group as RoadmapGroup)) return null;
  if (typeof q !== 'string' || q.trim().length > ROADMAP_SEARCH_MAX) return null;
  if (typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page)) return null;
  return { group: group as RoadmapGroup, q: q.trim(), page: Number(page) };
}

roadmapRoutes.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = parseQuery(req.query);
    if (!query) return fail(res, new RoadmapError('invalid_request'));
    res.json(await readRoadmap(userId(req), query, getHttpRequestSignal(req)));
  }),
);

roadmapRoutes.put(
  '/:id/vote',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const voted = req.body?.voted;
    if (!ROADMAP_ID_RE.test(id) || typeof voted !== 'boolean') {
      return fail(res, new RoadmapError('invalid_request'));
    }
    try {
      res.json(await voteRoadmap(userId(req), id, voted, getHttpRequestSignal(req)));
    } catch (error) {
      if (!(error instanceof RoadmapError)) throw error;
      fail(res, error);
    }
  }),
);
