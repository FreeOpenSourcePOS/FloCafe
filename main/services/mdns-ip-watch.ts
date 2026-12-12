/** Detects a changed LAN address (DHCP renewal, Wi-Fi switch) so the mDNS advertisement can follow it. */
export interface LocalIpWatcher {
  /** Compares the current address with the last seen one and reports a change once. */
  check(): boolean;
  stop(): void;
}

const DEFAULT_INTERVAL_MS = 15_000;

export function startLocalIpWatch(
  getIp: () => string,
  onChange: () => void,
  intervalMs = DEFAULT_INTERVAL_MS,
): LocalIpWatcher {
  let lastIp = getIp();
  const check = (): boolean => {
    const ip = getIp();
    if (ip === lastIp) return false;
    lastIp = ip;
    onChange();
    return true;
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  return { check, stop: () => clearInterval(timer) };
}

let active: LocalIpWatcher | null = null;

/** Replaces any previous watch, so republishing never stacks timers. */
export function watchLocalIp(getIp: () => string, onChange: () => void): void {
  active?.stop();
  active = startLocalIpWatch(getIp, onChange);
}

export function unwatchLocalIp(): void {
  active?.stop();
  active = null;
}

/** Logs where the advertised services answer, with the raw-IP fallback for devices without mDNS. */
export function logMdnsEndpoints(
  ip: string,
  ports: { pos: number; kds: number; serverApp: number; https?: number },
): void {
  console.log(
    `[mDNS] Advertising flo.local:${ports.pos}  (IP fallback: http://${ip}:${ports.pos})`,
  );
  console.log(
    `[mDNS] KDS available at http://flo.local:${ports.kds}  (IP fallback: http://${ip}:${ports.kds})`,
  );
  console.log(
    `[mDNS] Server App available at http://flo.local:${ports.serverApp}  (IP fallback: http://${ip}:${ports.serverApp})`,
  );
  if (ports.https) console.log(`[mDNS] Secure POS available at https://flo.local:${ports.https}`);
}
