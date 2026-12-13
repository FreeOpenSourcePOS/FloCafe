import type Database from 'better-sqlite3';

/** Drops a customer's details from stored confirmations: pending ones close and executing ones keep their outcome; previews and arguments clear. */
export function eraseCustomerFromConfirmations(db: Database.Database, customerId: string): void {
  db.prepare(
    `UPDATE ai_confirmations SET
       status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
       args_json = '{}', preview_json = 'null', result_json = NULL, customer_id = NULL,
       error_message = NULL
     WHERE customer_id = ?`,
  ).run(customerId);
}
