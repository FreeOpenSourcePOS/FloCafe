import * as net from 'node:net';

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

/**
 * Sends listeners for one fixed port to a free port instead, and returns that port.
 * Stays below 32768, where Linux starts handing out ports for outgoing connections.
 */
export async function remapListenPort(fixedPort: number): Promise<number> {
  let freePort = 0;
  for (let attempt = 0; attempt < 50 && !freePort; attempt += 1) {
    const candidate = 20_000 + Math.floor(Math.random() * 12_000);
    if (await canListen(candidate, '127.0.0.1')) freePort = candidate;
  }
  if (!freePort) throw new Error(`No free port found to stand in for ${fixedPort}`);

  const originalListen = net.Server.prototype.listen as (...args: unknown[]) => net.Server;
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
    const [target, ...rest] = args;
    if (target === fixedPort) return originalListen.call(this, freePort, ...rest);
    if (target && typeof target === 'object' && (target as net.ListenOptions).port === fixedPort)
      return originalListen.call(this, { ...target, port: freePort }, ...rest);
    return originalListen.apply(this, args);
  } as typeof net.Server.prototype.listen;
  return freePort;
}
