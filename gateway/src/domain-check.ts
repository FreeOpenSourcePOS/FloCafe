import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import type { CheckState } from '../../shared/gateway-protocol';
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

const blockedAddresses = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedAddresses.addSubnet(network, prefix, 'ipv4');
}
const globalUnicast = new net.BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blockedAddresses.addSubnet(network, prefix, 'ipv6');
}

export function isPublicProbeAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blockedAddresses.check(address, 'ipv4');
  if (family === 6) {
    return globalUnicast.check(address, 'ipv6') && !blockedAddresses.check(address, 'ipv6');
  }
  return false;
}

/** Rejects non-public addresses (and unpinned IPs when provided) before opening a TLS probe. */
export function createSafeTlsLookup(allowedIps?: readonly string[]): net.LookupFunction {
  const pinned = allowedIps && allowedIps.length > 0 ? new Set(allowedIps) : null;
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      if (
        addresses.length === 0 ||
        addresses.some(
          (entry) =>
            !isPublicProbeAddress(entry.address) || (pinned !== null && !pinned.has(entry.address)),
        )
      ) {
        return callback(new Error('TLS probe target resolved to a disallowed address'), '', 0);
      }
      if (options.all) {
        return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

async function attempt<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch {
    return fallback;
  }
}

/** The domain points at this gateway and its owner has published the verification record. */
export async function checkDns(
  store: StoreRecord,
  config: GatewayConfig,
  resolver: Resolver,
): Promise<{ state: CheckState; detail: string | null; matchedViaPublicIps?: boolean }> {
  const cnames = await attempt(() => resolver.resolveCname(store.domain), [] as string[]);
  let pointed = cnames.length > 0 && cnames.every((value) => bare(value) === config.host);
  let matchedViaPublicIps = false;
  if (!pointed && config.publicIps.length > 0) {
    const addresses = [
      ...(await attempt(() => resolver.resolve4(store.domain), [] as string[])),
      ...(await attempt(() => resolver.resolve6(store.domain), [] as string[])),
    ];
    pointed =
      addresses.length > 0 && addresses.every((address) => config.publicIps.includes(address));
    matchedViaPublicIps = pointed;
  }
  const records = await attempt(
    () => resolver.resolveTxt(`_flo-verify.${store.domain}`),
    [] as string[][],
  );
  const published = records.some((chunks) => chunks.join('') === `flo-verify=${store.txt_token}`);
  if (pointed && published) return { state: 'ok', detail: null, matchedViaPublicIps };
  if (!pointed && !published) return { state: 'failed', detail: 'no_records' };
  return { state: 'failed', detail: pointed ? 'txt_missing' : 'cname_missing' };
}

function probeTlsWithLookup(domain: string, lookup: net.LookupFunction): Promise<boolean> {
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
): Promise<DomainChecks> {
  // A free name sits under the operator's own wildcard record, so only the certificate is checked.
  const operatorName = config.freeDomain && store.domain.endsWith(`.${config.freeDomain}`);
  const dnsResult = operatorName
    ? { state: 'ok' as CheckState, detail: null, matchedViaPublicIps: false }
    : await checkDns(store, config, resolver);
  if (dnsResult.state !== 'ok') {
    return { dns: dnsResult.state, tls: 'unknown', detail: dnsResult.detail };
  }
  const secure =
    probe === probeTls && dnsResult.matchedViaPublicIps && config.publicIps.length > 0
      ? await probeTlsWithLookup(store.domain, createSafeTlsLookup(config.publicIps))
      : await probe(store.domain);
  return { dns: 'ok', tls: secure ? 'ok' : 'pending', detail: secure ? null : 'tls_pending' };
}
