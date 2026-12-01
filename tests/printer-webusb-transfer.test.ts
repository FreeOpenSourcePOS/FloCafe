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
    open: async () => {},
    selectConfiguration: async () => {},
    claimInterface: async () => {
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
    get releaseCalls() {
      return releaseCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
  };
}

function setNavigatorUsb(devices: any[]) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      usb: {
        getDevices: async () => devices,
        requestDevice: async () => devices[0],
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    },
  });
}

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

    // 4. Concurrent print() and disconnect() serialize through runExclusive without interleaving.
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
      const origRelease = mock.device.releaseInterface;
      mock.device.releaseInterface = async () => {
        events.push('release');
        await origRelease();
      };
      const origClose = mock.device.close;
      mock.device.close = async () => {
        events.push('close');
        await origClose();
      };

      setNavigatorUsb([mock.device]);
      await printerService.connect();

      const p1 = printerService.print(new Uint8Array([1, 2]));
      await firstTransferStartedPromise;
      const p2 = printerService.print(new Uint8Array([3, 4]));
      const d1 = printerService.disconnect();
      const p3 = printerService.print(new Uint8Array([5, 6]));

      // Wait a tick to ensure queued calls do not bypass the lock while p1 is awaiting.
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(
        events,
        ['transfer-1-start'],
        'queued print and disconnect must wait for active transferOut',
      );

      releaseFirstTransfer();
      await p1;
      await p2;
      await d1;
      await assert.rejects(
        () => p3,
        /not connected/i,
        'print queued after disconnect must fail instead of writing to closed handle',
      );

      assert.deepEqual(events, [
        'transfer-1-start',
        'transfer-1-end',
        'transfer-2-start',
        'transfer-2-end',
        'release',
        'close',
      ]);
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
