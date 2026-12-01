import assert from 'node:assert/strict';

const { printerService } =
  require('../frontend/src/lib/printer/PrinterService') as typeof import('../frontend/src/lib/printer/PrinterService');

type TransferBehavior = (
  endpoint: number,
  data: ArrayBuffer,
) => Promise<{ status: string; bytesWritten: number }>;

function makeMockDevice(options: {
  productName?: string;
  vendorId?: number;
  endpointOut?: number;
  transferOut?: TransferBehavior;
  claimInterface?: () => Promise<void>;
}) {
  const endpointOut = options.endpointOut ?? 2;
  const clearHaltCalls: Array<{ direction: string; endpoint: number }> = [];
  const transferCalls: Array<{ endpoint: number; bytes: number[] }> = [];
  let openCalls = 0;
  let claimCalls = 0;
  let releaseCalls = 0;
  let closeCalls = 0;

  const configuration = {
    configurationValue: 1,
    interfaces: [
      {
        interfaceNumber: 0,
        alternates: [
          {
            interfaceClass: 0x07,
            endpoints: [{ type: 'bulk', direction: 'out', endpointNumber: endpointOut }],
          },
        ],
      },
    ],
  };

  const device: any = {
    vendorId: options.vendorId ?? 0x04b8,
    productId: 0x0202,
    productName: options.productName ?? 'USB Test Printer',
    manufacturerName: 'Test',
    serialNumber: `SN-${options.vendorId ?? 1}`,
    configuration,
    configurations: [configuration],
    open: async () => {
      openCalls += 1;
    },
    selectConfiguration: async () => {},
    claimInterface: async () => {
      claimCalls += 1;
      if (options.claimInterface) await options.claimInterface();
    },
    releaseInterface: async () => {
      releaseCalls += 1;
    },
    close: async () => {
      closeCalls += 1;
    },
    clearHalt: async (direction: string, endpoint: number) => {
      clearHaltCalls.push({ direction, endpoint });
    },
    transferOut: async (endpoint: number, data: ArrayBuffer) => {
      transferCalls.push({ endpoint, bytes: Array.from(new Uint8Array(data)) });
      if (options.transferOut) return options.transferOut(endpoint, data);
      return { status: 'ok', bytesWritten: data.byteLength };
    },
  };

  return {
    device,
    clearHaltCalls,
    transferCalls,
    get openCalls() {
      return openCalls;
    },
    get claimCalls() {
      return claimCalls;
    },
    get releaseCalls() {
      return releaseCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
  };
}

function setNavigatorUsb(devices: any[], requestDeviceImpl?: () => Promise<any>) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      usb: {
        getDevices: async () => devices,
        requestDevice: requestDeviceImpl ?? (async () => devices[0]),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    },
  });
}

let completed = false;
process.on('beforeExit', (code) => {
  if (!completed && code === 0) {
    console.error('printer-webusb-transfer.test.ts exited before run() completed');
    process.exit(1);
  }
});

async function run(): Promise<void> {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  try {
    printerService.setPrintMode('escpos');

    // 1. Stall transfer rejects and invokes clearHalt('out', endpoint) without retrying.
    {
      const mock = makeMockDevice({
        endpointOut: 3,
        transferOut: async () => ({ status: 'stall', bytesWritten: 0 }),
      });
      setNavigatorUsb([mock.device]);
      await printerService.connect();
      assert.equal(printerService.isConnected, true);

      await assert.rejects(
        () => printerService.print(new Uint8Array([1, 2, 3, 4])),
        /stall.*0\/4/,
        'stalled transferOut must reject with status and byte count',
      );
      assert.deepEqual(mock.clearHaltCalls, [{ direction: 'out', endpoint: 3 }]);
      assert.equal(mock.transferCalls.length, 1, 'stalled transfer must not blindly auto-retry');

      await printerService.disconnect();
    }

    // 2. Partial write rejects with incomplete-write error and never retries.
    {
      const mock = makeMockDevice({
        endpointOut: 2,
        transferOut: async () => ({ status: 'ok', bytesWritten: 2 }),
      });
      setNavigatorUsb([mock.device]);
      await printerService.connect();

      await assert.rejects(
        () => printerService.print(new Uint8Array([10, 20, 30, 40])),
        /2\/4/,
        'partial transferOut must reject with incomplete byte count',
      );
      assert.equal(mock.clearHaltCalls.length, 0, 'ok partial write does not invoke clearHalt');
      assert.equal(mock.transferCalls.length, 1, 'partial write must not auto-retry buffer');

      await printerService.disconnect();
    }

    // 3. Full write succeeds cleanly.
    {
      const mock = makeMockDevice({ endpointOut: 2 });
      setNavigatorUsb([mock.device]);
      await printerService.connect();
      await printerService.print(new Uint8Array([0x1b, 0x40]));
      assert.equal(mock.transferCalls.length, 1);
      await printerService.disconnect();
    }

    // 4a. Concurrent print() and printToConfiguredDevice() serialize through runExclusive without interleaving.
    {
      const events: string[] = [];
      let releaseFirstTransfer!: () => void;
      const firstTransferGate = new Promise<void>((resolve) => {
        releaseFirstTransfer = resolve;
      });
      let firstTransferStarted!: () => void;
      const firstTransferStartedPromise = new Promise<void>((resolve) => {
        firstTransferStarted = resolve;
      });
      let callCount = 0;

      const mock = makeMockDevice({
        productName: 'Serialized Printer',
        transferOut: async (_ep, data) => {
          callCount += 1;
          const idx = callCount;
          events.push(`transfer-${idx}-start`);
          if (idx === 1) {
            firstTransferStarted();
            await firstTransferGate;
          }
          events.push(`transfer-${idx}-end`);
          return { status: 'ok', bytesWritten: data.byteLength };
        },
      });

      setNavigatorUsb([mock.device]);
      await printerService.connect();

      const p1 = printerService.print(new Uint8Array([1, 2]));
      await firstTransferStartedPromise;
      const p2 = printerService.print(new Uint8Array([3, 4]));
      const p3 = printerService.printToConfiguredDevice(
        new Uint8Array([5, 6]),
        'Serialized Printer',
      );

      // Wait a tick to ensure queued calls do not overlap while p1 is awaiting.
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(
        events,
        ['transfer-1-start'],
        'queued print calls must wait for active transferOut',
      );

      releaseFirstTransfer();
      await Promise.all([p1, p2, p3]);

      assert.deepEqual(events, [
        'transfer-1-start',
        'transfer-1-end',
        'transfer-2-start',
        'transfer-2-end',
        'transfer-3-start',
        'transfer-3-end',
      ]);
      await printerService.disconnect();
    }

    // 4b. Hung transferOut() does not block disconnect() or future operations.
    {
      let closeCallsOnHung = 0;
      const hungMock = makeMockDevice({
        productName: 'Hung Printer',
        vendorId: 0x04b9,
        transferOut: () => new Promise(() => {}),
      });
      const origClose = hungMock.device.close;
      hungMock.device.close = async () => {
        closeCallsOnHung += 1;
        await origClose();
      };

      setNavigatorUsb([hungMock.device]);
      await printerService.connect();

      const hungPrint = printerService.print(new Uint8Array([1, 2, 3]));
      const queuedPrint = printerService.print(new Uint8Array([4, 5, 6]));
      // Yield a microtask so hungPrint enters transferOutBounded.
      await new Promise((r) => setTimeout(r, 10));

      const disconnectResult = await Promise.race([
        printerService.disconnect().then(() => 'disconnected' as const),
        new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 500)),
      ]);
      assert.equal(
        disconnectResult,
        'disconnected',
        'disconnect() must complete promptly even when transferOut() never resolves',
      );
      await assert.rejects(() => hungPrint, /disconnected/i);
      await assert.rejects(() => queuedPrint, /disconnecting|not connected/i);
      assert.ok(closeCallsOnHung >= 1, 'disconnect() closes the hung USB device');
      assert.equal(printerService.isConnected, false);

      // Verify PrinterService lock is free and a fresh device can connect and print.
      const freshMock = makeMockDevice({ productName: 'Recovered Printer', vendorId: 0x04ba });
      setNavigatorUsb([freshMock.device]);
      await printerService.connect();
      await printerService.print(new Uint8Array([0x1b, 0x40]));
      assert.equal(freshMock.transferCalls.length, 1);
      await printerService.disconnect();
    }

    // 4c. Hung transferOut() times out cleanly, closes the device, and frees connectLock.
    {
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const capturedTimeouts: Array<{ fn: () => void; ms: number }> = [];
      (globalThis as any).setTimeout = (fn: () => void, ms = 0) => {
        if (ms >= 15_000) {
          capturedTimeouts.push({ fn, ms });
          return { fakeTimer: true };
        }
        return origSetTimeout(fn, ms);
      };
      (globalThis as any).clearTimeout = (id: any) => {
        if (id && typeof id === 'object' && id.fakeTimer) return;
        origClearTimeout(id);
      };

      try {
        const stuckMock = makeMockDevice({
          productName: 'Timeout Printer',
          vendorId: 0x04bb,
          transferOut: () => new Promise(() => {}),
        });
        setNavigatorUsb([stuckMock.device]);
        await printerService.connect();

        const stuckPrint = printerService.print(new Uint8Array([9, 8, 7]));
        await new Promise((r) => origSetTimeout(r, 10));
        assert.equal(capturedTimeouts.length, 1, 'transferOut arms timeout timer');
        capturedTimeouts[0].fn();

        await assert.rejects(() => stuckPrint, /timed out/i);
        assert.equal(stuckMock.closeCalls, 1, 'timed-out transfer closes device');
        assert.equal(printerService.isConnected, false, 'timed-out transfer resets connection');
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
    }

    // 4d. Queued connect() while transferOut() is active does not mark status='connecting' or fail the print.
    {
      let releaseTransfer!: () => void;
      const transferGate = new Promise<void>((resolve) => {
        releaseTransfer = resolve;
      });
      let transferStarted!: () => void;
      const transferStartedPromise = new Promise<void>((resolve) => {
        transferStarted = resolve;
      });

      const activeMock = makeMockDevice({
        productName: 'Active Printer',
        vendorId: 0x04bc,
        transferOut: async (_ep, data) => {
          transferStarted();
          await transferGate;
          return { status: 'ok', bytesWritten: data.byteLength };
        },
      });

      let rejectPicker!: (err: unknown) => void;
      const pickerGate = new Promise<any>((_resolve, reject) => {
        rejectPicker = reject;
      });

      setNavigatorUsb([activeMock.device]);
      await printerService.connect();

      const activePrint = printerService.print(new Uint8Array([1, 2, 3, 4]));
      await transferStartedPromise;

      setNavigatorUsb([activeMock.device], () => pickerGate);
      const pendingConnect = printerService.connect();
      assert.equal(
        printerService.status,
        'connected',
        'pending connect() picker must not overwrite connected status while printing',
      );

      releaseTransfer();
      await activePrint;

      rejectPicker(new DOMException('Cancelled', 'NotFoundError'));
      await pendingConnect;
      assert.equal(
        printerService.status,
        'connected',
        'cancelled picker preserves connected status',
      );
      await printerService.disconnect();
    }

    // 4e. Queued printToConfiguredDevice() and connect() abort without opening or remembering a device when disconnect() is pending.
    {
      const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      const storage = new Map<string, string>();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
          removeItem: (key: string) => {
            storage.delete(key);
          },
        },
      });

      let transferStarted!: () => void;
      const transferStartedPromise = new Promise<void>((resolve) => {
        transferStarted = resolve;
      });
      const deviceA = makeMockDevice({
        productName: 'Printer A',
        vendorId: 0x04bd,
        transferOut: () => {
          transferStarted();
          return new Promise(() => {});
        },
      });
      const deviceB = makeMockDevice({
        productName: 'Printer B',
        vendorId: 0x04be,
      });

      const statusesAfterDisconnect: string[] = [];
      let recordingStatuses = false;
      const unsub = printerService.onStatusChange((status) => {
        if (recordingStatuses) statusesAfterDisconnect.push(status);
      });

      try {
        setNavigatorUsb([deviceA.device, deviceB.device], async () => deviceA.device);
        await printerService.connect();
        const rememberedBefore = storage.get('flo-last-usb-printer');
        assert.ok(rememberedBefore?.includes(String(0x04bd)));

        const hungPrint = printerService.print(new Uint8Array([1, 2, 3]));
        await transferStartedPromise;

        const queuedConfiguredPrint = printerService.printToConfiguredDevice(
          new Uint8Array([4, 5, 6]),
          'Printer B',
        );
        setNavigatorUsb([deviceA.device, deviceB.device], async () => deviceB.device);
        const queuedConnect = printerService.connect();
        // Wait a microtask so requestDevice() resolves and connect() queues openDevice() behind printToConfiguredDevice().
        await new Promise((r) => setTimeout(r, 10));

        recordingStatuses = true;
        const disconnectPromise = printerService.disconnect();
        const readyWhileDisconnecting = await printerService.isConfiguredDeviceReady('Printer A');
        assert.equal(readyWhileDisconnecting, false);
        await disconnectPromise;

        await assert.rejects(() => hungPrint, /disconnected/i);
        await assert.rejects(() => queuedConfiguredPrint, /disconnecting/i);
        await assert.rejects(() => queuedConnect, /disconnecting/i);

        assert.equal(deviceB.openCalls, 0, 'queued printToConfiguredDevice/connect must not open Printer B');
        assert.equal(deviceB.claimCalls, 0, 'queued printToConfiguredDevice/connect must not claim Printer B');
        assert.equal(deviceB.transferCalls.length, 0, 'queued printToConfiguredDevice must not transfer to Printer B');
        assert.equal(
          storage.get('flo-last-usb-printer'),
          rememberedBefore,
          'queued operations must not overwrite remembered printer during disconnect',
        );
        assert.ok(
          !statusesAfterDisconnect.includes('connecting') &&
            !statusesAfterDisconnect.includes('connected'),
          `unexpected statuses emitted during disconnect: ${statusesAfterDisconnect.join(', ')}`,
        );
        assert.equal(printerService.isConnected, false);

        // An operation queued immediately after disconnect() starts must succeed once disconnect() finishes.
        const freshDisconnect = printerService.disconnect();
        const postDisconnectPrint = printerService.printToConfiguredDevice(
          new Uint8Array([0x1b, 0x40]),
          'Printer B',
        );
        await Promise.all([freshDisconnect, postDisconnectPrint]);
        assert.equal(deviceB.openCalls, 1);
        assert.equal(deviceB.transferCalls.length, 1);
        await printerService.disconnect();
      } finally {
        unsub();
        if (originalLocalStorage) {
          Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
        } else {
          delete (globalThis as any).localStorage;
        }
      }
    }

    // 5. printToConfiguredDevice() serializes with print() and does not deadlock on printUnlocked/disconnectUnlocked.
    {
      const deviceA = makeMockDevice({ productName: 'Printer A', vendorId: 1 });
      const deviceB = makeMockDevice({ productName: 'Printer B', vendorId: 2 });
      setNavigatorUsb([deviceA.device, deviceB.device]);
      await printerService.connect(); // connects Printer A

      // Switching to Printer B inside printToConfiguredDevice calls openDevice -> disconnectUnlocked and printUnlocked.
      await printerService.printToConfiguredDevice(new Uint8Array([7, 8, 9]), 'Printer B');
      assert.equal(deviceA.releaseCalls, 1);
      assert.equal(deviceA.closeCalls, 1);
      assert.equal(deviceB.transferCalls.length, 1);

      // Failing claimInterface triggers catch -> disconnectUnlocked inside runExclusive without deadlocking.
      const failingDevice = makeMockDevice({
        productName: 'Failing Printer',
        vendorId: 3,
        claimInterface: async () => {
          throw new Error('claim failed');
        },
      });
      setNavigatorUsb([failingDevice.device]);
      await assert.rejects(
        () => printerService.printToConfiguredDevice(new Uint8Array([1]), 'Failing Printer'),
        /claim failed/,
      );
      assert.equal(failingDevice.closeCalls, 1);
      assert.equal(printerService.isConnected, false);
    }

    console.log(
      '✓ WebUSB transferOut stall/partial-write and runExclusive serialization tests passed',
    );
    completed = true;
  } finally {
    await printerService.disconnect();
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete (globalThis as any).navigator;
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
