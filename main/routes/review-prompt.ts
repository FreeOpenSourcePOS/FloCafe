/** Eligibility and owner answers for the store-review prompt. Mounted before the settings wildcard. */

import { Router, Request, Response } from 'express';
import { getAppVersion } from '../server-state';
import { requirePermission } from '../services/authorization';
import { evaluateReviewEligibility, recordReviewAction } from '../services/review-prompt';
import type { ReviewAction } from '../../shared/review-prompt';

export const reviewPromptRoutes = Router();

const ACTIONS: readonly ReviewAction[] = ['shown', 'accepted', 'snoozed', 'declined'];

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Internal error:', error);
  res.status(500).json({ error: 'Internal server error' });
}

reviewPromptRoutes.get(
  '/eligibility',
  requirePermission('settings.manage'),
  (_req: Request, res: Response) => {
    try {
      res.json(evaluateReviewEligibility(getAppVersion()));
    } catch (error) {
      fail(res, error);
    }
  },
);

reviewPromptRoutes.post(
  '/events',
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    try {
      const event = req.body?.event;
      if (typeof event !== 'string' || !ACTIONS.includes(event as ReviewAction)) {
        res.status(400).json({ error: 'Invalid event' });
        return;
      }
      if (!recordReviewAction(event as ReviewAction, getAppVersion())) {
        res.status(409).json({ error: 'not_eligible' });
        return;
      }
      res.json({ success: true });
    } catch (error) {
      fail(res, error);
    }
  },
);
