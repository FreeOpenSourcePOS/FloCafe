'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import {
  isPosCategorySort,
  isPosItemSort,
  type PosCategorySort,
  type PosItemSort,
} from '@/lib/pos-sort';
import { useAuthStore } from '@/store/auth';

interface TenantPosSortState {
  categorySort: PosCategorySort;
  itemSort: PosItemSort;
  loaded: boolean;
  categoryEditSeq: number;
  itemEditSeq: number;
  categoryInFlight: number;
  itemInFlight: number;
}

const DEFAULT_POS_SORT_STATE: TenantPosSortState = {
  categorySort: 'saved',
  itemSort: 'saved',
  loaded: false,
  categoryEditSeq: 0,
  itemEditSeq: 0,
  categoryInFlight: 0,
  itemInFlight: 0,
};

const posSortByTenant = new Map<string, TenantPosSortState>();
const posSortListeners = new Set<() => void>();

function tenantKey(tenantId: number | undefined): string {
  return tenantId == null ? '__default__' : String(tenantId);
}

function getTenantSortState(key: string): TenantPosSortState {
  return posSortByTenant.get(key) ?? DEFAULT_POS_SORT_STATE;
}

function updateTenantSortState(
  key: string,
  updater: (prev: TenantPosSortState) => TenantPosSortState,
) {
  const prev = getTenantSortState(key);
  const next = updater(prev);
  posSortByTenant.set(key, next);
  for (const listener of posSortListeners) listener();
}

function subscribePosSort(listener: () => void) {
  posSortListeners.add(listener);
  return () => {
    posSortListeners.delete(listener);
  };
}

/** Reads the tenant-wide POS catalog ordering; falls back to the saved order. */
export function usePosSortPreference() {
  const t = useTranslations('settings');
  const tenantId = useAuthStore((s) => s.currentTenant?.id);
  const key = tenantKey(tenantId);

  const state = useSyncExternalStore(
    subscribePosSort,
    () => getTenantSortState(key),
    () => DEFAULT_POS_SORT_STATE,
  );

  useEffect(() => {
    let cancelled = false;
    const snapshot = getTenantSortState(key);
    const categorySeqAtFetch = snapshot.categoryEditSeq;
    const itemSeqAtFetch = snapshot.itemEditSeq;
    const categoryInFlightAtFetch = snapshot.categoryInFlight;
    const itemInFlightAtFetch = snapshot.itemInFlight;
    api
      .get('/settings/pos-sort')
      .then(({ data }) => {
        if (cancelled) return;
        updateTenantSortState(key, (prev) => ({
          ...prev,
          categorySort:
            categoryInFlightAtFetch === 0 &&
            prev.categoryInFlight === 0 &&
            prev.categoryEditSeq === categorySeqAtFetch &&
            isPosCategorySort(data?.category_sort)
              ? data.category_sort
              : prev.categorySort,
          itemSort:
            itemInFlightAtFetch === 0 &&
            prev.itemInFlight === 0 &&
            prev.itemEditSeq === itemSeqAtFetch &&
            isPosItemSort(data?.item_sort)
              ? data.item_sort
              : prev.itemSort,
          loaded: true,
        }));
      })
      .catch(() => {
        if (cancelled) return;
        updateTenantSortState(key, (prev) => (prev.loaded ? prev : { ...prev, loaded: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const save = useCallback(
    async (
      keyName: 'pos_category_sort' | 'pos_item_sort',
      value: PosCategorySort | PosItemSort,
    ) => {
      if (keyName === 'pos_category_sort') {
        const previousCategory = getTenantSortState(key).categorySort;
        let editSeq = 0;
        updateTenantSortState(key, (prev) => {
          editSeq = prev.categoryEditSeq + 1;
          return {
            ...prev,
            categorySort: value as PosCategorySort,
            categoryEditSeq: editSeq,
            categoryInFlight: prev.categoryInFlight + 1,
          };
        });
        try {
          await api.put(`/settings/${keyName}`, { value });
        } catch {
          updateTenantSortState(key, (prev) =>
            prev.categoryEditSeq === editSeq ? { ...prev, categorySort: previousCategory } : prev,
          );
          toast.error(t('saveFailed'));
        } finally {
          updateTenantSortState(key, (prev) => ({
            ...prev,
            categoryInFlight: Math.max(0, prev.categoryInFlight - 1),
          }));
        }
        return;
      }
      const previousItem = getTenantSortState(key).itemSort;
      let editSeq = 0;
      updateTenantSortState(key, (prev) => {
        editSeq = prev.itemEditSeq + 1;
        return {
          ...prev,
          itemSort: value as PosItemSort,
          itemEditSeq: editSeq,
          itemInFlight: prev.itemInFlight + 1,
        };
      });
      try {
        await api.put(`/settings/${keyName}`, { value });
      } catch {
        updateTenantSortState(key, (prev) =>
          prev.itemEditSeq === editSeq ? { ...prev, itemSort: previousItem } : prev,
        );
        toast.error(t('saveFailed'));
      } finally {
        updateTenantSortState(key, (prev) => ({
          ...prev,
          itemInFlight: Math.max(0, prev.itemInFlight - 1),
        }));
      }
    },
    [key, t],
  );

  return {
    categorySort: state.categorySort,
    itemSort: state.itemSort,
    loaded: state.loaded,
    save,
  };
}
