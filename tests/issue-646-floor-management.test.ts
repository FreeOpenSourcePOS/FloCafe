/**
 * Integration Test: Floor management (Issue #646)
 *
 * Tests that:
 * A) PATCH /api/tables/floors/:name renames every table on that floor
 * B) PATCH to an existing floor merges the source into the target in one UPDATE
 * C) DELETE /api/tables/floors/:name moves all tables on that floor to NULL
 *    (the Unassigned bucket) — tables themselves are preserved
 * D) Both endpoints reject empty / missing new names with 400
 * E) Both endpoints require owner/manager role (cashier is denied)
 * F) URL-encoded floor names (with %20, etc.) work end-to-end
 *
 * Regression test for Issue #646: edit/manage floors in table settings.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/issue-646-floor-management.test.ts
 */

// ── Electron Mock ────────────────────────────────────────────────────────────
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-floors-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  assertGreaterThanOrThrow,
  closeDatabase,
  getDatabase,
  now,
} = require('./helpers/test-setup');

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJWTSecret } = require('../main/routes/auth');
const { tableRoutes } = require('../main/routes/tables');

async function main() {
  console.log('Integration Test: Floor management (Issue #646)');
  console.log('='.repeat(50));

  const db = initTestDb();
  const { authHeader: ownerAuth } = seedOwnerUser(db);
  const { authHeader: managerAuth } = seedManagerUser(db);

  // Inline cashier seed — no test-setup helper exists for it, and we only need it
  // to assert that the owner/manager-only floor endpoints reject the cashier role.
  const cashierId = 'cash-test-001';
  const cashierHash = bcrypt.hashSync('testpass123', 10);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    cashierId,
    'Test Cashier',
    'cashier@test.local',
    cashierHash,
    'cashier',
    null,
    1,
    now(),
    now(),
  );
  const cashierToken = jwt.sign(
    { userId: cashierId, email: 'cashier@test.local', role: 'cashier' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const cashierAuth = { Authorization: `Bearer ${cashierToken}` };

  const app = createApp({
    '/api/tables': tableRoutes,
  });
  const { baseUrl, server } = await startServer(app);

  try {
    // ═══════════════════════════════════════════════════════════════════
    // Seed: three tables on "Ground", two on "First", one unassigned.
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Seed: tables across multiple floors ───');

    const seedRows: Array<[string, string, string | null]> = [
      ['tbl-g-1', 'G1', 'Ground'],
      ['tbl-g-2', 'G2', 'Ground'],
      ['tbl-g-3', 'G3', 'Ground'],
      ['tbl-f-1', 'F1', 'First'],
      ['tbl-f-2', 'F2', 'First'],
      ['tbl-u-1', 'U1', null],
    ];
    const insert = db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const [id, number, floor] of seedRows) {
      insert.run(id, number, 4, floor, now(), now());
    }
    console.log(`   ✓ Seeded ${seedRows.length} tables across three buckets`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario A: Rename floor "Ground" → "Main"
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario A: PATCH /api/tables/floors/Ground renames every row ───');

    const renameRes = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'PATCH',
      headers: ownerAuth,
      body: JSON.stringify({ newName: 'Main' }),
    });

    assertEqualOrThrow(renameRes.status, 200, 'PATCH /floors/Ground returns 200');
    assertEqualOrThrow(renameRes.data.floor, 'Main', 'Response echoes new floor name');
    assertEqualOrThrow(renameRes.data.previousFloor, 'Ground', 'Response echoes previous name');
    assertEqualOrThrow(renameRes.data.affected, 3, 'affected count equals tables on Ground');

    const afterRename = db
      .prepare(
        `SELECT id, floor FROM tables WHERE id IN ('tbl-g-1', 'tbl-g-2', 'tbl-g-3', 'tbl-f-1', 'tbl-f-2', 'tbl-u-1') ORDER BY id`,
      )
      .all() as Array<{ id: string; floor: string | null }>;
    const groundFloor = afterRename.filter((r) => r.floor === 'Ground');
    const mainFloor = afterRename.filter((r) => r.floor === 'Main');
    const firstFloor = afterRename.filter((r) => r.floor === 'First');
    assertEqualOrThrow(groundFloor.length, 0, 'No tables left on "Ground" after rename');
    assertEqualOrThrow(mainFloor.length, 3, 'All three Ground tables now on "Main"');
    assertEqualOrThrow(firstFloor.length, 2, '"First" tables untouched');
    console.log(`   ✓ Ground (0) → Main (3); First (2), Unassigned (1) unchanged`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario B: Rename "Main" → "First" merges into the existing target
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario B: Rename to an existing floor merges them ───');

    const mergeRes = await api(baseUrl, '/api/tables/floors/Main', {
      method: 'PATCH',
      headers: ownerAuth,
      body: JSON.stringify({ newName: 'First' }),
    });

    assertEqualOrThrow(mergeRes.status, 200, 'Merge rename returns 200');
    assertEqualOrThrow(mergeRes.data.affected, 3, 'affected count is 3 (Main tables moved)');

    const afterMerge = db
      .prepare(`SELECT COUNT(*) AS n FROM tables WHERE floor = 'First'`)
      .get() as { n: number };
    assertEqualOrThrow(afterMerge.n, 5, 'First now holds all 5 tables (2 original + 3 merged)');

    const mainLeft = db.prepare(`SELECT COUNT(*) AS n FROM tables WHERE floor = 'Main'`).get() as {
      n: number;
    };
    assertEqualOrThrow(mainLeft.n, 0, 'No tables left on "Main" after merge');
    console.log(`   ✓ Main (3 tables) merged into First (now 5)`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario C: DELETE floor "First" → all 5 tables move to Unassigned
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario C: DELETE /api/tables/floors/First unassigns every table ───');

    db.prepare(`UPDATE tables SET position_x = 25, position_y = 40 WHERE floor = 'First'`).run();

    const deleteRes = await api(baseUrl, '/api/tables/floors/First', {
      method: 'DELETE',
      headers: ownerAuth,
    });

    assertEqualOrThrow(deleteRes.status, 200, 'DELETE /floors/First returns 200');
    assertEqualOrThrow(deleteRes.data.removedFloor, 'First', 'Response echoes removed floor');
    assertEqualOrThrow(deleteRes.data.affected, 5, 'affected count is 5');
    assertEqualOrThrow(deleteRes.data.floor, null, 'Response confirms new floor is null');

    const afterDelete = db
      .prepare(`SELECT COUNT(*) AS n FROM tables WHERE floor IS NULL`)
      .get() as { n: number };
    assertEqualOrThrow(
      afterDelete.n,
      6,
      'All 6 tables now unassigned (5 + the original unassigned)',
    );

    const staleCoords = db
      .prepare(
        `SELECT COUNT(*) AS n FROM tables WHERE position_x IS NOT NULL OR position_y IS NOT NULL`,
      )
      .get() as { n: number };
    assertEqualOrThrow(staleCoords.n, 0, 'Deleting a floor clears stale position_x and position_y');

    const stillFirst = db
      .prepare(`SELECT COUNT(*) AS n FROM tables WHERE floor = 'First'`)
      .get() as { n: number };
    assertEqualOrThrow(stillFirst.n, 0, 'No tables left on "First"');
    console.log(`   ✓ All 5 tables on First moved to Unassigned; tables preserved`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario D: 400 on empty / missing newName
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario D: empty / missing newName is rejected ───');

    const missingName = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'PATCH',
      headers: ownerAuth,
      body: JSON.stringify({}),
    });
    assertEqualOrThrow(missingName.status, 400, 'Missing newName returns 400');
    assertEqualOrThrow(
      missingName.data.code,
      'FLOOR_NAME_REQUIRED',
      'Error code is FLOOR_NAME_REQUIRED',
    );

    const blankName = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'PATCH',
      headers: ownerAuth,
      body: JSON.stringify({ newName: '   ' }),
    });
    assertEqualOrThrow(blankName.status, 400, 'Whitespace newName returns 400');
    console.log(`   ✓ Validation rejects empty / whitespace newName`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario E: RBAC — cashier denied, manager allowed
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario E: RBAC enforced ───');

    const cashierPatch = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'PATCH',
      headers: cashierAuth,
      body: JSON.stringify({ newName: 'X' }),
    });
    assertEqualOrThrow(cashierPatch.status, 403, 'Cashier PATCH is denied');

    const cashierDelete = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'DELETE',
      headers: cashierAuth,
    });
    assertEqualOrThrow(cashierDelete.status, 403, 'Cashier DELETE is denied');

    // 'Ground' has zero rows by this point (Scenario A renamed them all), so a
    // rename here would return 200 with affected: 0 and prove nothing. Seed a
    // manager-scoped floor so the allowed-request assertion covers a real move.
    db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('tbl-mgr-1', 'M1', 4, 'Ground', now(), now());

    const managerRename = await api(baseUrl, '/api/tables/floors/Ground', {
      method: 'PATCH',
      headers: managerAuth,
      body: JSON.stringify({ newName: 'Patio' }),
    });
    assertEqualOrThrow(managerRename.status, 200, 'Manager PATCH is allowed');
    assertEqualOrThrow(managerRename.data.affected, 1, 'Manager rename moved the seeded table');
    const mgrPersisted = db.prepare(`SELECT floor FROM tables WHERE id = 'tbl-mgr-1'`).get() as {
      floor: string;
    };
    assertEqualOrThrow(mgrPersisted.floor, 'Patio', 'Persisted row landed on "Patio"');
    console.log(`   ✓ Cashier denied (403), Manager allowed (200, affected 1, persisted)`);

    // ═══════════════════════════════════════════════════════════════════
    // Scenario F: URL-encoded floor names round-trip
    // ═══════════════════════════════════════════════════════════════════
    console.log('\n─── Scenario F: URL-encoded floor names ───');

    // Use a name that actually requires encoding. `encodeURIComponent('Mezzanine')`
    // is a no-op, so the prior shape of this test passed even when decoding was
    // broken. "Mezzanine Level" round-trips through `%20` and exercises the
    // Express path-decoder that feeds `req.params.name`.
    const encodedFloor = 'Mezzanine Level';
    const encodedFloorEscaped = encodeURIComponent(encodedFloor);
    assertOrThrow(
      encodedFloorEscaped.includes('%20'),
      `Encoded form contains %20: ${encodedFloorEscaped}`,
    );

    db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('tbl-sp-1', 'S1', 4, encodedFloor, now(), now());
    db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('tbl-sp-2', 'S2', 4, encodedFloor, now(), now());

    const encodedRename = await api(baseUrl, `/api/tables/floors/${encodedFloorEscaped}`, {
      method: 'PATCH',
      headers: ownerAuth,
      body: JSON.stringify({ newName: 'Mezz' }),
    });
    assertEqualOrThrow(encodedRename.status, 200, 'URL-encoded rename works');
    assertEqualOrThrow(
      encodedRename.data.previousFloor,
      encodedFloor,
      'Server saw the decoded floor name',
    );
    assertEqualOrThrow(encodedRename.data.affected, 2, 'Both Mezzanine tables renamed');

    const stillThere = db
      .prepare(`SELECT COUNT(*) AS n FROM tables WHERE floor = 'Mezz'`)
      .get() as { n: number };
    assertEqualOrThrow(stillThere.n, 2, 'Tables land on "Mezz"');
    console.log(`   ✓ "Mezzanine Level" → "Mezz" via ${encodedFloorEscaped}`);

    console.log('\n─── Tables list in natural name order ───');
    for (const number of ['Table10', 'Table2', 'table1', 'Table9']) {
      db.prepare(
        `INSERT INTO tables (id, number, capacity, floor, created_at, updated_at)
         VALUES (?, ?, 4, 'Natural', ?, ?)`,
      ).run(`tbl-nat-${number}`, number, now(), now());
    }
    const natural = await api(baseUrl, '/api/tables?floor=Natural', { headers: ownerAuth });
    assertEqualOrThrow(
      natural.data.tables.map((table: { name: string }) => table.name).join(','),
      'table1,Table2,Table9,Table10',
      'numbers inside table names sort by value',
    );

    console.log('\n─── PATCH /positions moves a table between floors ───');
    db.prepare(
      `INSERT INTO tables (id, number, capacity, floor, status, created_at, updated_at)
       VALUES ('tbl-move', 'MV1', 4, NULL, 'occupied', ?, ?)`,
    ).run(now(), now());
    db.prepare(
      "INSERT INTO orders (order_number, table_id, status) VALUES ('MV-O1', 'tbl-move', 'pending')",
    ).run();
    const orderBefore = db.prepare("SELECT * FROM orders WHERE order_number = 'MV-O1'").get();
    const patchPositions = (position: Record<string, unknown>, headers = ownerAuth) =>
      api(baseUrl, '/api/tables/positions', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          positions: [{ id: 'tbl-move', position_x: 20, position_y: 30, ...position }],
        }),
      });
    const movedRow = () =>
      db
        .prepare("SELECT floor, position_x, position_y, status FROM tables WHERE id = 'tbl-move'")
        .get() as Record<string, unknown>;

    const badFloor = await patchPositions({ floor: 7 });
    assertEqualOrThrow(badFloor.status, 400, 'a non-text floor is rejected');
    assertEqualOrThrow(movedRow().position_x, null, 'a rejected move writes nothing');
    const denied = await patchPositions(
      { floor: 'Patio' },
      { Authorization: `Bearer ${cashierToken}` },
    );
    assertEqualOrThrow(denied.status, 403, 'cashier cannot move tables');

    const onto = await patchPositions({ floor: '  Patio ' });
    assertEqualOrThrow(onto.status, 200, 'the move is saved');
    assertEqualOrThrow(movedRow().floor, 'Patio', 'floor is trimmed and saved');
    assertEqualOrThrow(movedRow().position_x, 20, 'position is saved with the floor');
    assertEqualOrThrow(movedRow().status, 'occupied', 'status is untouched');
    assertEqualOrThrow(
      JSON.stringify(db.prepare("SELECT * FROM orders WHERE order_number = 'MV-O1'").get()),
      JSON.stringify(orderBefore),
      'the active order is untouched',
    );

    const lastFloorChanges = () => {
      const row = db
        .prepare(
          "SELECT details_json FROM audit_log WHERE action = 'table.moved' ORDER BY rowid DESC",
        )
        .get() as { details_json: string };
      return JSON.stringify(JSON.parse(row.details_json).floor_changes);
    };
    assertEqualOrThrow(
      lastFloorChanges(),
      JSON.stringify([{ id: 'tbl-move', previous_floor: null, floor: 'Patio' }]),
      'the audit names both floors',
    );
    await patchPositions({ floor: 'Patio' });
    assertEqualOrThrow(lastFloorChanges(), '[]', 'an unchanged floor is not a floor change');

    await patchPositions({ position_x: 40 });
    assertEqualOrThrow(movedRow().floor, 'Patio', 'omitting floor keeps it');
    await patchPositions({ floor: null });
    assertEqualOrThrow(movedRow().floor, null, 'null clears the floor');

    console.log('\n✅ All floor management scenarios passed');
  } catch (error: any) {
    console.error('\n✗ Test failed:', error?.message || error);
    if (error?.stack) console.error(error.stack);
    process.exitCode = 1;
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main();
