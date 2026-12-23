import type { Request, Response } from 'express';
import {
  createDatabaseMaintenanceHandoff,
  revokeDatabaseMaintenanceHandoff,
  type DatabaseAdmissionReservation,
} from './db';
import { getServerPort } from './server-state';
import { forwardedAttributionHeaders } from './services/change-context';
import { bumpUsageCounter } from './services/usage-counters';
import { getHttpRequestSignal, trackHttpRequestWork } from './shutdown';

/** Sends a companion server's request to the main API, which applies its own authorization. */
export async function forwardToMainApi(req: Request, res: Response, targetPath: string) {
  return trackHttpRequestWork(req, forwardToMainApiImpl(req, res, targetPath));
}

async function forwardToMainApiImpl(req: Request, res: Response, targetPath: string) {
  const target = new URL(`/api${targetPath}`, `http://127.0.0.1:${getServerPort()}`);
  for (const [key, value] of Object.entries(req.query)) {
    if (Array.isArray(value)) {
      value.forEach((entry) => target.searchParams.append(key, String(entry)));
    } else if (value !== undefined) {
      target.searchParams.set(key, String(value));
    }
  }

  const reservation = (req as any).databaseAdmissionReservation as
    | DatabaseAdmissionReservation
    | undefined;
  const handoffToken = reservation ? createDatabaseMaintenanceHandoff(reservation) : undefined;

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        ...(req.get('Idempotency-Key') ? { 'Idempotency-Key': req.get('Idempotency-Key')! } : {}),
        ...(handoffToken ? { 'x-flo-maintenance-handoff': handoffToken } : {}),
        ...forwardedAttributionHeaders(req),
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body || {}),
      signal: getHttpRequestSignal(req),
    });
    // 201 is a new order; an idempotent replay answers 200 and is not a second order.
    if (upstream.status === 201 && req.method === 'POST' && targetPath === '/orders') {
      bumpUsageCounter('server_app_orders');
    }
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    res.type(upstream.headers.get('content-type') || 'application/json');
    res.send(buffer);
  } catch (error: any) {
    if (getHttpRequestSignal(req)?.aborted) {
      if (!res.headersSent) res.status(503).end();
      else if (!res.writableEnded) res.destroy();
      return;
    }
    console.error('[Main API forward] Request failed:', error);
    res.status(502).json({ error: 'Could not reach the local POS API' });
  } finally {
    if (handoffToken) {
      revokeDatabaseMaintenanceHandoff(handoffToken);
    }
  }
}
