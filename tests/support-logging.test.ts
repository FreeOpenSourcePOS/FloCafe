/**
 * Support-log shape: one line per print job, repeated cloud errors collapse, and server rejection
 * reasons are carried through. These lines are attached to tickets, so they must stay bounded.
 */
import assert from 'node:assert/strict';
import { formatPrintJobLogLine } from '../main/printers/print-job-log';
import {
  REPEATED_ERROR_LOG_INTERVAL,
  RepeatedErrorLogGate,
  serverErrorReason,
} from '../main/services/cloud-sync-error-log';

const cases: Array<[string, () => void]> = [
  [
    'a printed network job logs outcome, transport, target and duration without detail',
    () => {
      const line = formatPrintJobLogLine({
        kind: 'receipt',
        result: { ok: true, correlationId: 'c-1', stage: 'dispatch' },
        transport: 'network',
        printerName: 'Kitchen\nEpson',
        host: '192.168.1.50',
        port: 9100,
        durationMs: 42.6,
      });
      assert.equal(
        line,
        '[Print] job=receipt outcome=printed stage=dispatch transport=network ' +
          'printer="Kitchen Epson" target=192.168.1.50:9100 duration_ms=43 correlation_id=c-1',
      );
    },
  ],
  [
    'a failed job adds the failure class and OS error code',
    () => {
      const line = formatPrintJobLogLine({
        kind: 'kot',
        result: {
          ok: false,
          correlationId: 'c-2',
          stage: 'dispatch',
          failureClass: 'timeout',
          platformErrorCode: 1801,
        },
        transport: 'usb',
        durationMs: 10,
      });
      assert.match(line, /outcome=failed/);
      assert.match(line, /failure_class=timeout os_error=1801$/);
      assert.doesNotMatch(line, /printer=/);
      assert.doesNotMatch(line, /target=/);
    },
  ],
  [
    'a failed job without a classified failure reports unknown',
    () => {
      const line = formatPrintJobLogLine({
        kind: 'payment_ticket',
        result: { ok: false, correlationId: 'c-3', stage: 'prepare' },
        transport: 'unknown',
        durationMs: 0,
      });
      assert.match(line, /failure_class=unknown$/);
    },
  ],
  [
    'a job that only produced bytes is logged as prepared, not printed',
    () => {
      const line = formatPrintJobLogLine({
        kind: 'payment_ticket',
        result: { ok: true, correlationId: 'c-5', stage: 'dispatch' },
        transport: 'webusb',
        durationMs: 3,
        dispatched: false,
      });
      assert.match(line, /outcome=prepared /);
    },
  ],
  [
    'printer names are capped so a long name cannot flood the log',
    () => {
      const line = formatPrintJobLogLine({
        kind: 'receipt',
        result: { ok: true, correlationId: 'c-4', stage: 'dispatch' },
        transport: 'usb',
        printerName: 'x'.repeat(500),
        durationMs: 1,
      });
      const printer = /printer="(x+)"/.exec(line)?.[1] ?? '';
      assert.equal(printer.length, 80);
    },
  ],
  [
    'the repeat gate logs the first occurrence, then one line per interval',
    () => {
      const gate = new RepeatedErrorLogGate();
      const logged: number[] = [];
      for (let i = 0; i < REPEATED_ERROR_LOG_INTERVAL * 2 + 5; i++) {
        const count = gate.next('heartbeat failed (401)');
        if (count) logged.push(count);
      }
      assert.deepEqual(logged, [1, REPEATED_ERROR_LOG_INTERVAL, REPEATED_ERROR_LOG_INTERVAL * 2]);
    },
  ],
  [
    'the repeat gate treats different messages separately and resets after success',
    () => {
      const gate = new RepeatedErrorLogGate();
      assert.equal(gate.next('heartbeat failed (401)'), 1);
      assert.equal(gate.next('command poll failed (401)'), 1);
      assert.equal(gate.next('heartbeat failed (401)'), 0);
      gate.reset();
      assert.equal(gate.next('heartbeat failed (401)'), 1);
    },
  ],
  [
    'the repeat gate keeps heartbeat and command counters apart for the same message',
    () => {
      const gate = new RepeatedErrorLogGate();
      assert.equal(gate.next('heartbeat: fetch failed'), 1);
      assert.equal(gate.next('command: fetch failed'), 1);
      gate.reset('heartbeat: ');
      assert.equal(gate.next('heartbeat: fetch failed'), 1);
      assert.equal(gate.next('command: fetch failed'), 0);
    },
  ],
  [
    'serverErrorReason returns the server error text, sanitized and capped',
    () => {
      assert.equal(
        serverErrorReason({ error: 'timestamp outside tolerance' }),
        ': timestamp outside tolerance',
      );
      assert.equal(serverErrorReason({ error: 'a\u0000b' }), ': a b');
      assert.equal(serverErrorReason({ error: 'x'.repeat(400) }).length, 2 + 160);
      assert.equal(serverErrorReason({}), '');
      assert.equal(serverErrorReason(null), '');
      assert.equal(serverErrorReason({ error: 42 }), '');
    },
  ],
];

let failed = 0;
for (const [name, run] of cases) {
  try {
    run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}
if (failed > 0) {
  throw new Error(`${failed} support-logging case(s) failed`);
}
