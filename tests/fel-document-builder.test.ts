/**
 * FEL receiver rules and DocElectronico builder (pure).
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/fel-document-builder.test.ts
 */
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import { buildDocElectronico, tipoDocFor } from '../main/services/fel/document-builder';
import {
  assertReceiverAllowed,
  isCui,
  isValidNit,
  normalizeReceiverInput,
} from '../main/services/fel/receiver';
import {
  FelBuildError,
  type FelEmitterConfig,
  type FelReceiver,
  type FelSourceBill,
  type FelSourceLine,
} from '../main/services/fel/types';

const eq = (actual: unknown, expected: unknown, message = 'values equal') =>
  assertEqualOrThrow(actual, expected, message);
const deq = (actual: unknown, expected: unknown, message = 'values deep-equal') =>
  assertEqualOrThrow(JSON.stringify(actual), JSON.stringify(expected), message);

const general: FelEmitterConfig = {
  regime: 'general',
  nitEmisor: '1234567',
  establecimiento: 1,
  maquina: '1',
};
const pequeno: FelEmitterConfig = { ...general, regime: 'pequeno' };
const cf: FelReceiver = { nit: 'CF', name: 'Consumidor Final', address: 'Ciudad', isCf: true };
const buyer: FelReceiver = { nit: '12345679', name: 'Cliente', address: 'Guatemala', isCf: false };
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
    assertOrThrow(e instanceof FelBuildError, `${label}: expected FelBuildError`);
    eq((e as FelBuildError).code, code, label);
    return;
  }
  throw new Error(`${label}: expected throw ${code}`);
}

const tests: Array<[string, () => void]> = [
  [
    'golden NIT example',
    () => {
      const { tot, prods, enc } = parts(build(bill([line(900000)], 0, 900000), buyer));
      deq(tot, {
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
      eq(p.Cantidad, 1);
      eq(p.Precio, 9000);
      eq(p.PorcDesc, 0);
      eq(p.ImpBruto, 9000);
      eq(p.ImpDescuento, 0);
      eq(p.ImpNeto, 8035.71);
      eq(p.ImpIva, 964.29);
      eq(p.ImpTotal, 9000);
      eq(p.Medida, '1');
      eq(enc.Receptor.NITReceptor, '12345679');
      eq(enc.DatosAdicionales.TipoReceptor, 4);
      eq(enc.InfoDoc.TipoVenta, 'B');
      eq(enc.InfoDoc.Reversion, 'N');
    },
  ],
  [
    'golden discount example',
    () => {
      const r = build(bill([line(900000)], 15000, 885000), buyer);
      const { tot, prods } = parts(r);
      deq(tot, {
        Bruto: 9000,
        Descuento: 150,
        Exento: 0,
        Otros: 0,
        Neto: 7901.79,
        Isr: 0,
        Iva: 948.21,
        Total: 8850,
      });
      eq(prods[0].PorcDesc, 1.6667);
      eq(prods[0].ImpDescuento, 150);
      eq(prods[0].ImpNeto, 7901.79);
      eq(prods[0].ImpIva, 948.21);
      eq(r.totalCents, 885000);
    },
  ],
  [
    'bill discount prorates by gross with deterministic remainder',
    () => {
      const b = bill([line(1000), line(1000), line(1001)], 100, 2901);
      const a = parts(build(b)).prods.map((p) => p.ImpDescuento);
      const again = parts(build(b)).prods.map((p) => p.ImpDescuento);
      deq(a, again);
      eq(Math.round(a.reduce((s, v) => s + v, 0) * 100), 100);
      deq(a, [0.33, 0.33, 0.34]);
    },
  ],
  [
    'delivery and packaging lines are services',
    () => {
      const { prods } = parts(
        build(bill([line(1000), line(500, { kind: 'S' }), line(300, { kind: 'S' })], 0, 1800)),
      );
      deq(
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
      eq(Math.round(tot.Bruto * 100), sum('ImpBruto'));
      eq(Math.round(tot.Descuento * 100), sum('ImpDescuento'));
      eq(Math.round(tot.Neto * 100), sum('ImpNeto'));
      eq(Math.round(tot.Iva * 100), sum('ImpIva'));
      eq(Math.round(tot.Total * 100), sum('ImpTotal'));
      eq(Math.round(tot.Total * 100), total);
    },
  ],
  [
    'quantity 3 gross 1000 keeps ImpBruto 10.00',
    () => {
      const p = parts(build(bill([line(1000, { quantity: '3' })], 0, 1000))).prods[0];
      eq(p.ImpBruto, 10);
      eq(p.Precio, 3.333333);
      eq(p.Cantidad, 3);
    },
  ],
  [
    'total mismatch throws fel_total_mismatch',
    () => {
      throwsCode(() => build(bill([line(1000)], 0, 1001)), 'fel_total_mismatch', 'mismatch');
    },
  ],
  [
    'invalid lines throw fel_invalid_line',
    () => {
      for (const quantity of ['0', 'abc', '-1']) {
        throwsCode(
          () => build(bill([line(1000, { quantity })], 0, 1000)),
          'fel_invalid_line',
          `quantity ${quantity}`,
        );
      }
      throwsCode(() => build(bill([line(-1)], 0, -1)), 'fel_invalid_line', 'negative gross');
      throwsCode(() => build(bill([line(10.5)], 0, 10)), 'fel_invalid_line', 'fractional gross');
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
    'a NIT with a wrong check digit throws fel_invalid_nit before reaching Ainnova',
    () => {
      for (const nit of ['63109484', '12345679', '19', '1000002K']) {
        assertOrThrow(isValidNit(nit), `${nit} has a valid check digit`);
      }
      for (const nit of ['63109485', '99999999', '12345678', '1234567K']) {
        assertOrThrow(!isValidNit(nit), `${nit} has a wrong check digit`);
        throwsCode(
          () => build(bill([line(1000)], 0, 1000), { ...buyer, nit }),
          'fel_invalid_nit',
          nit,
        );
      }
    },
  ],
  [
    'a 13-digit CUI is sent as TipoReceptor 2',
    () => {
      for (const cui of ['3234975001601']) {
        const { enc } = parts(build(bill([line(1000)], 0, 1000), { ...buyer, nit: cui }));
        eq(enc.Receptor.NITReceptor, cui, `${cui} is the receiver id`);
        eq(enc.DatosAdicionales.TipoReceptor, 2, `${cui} is a CUI`);
      }
      const { enc } = parts(build(bill([line(1000)], 0, 1000), buyer));
      eq(enc.DatosAdicionales.TipoReceptor, 4, 'a NIT stays TipoReceptor 4');
      assertOrThrow(isCui('3234975001601'), 'isCui recognizes a 13-digit CUI');
      assertOrThrow(!isCui('12345678'), 'a NIT is not a CUI');
    },
  ],
  [
    'an invalid CUI throws fel_invalid_cui before reaching Ainnova',
    () => {
      for (const [cui, why] of [
        ['3234975011601', 'wrong check digit'],
        ['3234975002301', 'department 23 does not exist'],
        ['3234975001618', 'Alta Verapaz has 17 municipalities, not 18'],
        ['3234975001600', 'municipality 00'],
      ]) {
        throwsCode(
          () => build(bill([line(1000)], 0, 1000), { ...buyer, nit: cui }),
          'fel_invalid_cui',
          why,
        );
      }
    },
  ],
  [
    'pequeno regime uses TipoDoc 3 and sends bruto - desc as exento, with no neto or IVA',
    () => {
      eq(tipoDocFor('pequeno'), 3);
      eq(tipoDocFor('general'), 1);
      const { tot, prods } = parts(build(bill([line(900000)], 15000, 885000), buyer, pequeno));
      eq(tot.Iva, 0);
      eq(tot.Neto, 0);
      eq(tot.Exento, 8850);
      eq(tot.Total, 8850);
      eq(prods[0].ImpIva, 0);
      eq(prods[0].ImpNeto, 0);
      eq(prods[0].ImpExento, 8850);
      eq(prods[0].ImpTotal, 8850);
    },
  ],
  [
    'general regime never sends an exento amount',
    () => {
      const { tot, prods } = parts(build(bill([line(1000)], 0, 1000)));
      eq(tot.Exento, 0);
      eq(prods[0].ImpExento, 0);
    },
  ],
  [
    'numeroAcceso is written to InfoDoc.NumeroAcceso as string; empty string when null',
    () => {
      const b = bill([line(1000)], 0, 1000);
      eq(parts(build(b)).enc.InfoDoc.NumeroAcceso, '');
      const r = buildDocElectronico(b, cf, general, { ...opts, numeroAcceso: 123456789 });
      eq(parts(r).enc.InfoDoc.NumeroAcceso, '123456789');
    },
  ],
  [
    'product code is capped at 14 chars and padded when missing',
    () => {
      const { prods } = parts(
        build(bill([line(500, { code: '' }), line(500, { code: 'ABCDEFGHIJKLMNOPQ' })], 0, 1000)),
      );
      eq(prods[0].Producto, '00000000000000');
      eq(prods[1].Producto, 'ABCDEFGHIJKLMN');
    },
  ],
  [
    'receiver normalization',
    () => {
      deq(normalizeReceiverInput('1234567-8'), { isCf: false, nit: '12345678' });
      deq(normalizeReceiverInput('12345678k'), { isCf: false, nit: '12345678K' });
      for (const raw of [' cf ', 'C/F', '', null, undefined]) {
        eq(normalizeReceiverInput(raw as any).isCf, true, `cf for ${String(raw)}`);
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
