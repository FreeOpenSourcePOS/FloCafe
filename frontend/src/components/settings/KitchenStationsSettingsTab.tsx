'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { ChefHat, Plus, Trash2 } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ArchivedButton } from '@/components/removal/ArchivedButton';
import { RemovalDialog, type RemovalTarget } from '@/components/removal/RemovalDialog';
import type { HwPrinter } from '@/components/settings/PrintersSettingsTab';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { RoutingModeCards } from '@/components/settings/kitchen-stations/RoutingModeCards';
import { StationItemPicker } from '@/components/settings/kitchen-stations/StationItemPicker';
import { StationRouteCheck } from '@/components/settings/kitchen-stations/StationRouteCheck';
import {
  describeDefaultRoute,
  parseIdList,
  stationMode,
  stationPicks,
  type MenuProduct,
  type StationMode,
} from '@/components/settings/kitchen-stations/routing';

export interface KitchenStation {
  id: string;
  name: string;
  category_ids?: string | null;
  routing_mode?: string | null;
  product_ids?: string | null;
  printer_id?: string | null;
  is_active: number;
  sort_order: number;
}

export interface StaffOption {
  id: string;
  name: string;
  role: string;
}

export interface CategoryOption {
  id: string;
  name: string;
  parent_id?: string | null;
  is_active?: number | boolean;
}

export interface KitchenStationsSettingsTabProps {
  canManageKitchenStations: boolean;
  stations: KitchenStation[];
  stationCategories: CategoryOption[];
  stationStaff: StaffOption[];
  stationUsersByStation: Record<string, StaffOption[]>;
  setStationUsersByStation: React.Dispatch<React.SetStateAction<Record<string, StaffOption[]>>>;
  hwPrinters: HwPrinter[];
  kdsEnabledSetting: boolean;
  kdsSettingTenantId: number | null;
  currentTenantId: number | null;
  onFetchStations: () => Promise<boolean>;
  onFetchStationUsers: (stationId: string) => Promise<void>;
}

interface StationForm {
  name: string;
  mode: StationMode;
  category_ids: string[];
  product_ids: string[];
  printer_id: string;
  chef_user_ids: string[];
}

const EMPTY_STATION_FORM: StationForm = {
  name: '',
  mode: 'selected',
  category_ids: [],
  product_ids: [],
  printer_id: '',
  chef_user_ids: [],
};

const inFlightStationSaves = new Set<string>();
const stationSaveListeners = new Set<() => void>();

function stationSaveKey(tenantId: number | null): string {
  return tenantId == null ? '__default__' : String(tenantId);
}

function notifyStationSaveListeners() {
  for (const listener of stationSaveListeners) listener();
}

function subscribeStationSaving(listener: () => void) {
  stationSaveListeners.add(listener);
  return () => {
    stationSaveListeners.delete(listener);
  };
}

export function KitchenStationsSettingsTab({
  canManageKitchenStations,
  stations,
  stationCategories,
  stationStaff,
  stationUsersByStation,
  setStationUsersByStation,
  hwPrinters,
  kdsEnabledSetting,
  kdsSettingTenantId,
  currentTenantId,
  onFetchStations,
  onFetchStationUsers,
}: KitchenStationsSettingsTabProps) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');

  const [stationRemoval, setStationRemoval] = useState<RemovalTarget | null>(null);
  const [showStationForm, setShowStationForm] = useState(false);
  const [editingStationId, setEditingStationId] = useState<string | null>(null);
  const [stationForm, setStationForm] = useState<StationForm>(EMPTY_STATION_FORM);
  const [pickMissing, setPickMissing] = useState(false);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  useEffect(() => {
    if (!canManageKitchenStations) return;
    let cancelled = false;
    api
      .get('/kitchen-stations/menu-items')
      .then((res) => {
        if (!cancelled) setProducts(res.data.products || []);
      })
      .catch(() => {
        /* picking categories still works without the item list */
      });
    return () => {
      cancelled = true;
    };
  }, [canManageKitchenStations]);
  const saveKey = stationSaveKey(currentTenantId);
  const savingStation = useSyncExternalStore(
    subscribeStationSaving,
    () => inFlightStationSaves.has(saveKey),
    () => false,
  );

  const defaultKitchenPrinter = [...hwPrinters]
    .filter((printer) => printer.connection_type !== 'webusb')
    .sort((a, b) => b.is_default - a.is_default || a.name.localeCompare(b.name))[0];
  const otherStations = stations.filter((station) => station.id !== editingStationId);
  const restStation = otherStations.find((station) => stationMode(station) === 'rest');
  const defaultRoute = describeDefaultRoute(stations, hwPrinters);

  const openAddStation = () => {
    if (!canManageKitchenStations) return;
    setEditingStationId(null);
    setStationForm(EMPTY_STATION_FORM);
    setPickMissing(false);
    setShowStationForm(true);
  };

  const openEditStation = async (station: KitchenStation) => {
    if (!canManageKitchenStations) return;
    setEditingStationId(station.id);
    let chefUserIds = (stationUsersByStation[station.id] || [])
      .filter((u) => u.role === 'chef')
      .map((u) => u.id);
    if (!stationUsersByStation[station.id]) {
      try {
        const res = await api.get(`/kitchen-stations/${station.id}`);
        const users = res.data.kitchenStation.users || [];
        setStationUsersByStation((prev) => ({ ...prev, [station.id]: users }));
        chefUserIds = users
          .filter((u: StaffOption) => u.role === 'chef')
          .map((u: StaffOption) => u.id);
      } catch {
        /* ignore */
      }
    }
    setPickMissing(false);
    setStationForm({
      name: station.name,
      mode: stationMode(station),
      category_ids: parseIdList(station.category_ids),
      product_ids: parseIdList(station.product_ids),
      printer_id: station.printer_id || '',
      chef_user_ids: chefUserIds,
    });
    setShowStationForm(true);
  };

  const toggleStationFormValue = (field: 'category_ids' | 'product_ids', value: string) => {
    if (!canManageKitchenStations) return;
    setStationForm((prev) => {
      const set = new Set(prev[field]);
      if (set.has(value)) set.delete(value);
      else set.add(value);
      return { ...prev, [field]: Array.from(set) };
    });
    setPickMissing(false);
  };

  const saveStation = async () => {
    if (!canManageKitchenStations || inFlightStationSaves.has(saveKey)) return;
    if (!stationForm.name.trim()) {
      toast.error(t('stationNameRequired'));
      return;
    }
    if (
      stationForm.mode === 'selected' &&
      stationForm.category_ids.length === 0 &&
      stationForm.product_ids.length === 0
    ) {
      setPickMissing(true);
      return;
    }
    inFlightStationSaves.add(saveKey);
    notifyStationSaveListeners();
    try {
      const picked = stationForm.mode === 'selected';
      const payload = {
        name: stationForm.name.trim(),
        routing_mode: stationForm.mode,
        category_ids: picked ? stationForm.category_ids : [],
        product_ids: picked ? stationForm.product_ids : [],
        printer_id: stationForm.printer_id || null,
      };
      let stationId = editingStationId;
      if (editingStationId) {
        await api.put(`/kitchen-stations/${editingStationId}`, payload);
      } else {
        const res = await api.post('/kitchen-stations', payload);
        stationId = res.data.kitchenStation.id;
      }
      if (stationId) {
        if (kdsEnabledSetting && kdsSettingTenantId === currentTenantId) {
          await api.put(`/kitchen-stations/${stationId}/users`, {
            user_ids: stationForm.chef_user_ids,
          });
        }
        await onFetchStationUsers(stationId);
      }
      toast.success(editingStationId ? t('stationUpdated') : t('stationSaved'));
      setShowStationForm(false);
      void onFetchStations();
    } catch {
      toast.error(t('stationSaveFailed'));
    } finally {
      inFlightStationSaves.delete(saveKey);
      notifyStationSaveListeners();
    }
  };

  const deleteStation = (id: string) => {
    if (canManageKitchenStations) setStationRemoval({ entity: 'kitchen_station', id });
  };

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="kitchen-stations">
        <SettingsSectionHeader
          icon={<ChefHat size={20} />}
          title={t('kitchenStations')}
          description={t('kitchenStationsHint')}
          className="mb-5"
          actions={
            <>
              <ArchivedButton
                entities={['kitchen_station']}
                onChanged={() => void onFetchStations()}
              />
              {canManageKitchenStations && (
                <button
                  onClick={openAddStation}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-brand text-white rounded-lg hover:opacity-90 font-medium"
                >
                  <Plus size={14} />
                  {t('addStation')}
                </button>
              )}
            </>
          }
        />

        <div className="space-y-2">
          <div className="flex items-center justify-between p-3 border border-dashed border-border rounded-lg bg-muted/30">
            <div className="min-w-0">
              <p className="font-medium text-foreground">
                {t('default').toUpperCase()} →{' '}
                {defaultKitchenPrinter?.name || t('stationNoPrinterConfigured')}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {defaultRoute.kind === 'nothing'
                  ? defaultRoute.by === 'rest'
                    ? t('stationDefaultNothingRest', { station: defaultRoute.station })
                    : t('stationDefaultNothingAll', { station: defaultRoute.station })
                  : defaultRoute.kind === 'copies'
                    ? t('stationDefaultCopiesOnly')
                    : `${t('stationDefaultUnpicked')}${defaultRoute.alsoCopies ? ` ${t('stationDefaultAlsoCopies')}` : ''}`}
              </p>
            </div>
          </div>

          {stations.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">{t('noStationsYet')}</p>
          ) : (
            <>
              {stations.map((station) => {
                const mode = stationMode(station);
                const picks = stationPicks(station);
                const categoryNames = picks.categories
                  .map((id) => stationCategories.find((c) => c.id === id)?.name)
                  .filter(Boolean);
                const summaryParts = [
                  categoryNames.join(', '),
                  picks.products.length > 0
                    ? t('stationItemCount', { count: picks.products.length })
                    : '',
                ].filter(Boolean);
                const summary =
                  mode === 'all'
                    ? t('stationModeAll')
                    : mode === 'rest'
                      ? t('stationModeRest')
                      : summaryParts.join(' + ');
                const printer = hwPrinters.find((p) => p.id === station.printer_id);
                const chefs = (stationUsersByStation[station.id] || []).filter(
                  (u) => u.role === 'chef',
                );
                return (
                  <div
                    key={station.id}
                    className="flex items-center justify-between p-3 border border-border rounded-lg"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">{station.name}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {summary}
                        {' · '}
                        {printer ? printer.name : t('stationNoPrinter')}
                        {' · '}
                        {chefs.length > 0
                          ? chefs.map((chef) => chef.name).join(', ')
                          : t('stationNoChef')}
                      </p>
                    </div>
                    {canManageKitchenStations && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => void openEditStation(station)}
                          className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded"
                        >
                          {tCommon('edit')}
                        </button>
                        <button
                          onClick={() => deleteStation(station.id)}
                          className="p-1.5 text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>

        {canManageKitchenStations && (
          <StationRouteCheck
            products={products}
            defaultPrinterName={defaultKitchenPrinter?.name}
            stationsKey={stations
              .map(
                (st) =>
                  `${st.id}:${st.routing_mode}:${st.category_ids}:${st.product_ids}:${st.printer_id}`,
              )
              .join('|')}
          />
        )}

        {canManageKitchenStations && showStationForm && (
          <Dialog open={showStationForm} onOpenChange={setShowStationForm}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
              <DialogHeader>
                <DialogTitle>{editingStationId ? t('editStation') : t('addStation')}</DialogTitle>
                <DialogDescription>{t('stationFormHint')}</DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-2">
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {t('stationName')}
                  </label>
                  <input
                    type="text"
                    value={stationForm.name}
                    onChange={(e) => setStationForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder={t('stationNamePlaceholder')}
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm"
                  />
                </div>

                <fieldset className="space-y-2">
                  <legend className="block text-sm font-medium text-foreground mb-1.5">
                    {t('stationWhatPrints')}
                  </legend>
                  <RoutingModeCards
                    value={stationForm.mode}
                    onChange={(mode) => {
                      setStationForm((f) => ({ ...f, mode }));
                      setPickMissing(false);
                    }}
                    restTakenBy={restStation?.name ?? null}
                  />
                  {stationForm.mode === 'selected' ? (
                    stationCategories.length === 0 && products.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t('noCategoriesYet')}</p>
                    ) : (
                      <StationItemPicker
                        categories={stationCategories}
                        products={products}
                        categoryIds={stationForm.category_ids}
                        productIds={stationForm.product_ids}
                        onToggleCategory={(id) => toggleStationFormValue('category_ids', id)}
                        onToggleProduct={(id) => toggleStationFormValue('product_ids', id)}
                        otherStations={otherStations}
                      />
                    )
                  ) : null}
                  {pickMissing ? (
                    <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                      {t('stationPickAtLeastOne')}
                    </p>
                  ) : null}
                </fieldset>

                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {t('stationPrinter')}
                  </label>
                  <select
                    value={stationForm.printer_id}
                    onChange={(e) => setStationForm((f) => ({ ...f, printer_id: e.target.value }))}
                    className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-card"
                  >
                    <option value="">{t('stationUseDefaultPrinter')}</option>
                    {hwPrinters.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {t('stationChef')}
                  </label>
                  <div
                    className={`flex flex-wrap gap-2 rounded-lg border border-border p-2 ${!kdsEnabledSetting || kdsSettingTenantId !== currentTenantId ? 'opacity-60' : ''}`}
                  >
                    {stationStaff.map((chef) => (
                      <label
                        key={chef.id}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs hover:bg-muted"
                      >
                        <input
                          type="checkbox"
                          checked={stationForm.chef_user_ids.includes(chef.id)}
                          onChange={() =>
                            setStationForm((current) => ({
                              ...current,
                              chef_user_ids: current.chef_user_ids.includes(chef.id)
                                ? current.chef_user_ids.filter((id) => id !== chef.id)
                                : [...current.chef_user_ids, chef.id],
                            }))
                          }
                          disabled={!kdsEnabledSetting || kdsSettingTenantId !== currentTenantId}
                          className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                        />
                        {chef.name}
                      </label>
                    ))}
                    {stationStaff.length === 0 && (
                      <p className="text-xs text-muted-foreground">{t('noChefsYet')}</p>
                    )}
                  </div>
                  {!kdsEnabledSetting || kdsSettingTenantId !== currentTenantId ? (
                    <p className="text-xs text-muted-foreground mt-1">
                      {t('stationChefRequiresKds')}
                    </p>
                  ) : null}
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowStationForm(false)}>
                  {tCommon('cancel')}
                </Button>
                <Button onClick={() => void saveStation()} disabled={savingStation}>
                  {savingStation ? tCommon('saving') : tCommon('save')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </SettingsSectionCard>
      <RemovalDialog
        target={stationRemoval}
        onClose={() => setStationRemoval(null)}
        onDone={() => void onFetchStations()}
      />
    </SettingsTabShell>
  );
}

export default KitchenStationsSettingsTab;
