/** Turns raised alerts into sound and banner state: repeats, mute and acknowledgement. */
import {
  SOUND_ALERTS,
  type SoundAlertConfig,
  type SoundAlertKey,
  type SoundPreset,
} from '@shared/sound-alerts';

export type DeviceSound = { muted: boolean; volume: number };

export type ActiveAlert = {
  key: SoundAlertKey;
  count: number;
  /** True while it repeats until someone dismisses it. */
  persistent: boolean;
};

export type AlertPlayer = {
  play(reference: string, fallback: SoundPreset, volume: number): number;
};

type Timer = ReturnType<typeof setTimeout>;

export const ALERT_DEDUPE_MS = 5_000;
export const ALERT_BANNER_MS = 8_000;
export const ALERT_REPEAT_GAP_MS = 1_200;

export class AlertController {
  private active = new Map<SoundAlertKey, ActiveAlert>();
  private timers = new Map<SoundAlertKey, Timer[]>();
  private recent = new Map<string, number>();

  constructor(
    private readonly player: AlertPlayer,
    private readonly onChange: (alerts: ActiveAlert[]) => void,
    private config: SoundAlertConfig | null = null,
    private device: DeviceSound = { muted: false, volume: 100 },
    private readonly clock: () => number = Date.now,
  ) {}

  setConfig(config: SoundAlertConfig): void {
    this.config = config;
    let changed = false;
    for (const [key, alert] of [...this.active]) {
      const setting = config[key];
      if (!setting?.enabled) {
        this.acknowledge(key);
        continue;
      }
      if (alert.persistent && setting.repeat !== 'until_ack') {
        this.clearTimers(key);
        this.active.set(key, { ...alert, persistent: false });
        this.schedule(key, () => this.acknowledge(key), ALERT_BANNER_MS);
        changed = true;
      } else if (!alert.persistent && setting.repeat === 'until_ack') {
        this.clearTimers(key);
        this.active.set(key, { ...alert, persistent: true });
        this.schedule(key, () => this.ring(key, Number.POSITIVE_INFINITY), ALERT_REPEAT_GAP_MS);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  setDevice(device: DeviceSound): void {
    this.device = device;
  }

  raise(key: SoundAlertKey, subject: string | null = null): void {
    const setting = this.config?.[key];
    if (!setting?.enabled) return;
    const now = this.clock();
    const identity = `${key}:${subject ?? ''}`;
    for (const [seen, at] of this.recent) {
      if (now - at >= ALERT_DEDUPE_MS) this.recent.delete(seen);
    }
    if (subject !== null && this.recent.has(identity)) return;
    this.recent.set(identity, now);

    const existing = this.active.get(key);
    const persistent = setting.repeat === 'until_ack';
    this.active.set(key, { key, count: (existing?.count ?? 0) + 1, persistent });
    this.clearTimers(key);
    this.ring(key, setting.repeat === 'until_ack' ? Number.POSITIVE_INFINITY : setting.repeat);
    this.emit();
  }

  private ring(key: SoundAlertKey, remaining: number): void {
    const setting = this.config?.[key];
    if (!setting?.enabled || !this.active.has(key)) return;
    const volume = this.device.muted ? 0 : (setting.volume * this.device.volume) / 100;
    const seconds = this.player.play(setting.sound, SOUND_ALERTS[key].preset, volume);
    const pause = Math.round(seconds * 1000) + ALERT_REPEAT_GAP_MS;
    if (remaining > 1) {
      this.schedule(key, () => this.ring(key, remaining - 1), pause);
    } else if (!this.active.get(key)?.persistent || setting.repeat !== 'until_ack') {
      this.schedule(key, () => this.acknowledge(key), Math.max(ALERT_BANNER_MS, pause));
    }
  }

  private schedule(key: SoundAlertKey, task: () => void, delay: number): void {
    const timers = this.timers.get(key) ?? [];
    timers.push(setTimeout(task, delay));
    this.timers.set(key, timers.slice(-2));
  }

  private clearTimers(key: SoundAlertKey): void {
    for (const timer of this.timers.get(key) ?? []) clearTimeout(timer);
    this.timers.delete(key);
  }

  acknowledge(key: SoundAlertKey): void {
    this.clearTimers(key);
    if (this.active.delete(key)) this.emit();
  }

  dispose(): void {
    for (const key of [...this.timers.keys()]) this.clearTimers(key);
    this.active.clear();
    this.recent.clear();
  }

  private emit(): void {
    this.onChange([...this.active.values()]);
  }
}
