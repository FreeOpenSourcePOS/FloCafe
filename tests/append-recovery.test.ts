/** Refused or unresolved POS appends: when a stored attempt is dropped, kept, or resent. */
const assert = require('node:assert/strict');
const {
  AppendAttemptPendingError,
  buildAppendItemsFingerprint,
  getOrCreateAppendAttempt,
  readAppendAttempt,
} = require('../frontend/src/lib/append-attempt');
const {
  appendFailureEntry,
  clearRefusedAppendAttempt,
  resolvePendingAppend,
} = require('../frontend/src/lib/append-recovery');

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.has(key) ? (this.values.get(key) as string) : null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

const OP_A = '11111111-1111-4111-8111-111111111111';
const OP_B = '22222222-2222-4222-8222-222222222222';
const REFUSAL_MESSAGE = 'Cannot add items to a completed or cancelled order';

// Confirmed keys are tombstoned process-wide, so every attempt needs a fresh key.
let keySeq = 0;

function startAppend(
  storage: MemoryStorage,
  userId: string,
  orderId: string,
  quantity: number,
  operationId: string,
) {
  const items = [{ product_id: 'p-1', quantity }];
  return getOrCreateAppendAttempt(storage, {
    userId,
    orderId,
    fingerprint: buildAppendItemsFingerprint(orderId, items, undefined),
    createKey: () => `key-${userId}-${orderId}-${quantity}-${++keySeq}`,
    items,
    orderNumber: `#${orderId}`,
    operationId,
  });
}

function refusal(correlationId: string, status = 400) {
  return {
    response: {
      status,
      data: {
        error: REFUSAL_MESSAGE,
        operation: 'order.append',
        stage: 'validation',
        reason_code: 'validation.rejected',
        classification: 'expected_rejection',
        outcome: 'not_applied',
        correlation_id: correlationId,
      },
    },
  };
}

const networkError = { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout' };
const untrusted409 = { response: { status: 409, data: { error: 'Order is being edited' } } };
const completionFailed = {
  response: {
    status: 500,
    data: {
      error: 'Internal server error',
      operation: 'order.append',
      stage: 'completion',
      reason_code: 'operation.completion_failed',
      classification: 'unexpected_failure',
      outcome: 'applied',
      correlation_id: OP_A,
    },
  },
};

function assertBlocked(storage: MemoryStorage, userId: string, label: string) {
  assert.throws(
    () => startAppend(storage, userId, 'other-order', 9, OP_B),
    (error: unknown) => error instanceof AppendAttemptPendingError,
    label,
  );
}

async function main() {
  // A refusal for a completed order drops the attempt, so a different append proceeds.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    assertBlocked(storage, 'u1', 'unresolved attempt blocks a different append');
    assert.equal(clearRefusedAppendAttempt(storage, attempt, refusal(OP_A)), true);
    assert.equal(readAppendAttempt(storage, { userId: 'u1' }), null);
    const next = startAppend(storage, 'u1', 'other-order', 2, OP_B);
    assert.equal(next.orderId, 'other-order');
  }

  // Everything that is not a trusted, definitive refusal keeps the attempt.
  for (const [label, error] of [
    ['network error', networkError],
    ['untrusted 409', untrusted409],
    ['mismatched correlation id', refusal(OP_B)],
    ['applied outcome', completionFailed],
    ['unknown shape', new Error('boom')],
  ] as const) {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    assert.equal(clearRefusedAppendAttempt(storage, attempt, error), false, label);
    assert.ok(readAppendAttempt(storage, { userId: 'u1' }), `${label} keeps the attempt`);
    assertBlocked(storage, 'u1', `${label} keeps blocking`);
  }

  // The refusal only touches the refused user's attempt.
  {
    const storage = new MemoryStorage();
    const mine = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    startAppend(storage, 'u2', 'their-order', 3, OP_B);
    assert.equal(clearRefusedAppendAttempt(storage, mine, refusal(OP_A)), true);
    assert.equal(readAppendAttempt(storage, { userId: 'u1' }), null);
    assert.equal(readAppendAttempt(storage, { userId: 'u2' })?.orderId, 'their-order');
  }

  // The typed error keeps the legacy message and carries the pending attempt.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    try {
      startAppend(storage, 'u1', 'other-order', 2, OP_B);
      assert.fail('expected a pending error');
    } catch (error) {
      assert.ok(error instanceof Error && error instanceof AppendAttemptPendingError);
      assert.equal((error as Error).message, 'A previous append attempt is still pending');
      assert.equal(
        (error as InstanceType<typeof AppendAttemptPendingError>).attempt.idempotencyKey,
        attempt.idempotencyKey,
      );
    }
  }

  // Resending a pending attempt: replay success clears it and uses the stored key and operation id.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'order-1', 1, OP_A);
    let sent: { idempotencyKey: string; operationId?: string } | null = null;
    const result = await resolvePendingAppend(storage, attempt, async (a: typeof attempt) => {
      sent = a;
      return { data: { order: {}, added_items: [{ id: 1 }] } };
    });
    assert.equal(result.kind, 'applied');
    assert.equal(result.cleared, true);
    assert.equal(sent?.idempotencyKey, attempt.idempotencyKey);
    assert.equal(sent?.operationId, OP_A);
    assert.equal(readAppendAttempt(storage, { userId: 'u1' }), null);
    startAppend(storage, 'u1', 'other-order', 2, OP_B);
  }

  // Resending a pending attempt: a trusted refusal clears it (also the reload-recovery case).
  {
    const storage = new MemoryStorage();
    startAppend(storage, 'u1', 'done-order', 1, OP_A);
    const stored = readAppendAttempt(storage, { userId: 'u1' });
    const result = await resolvePendingAppend(storage, stored, async () => {
      throw refusal(OP_A);
    });
    assert.equal(result.kind, 'refused');
    assert.equal(readAppendAttempt(storage, { userId: 'u1' }), null);
  }

  // Resending a pending attempt: unconfirmed outcomes keep it and report unknown.
  for (const error of [networkError, untrusted409, refusal(OP_B), completionFailed]) {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'order-1', 1, OP_A);
    const result = await resolvePendingAppend(storage, attempt, async () => {
      throw error;
    });
    assert.equal(result.kind, 'unknown');
    assert.ok(readAppendAttempt(storage, { userId: 'u1' }), 'unknown outcome keeps the attempt');
    assertBlocked(storage, 'u1', 'unknown outcome keeps blocking');
  }

  // Pending reports use a distinct code and never the transport code.
  {
    const entry = appendFailureEntry(
      'pending',
      { operationId: OP_A, orderId: '1', orderNumber: '#1' },
      (key: string) => key,
    );
    assert.equal(entry.code, 'order.append.pending');
    assert.equal(entry.outcome, 'unknown');
    assert.equal(entry.operation, 'order.append');
    assert.equal(entry.message, 'appendOutcomeUnknown');
  }

  console.log('append recovery tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
