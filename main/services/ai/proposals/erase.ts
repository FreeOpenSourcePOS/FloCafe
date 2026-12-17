import type Database from 'better-sqlite3';

type StoredChange = { id?: string; entityType?: string; entityId?: string };

/**
 * Drops one customer's details from stored proposals and batches, for customer erasure. A create
 * is linked to its customer only through the batch that applied it, so batches are read first.
 */
export function eraseCustomerFromProposals(db: Database.Database, customerId: string): void {
  const about = (change: StoredChange): boolean =>
    change.entityType === 'customer' && change.entityId === customerId;
  const createdBy = new Map<string, Set<string>>();

  const batches = db
    .prepare('SELECT id, proposal_id, applied_json, inverse_json FROM ai_batches')
    .all() as { id: string; proposal_id: string; applied_json: string; inverse_json: string }[];
  for (const batch of batches) {
    const applied = JSON.parse(batch.applied_json) as StoredChange[];
    if (!applied.some(about)) continue;
    const ids = createdBy.get(batch.proposal_id) ?? new Set<string>();
    for (const change of applied.filter(about)) if (change.id) ids.add(change.id);
    createdBy.set(batch.proposal_id, ids);
    const kept = applied.filter((change) => !about(change));
    const inverse = (JSON.parse(batch.inverse_json) as StoredChange[]).filter((c) => !about(c));
    db.prepare(
      `UPDATE ai_batches SET applied_json = ?, inverse_json = ?,
         undone_at = CASE WHEN ? = 0 THEN COALESCE(undone_at, datetime('now')) ELSE undone_at END
       WHERE id = ?`,
    ).run(JSON.stringify(kept), JSON.stringify(inverse), kept.length, batch.id);
  }

  const proposals = db.prepare('SELECT id, changes_json FROM ai_proposals').all() as {
    id: string;
    changes_json: string;
  }[];
  for (const proposal of proposals) {
    const changes = JSON.parse(proposal.changes_json) as StoredChange[];
    const created = createdBy.get(proposal.id);
    const kept = changes.filter((c) => !about(c) && !(c.id && created?.has(c.id)));
    if (kept.length === changes.length) continue;
    db.prepare(
      `UPDATE ai_proposals SET changes_json = ?,
         status = CASE WHEN ? = 0 AND status = 'pending' THEN 'discarded' ELSE status END
       WHERE id = ?`,
    ).run(JSON.stringify(kept), kept.length, proposal.id);
  }
}
