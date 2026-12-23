import { Router, type Request, type Response } from 'express';
import { getDatabase, isKotPrintingEnabled } from '../db';
import { asyncHandler } from '../middleware/async-handler';
import { requirePermission } from '../services/authorization';
import { dismissKitchenTicket, listUnprintedKitchenTickets } from '../services/kot-failures';
import { isRetrying, printMissedTicket } from '../services/kot-retry';

const router = Router();

router.use(requirePermission('printing.execute'), (_req: Request, res: Response, next) => {
  if (isKotPrintingEnabled()) return next();
  res.status(403).json({
    error: 'KOT printing is disabled for this business',
    code: 'KOT_PRINTING_DISABLED',
  });
});

const listTickets = () =>
  listUnprintedKitchenTickets(getDatabase()).map((ticket) => ({
    ...ticket,
    retrying: isRetrying(ticket),
  }));

router.get('/unprinted', (_req: Request, res: Response) => {
  res.json({ tickets: listTickets() });
});

router.post(
  '/unprinted/:id/print',
  asyncHandler(async (req: Request, res: Response) => {
    const ticket = listTickets().find((entry) => String(entry.id) === String(req.params.id));
    if (!ticket) return res.json({ success: true, tickets: listTickets() });
    const outcome = await printMissedTicket(getDatabase(), ticket);
    if (!outcome || outcome.printed + outcome.failed === 0) {
      return res.status(409).json({ error: 'This ticket cannot be printed right now' });
    }
    if (outcome.failed > 0) {
      return res.status(502).json({ error: 'KOT print failed. Check printer connection.' });
    }
    return res.json({ success: true, tickets: listTickets() });
  }),
);

router.post('/unprinted/:id/dismiss', (req: Request, res: Response) => {
  dismissKitchenTicket(getDatabase(), Number(req.params.id));
  res.json({ success: true, tickets: listTickets() });
});

export const kitchenTicketRoutes = router;
