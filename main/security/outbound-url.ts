/**
 * Guards requests to an address the user typed against server-side request
 * forgery: HTTPS only, public addresses only, checked again at connect time so a
 * name cannot be repointed at the local network between the two.
 */
import * as dns from 'node:dns';
import * as net from 'node:net';

const MAX_URL_LENGTH = 500;

const blocked = new net.BlockList();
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
  blocked.addSubnet(network, prefix, 'ipv4');
}
// IPv6 is refused outside global unicast, and inside it for tunnelling ranges.
const globalUnicast = new net.BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    // BlockList also matches IPv4-mapped forms against the IPv4 rules, and those
    // fall outside global unicast in any case.
    return globalUnicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  }
  return false;
}

export class OutboundUrlError extends Error {}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

/** True for the one plain-HTTP target, available only to a development build. */
export function isLocalDevelopmentUrl(url: URL, development: boolean): boolean {
  return development && url.protocol === 'http:' && LOCAL_HOSTS.has(bareHost(url));
}

export function parseOutboundUrl(raw: unknown, development: boolean): URL {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH) {
    throw new OutboundUrlError('Enter a web address of at most 500 characters');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new OutboundUrlError('That is not a web address');
  }
  if (url.username || url.password) {
    throw new OutboundUrlError('The address must not contain a user name or password');
  }
  if (isLocalDevelopmentUrl(url, development)) return url;
  if (url.protocol !== 'https:') throw new OutboundUrlError('The address must use HTTPS');
  const host = bareHost(url).toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    (net.isIP(host) !== 0 && !isPublicAddress(host))
  ) {
    throw new OutboundUrlError('The address must be a public server');
  }
  return url;
}

/** A `lookup` for `http.request` that refuses any name resolving to a private address. */
export const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
      return callback(new OutboundUrlError('The address resolves to a private network'), '', 0);
    }
    if (options.all)
      return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};
