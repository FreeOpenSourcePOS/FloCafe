import dns from 'node:dns';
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
): Promise<{ state: CheckState; detail: string | null }> {
  const cnames = await attempt(() => resolver.resolveCname(store.domain), [] as string[]);
  let pointed = cnames.some((value) => bare(value) === config.host);
  if (!pointed && config.publicIps.length > 0) {
    const addresses = [
      ...(await attempt(() => resolver.resolve4(store.domain), [] as string[])),
      ...(await attempt(() => resolver.resolve6(store.domain), [] as string[])),
    ];
    pointed = addresses.some((address) => config.publicIps.includes(address));
  }
  const records = await attempt(
    () => resolver.resolveTxt(`_flo-verify.${store.domain}`),
    [] as string[][],
  );
  const published = records.some((chunks) => chunks.join('') === `flo-verify=${store.txt_token}`);
  if (pointed && published) return { state: 'ok', detail: null };
  if (!pointed && !published) return { state: 'failed', detail: 'no_records' };
  return { state: 'failed', detail: pointed ? 'txt_missing' : 'cname_missing' };
}

/** A real handshake to the domain, so the report reflects what a customer's browser sees. */
export const probeTls: TlsProbe = (domain) =>
  new Promise((resolve) => {
    const socket = tls.connect({ host: domain, port: 443, servername: domain, timeout: 5000 });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('secureConnect', () => done(socket.authorized));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

export async function checkDomain(
  store: StoreRecord,
  config: GatewayConfig,
  resolver: Resolver = systemResolver,
  probe: TlsProbe = probeTls,
): Promise<DomainChecks> {
  // A free name sits under the operator's own wildcard record, so only the certificate is checked.
  const operatorName = config.freeDomain && store.domain.endsWith(`.${config.freeDomain}`);
  const dnsResult = operatorName
    ? { state: 'ok' as CheckState, detail: null }
    : await checkDns(store, config, resolver);
  if (dnsResult.state !== 'ok') {
    return { dns: dnsResult.state, tls: 'unknown', detail: dnsResult.detail };
  }
  const secure = await probe(store.domain);
  return { dns: 'ok', tls: secure ? 'ok' : 'pending', detail: secure ? null : 'tls_pending' };
}
