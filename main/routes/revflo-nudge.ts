/** Eligibility and owner answers for the RevFlo activation nudge. */

import { Router, Request, Response } from 'express';
import { requirePermission } from '../services/authorization';
import {
  evaluateRevfloEligibility,
  recordRevfloAction,
  type RevfloViewer,
} from '../services/revflo-nudge';
import type { RevfloNudgeAction } from '../../shared/revflo-nudge';

export const revfloNudgeRoutes = Router();

const ACTIONS: readonly RevfloNudgeAction[] = ['shown', 'accepted', 'snoozed', 'declined'];

function viewer(req: Request): RevfloViewer {
  const user = (req as Request & { user?: { userId?: string; role?: string } }).user;
  return { userId: String(user?.userId ?? ''), role: String(user?.role ?? '') };
}

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Internal error:', error);
  res.status(500).json({ error: 'Internal server error' });
}

revfloNudgeRoutes.get(
  '/eligibility',
  requirePermission('mobile-access.manage'),
  (req: Request, res: Response) => {
    try {
      res.json(evaluateRevfloEligibility(viewer(req)));
    } catch (error) {
      fail(res, error);
    }
  },
);

revfloNudgeRoutes.post(
  '/events',
  requirePermission('mobile-access.manage'),
  (req: Request, res: Response) => {
    try {
      const event = req.body?.event;
      if (typeof event !== 'string' || !ACTIONS.includes(event as RevfloNudgeAction)) {
        res.status(400).json({ error: 'Invalid event' });
        return;
      }
      if (!recordRevfloAction(event as RevfloNudgeAction, viewer(req))) {
        res.status(409).json({ error: 'not_eligible' });
        return;
      }
      res.json({ success: true });
    } catch (error) {
      fail(res, error);
    }
  },
);
