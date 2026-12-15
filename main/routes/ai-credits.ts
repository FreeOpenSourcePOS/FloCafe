import { Router, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { AI_ERROR_CODES } from '../services/ai/errors';
import { CREDITS_LIMITS, type CreditsBalance } from '../../shared/credits-protocol';
import { withTxn } from '../db';
import { AiCodedError, AiError } from '../services/ai-error';
import { recordAudit } from '../services/audit-log';
import { requirePermission } from '../services/authorization';
import { currentMonthStartUtcSql } from '../services/ai/chat-support';
import {
  creditsBlocker,
  creditsPurchasesAllowed,
  FLO_CREDITS_PROVIDER_ID,
  type CreditsUnavailableReason,
} from '../services/ai/credits/availability';
import {
  createCreditsCheckout,
  fetchCreditsCharges,
  redeemCreditsCode,
  refreshCreditsBalance,
  refreshCreditsCatalog,
} from '../services/ai/credits/service';
import { readCachedBalance, readCachedCatalog } from '../services/ai/credits/state';
import { respondAiError } from '../services/ai/errors';
import { getAiProviderConfig } from '../services/ai/registry';
import { creditsBudgetCapMicro, monthCreditsSpentMicro } from '../services/ai/usage';

const router = Router();
const view = requirePermission('ai.manage');
const spend = requirePermission('ai.credits.manage');
const keyGenerator = (req: Request) =>
  String((req as Request & { user?: { userId?: string } }).user?.userId || '') ||
  ipKeyGenerator(req.ip || '127.0.0.1');
const limiter = (limit: number) =>
  expressRateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
  });
const readLimit = limiter(60);
// Buying and redeeming move money or guessable codes, so they are limited well below reads.
const spendLimit = limiter(10);

const REFRESH_TIMEOUT_MS = 8_000;

const handle =
  (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (!(error instanceof AiError)) console.error('[AI] Credits request failed');
      respondAiError(res, error, 'Flo Credits');
    }
  };

/** Cloud off, offline and demo mode refuse a call that would reach the gateway. */
function assertReachable(): void {
  const blocker = creditsBlocker({ ignoreServerFlag: true });
  if (blocker === 'offline')
    throw new AiError(400, 'AI network calls are unavailable in Offline mode');
  if (blocker) {
    throw new AiCodedError(409, 'credits_unavailable', 'Flo Credits is not available right now.', {
      retryable: false,
      details: { reason: blocker },
    });
  }
}

function balanceView(cached: { balance: CreditsBalance; fetchedAt: string }, packages: boolean) {
  const { balance } = cached;
  return {
    balanceMicro: balance.balance,
    asOf: balance.as_of,
    fetchedAt: cached.fetchedAt,
    expiring: balance.expiring.map((e) => ({ amountMicro: e.amount, expiresAt: e.expires_at })),
    welcomeGrant: { state: balance.welcome_grant.state, amountMicro: balance.welcome_grant.amount },
    // Store builds show neither purchase buttons nor prices; balances and grants stay visible.
    packages: packages
      ? balance.packages.map((p) => ({
          id: p.id,
          name: p.name,
          creditsMicro: p.credits,
          prices: p.prices.map((x) => ({ currency: x.currency, amountMinor: x.amount_minor })),
        }))
      : [],
  };
}

router.get(
  '/',
  view,
  readLimit,
  handle(async (req, res) => {
    const blocker = creditsBlocker({ ignoreServerFlag: true });
    let refreshError: string | null = null;
    if (!blocker && req.query.refresh !== '0') {
      // Never block on the server: a slow or failing gateway leaves the cached figures in place.
      const call = { timeoutMs: REFRESH_TIMEOUT_MS };
      const results = await Promise.allSettled([
        refreshCreditsBalance(call),
        readCachedCatalog() ? Promise.resolve() : refreshCreditsCatalog(call),
      ]);
      const failed = results.find((r) => r.status === 'rejected') as
        | PromiseRejectedResult
        | undefined;
      if (failed) {
        const code = (failed.reason as AiError | undefined)?.code;
        refreshError =
          code && (AI_ERROR_CODES as readonly string[]).includes(code)
            ? code
            : 'provider_unreachable';
      }
    }
    const reason: CreditsUnavailableReason | null = creditsBlocker();
    const cached = readCachedBalance();
    const purchasesAllowed = creditsPurchasesAllowed();
    const catalog = readCachedCatalog();
    const provider = reason ? null : getAiProviderConfig(FLO_CREDITS_PROVIDER_ID);
    res.json({
      available: reason === null,
      reason,
      providerId: FLO_CREDITS_PROVIDER_ID,
      purchasesAllowed,
      consent: { required: true, granted: provider?.consented === true },
      balance: cached ? balanceView(cached, purchasesAllowed) : null,
      refreshError,
      catalog: catalog
        ? {
            asOf: catalog.as_of,
            models: catalog.models.map((m) => ({
              id: m.id,
              name: m.display_name,
              capabilities: m.capabilities,
              freeTierEligible: m.free_tier_eligible,
              contextTokens: m.limits.context_tokens,
              maxOutputTokens: m.limits.max_output_tokens,
              price: {
                inputMicrosPerMtok: m.price.input_micros_per_mtok,
                outputMicrosPerMtok: m.price.output_micros_per_mtok,
                perImageMicros: m.price.per_image_micros,
                perAudioSecondMicros: m.price.per_audio_second_micros,
              },
            })),
          }
        : null,
      budget: {
        monthlyCapMicro: creditsBudgetCapMicro(),
        monthSpentMicro: monthCreditsSpentMicro(currentMonthStartUtcSql()),
      },
    });
  }),
);

router.get(
  '/charges',
  view,
  readLimit,
  handle(async (req, res) => {
    assertReachable();
    const reply = await fetchCreditsCharges(Number(req.query.limit) || 20);
    res.json({
      lines: reply.lines.map((l) => ({
        id: l.id,
        type: l.type,
        amountMicro: l.amount,
        balanceAfterMicro: l.balance_after,
        capability: l.capability,
        model: l.model,
        promptTokens: l.prompt_tokens,
        completionTokens: l.completion_tokens,
        status: l.status,
        durationMs: l.duration_ms,
        createdAt: l.created_at,
      })),
      nextCursor: reply.next_cursor,
    });
  }),
);

const audit = (change: string) =>
  withTxn(() =>
    recordAudit({
      action: 'settings.updated',
      entityId: 'ai_credits',
      entityName: 'ai_credits',
      details: { area: 'ai_credits', change },
    }),
  );

router.post(
  '/redeem',
  spend,
  spendLimit,
  handle(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code || code.length > CREDITS_LIMITS.redeemCodeLength)
      throw new AiError(400, 'Enter a valid code');
    assertReachable();
    const reply = await redeemCreditsCode(code);
    audit('code redeemed');
    res.json({ creditedMicro: reply.credited, balanceMicro: reply.balance });
  }),
);

router.post(
  '/checkout',
  spend,
  spendLimit,
  handle(async (req, res) => {
    if (!creditsPurchasesAllowed()) {
      throw new AiCodedError(
        403,
        'forbidden',
        'Buying credits is not available in this version of the app.',
        {
          retryable: false,
        },
      );
    }
    const { packageId, currency } = req.body ?? {};
    if (typeof packageId !== 'string' || !packageId || packageId.length > 100) {
      throw new AiError(400, 'Choose a package');
    }
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) {
      throw new AiError(400, 'Choose a currency');
    }
    assertReachable();
    const reply = await createCreditsCheckout(packageId, currency.toUpperCase());
    audit('checkout opened');
    res.json({ checkoutUrl: reply.checkout_url, expiresAt: reply.expires_at });
  }),
);

export const aiCreditsRoutes = router;
