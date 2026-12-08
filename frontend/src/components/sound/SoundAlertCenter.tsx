'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, Volume2, VolumeX, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { SOUND_ALERTS } from '@shared/sound-alerts';
import {
  DEVICE_SOUND_EVENT,
  SOUND_CONFIG_EVENT,
  readDeviceSound,
  writeDeviceSound,
  type SoundTransport,
} from '@/lib/sound/client';
import { AlertController, type ActiveAlert, type DeviceSound } from '@/lib/sound/controller';
import { diffKdsSnapshot, type KdsSeen, type KdsSnapshotOrder } from '@/lib/sound/kds-diff';
import { soundEngine } from '@/lib/sound/engine';

const FEED_INTERVAL_MS = 4_000;
const LIBRARY_INTERVAL_MS = 60_000;

export type KdsSnapshotInput = {
  id: number;
  /** True for the first snapshot after connecting or reconnecting. */
  baseline: boolean;
  orders: readonly KdsSnapshotOrder[];
};

type Props = {
  transport: SoundTransport;
  surface: 'pos' | 'kds';
  /** Kitchen alerts come from snapshots; other surfaces poll the alert feed. */
  snapshot?: KdsSnapshotInput;
  /** Sits the device button in the dashboard status bar, clear of the sidebar and cart. */
  inStatusBar?: boolean;
};

export function SoundAlertCenter({ transport, surface, snapshot, inStatusBar = false }: Props) {
  const t = useTranslations('sounds');
  const [alerts, setAlerts] = useState<ActiveAlert[]>([]);
  const [ready, setReady] = useState(
    () => typeof window === 'undefined' || soundEngine().isReady(),
  );
  const [device, setDevice] = useState<DeviceSound>(() =>
    typeof window === 'undefined' ? { muted: false, volume: 100 } : readDeviceSound(),
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const [hasAlerts, setHasAlerts] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const controller = useMemo(() => new AlertController(soundEngine(), setAlerts), []);
  const transportRef = useRef(transport);
  useEffect(() => {
    transportRef.current = transport;
  }, [transport]);
  const seen = useRef<KdsSeen | null>(null);

  useEffect(() => () => controller.dispose(), [controller]);

  useEffect(() => {
    controller.setDevice(readDeviceSound());
    const onDevice = (event: Event) => {
      const next = (event as CustomEvent<DeviceSound>).detail;
      setDevice(next);
      controller.setDevice(next);
    };
    window.addEventListener(DEVICE_SOUND_EVENT, onDevice);
    return () => window.removeEventListener(DEVICE_SOUND_EVENT, onDevice);
  }, [controller]);

  useEffect(() => soundEngine().onReadyChange?.(setReady), []);

  // Any tap satisfies the autoplay rule; the button covers a screen nobody touches.
  useEffect(() => {
    if (ready) return;
    let disposed = false;
    let unlocked = false;
    const detach = () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    const unlock = () => {
      if (disposed || unlocked) return;
      void (async () => {
        try {
          const ok = await soundEngine().unlock();
          if (disposed || unlocked) return;
          if (ok) {
            unlocked = true;
            detach();
            setReady(true);
          }
        } catch {
          // Keep listeners attached so a subsequent gesture can retry unlocking audio.
        }
      })();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      disposed = true;
      detach();
    };
  }, [ready]);

  const refreshLibrary = useCallback(async () => {
    try {
      const library = await transportRef.current.library();
      controller.setConfig(library.config);
      setHasAlerts(library.audible.some((key) => SOUND_ALERTS[key].surface === surface));
      setLoaded(true);
      await soundEngine().load(library.sounds, (id) => transportRef.current.bytes(id));
    } catch {
      // Alerts keep using the last configuration while the server is unreachable.
    }
  }, [controller, surface]);

  useEffect(() => {
    void refreshLibrary();
    const refresh = () => void refreshLibrary();
    const interval = window.setInterval(refresh, LIBRARY_INTERVAL_MS);
    window.addEventListener('focus', refresh);
    window.addEventListener(SOUND_CONFIG_EVENT, refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(SOUND_CONFIG_EVENT, refresh);
    };
  }, [refreshLibrary]);

  useEffect(() => {
    if (surface !== 'pos' || !hasAlerts) return;
    let stopped = false;
    let timer: number | undefined;
    // A null position asks only for "now", so nothing earlier is ever replayed.
    let position: number | null = null;
    const poll = async () => {
      try {
        const feed = await transportRef.current.alerts(position);
        if (stopped) return;
        position = feed.latest_seq;
        for (const alert of feed.alerts) controller.raise(alert.key, alert.subject);
      } catch {
        position = null;
      }
      if (!stopped) timer = window.setTimeout(poll, FEED_INTERVAL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [controller, hasAlerts, surface]);

  const snapshotRef = useRef(snapshot);
  const snapshotId = snapshot?.id;
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  // Declared after the ref update so it reads the snapshot with this id.
  useEffect(() => {
    const current = snapshotRef.current;
    if (!current || current.id === 0) return;
    const result = diffKdsSnapshot(current.baseline ? null : seen.current, current.orders);
    seen.current = result.seen;
    // Until the configuration arrives there is nothing to play, only a baseline to keep.
    if (loaded) for (const alert of result.alerts) controller.raise(alert.key, alert.subject);
  }, [controller, loaded, snapshotId]);

  if (!hasAlerts) return null;

  const change = (patch: Partial<DeviceSound>) => writeDeviceSound({ ...device, ...patch });
  const test = async () => {
    setReady(await soundEngine().unlock());
    soundEngine().play('preset:chime', 'chime', device.muted ? 0 : device.volume);
  };

  return (
    <>
      <div
        aria-live="assertive"
        className="pointer-events-none fixed inset-x-0 top-14 z-[60] flex flex-col items-center gap-2 px-3"
      >
        {alerts.map((alert) => (
          <div
            key={alert.key}
            role="alert"
            className="pointer-events-auto flex w-full max-w-md animate-pulse items-center gap-3 rounded-xl border-2 border-amber-500 bg-card px-4 py-3 text-foreground shadow-lg motion-reduce:animate-none"
          >
            <BellRing size={20} className="shrink-0 text-amber-600" />
            <span className="flex-1 text-sm font-semibold">
              {t(`event.${alert.key}` as never)}
              {alert.count > 1 ? ` (${alert.count})` : ''}
            </span>
            <button
              type="button"
              onClick={() => controller.acknowledge(alert.key)}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border"
              aria-label={t('dismiss')}
              title={t('dismiss')}
            >
              <X size={18} />
            </button>
          </div>
        ))}
      </div>
      <div
        // Below dialogs and drawers, so it never covers their actions.
        className={`fixed z-30 flex flex-col items-start gap-2 ${
          inStatusBar ? 'bottom-0.5 start-1/2' : 'bottom-3 start-3'
        }`}
      >
        {panelOpen && (
          <div className="w-64 space-y-3 rounded-xl border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
            <label className="flex items-center justify-between gap-2">
              {t('muteDevice')}
              <input
                type="checkbox"
                checked={device.muted}
                onChange={(event) => change({ muted: event.target.checked })}
              />
            </label>
            <label className="block">
              {t('deviceVolume')}
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={device.volume}
                onChange={(event) => change({ volume: Number(event.target.value) })}
                className="w-full"
              />
            </label>
            <button
              type="button"
              onClick={() => void test()}
              className="w-full rounded-md border border-border py-2 hover:bg-muted"
            >
              {t('test')}
            </button>
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={panelOpen}
            aria-label={t('deviceSettings')}
            title={t('deviceSettings')}
            onClick={() => setPanelOpen((open) => !open)}
            className={`flex items-center justify-center rounded-full border border-border bg-card text-foreground shadow ${
              inStatusBar ? 'h-7 w-7' : 'h-11 w-11'
            }`}
          >
            {device.muted || !ready ? (
              <VolumeX size={inStatusBar ? 14 : 18} />
            ) : (
              <Volume2 size={inStatusBar ? 14 : 18} />
            )}
          </button>
          {!ready && (
            <button
              type="button"
              onClick={() => void soundEngine().unlock().then(setReady)}
              className={`rounded-full bg-amber-500 font-semibold text-black shadow dark:bg-amber-500/20 dark:text-amber-300 dark:border dark:border-amber-400/35 dark:hover:bg-amber-500/30 transition-colors ${
                inStatusBar ? 'px-3 py-1 text-xs' : 'px-4 py-2 text-sm'
              }`}
            >
              {t('enable')}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
