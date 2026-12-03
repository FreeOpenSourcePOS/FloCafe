/**
 * FEL receiver rules and DocElectronico builder (pure).
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/fel-document-builder.test.ts
 */
import { strict as assert } from 'node:assert';
import { buildDocElectronico, tipoDocFor } from '../main/services/fel/document-builder';
import { assertReceiverAllowed, normalizeReceiverInput } from '../main/services/fel/receiver';
import {
  FelBuildError,
  type FelEmitterConfig,
  type FelReceiver,
  type FelSourceBill,
  type FelSourceLine,
} from '../main/services/fel/types';

const general: FelEmitterConfig = {
  regime: 'general',
  nitEmisor: '1234567',
  establecimiento: 1,
  maquina: '1',
};
const pequeno: FelEmitterConfig = { ...general, regime: 'pequeno' };
const cf: FelReceiver = { nit: 'CF', name: 'Consumidor Final', address: 'Ciudad', isCf: true };
const buyer: FelReceiver = { nit: '12345678', name: 'Cliente', address: 'Guatemala', isCf: false };
const opts = { referencia: 'FC-abcd1234-1-1', fecha: '17/07/2025', numeroAcceso: null };

function line(grossCents: number, over: Partial<FelSourceLine> = {}): FelSourceLine {
  return { code: 'P1', description: 'Item', quantity: '1', grossCents, kind: 'B', ...over };
}
function bill(lines: FelSourceLine[], discount: number, expected: number): FelSourceBill {
  return { billId: 1, lines, billDiscountCents: discount, expectedTotalCents: expected };
}
function build(b: FelSourceBill, receiver = cf, emitter = general) {
  return buildDocElectronico(b, receiver, emitter, opts);
}
function parts(r: ReturnType<typeof build>) {
  const d = r.doc.DocElectronico as any;
  return { enc: d.Encabezado, tot: d.Encabezado.Totales, prods: d.Detalles.Productos as any[] };
}
function throwsCode(fn: () => unknown, code: string, label: string) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof FelBuildError, `${label}: expected FelBuildError`);
    assert.equal((e as FelBuildError).code, code, label);
    return;
  }
  assert.fail(`${label}: expected throw ${code}`);
}

const tests: Array<[string, () => void]> = [
  [
    'golden NIT example',
    () => {
      const { tot, prods, enc } = parts(build(bill([line(900000)], 0, 900000), buyer));
      assert.deepEqual(tot, {
        Bruto: 9000,
        Descuento: 0,
        Exento: 0,
        Otros: 0,
        Neto: 8035.71,
        Isr: 0,
        Iva: 964.29,
        Total: 9000,
      });
      const p = prods[0];
      assert.equal(p.Cantidad, 1);
      assert.equal(p.Precio, 9000);
      assert.equal(p.PorcDesc, 0);
      assert.equal(p.ImpBruto, 9000);
      assert.equal(p.ImpDescuento, 0);
      assert.equal(p.ImpNeto, 8035.71);
      assert.equal(p.ImpIva, 964.29);
      assert.equal(p.ImpTotal, 9000);
      assert.equal(p.Medida, '1');
      assert.equal(enc.Receptor.NITReceptor, '12345678');
      assert.equal(enc.DatosAdicionales.TipoReceptor, 4);
      assert.equal(enc.InfoDoc.TipoVenta, 'B');
      assert.equal(enc.InfoDoc.Reversion, 'N');
    },
  ],
  [
    'golden discount example',
    () => {
      const r = build(bill([line(900000)], 15000, 885000), buyer);
      const { tot, prods } = parts(r);
      assert.deepEqual(tot, {
        Bruto: 9000,
        Descuento: 150,
        Exento: 0,
        Otros: 0,
        Neto: 7901.79,
        Isr: 0,
        Iva: 948.21,
        Total: 8850,
      });
      assert.equal(prods[0].PorcDesc, 1.6667);
      assert.equal(prods[0].ImpDescuento, 150);
      assert.equal(prods[0].ImpNeto, 7901.79);
      assert.equal(prods[0].ImpIva, 948.21);
      assert.equal(r.totalCents, 885000);
    },
  ],
  [
    'bill discount prorates by gross with deterministic remainder',
    () => {
      const b = bill([line(1000), line(1000), line(1001)], 100, 2901);
      const a = parts(build(b)).prods.map((p) => p.ImpDescuento);
      const again = parts(build(b)).prods.map((p) => p.ImpDescuento);
      assert.deepEqual(a, again);
      assert.equal(Math.round(a.reduce((s, v) => s + v, 0) * 100), 100);
      assert.deepEqual(a, [0.33, 0.33, 0.34]);
    },
  ],
  [
    'delivery and packaging lines are services',
    () => {
      const { prods } = parts(
        build(bill([line(1000), line(500, { kind: 'S' }), line(300, { kind: 'S' })], 0, 1800)),
      );
      assert.deepEqual(
        prods.map((p) => p.TipoVentaDet),
        ['B', 'S', 'S'],
      );
    },
  ],
  [
    'header totals equal sum of lines',
    () => {
      const lines = [line(1234), line(999), line(2501), line(777, { kind: 'S' }), line(10001)];
      const total = 1234 + 999 + 2501 + 777 + 10001 - 333;
      const { tot, prods } = parts(build(bill(lines, 333, total)));
      const sum = (k: string) => Math.round(prods.reduce((s, p) => s + p[k] * 100, 0));
      assert.equal(Math.round(tot.Bruto * 100), sum('ImpBruto'));
      assert.equal(Math.round(tot.Descuento * 100), sum('ImpDescuento'));
      assert.equal(Math.round(tot.Neto * 100), sum('ImpNeto'));
      assert.equal(Math.round(tot.Iva * 100), sum('ImpIva'));
      assert.equal(Math.round(tot.Total * 100), sum('ImpTotal'));
      assert.equal(Math.round(tot.Total * 100), total);
    },
  ],
  [
    'quantity 3 gross 1000 keeps ImpBruto 10.00',
    () => {
      const p = parts(build(bill([line(1000, { quantity: '3' })], 0, 1000))).prods[0];
      assert.equal(p.ImpBruto, 10);
      assert.equal(p.Precio, 3.333333);
      assert.equal(p.Cantidad, 3);
    },
  ],
  [
    'total mismatch throws fel_total_mismatch',
    () => {
      throwsCode(() => build(bill([line(1000)], 0, 1001)), 'fel_total_mismatch', 'mismatch');
    },
  ],
  [
    'empty document throws fel_empty_document',
    () => {
      throwsCode(() => build(bill([], 0, 0)), 'fel_empty_document', 'empty');
    },
  ],
  [
    'invalid NIT throws fel_invalid_nit',
    () => {
      throwsCode(
        () => build(bill([line(1000)], 0, 1000), { ...buyer, nit: '12-AB' }),
        'fel_invalid_nit',
        'invalid',
      );
    },
  ],
  [
    'pequeno regime uses TipoDoc 3 with Iva 0 and Neto = bruto - desc',
    () => {
      assert.equal(tipoDocFor('pequeno'), 3);
      assert.equal(tipoDocFor('general'), 1);
      const { tot, prods } = parts(build(bill([line(900000)], 15000, 885000), buyer, pequeno));
      assert.equal(tot.Iva, 0);
      assert.equal(tot.Neto, 8850);
      assert.equal(tot.Total, 8850);
      assert.equal(prods[0].ImpIva, 0);
      assert.equal(prods[0].ImpNeto, 8850);
    },
  ],
  [
    'numeroAcceso is written to InfoDoc.NumeroAcceso as string; empty string when null',
    () => {
      const b = bill([line(1000)], 0, 1000);
      assert.equal(parts(build(b)).enc.InfoDoc.NumeroAcceso, '');
      const r = buildDocElectronico(b, cf, general, { ...opts, numeroAcceso: 123456789 });
      assert.equal(parts(r).enc.InfoDoc.NumeroAcceso, '123456789');
    },
  ],
  [
    'product code is capped at 14 chars and padded when missing',
    () => {
      const { prods } = parts(
        build(bill([line(500, { code: '' }), line(500, { code: 'ABCDEFGHIJKLMNOPQ' })], 0, 1000)),
      );
      assert.equal(prods[0].Producto, '00000000000000');
      assert.equal(prods[1].Producto, 'ABCDEFGHIJKLMN');
    },
  ],
  [
    'receiver normalization',
    () => {
      assert.deepEqual(normalizeReceiverInput('1234567-8'), { isCf: false, nit: '12345678' });
      assert.deepEqual(normalizeReceiverInput('12345678k'), { isCf: false, nit: '12345678K' });
      for (const raw of [' cf ', 'C/F', '', null, undefined]) {
        assert.equal(normalizeReceiverInput(raw as any).isCf, true, `cf for ${String(raw)}`);
      }
    },
  ],
  [
    'CF at 2500.00 throws fel_nit_required',
    () => {
      throwsCode(() => assertReceiverAllowed({ isCf: true }, 250000), 'fel_nit_required', 'limit');
      throwsCode(() => build(bill([line(250000)], 0, 250000)), 'fel_nit_required', 'build limit');
    },
  ],
  [
    'CF at 2499.99 passes',
    () => {
      assertReceiverAllowed({ isCf: true }, 249999);
      build(bill([line(249999)], 0, 249999));
      assertReceiverAllowed({ isCf: false }, 250000);
    },
  ],
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`  ok - ${name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL - ${name}\n    ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
