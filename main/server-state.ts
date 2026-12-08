import os from 'os';

const DEFAULT_PORT = parseInt(process.env.PORT || '3001', 10);
let activePort = DEFAULT_PORT;
const DEFAULT_KDS_PORT = parseInt(process.env.KDS_PORT || '3002', 10);
let activeKdsPort = DEFAULT_KDS_PORT;

export function getServerPort(): number {
  return activePort;
}

export function setServerPort(port: number): void {
  activePort = port;
}

export function getKdsPort(): number {
  return activeKdsPort;
}

export function setKdsPort(port: number): void {
  activeKdsPort = port;
}

let activeHttpsPort: number | null = null;
let activeKdsHttpsPort: number | null = null;
let activeServerAppHttpsPort: number | null = null;
let activeAiMcpPort: number | null = null;
let activeAiMcpBindError: string | null = null;

/** Live HTTPS port of the main surface, or null while Secure Network is off or not bound. */
export function getHttpsPort(): number | null {
  return activeHttpsPort;
}

export function setHttpsPort(port: number | null): void {
  activeHttpsPort = port;
}

export function getKdsHttpsPort(): number | null {
  return activeKdsHttpsPort;
}

export function setKdsHttpsPort(port: number | null): void {
  activeKdsHttpsPort = port;
}

export function getServerAppHttpsPort(): number | null {
  return activeServerAppHttpsPort;
}

export function setServerAppHttpsPort(port: number | null): void {
  activeServerAppHttpsPort = port;
}

export function getAiMcpPort(): number | null {
  return activeAiMcpPort;
}

export function setAiMcpPort(port: number | null): void {
  activeAiMcpPort = port;
}

export function getAiMcpBindError(): string | null {
  return activeAiMcpBindError;
}

export function setAiMcpBindError(error: string | null): void {
  activeAiMcpBindError = error;
}

/** Helper to check if an IPv4 address is active and valid (excludes loopback & 169.254.x.x link-local APIPA). */
function isValidLocalIPv4(alias: os.NetworkInterfaceInfo): boolean {
  const isIPv4 = alias.family === 'IPv4' || (alias.family as string | number) === 4;
  if (!isIPv4 || alias.internal) return false;
  const ip = alias.address;
  if (ip.startsWith('169.254.') || ip.startsWith('127.') || ip === '0.0.0.0') {
    return false;
  }
  return true;
}

const VIRTUAL_ADAPTER_NAME =
  /^(vethernet|wsl|docker|br-|veth|vmnet|vboxnet|vmware|virtualbox|hyper-v|tailscale|utun|tun|tap|zt|zerotier|ham|lo)/i;
const PHYSICAL_ADAPTER_NAME = /^(en\d|eth|wlan|wlp|enp|eno|ens|wi-?fi|ethernet|wireless)/i;

/** Scores an interface address for LAN pairing; higher is better, physical LAN adapters win over virtual or tunnel adapters. */
export function rankLocalIPv4(interfaceName: string, address: string): number {
  let score = 0;
  if (VIRTUAL_ADAPTER_NAME.test(interfaceName)) score -= 100;
  else if (PHYSICAL_ADAPTER_NAME.test(interfaceName)) score += 50;

  const octets = address.split('.').map(Number);
  const [a, b] = octets;
  if (a === 172 && b === 17) score -= 100;
  else if (a === 192 && b === 168) score += 20;
  else if (a === 10) score += 15;
  else if (a === 172 && b >= 16 && b <= 31) score += 10;
  else if (a === 100 && b >= 64 && b <= 127) score -= 100;
  return score;
}

function listLocalIPv4(): string[] {
  const candidates: Array<{ address: string; score: number; order: number }> = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const alias of interfaces[name] ?? []) {
      if (isValidLocalIPv4(alias)) {
        candidates.push({
          address: alias.address,
          score: rankLocalIPv4(name, alias.address),
          order: candidates.length,
        });
      }
    }
  }
  return candidates.sort((x, y) => y.score - x.score || x.order - y.order).map((c) => c.address);
}

/** Returns the best-ranked valid non-loopback IPv4 address on the machine. */
export function getLocalIP(): string {
  return listLocalIPv4()[0] ?? '127.0.0.1';
}

/** Returns all valid non-loopback IPv4 addresses on the machine, best-ranked first. */
export function getAllLocalIPs(): string[] {
  const ips = listLocalIPv4();
  return ips.length > 0 ? ips : ['127.0.0.1'];
}

let cachedAppVersion: string | null = null;

/** Resolves the current FloCafe version from Electron or the sibling package manifest. */
export function getAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const version = (
      require('electron') as { app?: { getVersion?: () => string } }
    ).app?.getVersion?.();
    if (version && version !== '0.0.0' && version !== 'test') {
      cachedAppVersion = version;
      return version;
    }
  } catch {
    // Running outside Electron (e.g. standalone Node tests).
  }
  try {
    const pkgVersion = (require('../package.json') as { version?: string }).version;
    if (pkgVersion) {
      cachedAppVersion = pkgVersion;
      return pkgVersion;
    }
  } catch {
    // Fall back to npm env below.
  }
  return process.env.npm_package_version || '0.0.0';
}
