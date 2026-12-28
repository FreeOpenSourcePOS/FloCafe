import type { ItemNoteMode } from '@/lib/item-note';
import type { PosCategorySort, PosItemSort } from '@/lib/pos-sort';
import axios, { type AxiosInstance } from 'axios';

export const TOKEN_KEY = 'flocafe:server-app-token';

export type ServerAppInfo = {
  country: string;
  currency: string;
  currency_symbol: string;
  currency_position: 'prefix' | 'suffix';
  currency_fraction_digits: number;
  category_sort?: PosCategorySort;
  item_sort?: PosItemSort;
  item_note_mode?: ItemNoteMode;
};

/** Client for the Server App's own origin, signed with this device's session. */
export function createApi(): AxiosInstance {
  const api = axios.create({ baseURL: window.location.origin, timeout: 10000 });
  api.interceptors.request.use((config) => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  api.interceptors.response.use(
    (response) => response,
    (error) => {
      const sentAuth = error.config?.headers?.Authorization;
      const currentToken = localStorage.getItem(TOKEN_KEY);
      if (error.response?.status === 401 && currentToken && sentAuth === `Bearer ${currentToken}`) {
        localStorage.removeItem(TOKEN_KEY);
      }
      return Promise.reject(error);
    },
  );
  return api;
}
