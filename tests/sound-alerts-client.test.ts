/**
 * Renderer sound alerts: kitchen snapshot diffing, repeats and acknowledgement,
 * mute and volume, and the built-in fallback for a missing custom sound.
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/sound-alerts-client.test.ts
 */
import * as assert from 'node:assert/strict';
import { diffKdsSnapshot, type KdsSnapshotOrder } from '../frontend/src/lib/sound/kds-diff';
import { AlertController, type ActiveAlert } from '../frontend/src/lib/sound/controller';
import { SoundEngine } from '../frontend/src/lib/sound/engine';
import { defaultAlertSetting, normalizeSoundConfig } from '../shared/sound-alerts';

const order = (
  id: number,
  items: [number, string, number?][],
  scheduled_for?: string,
): KdsSnapshotOrder => ({
  id,
  scheduled_for,
  items: items.map(([itemId, status, quantity = 1]) => ({ id: itemId, status, quantity })),
});

function alertsBetween(before: KdsSnapshotOrder[], after: KdsSnapshotOrder[]): string {
  const base = diffKdsSnapshot(null, before);
  return diffKdsSnapshot(base.seen, after)
    .alerts.map((alert) => `${alert.key}:${alert.subject}`)
    .join(',');
}

// ── Kitchen snapshots ───────────────────────────────────────────────────────
assert.equal(
  diffKdsSnapshot(null, [order(1, [[1, 'pending']])]).alerts.length,
  0,
  'the first snapshot after connecting never alerts',
);
const one = [order(1, [[1, 'pending']])];
assert.equal(alertsBetween(one, one), '', 'an unchanged snapshot is silent');
assert.equal(alertsBetween([], one), 'new_kitchen_order:1', 'a new order alerts');
assert.equal(
  alertsBetween([], [order(2, [[5, 'pending']], '2026-01-01 10:00:00')]),
  'scheduled_release:2',
  'a released scheduled order has its own alert',
);
assert.equal(
  alertsBetween([], [order(3, [[6, 'served']])]),
  '',
  'an order with nothing to cook is silent',
);
assert.equal(
  alertsBetween(one, [
    order(1, [
      [1, 'pending'],
      [2, 'pending'],
    ]),
  ]),
  'new_kitchen_order:1',
  'added items alert',
);
for (const status of ['preparing', 'ready', 'served']) {
  assert.equal(
    alertsBetween(one, [order(1, [[1, status]])]),
    '',
    `kitchen progress to ${status} is silent`,
  );
}
assert.equal(
  alertsBetween(one, [order(1, [[1, 'voided']])]),
  'kitchen_order_changed:1',
  'a void alerts',
);
assert.equal(
  alertsBetween(one, [order(1, [[1, 'pending', 3]])]),
  'kitchen_order_changed:1',
  'a quantity change alerts',
);
assert.equal(
  alertsBetween(one, [order(1, [[9, 'pending']])]),
  'kitchen_order_changed:1',
  'a replaced item alerts once, as a change',
);
assert.equal(alertsBetween(one, []), 'kitchen_order_changed:1', 'a cancelled order alerts');
assert.equal(
  alertsBetween([order(1, [[1, 'served']])], []),
  '',
  'a served order leaving the board is silent',
);

// ── Controller ──────────────────────────────────────────────────────────────
async function controllerTests() {
  const timers: { at: number; task: () => void; id: number }[] = [];
  let clock = 0;
  let nextId = 0;
  const realSet = global.setTimeout;
  const realClear = global.clearTimeout;
  (global as any).setTimeout = (task: () => void, delay: number) => {
    nextId += 1;
    timers.push({ at: clock + delay, task, id: nextId });
    return nextId;
  };
  (global as any).clearTimeout = (id: number) => {
    const index = timers.findIndex((timer) => timer.id === id);
    if (index >= 0) timers.splice(index, 1);
  };
  const advance = (ms: number) => {
    const until = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) break;
      const timer = timers.shift()!;
      clock = timer.at;
      timer.task();
    }
    clock = until;
  };
  try {
    const played: [string, number][] = [];
    let banner: ActiveAlert[] = [];
    const config = normalizeSoundConfig({
      order_ready: { enabled: true, sound: 'preset:chime', volume: 80, repeat: 3 },
      low_stock: { enabled: true, sound: 'preset:pop', volume: 60, repeat: 'until_ack' },
    });
    const controller = new AlertController(
      {
        play: (reference, _fallback, volume) => {
          played.push([reference, volume]);
          return 0.5;
        },
      },
      (alerts) => (banner = alerts),
      null,
      { muted: false, volume: 50 },
      () => clock,
    );
    controller.raise('order_ready', '1');
    assert.equal(played.length, 0, 'nothing plays before the configuration arrives');
    controller.setConfig(config);

    controller.raise('payment_received', '1');
    assert.equal(played.length, 0, 'a disabled alert is silent');

    controller.raise('order_ready', '1');
    assert.deepEqual(played[0], ['preset:chime', 40], 'device volume scales the alert volume');
    assert.equal(banner.length, 1, 'a banner accompanies the sound');
    controller.raise('order_ready', '1');
    assert.equal(played.length, 1, 'the same record does not ring twice at once');
    advance(60_000);
    assert.equal(played.length, 3, 'a numbered repeat plays that many times');
    assert.equal(banner.length, 0, 'and its banner clears');

    played.length = 0;
    controller.raise('low_stock', 'p1');
    advance(10_000);
    assert.ok(played.length >= 5, 'until-dismissed keeps repeating');
    assert.equal(banner[0].persistent, true);
    controller.acknowledge('low_stock');
    const afterAck = played.length;
    advance(30_000);
    assert.equal(played.length, afterAck, 'acknowledging stops the repeat');
    assert.equal(banner.length, 0);

    controller.setDevice({ muted: true, volume: 100 });
    played.length = 0;
    controller.raise('order_ready', '2');
    assert.equal(played[0][1], 0, 'a muted device plays at zero volume');
    assert.equal(banner.length, 1, 'but still shows the banner');
    controller.acknowledge('order_ready');

    // Disabling an active until_ack alert immediately stops repeating and clears its banner.
    controller.setDevice({ muted: false, volume: 50 });
    played.length = 0;
    controller.raise('low_stock', 'p2');
    advance(2_500);
    assert.ok(played.length >= 2, 'until_ack alert rings while enabled');
    assert.equal(banner.length, 1);
    assert.equal(banner[0].persistent, true);
    const playedBeforeDisable = played.length;
    controller.setConfig({
      ...config,
      low_stock: { ...config.low_stock, enabled: false },
    });
    assert.equal(banner.length, 0, 'disabling an active alert clears its banner immediately');
    advance(30_000);
    assert.equal(
      played.length,
      playedBeforeDisable,
      'disabling an active until_ack alert stops future repeat rings',
    );

    // Downgrading an active until_ack alert to a finite repeat stops infinite rings and auto-dismisses.
    controller.setConfig(config);
    played.length = 0;
    controller.raise('low_stock', 'p3');
    advance(2_500);
    assert.ok(played.length >= 2);
    assert.equal(banner[0].persistent, true);
    const playedBeforeDowngrade = played.length;
    controller.setConfig({
      ...config,
      low_stock: { ...config.low_stock, enabled: true, repeat: 2 },
    });
    assert.equal(banner.length, 1, 'banner remains briefly after downgrade');
    assert.equal(banner[0].persistent, false, 'downgraded alert drops persistent flag');
    advance(5_000);
    assert.equal(
      played.length,
      playedBeforeDowngrade,
      'downgrading until_ack to finite stops the infinite repeat timer',
    );
    assert.equal(banner.length, 1, 'banner stays visible until ALERT_BANNER_MS elapses');
    advance(5_000);
    assert.equal(banner.length, 0, 'downgraded alert auto-dismisses after normal banner timeout');
    assert.equal(played.length, playedBeforeDowngrade, 'no rings occur after downgrade');

    // Promoting an active finite alert to until_ack cancels pending auto-dismiss and repeats until acked.
    controller.setConfig({
      ...config,
      order_ready: { ...config.order_ready, enabled: true, repeat: 1 },
    });
    played.length = 0;
    controller.raise('order_ready', 'o100');
    assert.equal(played.length, 1);
    assert.equal(banner.length, 1);
    assert.equal(banner[0].persistent, false);
    controller.setConfig({
      ...config,
      order_ready: { ...config.order_ready, enabled: true, repeat: 'until_ack' },
    });
    assert.equal(banner.length, 1, 'promoted alert keeps banner active');
    assert.equal(banner[0].persistent, true, 'promoted alert sets persistent=true');
    advance(20_000);
    assert.equal(banner.length, 1, 'promoted alert cancels finite auto-dismiss timer');
    assert.ok(played.length > 1, 'promoted alert keeps repeating until acknowledged');
    controller.acknowledge('order_ready');
    assert.equal(banner.length, 0);
    controller.dispose();
  } finally {
    global.setTimeout = realSet;
    global.clearTimeout = realClear;
  }
}

// ── Engine fallback ─────────────────────────────────────────────────────────
async function engineTests() {
  let oscillators = 0;
  let buffers = 0;
  const node = () => {
    const self: any = {
      connect: (next: unknown) => next,
      start() {},
      stop() {},
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
    };
    return self;
  };
  class FakeContext {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    async resume() {
      this.state = 'running';
    }
    createOscillator() {
      oscillators += 1;
      return node();
    }
    createGain() {
      return node();
    }
    createBufferSource() {
      buffers += 1;
      return node();
    }
    async decodeAudioData(data: ArrayBuffer) {
      if (data.byteLength < 4) throw new Error('corrupt');
      return { duration: 1.5 };
    }
  }
  (global as any).window = { AudioContext: FakeContext };
  const engine = new SoundEngine();
  assert.equal(engine.play('preset:bell', 'bell', 80), 0, 'nothing plays before unlocking');
  assert.equal(await engine.unlock(), true);
  engine.play('custom:missing', 'bell', 80);
  assert.ok(oscillators > 0, 'a missing custom sound falls back to the built-in preset');

  const record = (id: string, sha256: string) =>
    ({ id, sha256, name: id }) as unknown as Parameters<SoundEngine['load']>[0][number];
  const failed = await engine.load(
    [record('good', 'a'), record('bad', 'b')],
    async (id) => new ArrayBuffer(id === 'good' ? 16 : 1),
  );
  assert.deepEqual(failed, ['bad'], 'an undecodable sound is reported');
  oscillators = 0;
  assert.equal(engine.play('custom:good', 'bell', 80), 1.5, 'a decoded sound plays');
  assert.equal(buffers, 1);
  assert.equal(oscillators, 0);
  engine.play('custom:bad', 'alert', 80);
  assert.ok(oscillators > 0, 'an undecodable sound falls back');
  assert.deepEqual(
    await engine.load([record('good', 'changed')], async () => {
      throw new Error('offline');
    }),
    [],
    'a cached sound survives a network drop',
  );
  assert.equal(engine.play('custom:good', 'bell', 80), 1.5);
  assert.equal(defaultAlertSetting('new_kitchen_order').sound, 'preset:bell');
  delete (global as any).window;
}

(async () => {
  await controllerTests();
  await engineTests();
  console.log('Sound alert client tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
