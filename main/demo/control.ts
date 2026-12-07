/** Entering, leaving, resetting and deleting the demo environment. */
import { app } from 'electron';
import type Database from 'better-sqlite3';
import type { DemoBlockers, DemoSeedKind, DemoStatus } from '../../shared/demo';
import type { AuditActionId } from '../../shared/audit';
import { getDatabase } from '../db';
import { recordStandaloneAudit } from '../services/audit-log';
import { isMasterPinSet } from '../services/master-pin';
import {
  hasDemoDatabase,
  modeEvent,
  readMarker,
  removeDemoData,
  writeMarker,
  type ModeEvent,
  type ModeMarker,
} from './marker';
import { demoDirectory, isDemoMode, realUserDataDirectory } from './runtime';
import { buildDemoSeed, writeDemoSeed } from './seed';

export class DemoControlError extends Error {
  constructor(
    readonly code:
      | 'demo_unsupported'
      | 'demo_already'
      | 'demo_not_active'
      | 'demo_blocked'
      | 'demo_no_data'
      | 'demo_invalid',
    message: string,
    readonly statusCode = 409,
    readonly blockers?: DemoBlockers,
  ) {
    super(message);
  }
}

export type DemoRestartHandler = (onFailure?: (error: unknown) => void) => void;

let restart: DemoRestartHandler | null = null;

/** The Electron main process supplies the restart; other hosts cannot switch modes. */
export function setDemoRestartHandler(handler: DemoRestartHandler | null): void {
  restart = handler;
}

function liveDirectory(): string {
  return realUserDataDirectory() ?? app.getPath('userData');
}

function requireRestart(): DemoRestartHandler {
  if (!restart) {
    throw new DemoControlError(
      'demo_unsupported',
      'Demo mode can only be switched from the desktop app',
    );
  }
  return restart;
}

export function demoBlockers(db: Database.Database = getDatabase()): DemoBlockers {
  return {
    open_shifts: db
      .prepare(
        `SELECT id, opened_by_name AS opened_by, opened_at FROM cash_sessions
         WHERE status = 'open' ORDER BY opened_at LIMIT 20`,
      )
      .all() as DemoBlockers['open_shifts'],
    active_orders: db
      .prepare(
        `SELECT id, order_number, status FROM orders
         WHERE status NOT IN ('completed', 'cancelled') ORDER BY created_at LIMIT 50`,
      )
      .all() as DemoBlockers['active_orders'],
  };
}

export function demoStatus(): DemoStatus {
  const demo = isDemoMode();
  return {
    demo,
    supported: restart !== null,
    has_demo_data: hasDemoDatabase(liveDirectory()),
    blockers: demo ? { open_shifts: [], active_orders: [] } : demoBlockers(),
    master_pin_set: !demo && isMasterPinSet(),
  };
}

type Actor = { id: string; name: string | null };

function changeAndRelaunch(
  mutate: (marker: ModeMarker) => void,
  relaunch: DemoRestartHandler,
  directory: string = liveDirectory(),
  onRollback?: () => void,
): void {
  const previousMarker = readMarker(directory);
  const nextMarker: ModeMarker = {
    ...previousMarker,
    events: [...previousMarker.events],
  };
  let rolledBack = false;
  const rollback = () => {
    if (rolledBack) return;
    rolledBack = true;
    try {
      writeMarker(directory, previousMarker);
    } catch {
      // Best-effort rollback so a failed relaunch never strands the marker.
    }
    try {
      onRollback?.();
    } catch {
      // Best-effort rollback so a failed relaunch never leaves caller state locked.
    }
  };
  try {
    mutate(nextMarker);
    writeMarker(directory, nextMarker);
    relaunch(() => {
      rollback();
    });
  } catch (error) {
    rollback();
    throw error;
  }
}

export function enterDemo(options: { seed: DemoSeedKind; history: boolean }, actor: Actor): void {
  const relaunch = requireRestart();
  if (isDemoMode()) throw new DemoControlError('demo_already', 'Demo mode is already active');
  const blockers = demoBlockers();
  if (blockers.open_shifts.length > 0 || blockers.active_orders.length > 0) {
    throw new DemoControlError(
      'demo_blocked',
      'Close open shifts and finish active orders before starting Demo mode',
      409,
      blockers,
    );
  }
  const directory = liveDirectory();
  if (options.seed === 'resume') {
    if (!hasDemoDatabase(directory)) {
      throw new DemoControlError('demo_no_data', 'There is no demo data to continue with');
    }
  } else {
    const seed = buildDemoSeed({ kind: options.seed, history: options.history });
    removeDemoData(directory);
    writeDemoSeed(demoDirectory(directory), seed);
  }
  const db = getDatabase();
  db.pragma('query_only = ON');
  changeAndRelaunch(
    (marker) => {
      marker.mode = 'demo';
      marker.pending = null;
      marker.events.push(modeEvent('entered', 'live', actor));
    },
    relaunch,
    directory,
    () => {
      db.pragma('query_only = OFF');
    },
  );
}

function requireDemo(): void {
  if (!isDemoMode()) throw new DemoControlError('demo_not_active', 'Demo mode is not active');
}

/** The actor is a demo account, so only its name is carried back to the live log. */
export function exitDemo(actor: Actor): void {
  const relaunch = requireRestart();
  requireDemo();
  changeAndRelaunch((marker) => {
    marker.mode = 'live';
    marker.pending = null;
    marker.events.push(modeEvent('exited', 'demo', { name: actor.name }));
  }, relaunch);
}

export function resetDemo(actor: Actor): void {
  const relaunch = requireRestart();
  requireDemo();
  changeAndRelaunch((marker) => {
    marker.pending = 'reset';
    marker.events.push(modeEvent('reset', 'demo', { name: actor.name }));
  }, relaunch);
}

/** Never touches the live database or its reset paths: only the demo directory is removed. */
export function deleteDemo(actor: Actor): { restarting: boolean } {
  if (!isDemoMode()) {
    removeDemoData(liveDirectory());
    recordStandaloneAudit({
      action: 'demo_data.deleted',
      actor: { type: 'staff', id: actor.id },
    });
    return { restarting: false };
  }
  const relaunch = requireRestart();
  changeAndRelaunch((marker) => {
    marker.mode = 'live';
    marker.pending = 'delete';
    marker.events.push(modeEvent('exited', 'demo', { name: actor.name }));
    marker.events.push(modeEvent('deleted', 'demo', { name: actor.name }));
  }, relaunch);
  return { restarting: true };
}

const EVENT_ACTIONS: Record<ModeEvent['type'], AuditActionId> = {
  entered: 'demo_mode.entered',
  exited: 'demo_mode.exited',
  reset: 'demo_data.reset',
  deleted: 'demo_data.deleted',
};

/** Run at each live start: writes the mode changes into the live audit log, once. */
export function recordPendingModeEvents(): number {
  if (isDemoMode()) return 0;
  const directory = liveDirectory();
  const marker = readMarker(directory);
  if (marker.events.length === 0) return 0;
  for (const event of marker.events) {
    recordStandaloneAudit({
      action: EVENT_ACTIONS[event.type] ?? 'demo_mode.exited',
      actor: event.actorId ? { type: 'staff', id: event.actorId } : { type: 'system', id: null },
      source: 'system',
      details: { at: event.at, from: event.from, demo_account: event.actorName ?? undefined },
    });
  }
  writeMarker(directory, { ...marker, events: [] });
  return marker.events.length;
}
