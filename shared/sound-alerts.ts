/** Sound alert catalogue, limits and configuration shared by backend and renderer. */

export const SOUND_PRESETS = ['chime', 'bell', 'ding_dong', 'pop', 'alert'] as const;
export type SoundPreset = (typeof SOUND_PRESETS)[number];

/** Where an alert is raised: the order-taking surfaces, or the kitchen display. */
export type SoundSurface = 'pos' | 'kds';

export type SoundAlertDefinition = {
  surface: SoundSurface;
  /** Staff holding any of these permissions hear the alert. */
  permissions: readonly string[];
  enabled: boolean;
  preset: SoundPreset;
};

const ORDER_STAFF = ['pos.use', 'server-app.use'] as const;
// Store-level problems go to whoever may change store settings.
const MANAGERS = ['settings.manage'] as const;
const KITCHEN = ['kitchen.use'] as const;

export const SOUND_ALERTS = {
  channel_order: {
    surface: 'pos',
    permissions: ['channel-orders.manage'],
    enabled: true,
    preset: 'bell',
  },
  new_kitchen_order: { surface: 'kds', permissions: KITCHEN, enabled: true, preset: 'bell' },
  kitchen_order_changed: { surface: 'kds', permissions: KITCHEN, enabled: true, preset: 'alert' },
  scheduled_release: { surface: 'kds', permissions: KITCHEN, enabled: true, preset: 'ding_dong' },
  order_ready: { surface: 'pos', permissions: ORDER_STAFF, enabled: true, preset: 'chime' },
  payment_received: {
    surface: 'pos',
    permissions: ['payments.take'],
    enabled: false,
    preset: 'pop',
  },
  low_stock: { surface: 'pos', permissions: MANAGERS, enabled: true, preset: 'pop' },
  printer_failed: { surface: 'pos', permissions: MANAGERS, enabled: true, preset: 'alert' },
  backup_failed: { surface: 'pos', permissions: MANAGERS, enabled: true, preset: 'alert' },
  gateway_disconnected: { surface: 'pos', permissions: MANAGERS, enabled: true, preset: 'alert' },
  table_assist: { surface: 'pos', permissions: ORDER_STAFF, enabled: true, preset: 'chime' },
} as const satisfies Record<string, SoundAlertDefinition>;

export type SoundAlertKey = keyof typeof SOUND_ALERTS;
export const SOUND_ALERT_KEYS = Object.keys(SOUND_ALERTS) as SoundAlertKey[];

export const SOUND_MAX_BYTES = 1024 * 1024;
export const SOUND_MAX_SECONDS = 10;
export const SOUND_MAX_COUNT = 20;
export const SOUND_LIBRARY_MAX_BYTES = 10 * 1024 * 1024;
export const SOUND_NAME_MAX_LENGTH = 60;
export const SOUND_MAX_REPEAT = 10;
export const SOUND_MIME_TYPES = ['audio/mpeg', 'audio/wav', 'audio/ogg'] as const;
export type SoundMimeType = (typeof SOUND_MIME_TYPES)[number];

/** A number plays that many times; `until_ack` repeats until someone dismisses it. */
export type SoundRepeat = number | 'until_ack';

export type SoundAlertSetting = {
  enabled: boolean;
  /** `preset:<name>` or `custom:<id>`. */
  sound: string;
  volume: number;
  repeat: SoundRepeat;
};

export type SoundAlertConfig = Record<SoundAlertKey, SoundAlertSetting>;

export type SoundRecord = {
  id: string;
  name: string;
  mime_type: SoundMimeType;
  size_bytes: number;
  sha256: string;
  duration_ms: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type SoundAlert = {
  seq: number;
  key: SoundAlertKey;
  /** Identifier used to collapse several events about the same record. */
  subject: string | null;
};

export function defaultAlertSetting(key: SoundAlertKey): SoundAlertSetting {
  const definition = SOUND_ALERTS[key];
  return {
    enabled: definition.enabled,
    sound: `preset:${definition.preset}`,
    volume: 80,
    repeat: 1,
  };
}

export function isPresetReference(value: string): boolean {
  return (
    value.startsWith('preset:') && (SOUND_PRESETS as readonly string[]).includes(value.slice(7))
  );
}

/** Merges a stored or submitted object over the defaults, dropping anything invalid. */
export function normalizeSoundConfig(
  raw: unknown,
  customIds?: ReadonlySet<string>,
): SoundAlertConfig {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const config = {} as SoundAlertConfig;
  for (const key of SOUND_ALERT_KEYS) {
    const fallback = defaultAlertSetting(key);
    const entry = (source[key] ?? {}) as Partial<SoundAlertSetting>;
    const sound = typeof entry.sound === 'string' ? entry.sound : '';
    const custom = sound.startsWith('custom:') ? sound.slice(7) : null;
    const knownSound =
      isPresetReference(sound) ||
      (custom !== null && /^[\w-]{1,64}$/.test(custom) && (!customIds || customIds.has(custom)));
    const volume = Number(entry.volume);
    const repeat = entry.repeat;
    config[key] = {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : fallback.enabled,
      sound: knownSound ? sound : fallback.sound,
      volume:
        Number.isFinite(volume) && volume >= 0 && volume <= 100
          ? Math.round(volume)
          : fallback.volume,
      repeat:
        repeat === 'until_ack' ||
        (Number.isInteger(repeat) &&
          (repeat as number) >= 1 &&
          (repeat as number) <= SOUND_MAX_REPEAT)
          ? (repeat as SoundRepeat)
          : fallback.repeat,
    };
  }
  return config;
}
