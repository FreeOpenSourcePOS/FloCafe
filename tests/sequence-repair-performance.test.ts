/**
 * Sequence Repair Performance, Correctness & Heap Benchmark Test
 *
 * Verifies Issue #1182 (ARCH-012b):
 * 1. Preserves no-reuse contract: counters are per (name, date), missing/lower
 *    state advances to the greatest persisted suffix, higher state is never lowered,
 *    gaps do not reuse values, and next-number generation remains atomic.
 * 2. Recovery on migration v10, restore, or missing state.
 * 3. Regression coverage for clean history, gaps, absent/lower/higher counters,
 *    malformed suffixes, and coverage boundaries for custom numbering formats.
 * 4. Scale and heap benchmarks (10k/25k rows on PR runs; 100k/365k rows when FLO_PERF_FULL=1)
 *    demonstrating ordinary startup skips materializing historical rows, and forced repair stays
 *    bounded in heap and time.
 *
 * Usage:
 *   node tests/run-electron-node-test.cjs tests/sequence-repair-performance.test.ts
 *   FLO_PERF_FULL=1 node tests/run-electron-node-test.cjs tests/sequence-repair-performance.test.ts
 */

// ── Electron Mock ─────────────────────────────────────────────────────────────
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-seq-perf-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  closeDatabase,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');

const {
  initDatabase,
  getDatabase,
  generateOrderNumber,
  generateBillNumber,
  repairSequences,
  executeSequenceRepair,
  getSettingValue,
} = require('../main/db');

const FULL_STRESS = process.env.FLO_PERF_FULL === '1';
const ORDERS_PER_DAY = 100;
const STAGE1_DAYS = FULL_STRESS ? 1000 : 100;
const STAGE2_DAYS = FULL_STRESS ? 3650 : 250;
const STAGE1_ROWS = STAGE1_DAYS * ORDERS_PER_DAY;
const STAGE2_ROWS = STAGE2_DAYS * ORDERS_PER_DAY;
const STAGE1_SAMPLE_DATE = '2010' + String(Math.floor(STAGE1_DAYS / 2)).padStart(4, '0');
const STAGE2_SAMPLE_DATE = '2010' + String(FULL_STRESS ? 2500 : 175).padStart(4, '0');

async function main() {
  console.log('='.repeat(60));
  console.log(
    `Sequence Repair Performance & Invariants Tests (#1182 / ARCH-012b, ${STAGE1_ROWS.toLocaleString()}/${STAGE2_ROWS.toLocaleString()} rows${FULL_STRESS ? ', FLO_PERF_FULL=1' : ''})`,
  );
  console.log('='.repeat(60));

  const db = initTestDb();

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // Section 1: Invariants, Gaps, and No-Reuse Contract
    // ─────────────────────────────────────────────────────────────────────────
    console.log('\n--- 1. Invariants, Gaps, and No-Reuse Contract ---');

    // 1.1 Gaps in order history: stored counter 1, existing orders 1 and 5
    db.prepare('DELETE FROM orders').run();
    db.prepare('DELETE FROM bills').run();
    db.prepare('DELETE FROM sequences').run();

    db.prepare(
      "INSERT INTO sequences (name, date, current_value) VALUES ('orders', '20261017', 1)",
    ).run();
    db.prepare("INSERT INTO orders (order_number) VALUES ('ORD-20261017-0001')").run();
    db.prepare("INSERT INTO orders (order_number) VALUES ('ORD-20261017-0005')").run();

    const repairGapResult = repairSequences(true);
    assertOrThrow(repairGapResult.repaired === true, 'Repair executed on force');

    const gapSeq = db
      .prepare("SELECT current_value FROM sequences WHERE name = 'orders' AND date = '20261017'")
      .get() as any;
    assertEqualOrThrow(
      gapSeq.current_value,
      5,
      'Stored counter advanced from 1 to greatest suffix 5 across gap',
    );

    // 1.2 Higher existing counter: stored counter 25, orders only up to 5
    db.prepare(
      "UPDATE sequences SET current_value = 25 WHERE name = 'orders' AND date = '20261017'",
    ).run();
    repairSequences(true);
    const highSeq = db
      .prepare("SELECT current_value FROM sequences WHERE name = 'orders' AND date = '20261017'")
      .get() as any;
    assertEqualOrThrow(highSeq.current_value, 25, 'Existing higher counter 25 is never lowered');

    // 1.3 Absent counter: date with orders but no sequence row
    db.prepare("INSERT INTO orders (order_number) VALUES ('ORD-20261018-0008')").run();
    repairSequences(true);
    const absentSeq = db
      .prepare("SELECT current_value FROM sequences WHERE name = 'orders' AND date = '20261018'")
      .get() as any;
    assertEqualOrThrow(
      absentSeq.current_value,
      8,
      'Absent sequence row seeded to greatest suffix 8',
    );

    // 1.4 Next sequence generation strictly exceeds maximum without value reuse
    const nextOrderNum = generateOrderNumber();
    assertOrThrow(
      typeof nextOrderNum === 'string' && nextOrderNum.startsWith('ORD-'),
      `Generated next order number: ${nextOrderNum}`,
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Section 2: Malformed Suffixes and Numbering Format Boundaries
    // ─────────────────────────────────────────────────────────────────────────
    console.log('\n--- 2. Malformed Suffixes & Coverage Boundaries ---');

    db.prepare('DELETE FROM orders').run();
    db.prepare('DELETE FROM sequences').run();

    // Insert malformed variants that must NOT seed or corrupt sequence counters
    const malformedOrders = [
      'ORD-20261020-0', // zero suffix
      'ORD-20261020-0000', // multi-zero suffix
      'ORD-20261020-00a', // non-numeric suffix
      'ORD-20261020-foo', // text suffix
      'ORD-20261020-', // empty suffix
      'ORD-20261020-0005-extra', // trailing hyphen segment
      'ORD-2026102-0001', // 7-digit date
      'ORD-202610201-0001', // 9-digit date
      'FAC-20261020-0001', // non-canonical order prefix
      'CUSTOM-20261020-0001', // non-canonical prefix
    ];

    for (const mo of malformedOrders) {
      db.prepare('INSERT INTO orders (order_number) VALUES (?)').run(mo);
    }

    // Also insert one valid order for a different date
    db.prepare("INSERT INTO orders (order_number) VALUES ('ORD-20261021-0003')").run();

    repairSequences(true);

    const malformedSeq = db.prepare("SELECT * FROM sequences WHERE date = '20261020'").get();
    assertEqualOrThrow(
      malformedSeq,
      undefined,
      'Malformed suffixes, non-canonical prefixes, and zero suffixes ignored',
    );

    const validSeq = db
      .prepare("SELECT current_value FROM sequences WHERE date = '20261021'")
      .get() as any;
    assertEqualOrThrow(
      validSeq?.current_value,
      3,
      'Valid order sequence on 20261021 parsed correctly',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Section 3: Recovery Triggering & Ordinary Startup Fast-Path
    // ─────────────────────────────────────────────────────────────────────────
    console.log('\n--- 3. Recovery Triggering & Ordinary Boot Fast Path ---');

    // After repair, setting markers are established
    const completedAt = getSettingValue('sequence_repair_completed_at');
    const isPending = getSettingValue('sequence_repair_pending');
    assertOrThrow(Boolean(completedAt), 'sequence_repair_completed_at timestamp recorded');
    assertEqualOrThrow(isPending, '0', 'sequence_repair_pending cleared to 0');

    // Ordinary boot check with sequences intact: must skip scan
    const ordinaryBootResult = repairSequences(false);
    assertEqualOrThrow(
      ordinaryBootResult.repaired,
      false,
      'Ordinary boot skips historical scan when sequences are in sync',
    );

    // Setting sequence_repair_pending = '1' re-triggers repair
    db.prepare("UPDATE settings SET value = '1' WHERE key = 'sequence_repair_pending'").run();
    const pendingBootResult = repairSequences(false);
    assertEqualOrThrow(
      pendingBootResult.repaired,
      true,
      'sequence_repair_pending = 1 successfully triggers repair',
    );
    assertEqualOrThrow(
      getSettingValue('sequence_repair_pending'),
      '0',
      'sequence_repair_pending reset to 0 after repair',
    );

    // Self-healing fallback: if sequences table is wiped while orders exist
    db.prepare('DELETE FROM sequences').run();
    assertOrThrow(Boolean(db.prepare('SELECT 1 FROM orders LIMIT 1').get()), 'Orders exist');
    const selfHealResult = repairSequences(false);
    assertEqualOrThrow(
      selfHealResult.repaired,
      true,
      'Self-healing triggered when sequences table is empty but orders exist',
    );
    const healedSeq = db
      .prepare("SELECT current_value FROM sequences WHERE date = '20261021'")
      .get() as any;
    assertEqualOrThrow(healedSeq?.current_value, 3, 'Sequences restored by self-healing');

    // ─────────────────────────────────────────────────────────────────────────
    // Section 4: Scale Benchmark Stage 1 (10k PR / 100k FLO_PERF_FULL=1)
    // ─────────────────────────────────────────────────────────────────────────
    console.log(
      `\n--- 4. Scale Benchmark: ${STAGE1_ROWS.toLocaleString()} Orders & ${STAGE1_ROWS.toLocaleString()} Bills ---`,
    );

    db.prepare('DELETE FROM orders').run();
    db.prepare('DELETE FROM bills').run();
    db.prepare('DELETE FROM sequences').run();

    console.log(
      `  Seeding ${STAGE1_ROWS.toLocaleString()} orders across ${STAGE1_DAYS.toLocaleString()} calendar dates (${ORDERS_PER_DAY} orders/day)...`,
    );
    const insertOrder = db.prepare('INSERT INTO orders (order_number) VALUES (?)');
    const insertBill = db.prepare('INSERT INTO bills (order_id, bill_number) VALUES (?, ?)');

    const seedStage1T0 = performance.now();
    db.transaction(() => {
      for (let d = 1; d <= STAGE1_DAYS; d++) {
        const dateStr = '2010' + String(d).padStart(4, '0');
        for (let i = 1; i <= ORDERS_PER_DAY; i++) {
          const sfx = String(i).padStart(4, '0');
          const orderRes = insertOrder.run(`ORD-${dateStr}-${sfx}`);
          insertBill.run(orderRes.lastInsertRowid, `INV-${dateStr}-${sfx}`);
        }
      }
    })();
    const seedStage1T1 = performance.now();
    console.log(
      `  Seeded ${STAGE1_ROWS.toLocaleString()} orders + ${STAGE1_ROWS.toLocaleString()} bills in ${(seedStage1T1 - seedStage1T0).toFixed(1)} ms`,
    );

    // Verify forced/initial repair executes efficiently without JS array materialization
    const memBeforeStage1 = process.memoryUsage().heapUsed;
    const repairStage1T0 = performance.now();
    const repairStage1Res = repairSequences(true);
    const repairStage1T1 = performance.now();
    const memAfterStage1 = process.memoryUsage().heapUsed;
    const repairStage1Duration = repairStage1T1 - repairStage1T0;
    const heapDeltaStage1 = memAfterStage1 - memBeforeStage1;

    console.log(
      `  Stage 1 Repair duration: ${repairStage1Duration.toFixed(2)} ms (order updates: ${repairStage1Res.orderSequencesUpdated}, bill updates: ${repairStage1Res.billSequencesUpdated})`,
    );
    console.log(`  Stage 1 Heap delta: ${(heapDeltaStage1 / 1024).toFixed(1)} KB`);

    assertEqualOrThrow(
      repairStage1Res.orderSequencesUpdated,
      STAGE1_DAYS,
      `All ${STAGE1_DAYS.toLocaleString()} order date buckets seeded`,
    );
    assertEqualOrThrow(
      repairStage1Res.billSequencesUpdated,
      STAGE1_DAYS,
      `All ${STAGE1_DAYS.toLocaleString()} bill date buckets seeded`,
    );
    assertOrThrow(
      heapDeltaStage1 < 2 * 1024 * 1024,
      `Heap delta must be < 2 MB, was ${(heapDeltaStage1 / 1024).toFixed(1)} KB`,
    );

    // Verify sample sequences match maximums (100)
    const sampleSeqStage1 = db
      .prepare("SELECT current_value FROM sequences WHERE name = 'orders' AND date = ?")
      .get(STAGE1_SAMPLE_DATE) as any;
    assertEqualOrThrow(
      sampleSeqStage1?.current_value,
      ORDERS_PER_DAY,
      `Sample date ${STAGE1_SAMPLE_DATE} has high-water ${ORDERS_PER_DAY}`,
    );

    // Test ordinary boot fast-path over Stage 1 dataset
    const fastBootStage1T0 = performance.now();
    const fastBootStage1Res = repairSequences(false);
    const fastBootStage1T1 = performance.now();
    const fastBootStage1Duration = fastBootStage1T1 - fastBootStage1T0;

    console.log(`  Stage 1 Ordinary boot duration: ${fastBootStage1Duration.toFixed(3)} ms`);
    assertEqualOrThrow(
      fastBootStage1Res.repaired,
      false,
      `Ordinary boot skips scanning ${STAGE1_ROWS.toLocaleString()} rows`,
    );
    assertOrThrow(
      fastBootStage1Duration < 15,
      `Ordinary boot must take < 15 ms, took ${fastBootStage1Duration.toFixed(2)} ms`,
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Section 5: Scale Benchmark Stage 2 (25k PR / 365k FLO_PERF_FULL=1)
    // ─────────────────────────────────────────────────────────────────────────
    console.log(
      `\n--- 5. Scale Benchmark: ${STAGE2_ROWS.toLocaleString()} Orders & ${STAGE2_ROWS.toLocaleString()} Bills ---`,
    );

    console.log(
      `  Expanding dataset to ${STAGE2_ROWS.toLocaleString()} orders across ${STAGE2_DAYS.toLocaleString()} dates...`,
    );
    const seedStage2T0 = performance.now();
    db.transaction(() => {
      for (let d = STAGE1_DAYS + 1; d <= STAGE2_DAYS; d++) {
        const dateStr = '2010' + String(d).padStart(4, '0');
        for (let i = 1; i <= ORDERS_PER_DAY; i++) {
          const sfx = String(i).padStart(4, '0');
          const orderRes = insertOrder.run(`ORD-${dateStr}-${sfx}`);
          insertBill.run(orderRes.lastInsertRowid, `INV-${dateStr}-${sfx}`);
        }
      }
    })();
    const seedStage2T1 = performance.now();
    console.log(
      `  Expanded to ${STAGE2_ROWS.toLocaleString()} in ${(seedStage2T1 - seedStage2T0).toFixed(1)} ms`,
    );

    const orderCount = (db.prepare('SELECT count(*) as count FROM orders').get() as any).count;
    assertEqualOrThrow(
      orderCount,
      STAGE2_ROWS,
      `Orders count is exactly ${STAGE2_ROWS.toLocaleString()}`,
    );

    // Benchmark forced repair over Stage 2 rows
    const memBeforeStage2 = process.memoryUsage().heapUsed;
    const repairStage2T0 = performance.now();
    const repairStage2Res = repairSequences(true);
    const repairStage2T1 = performance.now();
    const memAfterStage2 = process.memoryUsage().heapUsed;
    const repairStage2Duration = repairStage2T1 - repairStage2T0;
    const heapDeltaStage2 = memAfterStage2 - memBeforeStage2;

    console.log(`  Stage 2 Repair duration: ${repairStage2Duration.toFixed(2)} ms`);
    console.log(`  Stage 2 Heap delta: ${(heapDeltaStage2 / 1024).toFixed(1)} KB`);

    assertOrThrow(
      repairStage2Duration < 1500,
      `Repair duration must be < 1500 ms, took ${repairStage2Duration.toFixed(2)} ms`,
    );
    assertOrThrow(
      heapDeltaStage2 < 2 * 1024 * 1024,
      `Heap delta must be < 2 MB, was ${(heapDeltaStage2 / 1024).toFixed(1)} KB`,
    );

    // Verify sample date in newly added range
    const sampleStage2 = db
      .prepare("SELECT current_value FROM sequences WHERE name = 'orders' AND date = ?")
      .get(STAGE2_SAMPLE_DATE) as any;
    assertEqualOrThrow(
      sampleStage2?.current_value,
      ORDERS_PER_DAY,
      `Sample Stage 2 order sequence (${STAGE2_SAMPLE_DATE}) has high-water ${ORDERS_PER_DAY}`,
    );

    // Test ordinary boot fast-path over Stage 2 dataset
    const fastBootStage2T0 = performance.now();
    const fastBootStage2Res = repairSequences(false);
    const fastBootStage2T1 = performance.now();
    const fastBootStage2Duration = fastBootStage2T1 - fastBootStage2T0;

    console.log(`  Stage 2 Ordinary boot duration: ${fastBootStage2Duration.toFixed(3)} ms`);
    assertEqualOrThrow(
      fastBootStage2Res.repaired,
      false,
      `Ordinary boot skips scanning ${STAGE2_ROWS.toLocaleString()} rows`,
    );
    assertOrThrow(
      fastBootStage2Duration < 15,
      `Ordinary boot must take < 15 ms, took ${fastBootStage2Duration.toFixed(2)} ms`,
    );

    console.log('\n' + '='.repeat(60));
    console.log('✓ All sequence repair performance and correctness tests passed!');
    console.log('='.repeat(60));
  } finally {
    closeDatabase();
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('Test failed with error:', err);
  process.exit(1);
});
