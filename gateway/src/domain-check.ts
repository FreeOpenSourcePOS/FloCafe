import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import type { CheckState } from '../../shared/gateway-protocol';
import {
  canonicalizeIpAddress,
  createPublicAddressChecker,
  createPublicLookupGuard,
  type DnsLookupAll,
  type LookupAddressEntry,
} from '../../shared/public-address';
import type { GatewayConfig } from './config';
import type { StoreRecord } from './store';

export type Resolver = {
  resolveCname(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
};

export type TlsProbe = (domain: string) => Promise<boolean>;

export type DomainChecks = {
  dns: CheckState;
  tls: CheckState;
  detail: string | null;
};

export const systemResolver: Resolver = dns.promises;

const bare = (name: string) => name.replace(/\.$/, '').toLowerCase();
const NO_RECORD_CODES = new Set(['ENODATA', 'ENOTFOUND', 'NODATA', 'NOTFOUND']);

export const isPublicProbeAddress = createPublicAddressChecker({
  createBlockList: () => new net.BlockList(),
  isIP: net.isIP,
});

const systemDnsLookup: DnsLookupAll = (hostname, options, cb) =>
  dns.lookup(hostname, options as dns.LookupAllOptions, (err, addresses) =>
    cb(err, addresses as LookupAddressEntry[]),
  );

/** Rejects non-public addresses (and unpinned IPs when provided) before opening a TLS probe. */
export function createSafeTlsLookup(
  allowedIps?: readonly string[],
  baseLookup: DnsLookupAll = systemDnsLookup,
): net.LookupFunction {
  return createPublicLookupGuard({
    lookup: baseLookup,
    isPublicAddress: isPublicProbeAddress,
    allowedIps,
    createError: () => new Error('TLS probe target resolved to a disallowed address'),
  }) as net.LookupFunction;
}

function isNoRecordDnsError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && NO_RECORD_CODES.has(code.toUpperCase())) return true;
  return error instanceof Error && NO_RECORD_CODES.has(error.message.trim().toUpperCase());
}

async function resolveRecords<T>(run: () => Promise<T[]>): Promise<{ ok: boolean; records: T[] }> {
  try {
    return { ok: true, records: await run() };
  } catch (error) {
    return isNoRecordDnsError(error) ? { ok: true, records: [] } : { ok: false, records: [] };
  }
}

/** The domain points at this gateway and its owner has published the verification record. */
export async function checkDns(
  store: StoreRecord,
  config: GatewayConfig,
  resolver: Resolver,
): Promise<{ state: CheckState; detail: string | null; matchedViaPublicIps?: boolean }> {
  const cnameLookup = await resolveRecords(() => resolver.resolveCname(store.domain));
  let pointed = false;
  let matchedViaPublicIps = false;
  if (cnameLookup.ok && cnameLookup.records.length > 0) {
    pointed = cnameLookup.records.every((value) => bare(value) === config.host);
  } else if (cnameLookup.ok && config.publicIps.length > 0) {
    const [v4Lookup, v6Lookup] = await Promise.all([
      resolveRecords(() => resolver.resolve4(store.domain)),
      resolveRecords(() => resolver.resolve6(store.domain)),
    ]);
    if (v4Lookup.ok && v6Lookup.ok) {
      const allowedIps = new Set(config.publicIps.map(canonicalizeIpAddress).filter(Boolean));
      const addresses = [...v4Lookup.records, ...v6Lookup.records];
      pointed =
        addresses.length > 0 &&
        addresses.every((address) => allowedIps.has(canonicalizeIpAddress(address)));
      matchedViaPublicIps = pointed;
    }
  }
  const txtLookup = await resolveRecords(() => resolver.resolveTxt(`_flo-verify.${store.domain}`));
  const published =
    txtLookup.ok &&
    txtLookup.records.some((chunks) => chunks.join('') === `flo-verify=${store.txt_token}`);
  if (pointed && published) return { state: 'ok', detail: null, matchedViaPublicIps };
  if (!pointed && !published) return { state: 'failed', detail: 'no_records' };
  return { state: 'failed', detail: pointed ? 'txt_missing' : 'cname_missing' };
}

function probeTlsWithLookup(domain: string, lookup: net.LookupFunction): Promise<boolean> {
  // Node skips custom lookup callbacks for IP literals, so reject them before opening a socket.
  if (net.isIP(domain.replace(/^\[|\]$/g, '')) !== 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: domain,
      port: 443,
      servername: domain,
      timeout: 5000,
      lookup,
    });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('secureConnect', () => done(socket.authorized));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** A real handshake to the domain, so the report reflects what a customer's browser sees. */
export const probeTls: TlsProbe = (domain) => probeTlsWithLookup(domain, createSafeTlsLookup());

export async function checkDomain(
  store: StoreRecord,
  config: GatewayConfig,
  resolver: Resolver = systemResolver,
  probe: TlsProbe = probeTls,
  options?: {
    dnsLookup?: DnsLookupAll;
    probeWithLookup?: (domain: string, lookup: net.LookupFunction) => Promise<boolean>;
  },
): Promise<DomainChecks> {
  // A free name sits under the operator's own wildcard record, so only the certificate is checked.
  const operatorName = config.freeDomain && store.domain.endsWith(`.${config.freeDomain}`);
  const dnsResult = operatorName
    ? { state: 'ok' as CheckState, detail: null, matchedViaPublicIps: false }
    : await checkDns(store, config, resolver);
  if (dnsResult.state !== 'ok') {
    return { dns: dnsResult.state, tls: 'unknown', detail: dnsResult.detail };
  }
  const runProbeWithLookup = options?.probeWithLookup ?? probeTlsWithLookup;
  const secure =
    probe === probeTls && dnsResult.matchedViaPublicIps && config.publicIps.length > 0
      ? await runProbeWithLookup(
          store.domain,
          createSafeTlsLookup(config.publicIps, options?.dnsLookup),
        )
      : await probe(store.domain);
  return { dns: 'ok', tls: secure ? 'ok' : 'pending', detail: secure ? null : 'tls_pending' };
}
