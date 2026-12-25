/** Refused or unresolved POS appends: when a stored attempt is dropped, kept, or resent. */
const assert = require('node:assert/strict');
const {
  AppendAttemptPendingError,
  buildAppendItemsFingerprint,
  createSafeAppendAttemptStorage,
  getAppendAttemptStorageKey,
  getOrCreateAppendAttempt,
  readAppendAttempt,
} = require('../frontend/src/lib/append-attempt');
const {
  appendFailureEntry,
  appendRefusalReason,
  claimAppendKitchenTicket,
  clearRefusedAppendAttempt,
  loadResentKitchenOrder,
  resolvePendingAppend,
} = require('../frontend/src/lib/append-recovery');
const {
  describePendingAppend,
  discardPendingAppend,
  findPendingAppend,
  retryPendingAppend,
} = require('../frontend/src/lib/pending-append');
const { classifyOrderRequestFailure } = require('../frontend/src/lib/order-attempt');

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
  // A resend that is only asked which split check to use keeps the items; a real refusal drops them.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'split-user', 'split-order', 1, OP_A);
    const ask = refusal(OP_A, 409);
    Object.assign(ask.response.data, {
      code: 'SPLIT_CHECK_REQUIRED',
      split_checks: [{ id: 1 }, { id: 2 }],
    });
    const asked = await resolvePendingAppend(storage, attempt, () => Promise.reject(ask));
    assert.equal(asked.kind, 'unknown');
    assert.ok(readAppendAttempt(storage, { userId: 'split-user' }), 'the items stay stored');
    const refused = await resolvePendingAppend(storage, attempt, () =>
      Promise.reject(refusal(OP_A)),
    );
    assert.equal(refused.kind, 'refused');
    assert.equal(readAppendAttempt(storage, { userId: 'split-user' }), null);
  }

  // An untrusted reply keeps the attempt, blocks other adds, and says why in the ticket detail.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    const error = { response: { status: 400, data: { error: 'Some reason' } } };
    const failure = classifyOrderRequestFailure(error, {
      operation: 'order.append',
      correlationId: OP_A,
    });
    assert.equal(failure.trusted, false);
    assert.equal(failure.outcome, 'unknown');
    assert.equal(failure.serverError, null, 'untrusted text is never a trusted refusal reason');
    assert.equal(clearRefusedAppendAttempt(storage, attempt, error), false);
    assertBlocked(storage, 'u1', 'untrusted 400 keeps blocking');
    assert.equal(
      failure.detail,
      'The local server response did not confirm the result (HTTP 400, no_structured_body): Some reason',
    );
  }

  // Each way a reply can be untrusted is named, and never counts as not applied.
  {
    const base = (refusal(OP_A).response.data as Record<string, unknown>) || {};
    const cases: [string, unknown, string?][] = [
      ['no_structured_body', '<html>Bad request</html>'],
      ['no_structured_body', { ...base, reason_code: undefined }],
      ['operation_mismatch', { ...base, operation: 'order.create' }],
      ['unknown_reason', { ...base, reason_code: 'order.mystery' }],
      ['unknown_reason', { ...base, outcome: 'applied' }],
      ['unexpected_facts', { ...base, facts: { extra: 1 } }],
      ['correlation_mismatch', { ...base, correlation_id: OP_B }],
      ['unexpected_display_code', { ...base, display_code: 'surprise' }],
      ['missing_operation_id', base, ''],
    ];
    for (const [reason, data, correlationId = OP_A] of cases) {
      const failure = classifyOrderRequestFailure(
        { response: { status: 400, data } },
        { operation: 'order.append', correlationId },
      );
      assert.equal(failure.untrustedReason, reason);
      assert.ok(failure.detail.includes(`(HTTP 400, ${reason})`), failure.detail);
      assert.equal(failure.trusted, false, reason);
      assert.equal(failure.outcome, 'unknown', reason);
      assert.equal(failure.serverError, null, reason);
    }
    assert.equal(classifyOrderRequestFailure(networkError).untrustedReason, undefined);
  }

  // SQL, secrets and token-shaped text never reach the ticket detail.
  for (const secret of [
    'SQLITE_ERROR: no such table: orders',
    'Bearer abc.def.ghi',
    'bad password hunter2',
    'rejected eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.sig',
  ]) {
    const failure = classifyOrderRequestFailure(
      { response: { status: 400, data: { error: secret } } },
      { operation: 'order.append', correlationId: OP_A },
    );
    assert.equal(
      failure.detail,
      'The local server response did not confirm the result (HTTP 400, no_structured_body)',
      secret,
    );
  }

  // Try again resends the same key and operation id, once at a time.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    const sent: { idempotencyKey: string; operationId?: string }[] = [];
    let finish: (value: { data: Record<string, unknown> }) => void = () => {};
    const send = (a: { idempotencyKey: string; operationId?: string }) => {
      sent.push(a);
      return new Promise<{ data: Record<string, unknown> }>((resolve) => (finish = resolve));
    };
    const first = retryPendingAppend(storage, attempt, send);
    assert.equal((await retryPendingAppend(storage, attempt, send)).kind, 'busy');
    assert.equal(discardPendingAppend(storage, attempt), false, 'no discard mid-send');
    finish({ data: {} });
    assert.equal((await first).kind, 'applied');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].idempotencyKey, attempt.idempotencyKey);
    assert.equal(sent[0].operationId, OP_A);
    assert.equal((await retryPendingAppend(storage, attempt, send)).kind, 'gone');
    assert.equal(sent.length, 1, 'a resolved attempt is never resent');
  }

  // Retry outcomes: a trusted refusal clears, an untrusted reply keeps.
  {
    const storage = new MemoryStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    const unknown = await retryPendingAppend(storage, attempt, async () => {
      throw untrusted409;
    });
    assert.equal(unknown.kind, 'unknown');
    assert.ok(findPendingAppend(storage, attempt));
    const refused = await retryPendingAppend(storage, attempt, async () => {
      throw refusal(OP_A);
    });
    assert.equal(refused.kind, 'refused');
    assert.equal(findPendingAppend(storage, attempt), null);
  }

  // Discard drops only that user's attempt; the same items then get a new key.
  {
    const storage = new MemoryStorage();
    const mine = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    const theirs = startAppend(storage, 'u2', 'done-order', 1, OP_B);
    assert.equal(discardPendingAppend(storage, mine), true);
    assert.equal(readAppendAttempt(storage, { userId: 'u1' }), null);
    assert.equal(
      readAppendAttempt(storage, { userId: 'u2' })?.idempotencyKey,
      theirs.idempotencyKey,
    );
    const again = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    assert.notEqual(again.idempotencyKey, mine.idempotencyKey);
    assert.equal(discardPendingAppend(storage, mine), true, 'a stale discard');
    assert.ok(findPendingAppend(storage, again), 'leaves the newer attempt alone');
  }

  // A discard that cannot be persisted keeps the attempt and keeps blocking.
  {
    const durable = new MemoryStorage();
    let broken = false;
    const guard = () => {
      if (broken) throw new Error('storage refused');
    };
    const storage = createSafeAppendAttemptStorage({
      getItem: (key: string) => durable.getItem(key),
      setItem: (key: string, value: string) => {
        guard();
        durable.setItem(key, value);
      },
      removeItem: (key: string) => {
        guard();
        durable.removeItem(key);
      },
    });
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    broken = true;
    assert.equal(discardPendingAppend(storage, attempt), false);
    broken = false;
    assert.ok(durable.getItem(getAppendAttemptStorageKey('u1')), 'still stored');
  }

  // Names are display only; attempts stored without them still read and describe.
  {
    const storage = new MemoryStorage();
    const items = [
      { product_id: 'p-9', quantity: 2, addons: [{ name: 'Oat' }], special_instructions: 'hot' },
    ];
    const options = {
      userId: 'u1',
      orderId: 'o-1',
      fingerprint: buildAppendItemsFingerprint('o-1', items, undefined),
      createKey: () => `key-names-${++keySeq}`,
      items,
    };
    const unnamed = getOrCreateAppendAttempt(storage, options);
    assert.deepEqual(describePendingAppend(unnamed), [
      { quantity: 2, name: '#p-9', details: 'Oat, hot' },
    ]);
    const reused = getOrCreateAppendAttempt(storage, { ...options, itemNames: ['Latte'] });
    assert.equal(reused.idempotencyKey, unnamed.idempotencyKey);
    discardPendingAppend(storage, unnamed);
    const named = getOrCreateAppendAttempt(storage, { ...options, itemNames: ['Latte'] });
    assert.equal(named.fingerprint, unnamed.fingerprint);
    assert.equal(
      describePendingAppend(readAppendAttempt(storage, { userId: 'u1' }))[0].name,
      'Latte',
    );
  }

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
    assert.equal(result.cleared, true);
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

  // A confirmed refusal stays a refusal when local cleanup fails.
  {
    class StuckStorage extends MemoryStorage {
      stuck = false;
      setItem(key: string, value: string) {
        if (this.stuck) throw new Error('quota');
        super.setItem(key, value);
      }
      removeItem(key: string) {
        if (this.stuck) throw new Error('restricted');
        super.removeItem(key);
      }
    }
    const storage = new StuckStorage();
    const attempt = startAppend(storage, 'u1', 'done-order', 1, OP_A);
    storage.stuck = true;
    const result = await resolvePendingAppend(storage, attempt, async () => {
      throw refusal(OP_A);
    });
    assert.equal(result.kind, 'refused');
    assert.equal(result.cleared, false);
    const entry = appendFailureEntry('refused', attempt, (key: string) => key);
    assert.equal(entry.outcome, 'not_applied');
    assert.equal(entry.message, 'operationNotSaved');
  }

  // A resent append prints only the added items the kitchen still has to make.
  {
    const added = [
      { id: 1, status: 'pending' },
      { id: 2, status: 'pending' },
    ];
    const data = { order: { id: 7, status: 'pending' }, added_items: added };
    const load = (order: unknown) =>
      loadResentKitchenOrder(data, async () => ({ data: { order } }));
    const ids = (order: { items: { id: number }[] } | null) => order?.items.map((i) => i.id);
    const now = (one: string, two: string, status = 'pending') => ({
      id: 7,
      status,
      items: [
        { id: 1, status: one },
        { id: 2, status: two },
        { id: 3, status: 'pending' },
      ],
    });
    assert.deepEqual(ids(await load(now('pending', 'pending'))), [1, 2]);
    assert.deepEqual(ids(await load(now('served', 'pending'))), [2]);
    assert.equal(await load(now('served', 'cancelled')), null);
    assert.equal(await load(now('pending', 'pending', 'cancelled')), null);
    const offline = await loadResentKitchenOrder(data, async () => {
      throw networkError;
    });
    assert.deepEqual(ids(offline), [1, 2], 'a failed read still prints the batch');
    assert.equal(
      await loadResentKitchenOrder({ order: data.order }, async () => ({ data: {} })),
      null,
    );
  }

  // One kitchen ticket per append, across views sharing storage and after an Orders page print.
  {
    const local = new MemoryStorage();
    const key = (idempotencyKey: string, userId = 'u1') => ({ userId, idempotencyKey });
    const view =
      (session = new MemoryStorage()) =>
      () => [session, local];
    assert.equal(claimAppendKitchenTicket(key('k1'), view()), true);
    assert.equal(claimAppendKitchenTicket(key('k1'), view()), false);
    assert.equal(claimAppendKitchenTicket(key('k2'), view()), true, 'another append still prints');
    assert.equal(claimAppendKitchenTicket(key('k1', 'u2'), view()), true);
    // Another window has its own memory, so only storage can tell it.
    local.setItem('flo.orders.append-kot-printed.u1', JSON.stringify(['other-window']));
    assert.equal(claimAppendKitchenTicket(key('other-window'), view()), false);
    const session = new MemoryStorage();
    session.setItem('flo.orders.append-kot-printed.u1', JSON.stringify(['orders-page']));
    assert.equal(claimAppendKitchenTicket(key('orders-page'), view(session)), false);
    const blocked = () => {
      throw new Error('restricted');
    };
    assert.equal(claimAppendKitchenTicket(key('k3'), blocked), true);
    assert.equal(claimAppendKitchenTicket(key('k3'), blocked), false);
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

  // The cashier-facing reason comes only from a trusted not-applied refusal.
  {
    const attempt = startAppend(new MemoryStorage(), 'u1', 'order-r', 1, OP_A);
    assert.equal(appendRefusalReason(refusal(OP_A), attempt, String), REFUSAL_MESSAGE);
    assert.equal(appendRefusalReason(untrusted409, attempt, String), null);
    assert.equal(appendRefusalReason(networkError, attempt, String), null);
    assert.equal(appendRefusalReason(refusal(OP_B), attempt, String), null);
    assert.equal(appendRefusalReason(undefined, attempt, String), null);
  }

  // An attempt stored without an operation id takes the caller's, so a refusal is trusted.
  {
    const storage = new MemoryStorage();
    const stored = startAppend(storage, 'legacy-op', 'order-l', 1, undefined as never);
    assert.equal(stored.operationId, undefined);
    const result = await retryPendingAppend(
      storage,
      { ...stored, operationId: OP_A },
      async (a: { operationId?: string }) => {
        throw refusal(a.operationId as string);
      },
    );
    assert.equal(result.kind, 'refused');
    assert.equal(readAppendAttempt(storage, { userId: 'legacy-op' }), null);
  }

  console.log('append recovery tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
