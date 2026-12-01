/** WebUSB ESC/POS thermal printer driver with browser print fallback. */

export type PrinterStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type PrintMode = 'escpos' | 'browser';

export interface PrinterInfo {
  vendorId: number;
  productId: number;
  manufacturerName?: string;
  productName?: string;
  serialNumber?: string;
}

type StatusListener = (status: PrinterStatus, info?: PrinterInfo) => void;

const ESCPOS_USB_CLASS = 0x07;
const PRINTER_INTERFACE = 0;
const LAST_PRINTER_KEY = 'flo-last-usb-printer';
const TRANSFER_TIMEOUT_MS = 15_000;

class TransferTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`WebUSB transfer timed out after ${timeoutMs}ms.`);
  }
}

interface RememberedPrinter {
  vendorId: number;
  productId: number;
  serialNumber?: string;
}

function readRememberedPrinter(): RememberedPrinter | null {
  try {
    const raw = localStorage.getItem(LAST_PRINTER_KEY);
    return raw ? (JSON.parse(raw) as RememberedPrinter) : null;
  } catch {
    return null;
  }
}

function rememberPrinter(device: USBDevice): void {
  try {
    const value: RememberedPrinter = {
      vendorId: device.vendorId,
      productId: device.productId,
      serialNumber: device.serialNumber ?? undefined,
    };
    localStorage.setItem(LAST_PRINTER_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable; reconnect falls back to the only granted device.
  }
}

function describeUsbError(err: unknown): string {
  const error = err as { name?: string; message?: string };
  const detail = error.message ?? String(err);
  if (error.name === 'SecurityError' || /access denied/i.test(detail)) {
    return `Could not connect to printer: access denied. On Windows, install the WinUSB driver for this printer (for example with Zadig) instead of the vendor driver. (${detail})`;
  }
  if (error.name === 'NetworkError' || /unable to claim|in use|busy/i.test(detail)) {
    return `Could not connect to printer: it is in use by another tab or application, or its driver owns the USB interface. Close other apps using it, or switch it to the WinUSB driver. (${detail})`;
  }
  if (error.name === 'NotFoundError') {
    return `Could not connect to printer: the device was unplugged or is no longer available. (${detail})`;
  }
  return `Could not connect to printer: ${detail}`;
}

class PrinterService {
  private device: USBDevice | null = null;
  private interfaceClaimed = false;
  private claimedInterface: number | null = null;
  private endpointOut = 0x01; // discovered dynamically on connect()
  private _status: PrinterStatus = 'disconnected';
  private _printMode: PrintMode = 'escpos';
  private listeners: Set<StatusListener> = new Set();
  private connectionEpoch = 0;
  private pendingDisconnects = 0;
  private activeTransfer: { device: USBDevice; abort: () => void } | null = null;

  get isConnected(): boolean {
    return this._status === 'connected';
  }

  get status(): PrinterStatus {
    return this._status;
  }

  get printMode(): PrintMode {
    return this._printMode;
  }

  get deviceInfo(): PrinterInfo | null {
    if (!this.device) return null;
    return {
      vendorId: this.device.vendorId,
      productId: this.device.productId,
      manufacturerName: this.device.manufacturerName ?? undefined,
      productName: this.device.productName ?? undefined,
      serialNumber: this.device.serialNumber ?? undefined,
    };
  }

  setPrintMode(mode: PrintMode): void {
    this._printMode = mode;
  }

  onStatusChange(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private static readonly DEVICE_FILTERS: USBDeviceFilter[] = [
    { classCode: ESCPOS_USB_CLASS },
    { vendorId: 0x0483 },
    { vendorId: 0x04b8 },
    { vendorId: 0x0519 },
    { vendorId: 0x0dd4 },
    { vendorId: 0x1504 },
    { vendorId: 0x1a86 },
    { vendorId: 0x1fc9 },
    { vendorId: 0x20d1 },
    { vendorId: 0x2109 },
    { vendorId: 0x22e0 },
    { vendorId: 0x2e8d },
    { vendorId: 0x37b9 },
    { vendorId: 0x41c9 },
    { vendorId: 0x4d42 },
    { vendorId: 0x5255 },
    { vendorId: 0x525a },
    { vendorId: 0x0fe6 },
    { vendorId: 0x1b24 },
    { vendorId: 0x0922 },
  ];

  private isBrowserMode(): boolean {
    return this._printMode === 'browser';
  }

  /** Opens (or re-opens) a device and claims its ESC/POS interface. */
  private async openDevice(device: USBDevice): Promise<void> {
    if (this.pendingDisconnects > 0) {
      throw new Error('Printer is disconnecting.');
    }
    if (this.device) {
      if (this.isSameDevice(this.device, device)) {
        if (this._status !== 'connected') {
          this.setStatus('connected', this.deviceInfo ?? undefined);
        }
        return;
      }
      // Release claim/interface on the previously connected device before switching.
      await this.disconnectUnlocked();
      if (this.pendingDisconnects > 0) {
        throw new Error('Printer is disconnecting.');
      }
    }
    this.connectionEpoch += 1;
    this.setStatus('connecting');
    this.device = device;
    try {
      await this.device.open();

      if (this.device.configuration === null) {
        await this.device.selectConfiguration(1);
      }

      if (this.pendingDisconnects > 0) {
        throw new Error('Printer is disconnecting.');
      }

      if (this.isBrowserMode()) {
        await this.disconnectUnlocked();
        return;
      }

      for (const iface of this.device.configurations[0]?.interfaces ?? []) {
        const alt = iface.alternates[0];
        if (alt?.interfaceClass === ESCPOS_USB_CLASS) {
          await this.device.claimInterface(iface.interfaceNumber);
          this.interfaceClaimed = true;
          this.claimedInterface = iface.interfaceNumber;
          // Discover the bulk-OUT endpoint number from the descriptor
          const outEndpoint = alt.endpoints.find(
            (ep) => ep.type === 'bulk' && ep.direction === 'out',
          );
          if (outEndpoint) this.endpointOut = outEndpoint.endpointNumber;
          break;
        }
      }

      if (!this.interfaceClaimed) {
        if (this.pendingDisconnects > 0) {
          throw new Error('Printer is disconnecting.');
        }
        if (this.isBrowserMode()) {
          await this.disconnectUnlocked();
          return;
        }
        await this.device.claimInterface(PRINTER_INTERFACE);
        this.interfaceClaimed = true;
        this.claimedInterface = PRINTER_INTERFACE;
      }
    } catch (err) {
      await this.disconnectUnlocked();
      if (this.pendingDisconnects > 0) {
        throw new Error('Printer is disconnecting.');
      }
      this.setStatus('error');
      throw new Error(describeUsbError(err));
    }

    if (this.pendingDisconnects > 0) {
      await this.disconnectUnlocked();
      throw new Error('Printer is disconnecting.');
    }

    if (this.isBrowserMode()) {
      await this.disconnectUnlocked();
      return;
    }

    rememberPrinter(this.device);
    this.setStatus('connected', this.deviceInfo ?? undefined);
    navigator.usb.addEventListener('disconnect', this.handleDisconnect);
  }

  private isSameDevice(left: USBDevice, right: USBDevice): boolean {
    return (
      left.vendorId === right.vendorId &&
      left.productId === right.productId &&
      left.serialNumber === right.serialNumber &&
      left.productName === right.productName
    );
  }

  private async findUniqueConfiguredDevice(productName: string): Promise<USBDevice | null> {
    const wanted = productName.trim().toLowerCase();
    const matches = (await navigator.usb!.getDevices()).filter(
      (device) => (device.productName ?? '').trim().toLowerCase() === wanted,
    );
    return matches.length === 1 ? matches[0] : null;
  }

  // Serializes WebUSB device lifecycle and transfer operations to prevent state races or interleaved writes.
  private connectLock: Promise<unknown> = Promise.resolve();

  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.connectLock.catch(() => undefined);
    const run = previous.then(fn, fn);
    this.connectLock = run.catch(() => undefined);
    return run;
  }

  /** Opens the browser's USB device picker and connects to a thermal printer. */
  async connect(): Promise<void> {
    if (this._printMode === 'browser') {
      return;
    }

    if (!navigator.usb) {
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        throw new Error(
          'WebUSB needs a secure connection. Open FloCafe over HTTPS or on localhost, or have an administrator mark this address as secure in Chrome (chrome://flags/#unsafely-treat-insecure-origin-as-secure).',
        );
      }
      throw new Error('WebUSB API is not supported in this browser. Use Chrome or Edge 89+.');
    }

    if (!this.device) {
      this.setStatus('connecting');
    }

    let device: USBDevice;
    try {
      device = await navigator.usb.requestDevice({ filters: PrinterService.DEVICE_FILTERS });
    } catch (err: unknown) {
      // Don't overwrite an existing connection if this request was cancelled or failed.
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        if (!this.device) this.setStatus('disconnected');
        return;
      }
      if (!this.device) this.setStatus('error');
      throw new Error(`USB device selection failed: ${(err as Error).message}`);
    }

    await this.runExclusive(() => this.openDevice(device));
  }

  private reconnectPromise: Promise<boolean> | null = null;

  /** Silently re-attaches to a printer granted permission in a previous session. */
  async tryReconnect(): Promise<boolean> {
    if (this.reconnectPromise) return this.reconnectPromise;
    if (this._printMode === 'browser' || this.device || !navigator.usb) {
      return false;
    }
    this.reconnectPromise = this.runExclusive(async () => {
      if (this.pendingDisconnects > 0) return false;
      // Re-check after acquiring the lock: a concurrent connect() may have
      // already opened a device while this call was waiting its turn.
      if (this.device) return true;
      try {
        const devices = await navigator.usb!.getDevices();
        const remembered = readRememberedPrinter();
        const previouslyGranted = remembered
          ? devices.find(
              (d) =>
                d.vendorId === remembered.vendorId &&
                d.productId === remembered.productId &&
                (d.serialNumber ?? undefined) === remembered.serialNumber,
            )
          : devices.length === 1
            ? devices[0]
            : undefined;
        if (!previouslyGranted || this._printMode === 'browser' || this.pendingDisconnects > 0) {
          return false;
        }
        this.setStatus('connecting');
        await this.openDevice(previouslyGranted);
        return this.isConnected;
      } catch (err) {
        if (this.pendingDisconnects > 0) return false;
        console.warn('[PrinterService] Silent reconnect failed:', err);
        this.setStatus('disconnected');
        return false;
      }
    }).finally(() => {
      this.reconnectPromise = null;
    });
    return this.reconnectPromise;
  }

  async isConfiguredDeviceReady(productName: string): Promise<boolean> {
    if (
      this._printMode === 'browser' ||
      this.pendingDisconnects > 0 ||
      !this.isConnected ||
      !this.device ||
      typeof navigator === 'undefined' ||
      !navigator.usb
    ) {
      return false;
    }

    return this.runExclusive(async () => {
      const activeDevice = this.device;
      if (
        this._printMode === 'browser' ||
        this.pendingDisconnects > 0 ||
        this._status !== 'connected' ||
        !activeDevice
      ) {
        return false;
      }
      const configuredDevice = await this.findUniqueConfiguredDevice(productName);
      return (
        configuredDevice !== null &&
        this.pendingDisconnects === 0 &&
        this._status === 'connected' &&
        this.device === activeDevice &&
        this.isSameDevice(activeDevice, configuredDevice)
      );
    });
  }

  async printToConfiguredDevice(data: Uint8Array, productName: string): Promise<void> {
    if (this._printMode === 'browser') {
      throw new Error('Browser print mode is active. Use window.print() instead.');
    }
    if (typeof navigator === 'undefined' || !navigator.usb) {
      throw new Error('WebUSB API is not supported in this browser. Use Chrome or Edge 89+.');
    }

    await this.runExclusive(async () => {
      if (this._printMode === 'browser') {
        throw new Error('Browser print mode is active. Use window.print() instead.');
      }
      if (this.pendingDisconnects > 0) {
        throw new Error('Printer is disconnecting.');
      }
      const configuredDevice = await this.findUniqueConfiguredDevice(productName);
      if (this.pendingDisconnects > 0) {
        throw new Error('Printer is disconnecting.');
      }
      if (!configuredDevice) {
        throw new Error('Configured WebUSB printer does not match one available device.');
      }
      await this.openDevice(configuredDevice);
      await this.printUnlocked(data);
    });
  }

  /** Waits for an in-flight silent reconnect to settle before caller checks connection. */
  async awaitPendingReconnect(): Promise<void> {
    if (this.reconnectPromise) await this.reconnectPromise;
  }

  private async disconnectUnlocked(): Promise<void> {
    navigator.usb?.removeEventListener('disconnect', this.handleDisconnect);
    this.connectionEpoch += 1;

    const activeDevice = this.device;
    if (activeDevice) {
      try {
        if (this.interfaceClaimed && this.claimedInterface !== null) {
          await activeDevice.releaseInterface(this.claimedInterface).catch(() => {});
        }
      } catch {}

      try {
        await activeDevice.close();
      } catch {}

      if (this.device === activeDevice) {
        this.device = null;
        this.interfaceClaimed = false;
        this.claimedInterface = null;
        this.endpointOut = 0x01;
      }
    }

    this.setStatus('disconnected');
  }

  async disconnect(): Promise<void> {
    this.pendingDisconnects += 1;
    const pendingTransfer = this.activeTransfer;
    if (pendingTransfer) {
      pendingTransfer.abort();
      void pendingTransfer.device.close().catch(() => {});
    }
    await this.runExclusive(async () => {
      try {
        await this.disconnectUnlocked();
      } finally {
        this.pendingDisconnects -= 1;
      }
    });
  }

  private transferOutBounded(
    device: USBDevice,
    endpointOut: number,
    buf: ArrayBuffer,
  ): Promise<USBOutTransferResult> {
    return new Promise<USBOutTransferResult>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        finish(() => reject(new TransferTimeoutError(TRANSFER_TIMEOUT_MS)));
      }, TRANSFER_TIMEOUT_MS);

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeTransfer === transferHandle) {
          this.activeTransfer = null;
        }
        cb();
      };

      const transferHandle = {
        device,
        abort: () => finish(() => reject(new Error('Printer disconnected during transfer.'))),
      };
      this.activeTransfer = transferHandle;

      const transferPromise = device.transferOut(endpointOut, buf);
      // Prevent unhandled rejection if abort or timeout settles before the USB promise rejects.
      transferPromise.catch(() => {});
      transferPromise.then(
        (result) => finish(() => resolve(result)),
        (err) => finish(() => reject(err)),
      );
    });
  }

  private async printUnlocked(data: Uint8Array): Promise<void> {
    if (this._printMode === 'browser') {
      throw new Error('Browser print mode is active. Use window.print() instead.');
    }
    if (this.pendingDisconnects > 0) {
      throw new Error('Printer is disconnecting.');
    }

    const activeDevice = this.device;
    const activeEpoch = this.connectionEpoch;
    if (!activeDevice || this._status !== 'connected') {
      throw new Error('Printer is not connected. Call connect() first.');
    }

    const endpointOut = this.endpointOut;
    try {
      // Copy to fresh ArrayBuffer to avoid subarray view issues.
      const buf = new Uint8Array(data).buffer as ArrayBuffer;
      const result = await this.transferOutBounded(activeDevice, endpointOut, buf);
      if (!result || result.status !== 'ok') {
        if (result?.status === 'stall') {
          await activeDevice.clearHalt?.('out', endpointOut).catch(() => {});
        }
        throw new Error(
          `WebUSB transfer status "${result?.status ?? 'unknown'}" (${result?.bytesWritten ?? 0}/${buf.byteLength} bytes written)`,
        );
      }
      if (this.device !== activeDevice || this.connectionEpoch !== activeEpoch) {
        throw new Error('Printer disconnected during transfer.');
      }
      if (result.bytesWritten !== buf.byteLength) {
        throw new Error(
          `Incomplete WebUSB transfer: ${result.bytesWritten}/${buf.byteLength} bytes written`,
        );
      }
    } catch (err) {
      if (
        err instanceof TransferTimeoutError &&
        this.device === activeDevice &&
        this.connectionEpoch === activeEpoch
      ) {
        await this.disconnectUnlocked();
      }
      throw new Error(`Print failed: ${(err as Error).message}`);
    }
  }

  /** Send raw ESC/POS bytes to the printer via WebUSB. */
  async print(data: Uint8Array): Promise<void> {
    if (this._printMode === 'browser') {
      throw new Error('Browser print mode is active. Use window.print() instead.');
    }

    await this.runExclusive(() => this.printUnlocked(data));
  }

  /** Print using browser's print dialog with thermal-optimized styles. */
  reserveBrowserPrintWindow(): Window | null {
    return typeof window === 'undefined' ? null : window.open('', '_blank');
  }

  async printViaBrowser(
    htmlContent: string,
    paperWidth: 58 | 80,
    reservedWindow?: Window | null,
  ): Promise<void> {
    const printWindow =
      reservedWindow === undefined ? this.reserveBrowserPrintWindow() : reservedWindow;
    if (!printWindow) {
      throw new Error('Please allow popups to print');
    }

    const mmWidth = paperWidth === 58 ? '58mm' : '80mm';

    const style = printWindow.document.createElement('style');
    style.textContent = `
      @page { size: ${mmWidth} auto; margin: 0; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      body {
        font-family: 'Courier New', 'Noto Sans Devanagari', 'Nirmala UI', 'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Noto Sans Gurmukhi', 'Raavi', 'Kohinoor Gurmukhi', 'Gurmukhi Sangam MN', 'Noto Sans Telugu', 'Kohinoor Telugu', 'Telugu Sangam MN', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, monospace;
        font-size: 13px;
        font-weight: 600;
        color: #000;
        background: #fff;
        line-height: 1.3;
        width: ${mmWidth};
        max-width: ${mmWidth};
        margin: 0 auto;
        padding: 4px;
        text-align: left;
      }
      body * {
        color: #000 !important;
        background: transparent !important;
        border-color: #000 !important;
      }
      @media print {
        body { width: ${mmWidth} !important; max-width: ${mmWidth} !important; color: #000 !important; background: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        body * { color: #000 !important; background: transparent !important; border-color: #000 !important; }
        @page { size: ${mmWidth} auto; margin: 0; }
      }
    `;
    printWindow.document.head.appendChild(style);

    // Parse receipt markup and strip executable/script nodes before printing.
    const parsed = new DOMParser().parseFromString(htmlContent, 'text/html');
    parsed
      .querySelectorAll('script, link, meta, base, iframe, object, embed, form')
      .forEach((node) => node.remove());
    parsed.querySelectorAll('*').forEach((element) => {
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase();
        if (name.startsWith('on')) {
          element.removeAttribute(attribute.name);
        } else if (
          ['href', 'src', 'action'].includes(name) &&
          /^(?:javascript|data):/i.test(attribute.value.trim())
        ) {
          element.removeAttribute(attribute.name);
        }
      }
    });
    printWindow.document.body.replaceChildren(
      ...Array.from(parsed.body.childNodes).map((node) =>
        printWindow.document.importNode(node, true),
      ),
    );
    printWindow.document.close();
    const closeWindow = () => {
      if (!printWindow.closed) printWindow.close();
    };
    printWindow.addEventListener?.('afterprint', closeWindow);
    printWindow.print();
    setTimeout(closeWindow, 60_000);
  }

  private setStatus(status: PrinterStatus, info?: PrinterInfo): void {
    this._status = status;
    this.listeners.forEach((listener) => {
      try {
        listener(status, info);
      } catch (error) {
        console.warn('[PrinterService] Status listener failed:', error);
      }
    });
  }

  /** Re-attaches the remembered printer when it is plugged back in or powered on. */
  watchReplug(): void {
    if (typeof navigator === 'undefined' || !navigator.usb) return;
    navigator.usb.addEventListener('connect', () => {
      if (this._printMode === 'escpos' && !this.device) void this.tryReconnect();
    });
  }

  private handleDisconnect = (event: Event): void => {
    const e = event as USBConnectionEvent;
    if (e.device === this.device) {
      this.connectionEpoch += 1;
      if (this.activeTransfer?.device === e.device) {
        this.activeTransfer.abort();
      }
      this.device = null;
      this.interfaceClaimed = false;
      this.claimedInterface = null;
      this.setStatus('disconnected');
    }
  };
}

export const printerService = new PrinterService();

printerService.watchReplug();
