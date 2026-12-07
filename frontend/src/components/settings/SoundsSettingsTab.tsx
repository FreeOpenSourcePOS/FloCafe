'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Play, Trash2, Upload } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  SOUND_ALERTS,
  SOUND_ALERT_KEYS,
  SOUND_MAX_BYTES,
  SOUND_MAX_REPEAT,
  SOUND_MAX_SECONDS,
  SOUND_NAME_MAX_LENGTH,
  SOUND_PRESETS,
  type SoundAlertConfig,
  type SoundAlertKey,
  type SoundAlertSetting,
  type SoundRecord,
} from '@shared/sound-alerts';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { Toggle } from '@/components/settings/Toggle';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useConfirm } from '@/hooks/use-confirm';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { SOUND_CONFIG_EVENT, soundTransport, type SoundLibrary } from '@/lib/sound/client';
import { soundEngine } from '@/lib/sound/engine';
import { useAuthStore } from '@/store/auth';

const SELECT_CLASS =
  'h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground';

type Draft = { file: File; name: string; data: ArrayBuffer; buffer: AudioBuffer };

function toBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export default function SoundsSettingsTab({ isActive }: { isActive: boolean }) {
  const tSounds = useTranslations('sounds');
  const tCommon = useTranslations('common');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(currentTenant, 'settings.manage');
  const { confirm, ConfirmDialog } = useConfirm();
  const [library, setLibrary] = useState<SoundLibrary | null>(null);
  const [config, setConfig] = useState<SoundAlertConfig | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const replaceId = useRef<string | null>(null);

  const reload = useCallback(() => {
    const transport = soundTransport(api);
    return transport
      .library()
      .then((next) => {
        setLibrary(next);
        setConfig(next.config);
        return soundEngine().load(next.sounds, transport.bytes).then(setBroken);
      })
      .catch(() => {
        toast.error(tSounds('loadFailed'));
      });
  }, [tSounds]);

  useEffect(() => {
    if (isActive) void reload();
  }, [isActive, reload]);

  const changed = async () => {
    await reload();
    window.dispatchEvent(new Event(SOUND_CONFIG_EVENT));
  };

  const failure = (error: unknown) => {
    const code = axios.isAxiosError(error) ? error.response?.data?.code : null;
    const key = `error.${code}`;
    toast.error(tSounds.has(key as never) ? tSounds(key as never) : tCommon('saveFailed'));
  };

  /** Checks size, decodability and length in the browser before anything is sent. */
  const readFile = async (file: File): Promise<Draft | null> => {
    if (file.size === 0) {
      toast.error(tSounds('error.sound_invalid'));
      return null;
    }
    if (file.size > SOUND_MAX_BYTES) {
      toast.error(tSounds('error.sound_too_large'));
      return null;
    }
    const data = await file.arrayBuffer();
    const buffer = await soundEngine().decode(data);
    if (!buffer) {
      toast.error(tSounds('error.sound_invalid'));
      return null;
    }
    if (buffer.duration > SOUND_MAX_SECONDS) {
      toast.error(tSounds('error.sound_too_long'));
      return null;
    }
    const name = file.name.replace(/\.[^.]+$/, '').slice(0, SOUND_NAME_MAX_LENGTH);
    return { file, name, data, buffer };
  };

  const choose = async (file: File | undefined) => {
    if (file) setDraft(await readFile(file));
  };

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await changed();
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = () =>
    draft &&
    run(async () => {
      await api.post('/sounds', {
        name: draft.name,
        fileName: draft.file.name,
        mimeType: draft.file.type,
        data: toBase64(draft.data),
      });
      setDraft(null);
    });

  const replaceFile = async (file: File | undefined) => {
    const id = replaceId.current;
    if (!file || !id) return;
    const next = await readFile(file);
    if (!next) return;
    await run(() =>
      api.put(`/sounds/${id}`, {
        fileName: next.file.name,
        mimeType: next.file.type,
        data: toBase64(next.data),
      }),
    );
  };

  const eventName = (key: SoundAlertKey) => tSounds(`event.${key}` as never);
  const soundName = (sound: SoundRecord) => sound.name;

  const remove = async (sound: SoundRecord) => {
    const usedBy = config
      ? SOUND_ALERT_KEYS.filter((key) => config[key].sound === `custom:${sound.id}`)
      : [];
    const accepted = await confirm(
      usedBy.length
        ? tSounds('deleteUsed', {
            name: sound.name,
            events: usedBy.map((key) => eventName(key)).join(', '),
          })
        : tSounds('deleteConfirm', { name: sound.name }),
      { confirmLabel: tCommon('delete'), destructive: true },
    );
    if (accepted) await run(() => api.delete(`/sounds/${sound.id}`, { params: { confirm: 1 } }));
  };

  const update = (key: SoundAlertKey, patch: Partial<SoundAlertSetting>) =>
    setConfig((current) => current && { ...current, [key]: { ...current[key], ...patch } });

  const preview = async (reference: string, key: SoundAlertKey, volume: number) => {
    await soundEngine().unlock();
    soundEngine().play(reference, SOUND_ALERTS[key].preset, volume);
  };

  const dirty = Boolean(
    config && library && JSON.stringify(config) !== JSON.stringify(library.config),
  );

  if (!library || !config) {
    return (
      <SettingsTabShell title={tSounds('title')} description={tSounds('hint')}>
        <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>
      </SettingsTabShell>
    );
  }

  return (
    <SettingsTabShell title={tSounds('title')} description={tSounds('hint')}>
      {broken.length > 0 && (
        <p role="alert" className="rounded-lg border border-amber-500/50 p-3 text-sm">
          {tSounds('brokenWarning', {
            names: library.sounds
              .filter((sound) => broken.includes(sound.id))
              .map(soundName)
              .join(', '),
          })}
        </p>
      )}

      <SettingsSectionCard as="section" className="space-y-3">
        <SettingsSectionHeader headingAs="h3" title={tSounds('eventsTitle')} />
        {SOUND_ALERT_KEYS.map((key) => {
          const setting = config[key];
          return (
            <fieldset
              key={key}
              disabled={!canManage}
              className="flex flex-wrap items-center gap-3 border-t border-border pt-3"
            >
              <div className="flex min-w-56 flex-1 items-center gap-3">
                <Toggle
                  value={setting.enabled}
                  onChange={(enabled) => update(key, { enabled })}
                  label={eventName(key)}
                  disabled={!canManage}
                />
                <span className="text-sm font-medium">{eventName(key)}</span>
              </div>
              <select
                aria-label={`${eventName(key)}: ${tSounds('sound')}`}
                className={SELECT_CLASS}
                value={setting.sound}
                onChange={(event) => update(key, { sound: event.target.value })}
              >
                {SOUND_PRESETS.map((preset) => (
                  <option key={preset} value={`preset:${preset}`}>
                    {tSounds(`preset.${preset}` as never)}
                  </option>
                ))}
                {library.sounds.map((sound) => (
                  <option key={sound.id} value={`custom:${sound.id}`}>
                    {soundName(sound)}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                {tSounds('volume')}
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={setting.volume}
                  onChange={(event) => update(key, { volume: Number(event.target.value) })}
                />
              </label>
              <select
                aria-label={`${eventName(key)}: ${tSounds('repeat')}`}
                className={SELECT_CLASS}
                value={String(setting.repeat)}
                onChange={(event) =>
                  update(key, {
                    repeat:
                      event.target.value === 'until_ack' ? 'until_ack' : Number(event.target.value),
                  })
                }
              >
                {Array.from({ length: SOUND_MAX_REPEAT }, (_, index) => index + 1).map((times) => (
                  <option key={times} value={times}>
                    {tSounds('repeatTimes', { count: times })}
                  </option>
                ))}
                <option value="until_ack">{tSounds('repeatUntilDismissed')}</option>
              </select>
              <button
                type="button"
                onClick={() => void preview(setting.sound, key, setting.volume)}
                className="rounded-md border border-border p-2 hover:bg-muted"
                aria-label={`${eventName(key)}: ${tSounds('test')}`}
                title={tSounds('test')}
              >
                <Play size={16} />
              </button>
            </fieldset>
          );
        })}
        {canManage && (
          <Button
            disabled={!dirty || busy}
            onClick={() => void run(() => api.put('/sounds/config', { config }))}
          >
            {tCommon('save')}
          </Button>
        )}
      </SettingsSectionCard>

      <SettingsSectionCard as="section" className="space-y-3">
        <SettingsSectionHeader
          headingAs="h3"
          title={tSounds('libraryTitle')}
          description={tSounds('libraryHint')}
        />
        <ul className="divide-y divide-border">
          {library.sounds.map((sound) => (
            <li key={sound.id} className="flex flex-wrap items-center gap-2 py-2">
              <Input
                key={`${sound.id}:${sound.name}`}
                defaultValue={sound.name}
                maxLength={SOUND_NAME_MAX_LENGTH}
                disabled={!canManage}
                aria-label={tSounds('name')}
                dir="auto"
                className="min-w-40 flex-1"
                onBlur={(event) => {
                  const name = event.target.value.trim();
                  if (name && name !== sound.name) {
                    void run(() => api.put(`/sounds/${sound.id}`, { name }));
                  }
                }}
              />
              <button
                type="button"
                onClick={() => void preview(`custom:${sound.id}`, 'order_ready', 100)}
                className="rounded-md border border-border p-2 hover:bg-muted"
                aria-label={`${sound.name}: ${tSounds('test')}`}
                title={tSounds('test')}
              >
                <Play size={16} />
              </button>
              {canManage && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      replaceId.current = sound.id;
                      replaceInput.current?.click();
                    }}
                  >
                    {tSounds('replace')}
                  </Button>
                  <button
                    type="button"
                    onClick={() => void remove(sound)}
                    className="rounded-md p-2 text-muted-foreground hover:text-destructive"
                    aria-label={`${tCommon('delete')}: ${sound.name}`}
                    title={tCommon('delete')}
                  >
                    <Trash2 size={16} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        {canManage && (
          <>
            <input
              ref={replaceInput}
              type="file"
              accept=".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg"
              className="hidden"
              onChange={(event) => {
                void replaceFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <label
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                void choose(event.dataTransfer.files[0]);
              }}
              className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-sm focus-within:ring-2 ${
                dragging ? 'border-primary bg-muted' : 'border-border'
              }`}
            >
              <Upload size={20} />
              {tSounds('upload')}
              <input
                type="file"
                accept=".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg"
                className="sr-only"
                onChange={(event) => {
                  void choose(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
            {draft && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
                <Input
                  value={draft.name}
                  maxLength={SOUND_NAME_MAX_LENGTH}
                  aria-label={tSounds('name')}
                  dir="auto"
                  className="min-w-40 flex-1"
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void soundEngine()
                      .unlock()
                      .then(() => soundEngine().playBuffer(draft.buffer, 1));
                  }}
                >
                  <Play size={16} />
                  {tSounds('preview')}
                </Button>
                <Button
                  size="sm"
                  disabled={busy || !draft.name.trim()}
                  onClick={() => void saveDraft()}
                >
                  {tCommon('save')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                  {tCommon('cancel')}
                </Button>
              </div>
            )}
          </>
        )}
      </SettingsSectionCard>
      {ConfirmDialog}
    </SettingsTabShell>
  );
}
