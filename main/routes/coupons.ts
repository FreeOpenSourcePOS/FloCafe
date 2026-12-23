import { Router, type Request, type RequestHandler, type Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { getCurrencyFractionDigits } from '../countries';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import {
  CouponInputError,
  couponReport,
  hasUsableCoupons,
  createCoupon,
  issueCodes,
  listCodes,
  listCoupons,
  removeCoupon,
  updateCoupon,
  withdrawCode,
} from '../services/coupon-admin';
import {
  CouponError,
  couponsForPhone,
  customerPhone,
  orderCouponState,
  quoteCoupon,
  releaseCoupon,
  reserveCoupon,
  typedPhone,
} from '../services/coupons';
import { staffId } from '../services/menu-access';
import { flushPendingExactBalanceAutomations, getTenantCurrency } from './bills';
import { notifyOrderUpdated } from '../services/kds';
import { orderWriteRateLimit, sendOrderDiscountFailure, writeOrderDiscount } from './orders';
import { reportDate, reportDayBounds, reportToday } from './reports';

type Input = { id: string; codeId: string; body: Record<string, unknown>; req: Request };

function handle(work: (input: Input) => unknown, status = 200): RequestHandler {
  return (req: Request, res: Response): void => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { id = '', codeId = '' } = req.params as Record<string, string>;
      res.status(status).json(work({ id, codeId, body, req }));
    } catch (error) {
      if (error instanceof CouponInputError) {
        res.status(error.statusCode).json({
          code: error.code,
          error: error.message,
          ...(error.invalid ? { invalid: error.invalid } : {}),
        });
        return;
      }
      if (error instanceof CouponError) {
        res.status(error.statusCode).json({
          code: error.diagnosticCode,
          display_code: error.diagnosticCode,
          error: error.message,
          coupon: error.couponDetails,
        });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Coupon request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

const router = Router();
const manage = requirePermission('coupons.manage');
const redeem = requirePermission('coupons.redeem');

/** A cart has no order yet, so its customer is whoever the cashier picked or typed. */
function cartPhone(body: Record<string, unknown>): string | null {
  const db = getDatabase();
  return customerPhone(db, body.customer_id) ?? typedPhone(db, body.phone)?.digits ?? null;
}

const subtotalOf = (body: Record<string, unknown>) => Math.max(0, Number(body.subtotal) || 0);

router.get(
  '/status',
  redeem,
  handle(() => ({ enabled: hasUsableCoupons() })),
);
router.post(
  '/quote',
  redeem,
  handle(({ body }) =>
    quoteCoupon(getDatabase(), {
      code: String(body.code ?? ''),
      phone: cartPhone(body),
      subtotal: subtotalOf(body),
      decimals: getCurrencyFractionDigits(getTenantCurrency()),
    }),
  ),
);
router.post(
  '/available',
  redeem,
  handle(({ body }) => {
    const phone = cartPhone(body);
    const orderId = body.order_id == null ? null : Number(body.order_id);
    return {
      known_phone: phone !== null,
      coupons: phone ? couponsForPhone(getDatabase(), phone, subtotalOf(body), orderId) : [],
    };
  }),
);

router.get(
  '/report',
  requireAnyPermission('coupons.manage', 'reports.view'),
  handle(({ req }) => {
    const today = reportToday();
    const to = reportDate(req.query.to, today);
    const from = reportDate(req.query.from, to);
    if (from > to) throw new CouponInputError(400, 'invalid_dates', 'from must not be after to');
    return couponReport(from, to, [reportDayBounds(from)[0], reportDayBounds(to)[1]]);
  }),
);
router.get(
  '/',
  manage,
  handle(() => ({ coupons: listCoupons() })),
);
router.post(
  '/',
  manage,
  handle(({ body, req }) => createCoupon(body, staffId(req)), 201),
);
router.put(
  '/:id',
  manage,
  handle(({ id, body }) => updateCoupon(id, body)),
);
router.delete(
  '/:id',
  manage,
  handle(({ id }) => removeCoupon(id)),
);
router.get(
  '/:id/codes',
  manage,
  handle(({ id, req }) => listCodes(id, req.query)),
);
router.post(
  '/:id/codes',
  manage,
  handle(({ id, body, req }) => issueCodes(id, body, staffId(req)), 201),
);
router.delete(
  '/:id/codes/:codeId',
  manage,
  handle(({ id, codeId }) => withdrawCode(id, codeId)),
);

export const couponRoutes = router;

/** Mounted under /api/orders: the coupon on one order. */
const orderRouter = Router();

function change(
  apply: (req: Request, db: ReturnType<typeof getDatabase>, orderId: string) => void,
): RequestHandler {
  return (req, res) => {
    let committed = false;
    try {
      const db = getDatabase();
      const orderId = String(req.params.id);
      withTxn(() => apply(req, db, orderId));
      committed = true;
      flushPendingExactBalanceAutomations();
      notifyOrderUpdated();
      res.json(orderCouponState(db, Number(orderId)));
    } catch (error) {
      sendOrderDiscountFailure(req, res, error, committed);
    }
  };
}

orderRouter.get(
  '/:id/coupon',
  redeem,
  handle(({ id }) => orderCouponState(getDatabase(), Number(id))),
);
orderRouter.post(
  '/:id/coupon',
  orderWriteRateLimit,
  redeem,
  change((req, db, orderId) => {
    const actorUserId = staffId(req);
    const { code, phone, replace_discount: replace } = req.body ?? {};
    writeOrderDiscount(db, {
      orderId,
      actorUserId,
      resolve: (order, _subtotal, decimals) => {
        const input = {
          code: String(code ?? ''),
          phone,
          replaceDiscount: replace === true,
          actorUserId,
        };
        return { ...reserveCoupon(db, order, input, decimals), reason: null };
      },
      audit: {
        action: 'coupon_applied',
        details: {
          code: String(code ?? '')
            .trim()
            .toUpperCase(),
        },
      },
    });
  }),
);
orderRouter.delete(
  '/:id/coupon',
  orderWriteRateLimit,
  redeem,
  change((req, db, orderId) => {
    // A manual discount is not a coupon, so it is left as it is.
    if (!orderCouponState(db, Number(orderId)).applied) return;
    writeOrderDiscount(db, {
      orderId,
      actorUserId: staffId(req),
      resolve: (order) => {
        releaseCoupon(db, order.id, 'removed');
        return { type: null, value: null, reason: null, amount: 0 };
      },
    });
  }),
);

export const orderCouponRoutes = orderRouter;
