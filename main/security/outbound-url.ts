/** Resolve and pin public addresses before opening outbound HTTPS connections. */
import * as dns from 'node:dns';
import * as net from 'node:net';
import {
  createPublicAddressChecker,
  createPublicLookupGuard,
  type LookupAddressEntry,
} from '../../shared/public-address';

export const isPublicAddress = createPublicAddressChecker({
  createBlockList: () => new net.BlockList(),
  isIP: net.isIP,
});

const MAX_URL_LENGTH = 500;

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
export const publicLookup: net.LookupFunction = createPublicLookupGuard({
  lookup: (hostname, options, cb) =>
    dns.lookup(hostname, options as dns.LookupAllOptions, (err, addresses) =>
      cb(err, addresses as LookupAddressEntry[]),
    ),
  isPublicAddress,
  createError: () => new OutboundUrlError('The address resolves to a private network'),
}) as net.LookupFunction;
