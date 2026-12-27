/** The exact phrase an owner types before practice sales are cleared. */
export const TEST_DATA_PURGE_PHRASE = 'CLEAR TEST DATA';

export type TestDataPurgeImpact = {
  orders: number;
  bills: number;
  first_order_at: string | null;
};
