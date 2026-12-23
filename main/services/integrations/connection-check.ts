/**
 * Proves an integration works both ways: a signed test event carries a one-time
 * code, and the outside system sends it back with its key. Kept in memory only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseAdmissionReservation } from '../../db';
import { IntegrationError } from './errors';
import { getWebhook, sendTestEvent } from './webhooks';

const CHECK_TTL_MS = 5 * 60_000;
const MAX_CHECKS_PER_WEBHOOK = 5;

type Check = {
  id: string;
  code: string;
  webhookId: string;
  /** The key the answer must come from; null accepts any active key. */
  keyId: string | null;
  startedAt: number;
  event: { ok: boolean; status_code: number | null; error: string | null } | null;
  answer: { ok: boolean; key: string; at: string } | null;
};

const checks = new Map<string, Check>();

const open = (check: Check) => Date.now() - check.startedAt < CHECK_TTL_MS;

/** Drops ended checks and this webhook's oldest; the checks of other webhooks stay. */
function prune(webhookId: string): void {
  for (const [id, check] of checks) if (!open(check)) checks.delete(id);
  const own = [...checks.values()].filter((check) => check.webhookId === webhookId);
  for (const check of own.slice(0, Math.max(0, own.length - MAX_CHECKS_PER_WEBHOOK + 1))) {
    checks.delete(check.id);
  }
}

const ADVICE = {
  event:
    'The receiver did not accept the signed event. Check its address, that it answers 2xx, and that it verifies the signature over "<timestamp>.<raw body>".',
  answer:
    'The event arrived, but its data.check_code has not come back. Send POST /connection-checks with {"code": "…"} and the API key.',
  wrong_key: 'The code came back with a different API key than this webhook belongs to.',
} as const;

function view(check: Check) {
  const failed = check.event && !check.event.ok ? 'event' : null;
  const wrongKey = check.answer !== null && !check.answer.ok;
  const status =
    failed || wrongKey
      ? 'failed'
      : check.answer?.ok && check.event
        ? 'passed'
        : open(check)
          ? 'waiting'
          : 'failed';
  const problem = failed ?? (wrongKey ? 'wrong_key' : status === 'passed' ? null : 'answer');
  return {
    id: check.id,
    webhook_id: check.webhookId,
    status,
    event: check.event,
    answer: check.answer,
    ...(problem ? { problem, advice: ADVICE[problem] } : {}),
  };
}

export type ConnectionCheck = ReturnType<typeof view>;

export async function startConnectionCheck(
  webhookId: string,
  keyId: string | null,
  options?: { admission?: DatabaseAdmissionReservation },
): Promise<ConnectionCheck> {
  prune(webhookId);
  const check: Check = {
    id: randomUUID(),
    code: randomBytes(16).toString('hex'),
    webhookId,
    keyId: keyId ?? getWebhook(webhookId).api_key_id,
    startedAt: Date.now(),
    event: null,
    answer: null,
  };
  // Stored first: a receiver may answer before it has finished replying to the event.
  checks.set(check.id, check);
  try {
    const delivery = await sendTestEvent(webhookId, {
      ...options,
      data: { check_code: check.code },
    });
    check.event = {
      ok: delivery.status === 'delivered',
      status_code: delivery.last_status_code,
      error: delivery.last_error,
    };
  } catch (error) {
    checks.delete(check.id);
    throw error;
  }
  return view(check);
}

export function readConnectionCheck(id: string, webhookIds?: ReadonlySet<string>): ConnectionCheck {
  const check = checks.get(id);
  if (!check || (webhookIds && !webhookIds.has(check.webhookId))) {
    throw new IntegrationError(404, 'check_not_found', 'This check does not exist or has ended');
  }
  return view(check);
}

export function answerConnectionCheck(
  key: { id: string; label: string },
  code: unknown,
): { confirmed: true } {
  const check = [...checks.values()].find((entry) => entry.code === code && open(entry));
  if (!check) {
    throw new IntegrationError(404, 'check_not_found', 'This code is wrong or no longer valid');
  }
  const ok = check.keyId === null || check.keyId === key.id;
  // A right answer stands, whatever another key sends later.
  if (!check.answer?.ok) check.answer = { ok, key: key.label, at: new Date().toISOString() };
  if (!ok) {
    throw new IntegrationError(403, 'wrong_key', 'This webhook belongs to another API key');
  }
  return { confirmed: true };
}
