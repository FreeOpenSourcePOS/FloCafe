/** Pure public IP blocklist definitions and lookup guard builder shared by desktop and gateway. */

/** Returns RFC 5952 canonical lowercase form for IPv6 (and trimmed IPv4) literals. */
export function canonicalizeIpAddress(address: string): string {
  const trimmed = address.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return '';
  if (trimmed.includes(':')) {
    try {
      return new URL(`http://[${trimmed}]`).hostname.slice(1, -1);
    } catch {
      return trimmed.toLowerCase();
    }
  }
  try {
    return new URL(`http://${trimmed}`).hostname;
  } catch {
    return trimmed;
  }
}

export interface IpBlockList {
  addSubnet(network: string, prefix: number, type: 'ipv4' | 'ipv6'): void;
  check(address: string, type: 'ipv4' | 'ipv6'): boolean;
}

export interface LookupAddressEntry {
  address: string;
  family: number;
}

export type DnsLookupAll = (
  hostname: string,
  options: Record<string, unknown> & { all: true },
  callback: (error: Error | null, addresses: LookupAddressEntry[]) => void,
) => void;

export const NON_PUBLIC_IPV4_SUBNETS: readonly (readonly [string, number])[] = [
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
];

// IPv6 is refused outside global unicast, and inside it for tunnelling ranges.
export const PUBLIC_IPV6_GLOBAL_UNICAST: readonly [string, number] = ['2000::', 3];

export const NON_PUBLIC_IPV6_SUBNETS: readonly (readonly [string, number])[] = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

export function createPublicAddressChecker(deps: {
  createBlockList: () => IpBlockList;
  isIP: (address: string) => number;
}): (address: string) => boolean {
  const blocked = deps.createBlockList();
  for (const [network, prefix] of NON_PUBLIC_IPV4_SUBNETS) {
    blocked.addSubnet(network, prefix, 'ipv4');
  }
  const globalUnicast = deps.createBlockList();
  globalUnicast.addSubnet(PUBLIC_IPV6_GLOBAL_UNICAST[0], PUBLIC_IPV6_GLOBAL_UNICAST[1], 'ipv6');
  for (const [network, prefix] of NON_PUBLIC_IPV6_SUBNETS) {
    blocked.addSubnet(network, prefix, 'ipv6');
  }
  return (address: string): boolean => {
    const family = deps.isIP(address);
    if (family === 4) return !blocked.check(address, 'ipv4');
    if (family === 6) {
      // BlockList also matches IPv4-mapped forms against IPv4 rules; they also fail globalUnicast.
      return globalUnicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
    }
    return false;
  };
}

/** Builds a lookup guard rejecting non-public addresses and, when set, IPs outside `allowedIps`. */
export function createPublicLookupGuard(options: {
  lookup: DnsLookupAll;
  isPublicAddress: (address: string) => boolean;
  allowedIps?: readonly string[];
  createError?: () => Error;
}): (
  hostname: string,
  lookupOptions: Record<string, unknown> | undefined,
  callback: (
    error: Error | null,
    addressOrList: string | LookupAddressEntry[],
    family?: number,
  ) => void,
) => void {
  const pinned =
    options.allowedIps !== undefined
      ? new Set(options.allowedIps.map(canonicalizeIpAddress).filter(Boolean))
      : null;
  const createError =
    options.createError ?? (() => new Error('The address resolves to a disallowed network'));
  return (hostname, lookupOptions, callback) => {
    const rawOptions = lookupOptions ?? {};
    options.lookup(hostname, { ...rawOptions, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      if (
        addresses.length === 0 ||
        addresses.some(
          (entry) =>
            !options.isPublicAddress(entry.address) ||
            (pinned !== null && !pinned.has(canonicalizeIpAddress(entry.address))),
        )
      ) {
        return callback(createError(), '', 0);
      }
      if (rawOptions.all) {
        return callback(null, addresses);
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}
