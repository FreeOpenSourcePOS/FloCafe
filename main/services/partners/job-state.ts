/** Delivery job outcomes the hub cannot confirm; shared by dispatch and the retry worker. */
import { createHash } from 'node:crypto';
import { getDatabase, now, withTxn } from '../../db';
import { recordAudit } from '../audit-log';

type Db = ReturnType<typeof getDatabase>;

/** The frontend matches the first word to warn staff before they send another rider. */
export const UNCONFIRMED = 'Unconfirmed, check with the partner before retrying';

export const unconfirmedReason = (detail: string) => `${UNCONFIRMED}: ${detail}`.slice(0, 300);

/** Identifies where a queued request was meant to go, without storing the address. */
export const receiverId = (url: string | undefined) =>
  createHash('sha256')
    .update(url ?? '')
    .digest('hex');

/** Closes a job that still looks requested, so staff can check and retry. Never resends. */
export function failUnconfirmedJob(db: Db, jobId: string, detail: string): void {
  withTxn(() => {
    const changed = db
      .prepare(
        "UPDATE delivery_jobs SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ? AND status = 'requested'",
      )
      .run(unconfirmedReason(detail), now(), jobId).changes;
    if (!changed) return;
    recordAudit({
      action: 'delivery_job.updated',
      entityId: jobId,
      entityName: 'delivery',
      details: { delivery_status: 'failed', reason: detail },
    });
  });
}
