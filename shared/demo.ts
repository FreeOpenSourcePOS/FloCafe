/** Demo (training) mode contract shared by the main process and the renderer. */

/** Training credentials. They are public by design and exist only in the demo database. */
export const DEMO_OWNER_EMAIL = 'owner@demo.local';
export const DEMO_PASSWORD = 'training';
export const DEMO_PIN = '1234';

export const DEMO_FILE_PREFIX = 'DEMO-';
export const DEMO_TITLE_PREFIX = '[DEMO] ';

export const DEMO_SEED_KINDS = ['sample', 'copy', 'resume'] as const;
/** `resume` reopens existing demo data without seeding it again. */
export type DemoSeedKind = (typeof DEMO_SEED_KINDS)[number];

export type DemoBlockers = {
  open_shifts: { id: string; opened_by: string; opened_at: string }[];
  active_orders: { id: string; order_number: string; status: string }[];
};

export type DemoStatus = {
  demo: boolean;
  /** False when this build or host cannot restart into another mode. */
  supported: boolean;
  has_demo_data: boolean;
  blockers: DemoBlockers;
  master_pin_set: boolean;
};

export type VirtualPrint = {
  id: string;
  created_at: string;
  target: string;
  bytes: number;
  text: string;
  drawer_pulse: boolean;
  has_graphics: boolean;
  pdf: boolean;
};
