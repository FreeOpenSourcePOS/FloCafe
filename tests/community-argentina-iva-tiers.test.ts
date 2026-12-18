/**
 * Argentina community pack: AFIP IVA tiers (21%, 10.5%, 27%, exempt) extract correctly from
 * tax-inclusive prices, and the original categories and default mappings are unchanged.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/community-argentina-iva-tiers.test.ts
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-argentina-iva-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const { TaxEngine } = require('../main/services/tax-engine');
const pack = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../main/tax-packs/community-argentina.json'), 'utf8'),
);

for (const id of ['standard', 'packaging', 'delivery', 'service_charge', 'addon', 'unclassified']) {
  assert.ok(
    pack.categories.some((c: { id: string }) => c.id === id),
    `original category ${id} must remain`,
  );
}
assert.equal(pack.defaultCategories.product, 'standard');
assert.equal(pack.inclusivePricingDefault, true);

const line = (id: string, category: string) => ({
  lineId: id,
  kind: 'product',
  quantity: '1',
  unitPrice: '121',
  productCategoryId: category,
});
const result = TaxEngine.calculate({
  pack,
  country: 'AR',
  jurisdiction: '*',
  businessType: 'restaurant',
  transactionDate: '2026-12-01',
  lines: [
    line('std', 'standard'),
    line('red', 'reduced'),
    line('ele', 'elevated'),
    line('exe', 'exempt'),
  ],
});
const byId = Object.fromEntries(result.lines.map((l: any) => [l.lineId, l]));
assert.equal(byId.std.taxAmount, '21.00', 'standard extracts 21% from 121');
assert.equal(byId.red.taxAmount, '11.50', 'reduced extracts 10.5% from 121');
assert.equal(byId.ele.taxAmount, '25.72', 'elevated extracts 27% from 121');
assert.equal(byId.exe.taxAmount, '0.00', 'exempt emits no tax');
assert.equal(byId.exe.components.length, 0, 'exempt emits no tax line');
assert.equal(byId.exe.taxBehavior, 'exempt');
assert.equal(byId.exe.categoryId, 'exempt');

fs.rmSync(testDir, { recursive: true, force: true });
console.log('community-argentina-iva-tiers: ok');
