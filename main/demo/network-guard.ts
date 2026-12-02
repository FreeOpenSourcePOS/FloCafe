/**
 * Backstop for Demo mode: the main process may only open connections to itself.
 * Features are also refused individually; this catches anything that was missed.
 */
import * as net from 'node:net';
import { DemoModeError } from './runtime';

function isLoopback(host: unknown): boolean {
  if (host === undefined || host === null || host === '') return true;
  const value = String(host)
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return (
    value === 'localhost' ||
    value === '::1' ||
    value === '::' ||
    value === '0.0.0.0' ||
    /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(value)
  );
}

/** Mirrors the argument forms of `net.Socket.prototype.connect`. */
export function connectionTarget(args: readonly unknown[]): { host?: unknown; local: boolean } {
  // Node passes its own normalized argument list as a single array.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === 'object') {
    const options = first as { path?: unknown; host?: unknown };
    return options.path ? { local: true } : { host: options.host, local: isLoopback(options.host) };
  }
  if (typeof first === 'string' && Number.isNaN(Number(first))) return { local: true };
  const host = typeof args[1] === 'string' ? args[1] : undefined;
  return { host, local: isLoopback(host) };
}

let restore: (() => void) | null = null;
const MAX_BLOCKED_HISTORY = 100;
const blocked: string[] = [];

export function installDemoNetworkGuard(): void {
  if (restore) return;
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = connectionTarget(args);
    if (!target.local) {
      if (blocked.length >= MAX_BLOCKED_HISTORY) {
        blocked.shift();
      }
      blocked.push(String(target.host));
      const error = new DemoModeError('Network access');
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return (original as (...values: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
  restore = () => {
    net.Socket.prototype.connect = original;
  };
}

export function removeDemoNetworkGuard(): void {
  restore?.();
  restore = null;
  blocked.length = 0;
}

/** Recent hosts refused since the guard was installed (capped at 100 entries). */
export function blockedDemoConnections(): readonly string[] {
  return blocked;
}

export type DemoLocalListeners = {
  hosts?: readonly string[];
  ports?: readonly number[];
};

/** True for the URLs a renderer may load in Demo mode: this computer and inline data. */
export function isDemoSafeUrl(url: string, localListeners?: DemoLocalListeners): boolean {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return true;
    if (isLoopback(parsed.hostname)) return true;
    if (
      !parsed.username &&
      !parsed.password &&
      localListeners?.hosts?.length &&
      localListeners.ports?.length
    ) {
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      const defaultPort = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 : 80;
      const port = parsed.port ? Number(parsed.port) : defaultPort;
      if (
        Number.isInteger(port) &&
        localListeners.ports.includes(port) &&
        localListeners.hosts.some((candidate) => candidate.toLowerCase() === host)
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
