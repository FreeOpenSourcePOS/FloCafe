'use client';

import { useState, useSyncExternalStore } from 'react';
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

export interface KitchenStation {
  id: string;
  name: string;
  category_ids?: string | null;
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
  const [stationForm, setStationForm] = useState<{
    name: string;
    category_ids: string[];
    printer_id: string;
    chef_user_ids: string[];
  }>({ name: '', category_ids: [], printer_id: '', chef_user_ids: [] });
  const saveKey = stationSaveKey(currentTenantId);
  const savingStation = useSyncExternalStore(
    subscribeStationSaving,
    () => inFlightStationSaves.has(saveKey),
    () => false,
  );

  const stationCategoryIdsByStation = new Map<string, string[]>();
  const stationsByCategoryId = new Map<string, KitchenStation[]>();
  for (const station of stations) {
    let categoryIds: string[] = [];
    try {
      const parsed = station.category_ids ? JSON.parse(station.category_ids) : [];
      categoryIds = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      /* ignore malformed legacy values */
    }
    stationCategoryIdsByStation.set(station.id, categoryIds);
    for (const categoryId of categoryIds) {
      const assignedStations = stationsByCategoryId.get(categoryId) || [];
      assignedStations.push(station);
      stationsByCategoryId.set(categoryId, assignedStations);
    }
  }
  const defaultStationCategories = stationCategories.filter(
    (category) => !stationsByCategoryId.has(category.id),
  );
  const defaultKitchenPrinter = [...hwPrinters]
    .filter((printer) => printer.connection_type !== 'webusb')
    .sort((a, b) => b.is_default - a.is_default || a.name.localeCompare(b.name))[0];
  const selectedStationCategories = stationCategories.filter((category) =>
    stationForm.category_ids.includes(category.id),
  );
  const availableStationCategories = stationCategories.filter((category) => {
    if (stationForm.category_ids.includes(category.id)) return false;
    const assignedElsewhere = (stationsByCategoryId.get(category.id) || []).some(
      (station) => station.id !== editingStationId,
    );
    return !assignedElsewhere;
  });
  const categoriesAssignedElsewhere = stationCategories.filter((category) => {
    if (stationForm.category_ids.includes(category.id)) return false;
    return (stationsByCategoryId.get(category.id) || []).some(
      (station) => station.id !== editingStationId,
    );
  });

  const openAddStation = () => {
    if (!canManageKitchenStations) return;
    setEditingStationId(null);
    setStationForm({ name: '', category_ids: [], printer_id: '', chef_user_ids: [] });
    setShowStationForm(true);
  };

  const openEditStation = async (station: KitchenStation) => {
    if (!canManageKitchenStations) return;
    setEditingStationId(station.id);
    let categoryIds: string[] = [];
    try {
      categoryIds = station.category_ids ? JSON.parse(station.category_ids) : [];
    } catch {
      categoryIds = [];
    }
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
    setStationForm({
      name: station.name,
      category_ids: categoryIds,
      printer_id: station.printer_id || '',
      chef_user_ids: chefUserIds,
    });
    setShowStationForm(true);
  };

  const toggleStationFormValue = (field: 'category_ids', value: string) => {
    if (!canManageKitchenStations) return;
    setStationForm((prev) => {
      const set = new Set(prev[field]);
      if (set.has(value)) set.delete(value);
      else set.add(value);
      return { ...prev, [field]: Array.from(set) };
    });
  };

  const saveStation = async () => {
    if (!canManageKitchenStations || inFlightStationSaves.has(saveKey)) return;
    if (!stationForm.name.trim()) {
      toast.error(t('stationNameRequired'));
      return;
    }
    inFlightStationSaves.add(saveKey);
    notifyStationSaveListeners();
    try {
      const payload = {
        name: stationForm.name.trim(),
        category_ids: stationForm.category_ids,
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
                {defaultStationCategories.length > 0
                  ? defaultStationCategories.map((category) => category.name).join(', ')
                  : t('stationNoDefaultCategories')}
              </p>
            </div>
          </div>

          {stations.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">{t('noStationsYet')}</p>
          ) : (
            <>
              {stations.map((station) => {
                const categoryIds = stationCategoryIdsByStation.get(station.id) || [];
                const categoryNames = categoryIds
                  .map((id) => stationCategories.find((c) => c.id === id)?.name)
                  .filter(Boolean);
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
                        {categoryNames.length > 0
                          ? categoryNames.join(', ')
                          : t('stationNoCategories')}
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

        {canManageKitchenStations && showStationForm && (
          <Dialog open={showStationForm} onOpenChange={setShowStationForm}>
            <DialogContent>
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

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-sm font-medium text-foreground">
                      {t('stationCategories')}
                    </label>
                    {stationForm.category_ids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setStationForm((f) => ({ ...f, category_ids: [] }))}
                        className="text-xs font-medium text-brand hover:underline"
                      >
                        {tCommon('clear')}
                      </button>
                    )}
                  </div>
                  <div className="mb-2">
                    <label
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 border rounded-full text-xs cursor-pointer transition-colors ${
                        stationForm.category_ids.length === 0
                          ? 'border-brand/50 bg-brand/5 text-foreground font-medium hover:bg-brand/10'
                          : 'border-border text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={stationForm.category_ids.length === 0}
                        onChange={() => setStationForm((f) => ({ ...f, category_ids: [] }))}
                        className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                      />
                      {t('stationNoCategories')}
                    </label>
                  </div>
                  {stationCategories.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t('noCategoriesYet')}</p>
                  ) : (
                    <div className="space-y-3 max-h-56 overflow-y-auto pe-1">
                      <div>
                        <p className="text-xs font-medium text-foreground mb-1.5">
                          {t('stationSelectedCategories')}
                        </p>
                        {selectedStationCategories.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {selectedStationCategories.map((cat) => (
                              <label
                                key={cat.id}
                                className="flex items-center gap-1.5 px-2.5 py-1 border border-brand/50 bg-brand/5 rounded-full text-xs cursor-pointer hover:bg-brand/10"
                              >
                                <input
                                  type="checkbox"
                                  checked={stationForm.category_ids.includes(cat.id)}
                                  onChange={() => toggleStationFormValue('category_ids', cat.id)}
                                  className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                />
                                {cat.name}
                              </label>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {t('stationNoCategories')}
                          </p>
                        )}
                      </div>

                      <div>
                        <p className="text-xs font-medium text-foreground mb-1.5">
                          {t('stationAvailableCategories')}
                        </p>
                        {availableStationCategories.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {availableStationCategories.map((cat) => (
                              <label
                                key={cat.id}
                                className="flex items-center gap-1.5 px-2.5 py-1 border border-border rounded-full text-xs cursor-pointer hover:bg-muted"
                              >
                                <input
                                  type="checkbox"
                                  checked={stationForm.category_ids.includes(cat.id)}
                                  onChange={() => toggleStationFormValue('category_ids', cat.id)}
                                  className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                />
                                {cat.name}
                              </label>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {t('stationNoAvailableCategories')}
                          </p>
                        )}
                      </div>

                      {categoriesAssignedElsewhere.length > 0 && (
                        <div>
                          <p className="text-xs font-medium text-muted-foreground mb-1.5">
                            {t('stationAssignedCategories')}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {categoriesAssignedElsewhere.map((cat) => (
                              <label
                                key={cat.id}
                                className="flex items-center gap-1.5 px-2.5 py-1 border border-border rounded-full text-xs cursor-pointer hover:bg-muted"
                              >
                                <input
                                  type="checkbox"
                                  checked={stationForm.category_ids.includes(cat.id)}
                                  onChange={() => toggleStationFormValue('category_ids', cat.id)}
                                  className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand"
                                />
                                {cat.name} ·{' '}
                                {(stationsByCategoryId.get(cat.id) || [])
                                  .filter((station) => station.id !== editingStationId)
                                  .map((station) => station.name)
                                  .join(', ')}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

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
