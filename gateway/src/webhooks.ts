import fs from 'node:fs';
import path from 'node:path';
import { PARTNER_WEBHOOK_IDS } from '../../shared/partners';
import { PAYMENT_PROVIDERS } from '../../shared/payment-providers';

export const WEBHOOK_MAX_BODY_BYTES = 64 * 1024;
const MAX_ENTRY_BYTES = 128 * 1024;
const STORE_BYTES = 2 * 1024 * 1024;
const GLOBAL_BYTES = 32 * 1024 * 1024;
const STORE_ENTRIES = 500;
export const WEBHOOK_TTL_MS = 6 * 3_600_000;

/** Providers that can send a webhook: automated payment adapters, partners that push events, and the simulator. */
const KNOWN_PROVIDERS = new Set<string>([
  'simulator',
  ...PARTNER_WEBHOOK_IDS,
  ...PAYMENT_PROVIDERS.filter((provider) => provider.level === 'automated').map(
    (provider) => provider.id,
  ),
]);
export const isKnownWebhookProvider = (id: string) => KNOWN_PROVIDERS.has(id);

export type QueuedWebhook = {
  provider_id: string;
  body_base64: string;
  headers: Record<string, string | string[]>;
  queuedAt: number;
};

type Stored = { file: string; bytes: number; webhook: QueuedWebhook };

/** Delivers a webhook to the POS: true once the POS answered definitively, false to try again. */
export type WebhookForwarder = (storeId: string, webhook: QueuedWebhook) => Promise<boolean>;

/**
 * Provider webhooks held for a POS that may be offline. Each one is a file written before the
 * provider is answered, and is removed only after the POS replied definitively.
 */
export class WebhookRelay {
  private readonly queues = new Map<string, Stored[]>();
  private readonly flushing = new Map<string, Promise<void>>();
  private readonly counts = new Map<string, number>();
  private total = 0;
  private sequence = 0;

  constructor(
    private readonly dir: string,
    private readonly connected: (storeId: string) => boolean,
    private readonly forward: WebhookForwarder,
    private readonly clock: () => number = Date.now,
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) this.load(entry.name);
    }
  }

  private load(storeId: string): void {
    const folder = path.join(this.dir, storeId);
    const queue: Stored[] = [];
    for (const name of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      try {
        const text = fs.readFileSync(file, 'utf8');
        queue.push({ file, bytes: text.length, webhook: JSON.parse(text) as QueuedWebhook });
      } catch {
        fs.rmSync(file, { force: true });
      }
    }
    if (!queue.length) return;
    const bytes = queue.reduce((sum, entry) => sum + entry.bytes, 0);
    this.counts.set(storeId, bytes);
    this.total += bytes;
    this.queues.set(storeId, queue);
  }

  private stored(storeId: string): number {
    return this.counts.get(storeId) ?? 0;
  }

  /** Whether one more webhook could still be held; checked before its body is read. */
  hasRoom(storeId: string): boolean {
    return (
      (this.queues.get(storeId)?.length ?? 0) < STORE_ENTRIES &&
      this.stored(storeId) + MAX_ENTRY_BYTES <= STORE_BYTES &&
      this.total + MAX_ENTRY_BYTES <= GLOBAL_BYTES
    );
  }

  pending(storeId: string): number {
    return this.queues.get(storeId)?.length ?? 0;
  }

  /** Stores a webhook durably. False when it does not fit or could not be written. */
  accept(storeId: string, webhook: QueuedWebhook): boolean {
    const text = JSON.stringify(webhook);
    if (!this.hasRoom(storeId) || this.stored(storeId) + text.length > STORE_BYTES) return false;
    if (this.total + text.length > GLOBAL_BYTES) return false;
    const folder = path.join(this.dir, storeId);
    const file = path.join(
      folder,
      `${String(webhook.queuedAt).padStart(15, '0')}-${String(this.sequence++).padStart(8, '0')}.json`,
    );
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch {
      fs.rmSync(`${file}.tmp`, { force: true });
      return false;
    }
    const queue = this.queues.get(storeId) ?? [];
    queue.push({ file, bytes: text.length, webhook });
    this.queues.set(storeId, queue);
    this.counts.set(storeId, this.stored(storeId) + text.length);
    this.total += text.length;
    return true;
  }

  private remove(storeId: string, entry: Stored): void {
    const queue = this.queues.get(storeId);
    const index = queue?.indexOf(entry) ?? -1;
    if (!queue || index < 0) return;
    queue.splice(index, 1);
    fs.rmSync(entry.file, { force: true });
    const remaining = Math.max(0, this.stored(storeId) - entry.bytes);
    if (queue.length === 0) {
      this.queues.delete(storeId);
      this.counts.delete(storeId);
    } else {
      this.counts.set(storeId, remaining);
    }
    this.total = Math.max(0, this.total - entry.bytes);
  }

  forget(storeId: string): void {
    for (const entry of [...(this.queues.get(storeId) ?? [])]) this.remove(storeId, entry);
    this.counts.delete(storeId);
    fs.rmSync(path.join(this.dir, storeId), { recursive: true, force: true });
  }

  /** Drops expired webhooks across all queues, including offline stores. */
  pruneExpired(now = this.clock()): void {
    for (const [storeId, queue] of [...this.queues.entries()]) {
      for (const entry of [...queue]) {
        if (now - entry.webhook.queuedAt > WEBHOOK_TTL_MS) this.remove(storeId, entry);
      }
      if (!this.queues.has(storeId)) {
        fs.rmSync(path.join(this.dir, storeId), { recursive: true, force: true });
      }
    }
  }

  /** Removes spooled queues belonging to stores no longer in the active registry. */
  pruneOrphans(knownStoreIds: ReadonlySet<string>): void {
    for (const storeId of [...this.queues.keys()]) {
      if (!knownStoreIds.has(storeId)) this.forget(storeId);
    }
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !knownStoreIds.has(entry.name)) {
        fs.rmSync(path.join(this.dir, entry.name), { recursive: true, force: true });
      }
    }
  }

  /** One delivery loop per store; callers during a run share it. Entries added meanwhile are sent too. */
  flush(storeId: string): Promise<void> {
    const running = this.flushing.get(storeId);
    if (running) return running;
    const started = this.run(storeId).finally(() => this.flushing.delete(storeId));
    this.flushing.set(storeId, started);
    return started;
  }

  private async run(storeId: string): Promise<void> {
    while (this.connected(storeId)) {
      const head = this.queues.get(storeId)?.[0];
      if (!head) return;
      if (this.clock() - head.webhook.queuedAt > WEBHOOK_TTL_MS) {
        this.remove(storeId, head);
        continue;
      }
      const definitive = await this.forward(storeId, head.webhook).catch(() => false);
      if (!definitive) return;
      this.remove(storeId, head);
    }
  }
}
