'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { ArrowUpDown, LayoutPanelTop, SunMoon } from 'lucide-react';
import api from '@/lib/api';
import { clearKdsThemeOverride } from '@/lib/i18n/server-language';
import { useThemeMode, type ThemeMode } from '@/store/theme';
import { useOrdersLayoutPreference } from '@/hooks/useOrdersLayout';
import { usePosSortPreference } from '@/hooks/usePosSort';
import { POS_CATEGORY_SORTS, POS_ITEM_SORTS } from '@/lib/pos-sort';
import { AccentThemePicker } from '@/components/layout/AccentTheme';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

const THROTTLED_READ_RETRIES = 3;
const THROTTLED_READ_BACKOFF_MS = 300;

let trackedThemeTenantId: number | null = null;
const lastCommitted: { current: ThemeMode | null } = { current: null };
const saveSeq = { current: 0 };
const needsServerTruth = { current: false };
const inFlightSaves = new Set<number>();
const themeSaveListeners = new Set<() => void>();

function notifyThemeSaveListeners() {
  for (const listener of themeSaveListeners) listener();
}

function subscribeThemeSaving(listener: () => void) {
  themeSaveListeners.add(listener);
  return () => {
    themeSaveListeners.delete(listener);
  };
}

function getThemeSavingSnapshot(): boolean {
  return inFlightSaves.size > 0;
}

function getThemeSavingServerSnapshot(): boolean {
  return false;
}

function waitBeforeRetryRead(signal: AbortSignal, baseMs: number): Promise<void> {
  const delayMs = baseMs / 2 + Math.random() * (baseMs / 2);
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function readCurrentThemeMode(fallback: ThemeMode): ThemeMode {
  const mode =
    typeof useThemeMode.getState === 'function' ? useThemeMode.getState()?.mode : undefined;
  return mode === 'light' || mode === 'dark' || mode === 'system' ? mode : fallback;
}

function syncThemeTenant(tenantId: number | null) {
  if (trackedThemeTenantId !== tenantId) {
    trackedThemeTenantId = tenantId;
    lastCommitted.current = null;
    saveSeq.current += 1;
    needsServerTruth.current = false;
    if (inFlightSaves.size > 0) {
      inFlightSaves.clear();
      notifyThemeSaveListeners();
    }
  }
}

export interface AppearanceSettingsTabProps {
  isAdmin: boolean;
  tenantId: number | null;
}

export function AppearanceSettingsTab({ isAdmin, tenantId }: AppearanceSettingsTabProps) {
  const t = useTranslations('settings');
  const themeMode = useThemeMode((s) => s.mode);
  const setThemeMode = useThemeMode((s) => s.setMode);
  const markUserSelectedTheme = useThemeMode((s) => s.markUserSelected);
  const { layout: ordersLayout, save: saveOrdersLayout } = useOrdersLayoutPreference();
  const {
    categorySort,
    itemSort,
    loaded: posSortLoaded = true,
    save: savePosSort,
  } = usePosSortPreference();

  const userTouched = useRef(false);
  const savingTheme = useSyncExternalStore(
    subscribeThemeSaving,
    getThemeSavingSnapshot,
    getThemeSavingServerSnapshot,
  );

  useEffect(() => {
    userTouched.current = false;
    syncThemeTenant(tenantId);
    if (!tenantId || inFlightSaves.size > 0) return;
    const controller = new AbortController();
    const seqAtFetch = saveSeq.current;
    const fetchTenantId = tenantId;
    const fetchThemeMode = async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await api.get('/settings/theme_mode', { signal: controller.signal });
        } catch (error) {
          const throttled = axios.isAxiosError(error) && error.response?.status === 429;
          if (!throttled || attempt >= THROTTLED_READ_RETRIES || controller.signal.aborted) {
            throw error;
          }
          await waitBeforeRetryRead(controller.signal, THROTTLED_READ_BACKOFF_MS * 2 ** attempt);
        }
      }
    };
    void fetchThemeMode()
      .then(({ data }) => {
        if (controller.signal.aborted || trackedThemeTenantId !== fetchTenantId) return;
        const raw = data?.setting?.value;
        if (raw === 'light' || raw === 'dark' || raw === 'system') {
          if (saveSeq.current === seqAtFetch && inFlightSaves.size === 0) {
            if (!userTouched.current || needsServerTruth.current) setThemeMode(raw);
            lastCommitted.current = raw;
            if (needsServerTruth.current) needsServerTruth.current = false;
          }
        }
      })
      .catch((error) => {
        if (axios.isCancel(error)) return;
      });
    return () => controller.abort();
  }, [tenantId, setThemeMode]);

  // Optimistically updates theme store and rolls back on API failure.
  const saveThemeMode = async (next: ThemeMode) => {
    if (!isAdmin || savingTheme || inFlightSaves.size > 0) return;
    syncThemeTenant(tenantId);
    const saveTenantId = tenantId;
    const previous = lastCommitted.current ?? readCurrentThemeMode(themeMode);
    if (lastCommitted.current === null) lastCommitted.current = previous;
    const seq = ++saveSeq.current;
    inFlightSaves.add(seq);
    notifyThemeSaveListeners();
    userTouched.current = true;
    markUserSelectedTheme();
    setThemeMode(next);
    try {
      await api.put('/settings/theme_mode', { value: next });
      if (saveSeq.current === seq && trackedThemeTenantId === saveTenantId) {
        clearKdsThemeOverride();
        lastCommitted.current = next;
        needsServerTruth.current = false;
      }
    } catch {
      if (saveSeq.current === seq && trackedThemeTenantId === saveTenantId) {
        setThemeMode(previous);
        toast.error(t('saveFailed'));
        try {
          const res = await api.get('/settings/theme_mode');
          const serverValue = res.data?.setting?.value;
          if (
            saveSeq.current === seq &&
            trackedThemeTenantId === saveTenantId &&
            (serverValue === 'light' || serverValue === 'dark' || serverValue === 'system')
          ) {
            setThemeMode(serverValue);
            lastCommitted.current = serverValue;
          }
        } catch {
          if (saveSeq.current === seq && trackedThemeTenantId === saveTenantId) {
            needsServerTruth.current = true;
          }
        }
      }
    } finally {
      inFlightSaves.delete(seq);
      notifyThemeSaveListeners();
    }
  };

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="appearance-theme">
        <SettingsSectionHeader
          icon={<SunMoon size={20} />}
          title={t('themeTitle')}
          className="mb-4"
        />
        <div className="flex gap-3" role="radiogroup" aria-label={t('themeTitle')}>
          {(['light', 'dark', 'system'] as const).map((m) => {
            const active = themeMode === m;
            const label =
              m === 'light' ? t('themeLight') : m === 'dark' ? t('themeDark') : t('themeSystem');
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={savingTheme}
                onClick={() => {
                  if (!active) void saveThemeMode(m);
                  else clearKdsThemeOverride();
                }}
                className={`text-start rounded-lg border-2 px-4 py-3 transition flex-1 ${
                  active
                    ? 'border-brand bg-brand/5'
                    : 'border-border hover:border-gray-300 dark:border-border'
                } ${savingTheme ? 'opacity-60 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`inline-block w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                      active ? 'border-brand' : 'border-gray-300 dark:border-border'
                    }`}
                  >
                    {active && <span className="block w-2 h-2 rounded-full bg-brand" />}
                  </span>
                  <span className="font-medium text-foreground">{label}</span>
                </div>
              </button>
            );
          })}
        </div>
        <AccentThemePicker />
      </SettingsSectionCard>

      <SettingsSectionCard data-setting-section="orders-layout">
        <SettingsSectionHeader
          icon={<LayoutPanelTop size={20} />}
          title={t('ordersLayoutTitle')}
          className="mb-4"
        />
        <div className="flex flex-col gap-3" role="radiogroup" aria-label={t('ordersLayoutTitle')}>
          {(
            [
              {
                value: 'split',
                label: t('ordersLayoutSplit'),
                hint: t('ordersLayoutSplitHint'),
              },
              {
                value: 'cards',
                label: t('ordersLayoutCards'),
                hint: t('ordersLayoutCardsHint'),
              },
            ] as const
          ).map((option) => {
            const active = ordersLayout === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  if (!active) void saveOrdersLayout(option.value);
                }}
                className={`text-start rounded-lg border-2 px-4 py-3 transition ${
                  active
                    ? 'border-brand bg-brand/5'
                    : 'border-border hover:border-gray-300 dark:border-border'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`inline-block w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                      active ? 'border-brand' : 'border-gray-300 dark:border-border'
                    }`}
                  >
                    {active && <span className="block w-2 h-2 rounded-full bg-brand" />}
                  </span>
                  <span className="font-medium text-foreground">{option.label}</span>
                </div>
                <p className="mt-1 ps-6 text-xs text-muted-foreground">{option.hint}</p>
              </button>
            );
          })}
        </div>
      </SettingsSectionCard>

      <SettingsSectionCard data-setting-section="pos-sorting">
        <SettingsSectionHeader
          icon={<ArrowUpDown size={20} />}
          title={t('posSortTitle')}
          description={t('posSortHint')}
          className="mb-4"
        />
        <div className="flex flex-col gap-4">
          <label className="flex items-center justify-between gap-4 text-sm text-foreground">
            {t('posCategorySortLabel')}
            <select
              value={categorySort}
              disabled={!isAdmin || !posSortLoaded}
              onChange={(e) =>
                void savePosSort('pos_category_sort', e.target.value as typeof categorySort)
              }
              className="w-56 px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
            >
              {POS_CATEGORY_SORTS.map((option) => (
                <option key={option} value={option}>
                  {t(
                    `posSort_${option}` as
                      | 'posSort_saved'
                      | 'posSort_name'
                      | 'posSort_price_asc'
                      | 'posSort_price_desc',
                  )}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center justify-between gap-4 text-sm text-foreground">
            {t('posItemSortLabel')}
            <select
              value={itemSort}
              disabled={!isAdmin || !posSortLoaded}
              onChange={(e) => void savePosSort('pos_item_sort', e.target.value as typeof itemSort)}
              className="w-56 px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
            >
              {POS_ITEM_SORTS.map((option) => (
                <option key={option} value={option}>
                  {t(
                    `posSort_${option}` as
                      | 'posSort_saved'
                      | 'posSort_name'
                      | 'posSort_price_asc'
                      | 'posSort_price_desc',
                  )}
                </option>
              ))}
            </select>
          </label>
        </div>
      </SettingsSectionCard>
    </SettingsTabShell>
  );
}

export default AppearanceSettingsTab;
