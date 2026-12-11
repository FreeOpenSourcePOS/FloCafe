import type Database from 'better-sqlite3';
import { now } from '../db';

const CONFIG_KEY = 'birthday_perk';
const MAX_MULTIPLIER = 5;

export class BirthdayPerkError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** Cashback points earned on a customer's birthday are multiplied; 1 means no perk. */
export function getBirthdayPerk(db: Database.Database): { multiplier: number } {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CONFIG_KEY) as
    | { value: string }
    | undefined;
  try {
    const value = Number(JSON.parse(row?.value ?? '{}').multiplier);
    return { multiplier: value >= 1 && value <= MAX_MULTIPLIER ? value : 1 };
  } catch {
    return { multiplier: 1 };
  }
}

export function saveBirthdayPerk(db: Database.Database, input: { multiplier?: unknown }) {
  const multiplier = Number(input?.multiplier);
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > MAX_MULTIPLIER) {
    throw new BirthdayPerkError(400, `multiplier must be between 1 and ${MAX_MULTIPLIER}`);
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CONFIG_KEY, JSON.stringify({ multiplier }), now());
  return { multiplier };
}
