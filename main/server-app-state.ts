const DEFAULT_SERVER_APP_PORT = parseInt(process.env.SERVER_APP_PORT || '3003', 10);
let activeServerAppPort = DEFAULT_SERVER_APP_PORT;

const ACTIVE_CLIENT_WINDOW_MS = 5 * 60 * 1000;
const MAX_TRACKED_SERVER_APP_CLIENTS = 200;
const activeServerAppClients = new Map<string, number>();

export function getDefaultServerAppPort(): number {
  return DEFAULT_SERVER_APP_PORT;
}

export function getServerAppPort(): number {
  return activeServerAppPort;
}

export function setServerAppPort(port: number): void {
  activeServerAppPort = port;
}

/** Records recent authenticated Server App activity so status surfaces can report companion counts. */
export function recordServerAppClientActivity(clientKey: string, nowMs = Date.now()): void {
  const key = String(clientKey || '').trim();
  if (!key) return;
  activeServerAppClients.delete(key);
  activeServerAppClients.set(key, nowMs);
  while (activeServerAppClients.size > MAX_TRACKED_SERVER_APP_CLIENTS) {
    const oldest = activeServerAppClients.keys().next().value;
    if (oldest === undefined) break;
    activeServerAppClients.delete(oldest);
  }
}

/** Returns how many distinct Server App clients were active within the rolling window. */
export function getActiveServerAppClientCount(nowMs = Date.now()): number {
  const cutoff = nowMs - ACTIVE_CLIENT_WINDOW_MS;
  for (const [key, lastSeen] of activeServerAppClients.entries()) {
    if (lastSeen < cutoff) activeServerAppClients.delete(key);
  }
  return activeServerAppClients.size;
}

export function clearServerAppClientActivity(): void {
  activeServerAppClients.clear();
}
