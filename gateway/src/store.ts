import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  GATEWAY_CREDENTIAL_PREFIX,
  type CheckState,
  type DnsInstructions,
  type GatewayPlan,
} from '../../shared/gateway-protocol';

export type StoreRecord = {
  id: string;
  secret_hash: string;
  domain: string;
  /** Stores saved before plans existed are paid. */
  plan?: GatewayPlan;
  txt_token: string;
  dns: CheckState;
  tls: CheckState;
  checked_at: string | null;
  detail: string | null;
  created_at: string;
  verified_at?: string | null;
};

type Data = { stores: StoreRecord[] };

const FILE = 'stores.json';
const CREDENTIAL = /^flo_gw_([a-f0-9]{16})_([A-Za-z0-9_-]{32,64})$/;
export const PENDING_CLAIM_TTL_MS = 24 * 3_600_000;

function digest(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/** The stores this gateway serves. A small file, written whole and replaced atomically. */
export class StoreRegistry {
  private data: Data = { stores: [] };
  private readonly file: string;

  constructor(
    dataDir: string,
    private readonly clock: () => number = Date.now,
  ) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.file = path.join(dataDir, FILE);
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Data;
      if (Array.isArray(parsed.stores)) this.data = parsed;
    }
  }

  private save(): void {
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  all(): readonly StoreRecord[] {
    return this.data.stores;
  }

  byDomain(domain: string): StoreRecord | undefined {
    return this.data.stores.find((store) => store.domain === domain);
  }

  byId(id: string): StoreRecord | undefined {
    return this.data.stores.find((store) => store.id === id);
  }

  /** What a store is allowed: a record saved before plans existed is paid. */
  planOf(record: StoreRecord): GatewayPlan {
    return record.plan ?? 'paid';
  }

  setPlan(id: string, plan: GatewayPlan): boolean {
    const record = this.byId(id);
    if (!record) return false;
    record.plan = plan;
    this.save();
    return true;
  }

  isVerified(record: StoreRecord): boolean {
    return Boolean(record.verified_at) || record.dns === 'ok';
  }

  /** Never-verified free claims created with explicit `verified_at: null`; legacy records are grandfathered. */
  isPendingClaim(record: StoreRecord): boolean {
    return this.planOf(record) === 'free' && record.verified_at === null && record.dns !== 'ok';
  }

  freeCount(): number {
    return this.data.stores.filter(
      (store) => this.planOf(store) === 'free' && !this.isPendingClaim(store),
    ).length;
  }

  pendingFreeCount(): number {
    return this.data.stores.filter((store) => this.isPendingClaim(store)).length;
  }

  /** Drops never-verified free claims older than PENDING_CLAIM_TTL_MS and returns removed ids. */
  pruneExpired(): string[] {
    const now = this.clock();
    const removed: string[] = [];
    const kept: StoreRecord[] = [];
    for (const store of this.data.stores) {
      const created = Date.parse(store.created_at);
      const expired =
        this.isPendingClaim(store) &&
        (!Number.isFinite(created) || now - created >= PENDING_CLAIM_TTL_MS);
      if (expired) removed.push(store.id);
      else kept.push(store);
    }
    if (removed.length > 0) {
      this.data.stores = kept;
      this.save();
    }
    return removed;
  }

  canReplace(_existing: StoreRecord, replace: boolean): boolean {
    return replace;
  }

  /** Enrolls a store; `replace` overrides an existing enrollment, `verified` marks operator-owned names live. */
  enroll(
    domain: string,
    options: { plan: GatewayPlan; replace: boolean; verified?: boolean },
  ): { record: StoreRecord; credential: string } | null {
    const existing = this.byDomain(domain);
    if (existing && !this.canReplace(existing, options.replace)) return null;
    const id = randomBytes(8).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const now = new Date(this.clock()).toISOString();
    const record: StoreRecord = {
      id,
      secret_hash: digest(secret).toString('hex'),
      domain,
      plan: options.plan,
      txt_token: randomBytes(16).toString('hex'),
      dns: options.verified ? 'ok' : 'pending',
      tls: 'unknown',
      checked_at: null,
      detail: null,
      created_at: now,
      verified_at: options.verified ? now : null,
    };
    this.data.stores = this.data.stores.filter((store) => store.domain !== domain);
    this.data.stores.push(record);
    this.save();
    return { record, credential: `${GATEWAY_CREDENTIAL_PREFIX}${id}_${secret}` };
  }

  update(
    id: string,
    patch: Partial<Pick<StoreRecord, 'dns' | 'tls' | 'checked_at' | 'detail' | 'verified_at'>>,
  ) {
    const record = this.byId(id);
    if (!record) return;
    const wasVerified = this.isVerified(record);
    Object.assign(record, patch);
    if ((patch.dns === 'ok' || wasVerified) && !record.verified_at) {
      record.verified_at =
        patch.checked_at ?? record.checked_at ?? new Date(this.clock()).toISOString();
    }
    this.save();
  }

  remove(id: string): boolean {
    const before = this.data.stores.length;
    this.data.stores = this.data.stores.filter((store) => store.id !== id);
    if (this.data.stores.length === before) return false;
    this.save();
    return true;
  }

  /** The store a credential belongs to. The comparison does not depend on how much matches. */
  authenticate(credential: string): StoreRecord | null {
    const match = CREDENTIAL.exec(credential);
    const record = match ? this.byId(match[1]) : undefined;
    const presented = digest(match?.[2] ?? '');
    const stored = Buffer.from(record?.secret_hash ?? '0'.repeat(64), 'hex');
    const equal = stored.length === presented.length && timingSafeEqual(stored, presented);
    return record && equal ? record : null;
  }
}

export function dnsInstructions(record: StoreRecord, gatewayHost: string): DnsInstructions {
  return {
    cname: { name: record.domain, value: gatewayHost },
    txt: { name: `_flo-verify.${record.domain}`, value: `flo-verify=${record.txt_token}` },
  };
}
