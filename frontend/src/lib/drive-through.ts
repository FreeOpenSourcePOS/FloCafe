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

export const REQUIRABLE_FIELDS = [
  'call_out_name',
  'lane',
  'vehicle_colour',
  'vehicle_make',
  'vehicle_plate',
] as const;
export type RequirableField = (typeof REQUIRABLE_FIELDS)[number];

export interface DriveThroughConfig {
  enabled: boolean;
  show_plate: boolean;
  print_plate: boolean;
  required_fields: RequirableField[];
  alert_minutes: number;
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
export function orderTypeFields(cart: {
  orderType: string;
  driveThrough?: DriveThroughDraft;
  orderLabel?: string | null;
}) {
  if (cart.orderType !== 'drive_through') {
    const label = cart.orderLabel?.trim();
    return { type: cart.orderType, ...(label ? { order_label: label } : {}) };
  }
  if (!cart.driveThrough) return { type: cart.orderType };
  const entries = Object.entries(cart.driveThrough).filter(([, v]) => v.trim() !== '');
  return { type: cart.orderType, drive_through: Object.fromEntries(entries) };
}

/** What a ticket or bill may show; `plate` is only set when the owner shows plates. */
export interface DriveThroughPrint {
  lane: string | null;
  vehicle: string | null;
  plate: string | null;
}

export function driveThroughPrintLines(
  order: { drive_through?: DriveThroughPrint | null } | null | undefined,
  laneLabel: string,
  plateLabel: string,
): string[] {
  const info = order?.drive_through;
  if (!info) return [];
  const line = [info.lane ? `${laneLabel} ${info.lane}` : '', info.vehicle]
    .filter(Boolean)
    .join(' - '); // ASCII: thermal profiles drop rows they cannot encode
  return [line, info.plate ? `${plateLabel}: ${info.plate}` : ''].filter(Boolean);
}

/** Same lines, resolving both labels through one print-label lookup. */
export function driveThroughLabelledLines(
  order: { drive_through?: DriveThroughPrint | null } | null | undefined,
  label: (key: string) => string,
): string[] {
  return driveThroughPrintLines(order, label('pos.dtLane'), label('pos.dtPlate'));
}

/** Kitchen tickets carry the lane and car line and the labelled plate line with the order note. */
export function driveThroughKotNotes(
  order: { drive_through?: DriveThroughPrint | null },
  notes: string,
  laneLabel: string,
  plateLabel: string,
): string {
  return [notes, ...driveThroughPrintLines(order, laneLabel, plateLabel)]
    .filter(Boolean)
    .join('\n');
}

export interface WaitingCar {
  order_id: number;
  order_number: string;
  status: string;
  lane: string | null;
  call_out_name: string | null;
  vehicle: string | null;
  plate: string | null;
  arrived_at: string | null;
  waiting_seconds: number;
}

export function waitingMinutes(car: Pick<WaitingCar, 'waiting_seconds'>): number {
  return Math.floor(car.waiting_seconds / 60);
}

/** A zero threshold turns the alert off. */
export function isWaitingTooLong(
  car: Pick<WaitingCar, 'waiting_seconds'>,
  alertMinutes: number,
): boolean {
  return alertMinutes > 0 && car.waiting_seconds >= alertMinutes * 60;
}
