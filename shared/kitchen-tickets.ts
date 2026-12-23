/** A kitchen ticket that did not print, from GET /api/kitchen-tickets/unprinted. */
export interface UnprintedKitchenTicket {
  id: number;
  order_id: number;
  order_number: string;
  /** null is the default kitchen route. */
  station_id: string | null;
  station_name: string;
  item_ids: number[];
  /** True when part of it may be on paper, so FloCafe never prints it again by itself. */
  may_have_printed: boolean;
  /** True while FloCafe is still trying by itself. */
  retrying?: boolean;
  created_at: string;
}
