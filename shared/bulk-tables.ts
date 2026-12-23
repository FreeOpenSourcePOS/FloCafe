/** Contract for creating and editing many tables at once. */
import type { TableShape } from './table-layout';

export const BULK_TABLES_MAX = 200;
export const TABLE_SEPARATORS = { none: '', hyphen: '-', space: ' ' } as const;
export type TableSeparator = keyof typeof TABLE_SEPARATORS;

export type BulkTablesRequest = {
  floor: string | null;
  prefix: string;
  separator: TableSeparator;
  start: number;
  end: number;
  capacity: number;
  shape: TableShape | null;
  exclude: number[];
  /** Plan only; nothing is written. */
  dry_run?: boolean;
  /** Names the user confirmed. Creation is refused when they no longer match. */
  expected?: string[];
};

export type BulkTableOutcome = 'create' | 'excluded' | 'exists' | 'exists_inactive';

export type BulkTablesPlan = {
  tables: { number: string; outcome: BulkTableOutcome }[];
  /** Tables to create that find no free place on the floor plan. */
  unplaced: number;
};

export type BulkTableUpdateResult = {
  updated: number;
  skipped: { id: string; name: string | null; reason: 'open_order' | 'held_order' | 'not_found' }[];
};
