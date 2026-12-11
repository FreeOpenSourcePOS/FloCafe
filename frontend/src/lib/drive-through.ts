/** Drive-through draft, order payload helper and API types. Every capture field is optional. */
export interface DriveThroughDraft {
  lane: string;
  call_out_name: string;
  vehicle_colour: string;
  vehicle_make: string;
  vehicle_model: string;
  vehicle_plate: string;
  customer_vehicle_id: string;
}

export interface DriveThroughConfig {
  enabled: boolean;
  show_plate: boolean;
  print_plate: boolean;
}

export const EMPTY_DRIVE_THROUGH: DriveThroughDraft = {
  lane: '',
  call_out_name: '',
  vehicle_colour: '',
  vehicle_make: '',
  vehicle_model: '',
  vehicle_plate: '',
  customer_vehicle_id: '',
};

export const VEHICLE_COLOURS = [
  'white',
  'black',
  'silver',
  'grey',
  'red',
  'blue',
  'green',
] as const;

/** Spread into an order payload: sets `type` and, for drive-through only, the optional snapshot. */
export function orderTypeFields(cart: { orderType: string; driveThrough?: DriveThroughDraft }) {
  if (cart.orderType !== 'drive_through' || !cart.driveThrough) return { type: cart.orderType };
  const entries = Object.entries(cart.driveThrough).filter(([, v]) => v.trim() !== '');
  return { type: cart.orderType, drive_through: Object.fromEntries(entries) };
}
