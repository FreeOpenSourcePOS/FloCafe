import type { AxiosInstance } from 'axios';
import type {
  SoundAlert,
  SoundAlertConfig,
  SoundAlertKey,
  SoundRecord,
} from '@shared/sound-alerts';
import type { DeviceSound } from './controller';

export type SoundLibrary = {
  config: SoundAlertConfig;
  sounds: SoundRecord[];
  audible: SoundAlertKey[];
};

export type SoundTransport = {
  library(): Promise<SoundLibrary>;
  bytes(id: string): Promise<ArrayBuffer>;
  alerts(after: number | null): Promise<{ latest_seq: number; alerts: SoundAlert[] }>;
};

/** `prefix` is empty for the dashboard client and `/api` for standalone pages. */
export function soundTransport(api: AxiosInstance, prefix = ''): SoundTransport {
  return {
    library: async () => (await api.get(`${prefix}/sounds`)).data,
    bytes: async (id) =>
      (
        await api.get(`${prefix}/sounds/${encodeURIComponent(id)}/data`, {
          responseType: 'arraybuffer',
        })
      ).data,
    alerts: async (after) =>
      (
        await api.get(`${prefix}/sounds/alerts`, {
          params: after === null ? {} : { after },
        })
      ).data,
  };
}

const DEVICE_KEY = 'flo-sound-device';
export const DEVICE_SOUND_EVENT = 'flo:sound-device';
/** Raised after the library or configuration changes on this device. */
export const SOUND_CONFIG_EVENT = 'flo:sound-config';

export function readDeviceSound(): DeviceSound {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DEVICE_KEY) ?? '{}') as DeviceSound;
    const volume = Number(parsed.volume);
    return {
      muted: parsed.muted === true,
      volume: Number.isFinite(volume) && volume >= 0 && volume <= 100 ? volume : 100,
    };
  } catch {
    return { muted: false, volume: 100 };
  }
}

export function writeDeviceSound(device: DeviceSound): void {
  try {
    window.localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  } catch {
    // Without storage the choice lasts until the page reloads.
  }
  window.dispatchEvent(new CustomEvent(DEVICE_SOUND_EVENT, { detail: device }));
}
