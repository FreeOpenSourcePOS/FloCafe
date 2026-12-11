import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { recordAudit } from '../services/audit-log';
import {
  getCustomerProfile,
  saveCustomerProfile,
  upcomingBirthdays,
  ProfileError,
} from '../services/customer-profile';
import {
  DriveThroughError,
  addCustomerVehicle,
  deleteCustomerVehicle,
  listCustomerVehicles,
  lookupVehicles,
} from '../services/drive-through';

import { BirthdayPerkError, getBirthdayPerk, saveBirthdayPerk } from '../services/birthday-perk';

const router = Router();

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  if (
    error instanceof ProfileError ||
    error instanceof DriveThroughError ||
    error instanceof BirthdayPerkError
  ) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  console.error('[API] Customer profile error:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get('/birthdays', requirePermission('customers.view'), (req: Request, res: Response) => {
  const days = Math.min(31, Math.max(1, Number(req.query.days) || 7));
  res.json({ customers: upcomingBirthdays(getDatabase(), days) });
});

router.get('/birthday-perk', requirePermission('customers.view'), (_req, res) => {
  res.json({ perk: getBirthdayPerk(getDatabase()) });
});

router.put('/birthday-perk', requirePermission('settings.manage'), (req, res) => {
  try {
    if ((req as Request & { user?: { role?: string } }).user?.role !== 'owner') {
      return res.status(403).json({ error: 'Only the store owner can change the birthday perk' });
    }
    res.json({ perk: saveBirthdayPerk(getDatabase(), req.body) });
  } catch (error) {
    fail(res, error);
  }
});

router.get(
  '/vehicles/lookup',
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    res.json({ vehicles: lookupVehicles(getDatabase(), String(req.query.q ?? '')) });
  },
);

router.get('/:id/profile', requirePermission('customers.view'), (req: Request, res: Response) => {
  const db = getDatabase();
  const profile = getCustomerProfile(db, String(req.params.id));
  if (!profile) return res.status(404).json({ error: 'Customer not found' });
  res.json({ profile, vehicles: listCustomerVehicles(db, String(req.params.id)) });
});

router.put('/:id/profile', requirePermission('customers.edit'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const id = String(req.params.id);
    const profile = withTxn(() => {
      const saved = saveCustomerProfile(db, id, (req.body ?? {}) as Record<string, unknown>);
      recordAudit({
        action: 'customer.updated',
        entityId: id,
        details: { fields: Object.keys(req.body ?? {}) },
      });
      return saved;
    });
    res.json({ profile });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/vehicles', requirePermission('customers.edit'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const vehicle = withTxn(() => {
      const added = addCustomerVehicle(db, String(req.params.id), req.body ?? {});
      recordAudit({
        action: 'customer.updated',
        entityId: String(req.params.id),
        details: { vehicle: 'added' },
      });
      return added;
    });
    res.status(201).json({ vehicle });
  } catch (error) {
    fail(res, error);
  }
});

router.delete(
  '/:id/vehicles/:vehicleId',
  requirePermission('customers.edit'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const removed = withTxn(() => {
        const ok = deleteCustomerVehicle(db, String(req.params.id), String(req.params.vehicleId));
        if (ok)
          recordAudit({
            action: 'customer.updated',
            entityId: String(req.params.id),
            details: { vehicle: 'removed' },
          });
        return ok;
      });
      if (!removed) return res.status(404).json({ error: 'Vehicle not found' });
      res.json({ success: true });
    } catch (error) {
      fail(res, error);
    }
  },
);

export { router as customerProfileRoutes };
