/**
 * Usage counts that leave no row: orders taken through the Server App, report downloads, imports,
 * bills printed through the main print route, which writes no `print_logs` row, and AI messages
 * with a file or a photo.
 */

import type { NextFunction, Request, Response } from 'express';

export type UsageCounter =
  | 'server_app_orders'
  | 'exports'
  | 'menu_imports'
  | 'bill_prints'
  | 'ai_image_messages'
  | 'ai_file_messages';

/** One hour of counts. A bucket older than the window is dropped, so nothing ages past a day. */
const HOUR_MS = 60 * 60_000;
/** The current hour and the 24 before it: the hour of the previous ping is not lost. */
const BUCKETS_KEPT = 25;

type Counts = Record<UsageCounter, number>;
type Bucket = { hour: number; counts: Counts };

function emptyCounts(): Counts {
  return {
    server_app_orders: 0,
    exports: 0,
    menu_imports: 0,
    bill_prints: 0,
    ai_image_messages: 0,
    ai_file_messages: 0,
  };
}

let buckets: Bucket[] = [];

function bucketFor(nowMs: number): Bucket {
  const hour = Math.floor(nowMs / HOUR_MS);
  const found = buckets.find((bucket) => bucket.hour === hour);
  if (found) return found;
  buckets = buckets.filter((bucket) => hour - bucket.hour < BUCKETS_KEPT);
  const created = { hour, counts: emptyCounts() };
  buckets.push(created);
  return created;
}

/**
 * When a bill was first printed since this process started, or null. `readUsageCounters` never
 * resets it, because the first-print milestone has to survive the ping that reads the counters.
 */
let firstBillPrintAtMs: number | null = null;

export function bumpUsageCounter(name: UsageCounter): void {
  const nowMs = Date.now();
  if (name === 'bill_prints' && firstBillPrintAtMs === null) firstBillPrintAtMs = nowMs;
  bucketFor(nowMs).counts[name] += 1;
}

export function readFirstBillPrintAt(): number | null {
  return firstBillPrintAtMs;
}

/**
 * One AI message that carried a photo, or a file of any other kind. The intent counts: the message
 * was accepted for sending, whether or not the provider then answers.
 */
export function countAiAttachments(attachments: Array<{ mimeType: string }>): void {
  if (!attachments.length) return;
  const image = attachments.some((item) => item.mimeType.startsWith('image/'));
  bumpUsageCounter(image ? 'ai_image_messages' : 'ai_file_messages');
}

/**
 * What happened in the last day, then a reset. The buckets are hourly, so time that passed while
 * sharing was off cannot leak into a later ping as if it were recent.
 * shortcut: memory only, so a restart loses what it held.
 */
export function readUsageCounters(nowMs: number = Date.now()): Counts {
  const hour = Math.floor(nowMs / HOUR_MS);
  const delta = emptyCounts();
  for (const bucket of buckets) {
    if (hour - bucket.hour >= BUCKETS_KEPT) continue;
    for (const name of Object.keys(bucket.counts) as UsageCounter[])
      delta[name] += bucket.counts[name];
  }
  buckets = [];
  return delta;
}

/** A 2xx attachment from these paths is not an export the owner keeps. */
const NOT_AN_EXPORT = ['/api/secure-network', '/api/demo'];

/** A database download is a backup, not a report; `/api/db-tools` and the like still count. */
function isDatabasePath(pathname: string): boolean {
  return pathname === '/api/db' || pathname.startsWith('/api/db/');
}

/** Runs `run` when the response ends with a 2xx, and never blocks the request. */
function onSuccess2xx(res: Response, run: () => void): void {
  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    run();
  });
}

/**
 * A 2xx response that offers a file is an export: reports, menu CSV exports and templates, print
 * templates. A database backup download under `/api/db` is not one, and neither is the network
 * certificate or the demo file, which the owner does not keep.
 */
export function exportCounterMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (NOT_AN_EXPORT.some((prefix) => req.path.startsWith(prefix)) || isDatabasePath(req.path)) {
    next();
    return;
  }
  onSuccess2xx(res, () => {
    const disposition = res.getHeader('content-disposition');
    if (typeof disposition === 'string' && disposition.toLowerCase().includes('attachment')) {
      bumpUsageCounter('exports');
    }
  });
  next();
}

/**
 * A menu loaded by file: an import that answered 2xx. The routers write the rows, so nothing on the
 * handler path records it. A preview answers 2xx and writes nothing, so it is not an import.
 */
export function importCounterMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'POST' && req.path.startsWith('/api/menu-csv/import/')) {
    onSuccess2xx(res, () => {
      if (req.body?.mode === 'preview') return;
      bumpUsageCounter('menu_imports');
    });
  }
  next();
}

/**
 * A bill printed through `/api/printers/print-bill`, the route the till and the Server App use. It
 * writes no `print_logs` row, so this is the only record. A preview renders on screen only. The JSON
 * body is parsed after this middleware is installed, so it is read when the response finishes.
 */
export function billPrintCounterMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'POST' && req.path === '/api/printers/print-bill') {
    onSuccess2xx(res, () => {
      if (req.body?.preview === true) return;
      bumpUsageCounter('bill_prints');
    });
  }
  next();
}
