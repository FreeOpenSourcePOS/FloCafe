/**
 * The marker in the live `userData` directory records which environment starts
 * next, and the mode changes the live audit log has not recorded yet.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { demoDirectory } from './runtime';

export const MODE_MARKER_FILE = 'flo-mode.json';
export const DEMO_SEED_FILE = 'demo-seed.json';
const MAX_EVENTS = 50;

export type ModeEventSource = 'live' | 'demo' | 'command_line' | 'startup_failure';

export type ModeEvent = {
  type: 'entered' | 'exited' | 'reset' | 'deleted';
  at: string;
  /** A live staff id; null when the change was made from the demo environment or outside the app. */
  actorId: string | null;
  actorName: string | null;
  from: ModeEventSource;
};

export type ModeMarker = {
  version: 1;
  mode: 'live' | 'demo';
  /** Applied at the next start, before the demo database is opened. */
  pending: 'reset' | 'delete' | null;
  events: ModeEvent[];
};

export function defaultMarker(): ModeMarker {
  return { version: 1, mode: 'live', pending: null, events: [] };
}

/** An unreadable marker means live: a damaged file must never strand a store in Demo mode. */
export function readMarker(realDirectory: string): ModeMarker {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(realDirectory, MODE_MARKER_FILE), 'utf8'),
    ) as Partial<ModeMarker>;
    return {
      version: 1,
      mode: parsed.mode === 'demo' ? 'demo' : 'live',
      pending: parsed.pending === 'reset' || parsed.pending === 'delete' ? parsed.pending : null,
      events: Array.isArray(parsed.events) ? parsed.events.slice(-MAX_EVENTS) : [],
    };
  } catch {
    return defaultMarker();
  }
}

export function writeMarker(realDirectory: string, marker: ModeMarker): void {
  fs.mkdirSync(realDirectory, { recursive: true });
  const target = path.join(realDirectory, MODE_MARKER_FILE);
  const staging = `${target}.tmp`;
  fs.writeFileSync(
    staging,
    JSON.stringify({ ...marker, events: marker.events.slice(-MAX_EVENTS) }, null, 2),
    { mode: 0o600 },
  );
  fs.renameSync(staging, target);
}

export function modeEvent(
  type: ModeEvent['type'],
  from: ModeEventSource,
  actor: { id?: string | null; name?: string | null } = {},
): ModeEvent {
  return {
    type,
    at: new Date().toISOString(),
    actorId: actor.id ?? null,
    actorName: actor.name ?? null,
    from,
  };
}

/** Only ever removes `<live userData>/demo-environment`, and never follows a link out of it. */
function demoPathForRemoval(realDirectory: string): string | null {
  const target = demoDirectory(realDirectory);
  try {
    return fs.lstatSync(target).isDirectory() ? target : null;
  } catch {
    return null;
  }
}

export function removeDemoData(realDirectory: string): void {
  const target = demoPathForRemoval(realDirectory);
  if (target) fs.rmSync(target, { recursive: true, force: true });
}

/** Clears the demo environment but keeps the seed, so the next start rebuilds it. */
export function resetDemoData(realDirectory: string): void {
  const target = demoPathForRemoval(realDirectory);
  if (!target) return;
  for (const entry of fs.readdirSync(target)) {
    if (entry === DEMO_SEED_FILE) continue;
    fs.rmSync(path.join(target, entry), { recursive: true, force: true });
  }
}

export function hasDemoDatabase(realDirectory: string): boolean {
  return fs.existsSync(path.join(demoDirectory(realDirectory), 'flo.db'));
}
