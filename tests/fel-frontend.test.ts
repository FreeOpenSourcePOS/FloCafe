/**
 * FEL gate in the renderer: what may be printed or sent over WhatsApp before certification.
 * The API is a stub; no dialog host is mounted unless a test attaches one.
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/fel-frontend.test.ts
 */
import Module from 'node:module';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';

type Call = { method: 'get' | 'post'; url: string; body?: unknown };
const calls: Call[] = [];
let felView: Record<string, unknown> = {};
let externalReply: { status: number; data: unknown } = { status: 200, data: {} };

const apiStub = {
  get: async (url: string) => {
    calls.push({ method: 'get', url });
    if (url.startsWith('/fel/bills/')) return { data: felView };
    throw new Error(`unexpected GET ${url}`);
  },
  post: async (url: string, body?: unknown) => {
    calls.push({ method: 'post', url, body });
    if (url === '/whatsapp/send') return { data: { ok: true } };
    if (url.endsWith('/certify')) return { data: felView };
    if (url.endsWith('/external')) {
      if (externalReply.status !== 200) {
        throw Object.assign(new Error('external refused'), {
          response: { status: externalReply.status, data: externalReply.data },
        });
      }
      return { data: externalReply.data };
    }
    throw new Error(`unexpected POST ${url}`);
  },
};
const toastStub = Object.assign(() => undefined, {
  success: () => undefined,
  error: () => undefined,
});

const moduleWithLoad = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = moduleWithLoad._load;
moduleWithLoad._load = function (request: string, parent: unknown, isMain: boolean) {
  const from = (parent as { filename?: string } | null)?.filename ?? '';
  if (request === '@/lib/api' || (request === './api' && from.includes('frontend/src/lib/')))
    return { __esModule: true, default: apiStub };
  if (request === 'react-hot-toast') return { __esModule: true, default: toastStub };
  return originalLoad.call(this, request, parent, isMain);
};

const fel = require('../frontend/src/lib/fel');
const share = require('../frontend/src/lib/whatsapp-share');

function view(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...fel.unknownFelView(), ...overrides };
}

const paidBill = {
  id: 41,
  bill_number: 'B-41',
  total: 100,
  payment_status: 'paid',
  order: { created_at: '2026-12-03 18:00:00', items: [] },
};
const tenant = { business_name: 'Cafe', currency: 'GTQ', country: 'GT' };
const t = (key: string) => key;

async function main(): Promise<void> {
  // A print window reserved on the click must not stay empty in front of the FEL dialog.
  {
    const fakeWindow = () => ({
      closed: false,
      close() {
        this.closed = true;
      },
    });
    felView = view({ status: 'certified', documentId: 1, serie: 'S', autorizacion: 'A' });
    const kept = fakeWindow();
    const quick = await fel.withReservedPrintWindow(kept, () =>
      fel.ensureFelBeforePrint({ ...paidBill, id: 51, fel: null }),
    );
    assertOrThrow(quick.result.proceed, 'a certified bill prints');
    assertOrThrow(
      quick.printWindow === kept && !kept.closed,
      'no dialog keeps the reserved window',
    );

    const detachHost = fel.useFelPromptStore.getState().attachHost();
    felView = view({ status: 'rejected', documentId: 1, lastError: 'XML INVALIDO' });
    const covered = fakeWindow();
    const pending = fel.withReservedPrintWindow(covered, () =>
      fel.ensureFelBeforePrint({ ...paidBill, id: 52, fel: null }),
    );
    for (let i = 0; i < 20 && fel.useFelPromptStore.getState().queue.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const [open] = fel.useFelPromptStore.getState().queue;
    assertOrThrow(Boolean(open), 'the rejected bill opens the certification dialog');
    assertOrThrow(covered.closed, 'the empty reserved window closes when the dialog opens');
    fel.useFelPromptStore.getState().settle(open.id, { bill: paidBill, proceed: true });
    const afterDialog = await pending;
    assertEqualOrThrow(afterDialog.printWindow, undefined, 'printing opens a fresh window');
    detachHost();
  }

  // A mistyped NIT or CUI blocks checkout before anything is charged.
  assertEqualOrThrow(
    fel.felCheckoutProblem(true, false, '63', 100),
    'invalid_nit',
    'bad NIT digit',
  );
  assertEqualOrThrow(
    fel.felCheckoutProblem(true, false, '3234975011601', 100),
    'invalid_cui',
    'bad CUI digit',
  );
  assertEqualOrThrow(fel.felCheckoutProblem(true, false, '6310948-4', 100), null, 'valid NIT');
  assertEqualOrThrow(fel.felCheckoutProblem(true, false, '1000002k', 100), null, 'K is valid');
  assertEqualOrThrow(fel.felCheckoutProblem(true, false, '', 3000), 'nit_required', 'CF limit');
  assertEqualOrThrow(fel.felCheckoutProblem(true, true, '63', 3000), null, 'outside skips checks');
  assertEqualOrThrow(fel.felCheckoutProblem(false, false, '63', 3000), null, 'FEL off');

  // From Q2,500 (tip excluded) a sale invoiced here needs a NIT before checkout.
  assertEqualOrThrow(fel.felInvoiceableAmount(2600, 150), 2450, 'tip is not invoiced');
  assertOrThrow(fel.felNitMissing(true, false, '', 2500), 'Q2,500 with no NIT is blocked');
  assertOrThrow(
    fel.felNitMissing(true, false, ' c/f ', 3000),
    'typed CF is still Consumidor Final',
  );
  assertOrThrow(!fel.felNitMissing(true, false, '1234567K', 3000), 'a NIT unblocks');
  assertOrThrow(!fel.felNitMissing(true, false, '', 2499.99), 'below Q2,500 CF is allowed');
  assertOrThrow(!fel.felNitMissing(true, true, '', 3000), 'invoiced outside needs no NIT');
  assertOrThrow(!fel.felNitMissing(false, false, '', 3000), 'FEL off never blocks');

  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };

  try {
    console.log('\n1. without a dialog host a pending bill is neither printed nor sent');
    felView = view({ status: 'pending', documentId: 1, receptorNit: 'CF' });
    const check = await fel.ensureFelBeforePrint({ ...paidBill });
    assertEqualOrThrow(check.proceed, false, 'nothing proceeds without a host');
    assertEqualOrThrow(warnings.length, 1, 'one warning');
    assertEqualOrThrow(warnings[0].length, 1, 'the warning carries no payload');
    assertOrThrow(String(warnings[0][0]).startsWith('[FEL]'), 'warning is tagged');

    calls.length = 0;
    await share.sendBillViaFlo({ ...paidBill }, '+50255555555', tenant, t, {}, 'es-GT');
    assertOrThrow(
      !calls.some((call) => call.url === '/whatsapp/send'),
      'an uncertified paid bill is not sent over WhatsApp',
    );

    console.log('\n2. a voiding document is never printed, even with an access number');
    for (const voiding of [
      view({ status: 'voiding', documentId: 1 }),
      view({ status: 'voiding', documentId: 1, numeroAcceso: 100000001 }),
    ]) {
      assertEqualOrThrow(fel.felNeedsCertification(voiding), true, 'voiding blocks the print');
      felView = voiding;
      assertEqualOrThrow(
        (await fel.ensureFelBeforePrint({ ...paidBill })).proceed,
        false,
        'voiding does not proceed',
      );
    }
    assertEqualOrThrow(
      fel.felNeedsCertification(view({ status: 'voided' })),
      false,
      'a voided document still prints the plain ticket',
    );

    console.log('\n3. a certified bill is sent with its FEL identifiers');
    felView = view({
      status: 'certified',
      documentId: 1,
      serie: 'SERIE1',
      preimpreso: '4321',
      autorizacion: 'AUTH-0001',
    });
    calls.length = 0;
    await share.sendBillViaFlo(
      { ...paidBill },
      '+50255555555',
      tenant,
      t,
      { fel: { receptor: '1234567', external: false } },
      'es-GT',
    );
    const sent = calls.find((call) => call.url === '/whatsapp/send');
    assertOrThrow(sent, 'a certified bill is sent');
    const body = String((sent!.body as { body: string }).body);
    for (const text of ['Serie: SERIE1', 'Número: 4321', 'Autorización: AUTH-0001'])
      assertOrThrow(body.includes(text), `message includes "${text}"`);

    console.log('\n4. a contingency bill is sent with its access number');
    felView = view({ status: 'pending', documentId: 1, numeroAcceso: 100000007 });
    calls.length = 0;
    await share.sendBillViaFlo({ ...paidBill }, '+50255555555', tenant, t, {}, 'es-GT');
    const contingency = calls.find((call) => call.url === '/whatsapp/send');
    assertOrThrow(contingency, 'a contingency bill is sent');
    assertOrThrow(
      String((contingency!.body as { body: string }).body).includes('No. de Acceso: 100000007'),
      'message includes the access number',
    );

    console.log('\n4b. an externally invoiced bill is sent as a non-fiscal receipt');
    felView = view({ status: 'external' });
    calls.length = 0;
    await share.sendBillViaFlo({ ...paidBill }, '+50255555555', tenant, t, {}, 'es-GT');
    const external = calls.find((call) => call.url === '/whatsapp/send');
    assertOrThrow(external, 'an external bill is sent');
    const externalBody = String((external!.body as { body: string }).body);
    assertOrThrow(externalBody.includes('COMPROBANTE NO FISCAL'), 'message is non-fiscal');
    assertOrThrow(!externalBody.includes('Autorización'), 'message has no authorization');
    assertEqualOrThrow(
      fel.felNeedsCertification(view({ status: 'external' })),
      false,
      'external prints',
    );

    console.log('\n4c. invoiced outside: the bill is marked, never certified');
    const outside = { receptor: null, external: true };
    felView = view({ status: 'none' });
    externalReply = { status: 200, data: view({ status: 'external' }) };
    calls.length = 0;
    const marked = await fel.ensureFelBeforePrint({ ...paidBill, id: 42 }, outside);
    assertEqualOrThrow(marked.proceed, true, 'a marked bill prints');
    assertEqualOrThrow(marked.bill.fel.status, 'external', 'the print uses the external view');
    assertEqualOrThrow(
      calls.map((call) => `${call.method} ${call.url}`).join(','),
      'get /fel/bills/42,post /fel/bills/42/external',
      'the mark replaces certification',
    );

    console.log('\n4c2. later prints of a marked checkout reuse the mark');
    calls.length = 0;
    const stale = { ...paidBill, id: 42, fel: view({ status: 'pending', documentId: 1 }) };
    const reprint = await fel.ensureFelBeforePrint(stale, outside);
    assertEqualOrThrow(reprint.proceed, true, 'the reprint goes ahead');
    assertEqualOrThrow(reprint.bill.fel.status, 'external', 'the reprint uses the mark');
    assertEqualOrThrow(calls.length, 0, 'no second mark or certify');

    console.log('\n4c3. a print while the mark is in flight joins it');
    felView = view({ status: 'none' });
    calls.length = 0;
    const [first, second] = await Promise.all([
      fel.ensureFelBeforePrint({ ...paidBill, id: 45 }, outside),
      fel.ensureFelBeforePrint({ ...paidBill, id: 45 }, outside),
    ]);
    assertEqualOrThrow(first.proceed && second.proceed, true, 'both go ahead');
    assertEqualOrThrow(
      calls.filter((call) => call.url === '/fel/bills/45/external').length,
      1,
      'one mark only',
    );

    console.log('\n4d. a refused mark is reported and the bill is certified as usual');
    fel.useFelPromptStore.setState({ notice: null });
    externalReply = { status: 409, data: { code: 'fel_external_not_allowed' } };
    felView = view({ status: 'certified', documentId: 1, serie: 'S', autorizacion: 'A' });
    calls.length = 0;
    const refused = await fel.ensureFelBeforePrint({ ...paidBill, id: 43, fel: null }, outside);
    assertEqualOrThrow(refused.proceed, true, 'the certified bill prints');
    assertEqualOrThrow(
      fel.useFelPromptStore.getState().notice?.code,
      'fel_external_not_allowed',
      'the refusal is shown',
    );
    assertEqualOrThrow(
      calls.map((call) => call.url).join(','),
      '/fel/bills/43/external,/fel/bills/43/certify',
      'certification follows the refusal',
    );

    console.log('\n4e. without a dialog host a failed mark neither certifies nor prints');
    fel.useFelPromptStore.setState({ notice: null });
    externalReply = { status: 500, data: { error: 'boom' } };
    calls.length = 0;
    const failed = await fel.ensureFelBeforePrint({ ...paidBill, id: 44, fel: null }, outside);
    assertEqualOrThrow(failed.proceed, false, 'nothing prints');
    assertEqualOrThrow(
      calls.map((call) => call.url).join(','),
      '/fel/bills/44/external',
      'no certify call',
    );
    calls.length = 0;
    const again = await fel.ensureFelBeforePrint({ ...paidBill, id: 44, fel: null }, outside);
    assertEqualOrThrow(again.proceed, false, 'still nothing prints');
    assertEqualOrThrow(calls.length, 0, 'a closed failure is not marked again on its own');
    assertEqualOrThrow(
      fel.useFelPromptStore.getState().notice,
      null,
      'a failed mark is not reported as a refusal',
    );

    console.log('\n5. an unpaid bill is sent without a FEL lookup');
    calls.length = 0;
    await share.sendBillViaFlo(
      { ...paidBill, payment_status: 'pending' },
      '+50255555555',
      tenant,
      t,
      {},
      'es-GT',
    );
    assertEqualOrThrow(
      calls.map((call) => call.url).join(','),
      '/whatsapp/send',
      'only the send request is made',
    );
  } finally {
    console.warn = originalWarn;
  }
}

main().then(
  () => {
    console.log('\nfel-frontend: all assertions passed');
  },
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
