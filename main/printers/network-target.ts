import * as dns from 'dns';
import * as net from 'net';
import * as os from 'os';
import {
  getHttpsPort,
  getKdsHttpsPort,
  getKdsPort,
  getServerAppHttpsPort,
  getServerPort,
} from '../server-state';
import { getServerAppPort } from '../server-app-state';

function expandPrinterIpv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  if (lastColon !== -1 && text.includes('.', lastColon + 1)) {
    const octets = text.slice(lastColon + 1).split('.');
    if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part))) return null;
    const nums = octets.map(Number);
    if (nums.some((n) => n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const groups: number[] = [];
    for (const piece of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const left = parseSide(halves[0]);
  const right = parseSide(halves[1] ?? '');
  if (left === null || right === null) return null;
  const explicit = left.length + right.length;
  if (explicit > 8) return null;
  if (halves.length === 1) return explicit === 8 ? left : null;
  return [...left, ...Array(8 - explicit).fill(0), ...right];
}

function isLocalInterfaceIp(canonicalIp: string, targetGroups: number[] | null): boolean {
  try {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const alias of interfaces[name] ?? []) {
        const addr = String(alias.address || '')
          .split('%')[0]
          .trim()
          .toLowerCase();
        if (!addr) continue;
        if (addr === canonicalIp) return true;
        if (targetGroups && net.isIP(addr) === 6) {
          const aliasGroups = expandPrinterIpv6Groups(addr);
          if (aliasGroups && aliasGroups.every((g, idx) => g === targetGroups[idx])) {
            return true;
          }
        }
      }
    }
  } catch {
    // Ignore interface enumeration failures
  }
  return false;
}

export function validateNetworkPrinterTarget(rawHost: string, port: number): string | null {
  if (typeof rawHost !== 'string') return 'ip_address is required for network printers';
  const trimmed = rawHost.trim();
  if (!trimmed) return 'ip_address is required for network printers';

  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
  if (!unbracketed || /[\s\x00-\x1f\x7f]/.test(unbracketed)) {
    return 'Invalid printer host or IP address';
  }

  const lowerHost = unbracketed.toLowerCase();
  let hostEnd = lowerHost.length;
  while (hostEnd > 0 && lowerHost.charCodeAt(hostEnd - 1) === 46) {
    hostEnd -= 1;
  }
  const host = lowerHost.slice(0, hostEnd);
  if (!host) {
    return 'Invalid printer host or IP address';
  }
  if (host === 'metadata.google.internal' || host === 'metadata' || host === 'instance-data') {
    return 'Printer address cannot target a cloud metadata service';
  }

  const ipCandidate = host.split('%')[0];
  let effectiveIpv4: string | null = net.isIP(ipCandidate) === 4 ? ipCandidate : null;
  const ipv6Groups: number[] | null =
    net.isIP(ipCandidate) === 6 ? expandPrinterIpv6Groups(ipCandidate) : null;
  if (effectiveIpv4 === null && ipv6Groups === null && !ipCandidate.includes(':')) {
    try {
      const parsedHost = new URL(`http://${ipCandidate}`).hostname;
      if (net.isIP(parsedHost) === 4) {
        effectiveIpv4 = parsedHost;
      }
    } catch {
      // Non-URL host candidates fall through to hostname checks.
    }
  }

  if (ipv6Groups) {
    const isZeros = (from: number, to: number) => ipv6Groups.slice(from, to).every((g) => g === 0);
    if (isZeros(0, 8)) {
      return 'Printer address cannot be an unspecified or broadcast address';
    }
    if (
      ipv6Groups[0] === 0xfd00 &&
      ipv6Groups[1] === 0x0ec2 &&
      isZeros(2, 7) &&
      ipv6Groups[7] === 0x0254
    ) {
      return 'Printer address cannot target a cloud metadata service';
    }
    const ipv4Mapped = isZeros(0, 5) && ipv6Groups[5] === 0xffff;
    const ipv4Compatible = isZeros(0, 6) && (ipv6Groups[6] !== 0 || ipv6Groups[7] > 1);
    const nat64 = ipv6Groups[0] === 0x64 && ipv6Groups[1] === 0xff9b && isZeros(2, 6);
    if (ipv4Mapped || ipv4Compatible || nat64) {
      effectiveIpv4 = `${ipv6Groups[6] >> 8}.${ipv6Groups[6] & 0xff}.${ipv6Groups[7] >> 8}.${ipv6Groups[7] & 0xff}`;
    }
  }

  if (effectiveIpv4) {
    if (effectiveIpv4 === '169.254.169.254' || effectiveIpv4 === '169.254.170.2') {
      return 'Printer address cannot target a cloud metadata service';
    }
    if (effectiveIpv4 === '0.0.0.0' || effectiveIpv4 === '255.255.255.255') {
      return 'Printer address cannot be an unspecified or broadcast address';
    }
  }

  const isLoopback =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    (effectiveIpv4 !== null && effectiveIpv4.startsWith('127.')) ||
    (ipv6Groups !== null && ipv6Groups.slice(0, 7).every((g) => g === 0) && ipv6Groups[7] === 1);

  const isLocalHost =
    isLoopback ||
    (effectiveIpv4 !== null && isLocalInterfaceIp(effectiveIpv4, null)) ||
    (ipv6Groups !== null && isLocalInterfaceIp(ipCandidate, ipv6Groups));

  if (isLocalHost) {
    const ownPorts = new Set<number>(
      [
        getServerPort(),
        getKdsPort(),
        getServerAppPort(),
        getHttpsPort(),
        getKdsHttpsPort(),
        getServerAppHttpsPort(),
      ].filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0),
    );
    if (ownPorts.has(port)) {
      return 'Printer address cannot target a local FloCafe server port';
    }
  }

  return null;
}

/** Validates resolved DNS records against printer target rules before socket connect. */
export function createValidatedPrinterLookup(
  port: number,
  resolver: typeof dns.lookup = dns.lookup,
): net.LookupFunction {
  return ((hostname, options, callback) => {
    const opts = typeof options === 'function' ? {} : options;
    const cb = (typeof options === 'function' ? options : callback) as (
      err: NodeJS.ErrnoException | null,
      address?: string | dns.LookupAddress[],
      family?: number,
    ) => void;
    resolver(hostname, opts as dns.LookupOptions, (err, address, family) => {
      if (err) {
        cb(err);
        return;
      }
      if (Array.isArray(address)) {
        for (const entry of address) {
          const targetError = validateNetworkPrinterTarget(entry.address, port);
          if (targetError) {
            cb(new Error(targetError));
            return;
          }
        }
        cb(null, address);
        return;
      }
      if (typeof address === 'string') {
        const targetError = validateNetworkPrinterTarget(address, port);
        if (targetError) {
          cb(new Error(targetError));
          return;
        }
      }
      cb(null, address, family);
    });
  }) as net.LookupFunction;
}
