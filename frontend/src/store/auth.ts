import { create } from 'zustand';
import api from '@/lib/api';
import type { User, Tenant } from '@/lib/types';
import { usePosSettingsStore } from '@/store/pos-settings';
import { THEME_REHYDRATION_EVENT } from './theme';
import { notifySessionBoundary } from './session-events';
// Keep registry import relative for auth tests running without alias resolver.
import { defaultPrintLanguagePolicy } from '../../../shared/print/policy';
import { isLanguage, type Language } from '../lib/i18n/languages';
import {
  clearPrintPolicyBootstrap,
  registerPrintPolicyBootstrap,
  syncPrintPoliciesAtBootstrap,
} from '../lib/print-policy-bootstrap';

let authOperation = 0;
let printPolicyOperation = 0;

function syncTenantLanguage(t: Tenant | null | undefined) {
  const lang = t?.language;
  if (isLanguage(lang)) {
    usePosSettingsStore.getState().setLanguage(lang);
  }
}

function clearBillTemplateProvenance(): void {
  const settings = usePosSettingsStore.getState();
  settings.setBillTemplateSource?.(null);
  settings.setAutoLockMinutes?.(0);
}

function resetPrintPolicies(): void {
  const settings = usePosSettingsStore.getState();
  const fallback = defaultPrintLanguagePolicy();
  settings.setBillLanguagePolicy?.(fallback);
  settings.setKotLanguagePolicy?.(fallback);
}

function readStoredToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
  } catch {
    return null;
  }
}

function removeSessionStorageKeys(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      localStorage.removeItem('tenant');
    }
  } catch {
    // Ignore storage removal errors in non-browser contexts.
  }
}

interface AuthState {
  user: User | null;
  token: string | null;
  tenants: Tenant[];
  currentTenant: Tenant | null;
  loading: boolean;
  isLocked: boolean;
  /** Locale bundles that could not be warmed during auth/bootstrap. */
  printLanguageLoadErrors: Language[];

  login: (email: string, password: string, rememberMe?: boolean) => Promise<void>;
  pinLogin: (userId: string, pin: string, rememberMe?: boolean) => Promise<void>;
  lock: () => Promise<void>;
  selectTenant: (tenantId: number) => Promise<void>;
  logout: () => void;
  clearLocalSession: (expectedToken?: string | null) => void;
  loadFromStorage: () => Promise<void>;
  refreshAuthContext: () => Promise<void>;
  updateCurrentTenant: (updates: Partial<Tenant>) => void;
  replaceSessionToken: (token: string, userUpdates?: Partial<User>) => void;
  syncAuthenticatedSession: (payload: {
    token: string;
    user: User;
    currentTenant: Tenant | null;
    tenants?: Tenant[];
  }) => void;
}

/** Thrown when browser local storage is unavailable to persist session tokens. */
export class StorageUnavailableError extends Error {
  constructor() {
    super('Browser storage is unavailable');
    this.name = 'StorageUnavailableError';
  }
}

/** Persists session token and optional tenant in localStorage;
 * throws StorageUnavailableError if storage is disabled or unavailable. */
function persistSession(token: string, tenant: Tenant | null): void {
  try {
    localStorage.setItem('token', token);
    if (tenant) localStorage.setItem('tenant', JSON.stringify(tenant));
  } catch {
    throw new StorageUnavailableError();
  }
  // gh-513: ThemeSync boots pre-auth; re-hydrate once a token exists.
  // Guarded — non-browser envs have no window/event and login must not break.
  try {
    window.dispatchEvent(new Event(THEME_REHYDRATION_EVENT));
  } catch {
    // No window/event available — theme re-hydration is skipped.
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  tenants: [],
  currentTenant: null,
  loading: true,
  isLocked: false,
  printLanguageLoadErrors: [],

  login: async (email: string, password: string, rememberMe = false) => {
    const operation = ++authOperation;
    const policyOperation = ++printPolicyOperation;
    clearBillTemplateProvenance();
    const { data } = await api.post('/auth/login', { email, password, rememberMe });
    if (operation !== authOperation) return;
    const tenants: Tenant[] = data.tenants;
    const currentTenant = tenants.length === 1 ? tenants[0] : null;
    persistSession(data.access_token, currentTenant);
    syncTenantLanguage(currentTenant);
    let failedLanguages: Language[] = [];
    if (currentTenant) {
      failedLanguages = await registerPrintPolicyBootstrap(
        syncPrintPoliciesAtBootstrap(
          currentTenant,
          usePosSettingsStore,
          () => policyOperation === printPolicyOperation,
        ),
      );
    } else {
      clearPrintPolicyBootstrap();
      resetPrintPolicies();
    }
    if (operation !== authOperation) return;
    notifySessionBoundary('login');
    set({
      user: data.user,
      token: data.access_token,
      tenants,
      currentTenant,
      isLocked: false,
      printLanguageLoadErrors: failedLanguages,
    });
  },

  pinLogin: async (userId: string, pin: string, rememberMe = false) => {
    const operation = ++authOperation;
    const policyOperation = ++printPolicyOperation;
    clearBillTemplateProvenance();
    const { data } = await api.post('/auth/pin-login', { user_id: userId, pin, rememberMe });
    if (operation !== authOperation) return;
    const tenants: Tenant[] = data.tenants;
    const currentTenant = tenants.length === 1 ? tenants[0] : null;
    persistSession(data.access_token, currentTenant);
    syncTenantLanguage(currentTenant);
    let failedLanguages: Language[] = [];
    if (currentTenant) {
      failedLanguages = await registerPrintPolicyBootstrap(
        syncPrintPoliciesAtBootstrap(
          currentTenant,
          usePosSettingsStore,
          () => policyOperation === printPolicyOperation,
        ),
      );
    } else {
      clearPrintPolicyBootstrap();
      resetPrintPolicies();
    }
    if (operation !== authOperation) return;
    notifySessionBoundary('pin-login');
    set({
      user: data.user,
      token: data.access_token,
      tenants,
      currentTenant,
      isLocked: false,
      printLanguageLoadErrors: failedLanguages,
    });
  },

  lock: async () => {
    ++authOperation;
    ++printPolicyOperation;
    clearBillTemplateProvenance();
    clearPrintPolicyBootstrap();
    resetPrintPolicies();
    notifySessionBoundary('lock');
    const tokenToRevoke = get().token ?? readStoredToken();
    const logoutPromise = api
      .post(
        '/auth/logout',
        undefined,
        tokenToRevoke ? { headers: { Authorization: `Bearer ${tokenToRevoke}` } } : undefined,
      )
      .catch(() => {});
    try {
      localStorage.removeItem('token');
      localStorage.removeItem('tenant');
    } catch {
      // Ignore storage removal errors during lock.
    }
    set({
      user: null,
      token: null,
      tenants: [],
      currentTenant: null,
      isLocked: true,
      printLanguageLoadErrors: [],
    });
    await logoutPromise;
  },

  selectTenant: async (tenantId: number) => {
    const operation = ++authOperation;
    const policyOperation = ++printPolicyOperation;
    clearBillTemplateProvenance();
    const { data } = await api.post('/auth/tenants/select', { tenant_id: tenantId });
    if (operation !== authOperation) return;
    persistSession(data.access_token, data.tenant);
    syncTenantLanguage(data.tenant);
    const failedLanguages = await registerPrintPolicyBootstrap(
      syncPrintPoliciesAtBootstrap(
        data.tenant,
        usePosSettingsStore,
        () => policyOperation === printPolicyOperation,
      ),
    );
    if (operation !== authOperation) return;
    notifySessionBoundary('tenant-switch');
    set({
      token: data.access_token,
      currentTenant: data.tenant,
      printLanguageLoadErrors: failedLanguages,
    });
  },

  logout: () => {
    const tokenToRevoke = get().token ?? readStoredToken();
    api
      .post(
        '/auth/logout',
        undefined,
        tokenToRevoke ? { headers: { Authorization: `Bearer ${tokenToRevoke}` } } : undefined,
      )
      .catch(() => {});
    get().clearLocalSession();
  },

  clearLocalSession: (expectedToken) => {
    if (expectedToken !== undefined) {
      const storedToken = readStoredToken();
      const storeToken = get().token;
      if (expectedToken === null) {
        if (storedToken !== null) return;
      } else if (
        storedToken !== null
          ? storedToken !== expectedToken
          : storeToken !== null && storeToken !== expectedToken
      ) {
        return;
      }
    }
    ++authOperation;
    ++printPolicyOperation;
    clearBillTemplateProvenance();
    clearPrintPolicyBootstrap();
    resetPrintPolicies();
    notifySessionBoundary('logout');
    removeSessionStorageKeys();
    set({
      user: null,
      token: null,
      tenants: [],
      currentTenant: null,
      isLocked: false,
      // Clearing cancels any in-flight session check, so nothing else would end it.
      loading: false,
      printLanguageLoadErrors: [],
    });
  },

  updateCurrentTenant: (updates) => {
    set((state) => {
      if (!state.currentTenant) return state;
      const updated = { ...state.currentTenant, ...updates };
      localStorage.setItem('tenant', JSON.stringify(updated));
      return { currentTenant: updated };
    });
  },

  /** Replaces the active JWT after credential rotation without clearing user identity. */
  replaceSessionToken: (token, userUpdates) => {
    if (!token) return;
    ++authOperation;
    try {
      localStorage.setItem('token', token);
    } catch {
      // Ignore storage failures in non-browser contexts.
    }
    set((state) => ({
      token,
      user: state.user && userUpdates ? { ...state.user, ...userUpdates } : state.user,
    }));
  },

  /** Syncs a KDS login into the shared dashboard store and warms print policies. */
  syncAuthenticatedSession: (payload) => {
    ++authOperation;
    const policyOperation = ++printPolicyOperation;
    clearBillTemplateProvenance();
    const tenants = payload.tenants ?? (payload.currentTenant ? [payload.currentTenant] : []);
    const currentTenant = payload.currentTenant ?? (tenants.length === 1 ? tenants[0] : null);
    persistSession(payload.token, currentTenant);
    syncTenantLanguage(currentTenant);
    notifySessionBoundary('login');
    set({
      user: payload.user,
      token: payload.token,
      currentTenant,
      tenants,
      isLocked: false,
      loading: false,
      printLanguageLoadErrors: [],
    });
    if (currentTenant) {
      void registerPrintPolicyBootstrap(
        syncPrintPoliciesAtBootstrap(
          currentTenant,
          usePosSettingsStore,
          () => policyOperation === printPolicyOperation,
        ),
      )
        .then((failedLanguages) => {
          if (policyOperation === printPolicyOperation) {
            set({ printLanguageLoadErrors: failedLanguages });
          }
        })
        .catch(() => {});
    } else {
      clearPrintPolicyBootstrap();
      resetPrintPolicies();
    }
  },

  refreshAuthContext: async () => {
    const state = useAuthStore.getState();
    const tokenAtStart = state.token;
    if (!tokenAtStart) return;
    const operation = authOperation;
    const { data } = await api.get('/auth/me');
    if (operation !== authOperation || useAuthStore.getState().token !== tokenAtStart) return;
    const latestState = useAuthStore.getState();
    const tenants: Tenant[] = data.tenants || [];
    const currentTenant = latestState.currentTenant
      ? (tenants.find((tenant) => tenant.id === latestState.currentTenant?.id) ?? null)
      : tenants.length === 1
        ? tenants[0]
        : null;
    if (currentTenant) localStorage.setItem('tenant', JSON.stringify(currentTenant));
    set({ user: data.user, tenants, currentTenant });
  },

  /** Hydrates session state from localStorage while keeping tokens on transient errors. */
  loadFromStorage: async () => {
    const operation = ++authOperation;
    const policyOperation = ++printPolicyOperation;
    clearBillTemplateProvenance();
    if (typeof window === 'undefined') {
      set({ loading: false, printLanguageLoadErrors: [] });
      return;
    }
    const token = localStorage.getItem('token');
    const tenantStr = localStorage.getItem('tenant');
    let currentTenant: Tenant | null = null;
    if (tenantStr) {
      try {
        const parsed = JSON.parse(tenantStr);
        if (parsed && typeof parsed === 'object' && typeof parsed.id === 'number') {
          currentTenant = parsed as Tenant;
        } else {
          localStorage.removeItem('tenant');
        }
      } catch {
        localStorage.removeItem('tenant');
      }
    }

    if (token) {
      await api
        .get('/auth/me', { skipAuthRedirect: true })
        .then(({ data }) => {
          if (operation !== authOperation) return null;
          const tenants: Tenant[] = data.tenants;
          // Find the fresh version of the currently selected tenant, or default to the first one
          const freshTenant = currentTenant
            ? tenants.find((t: Tenant) => t.id === currentTenant.id)
            : null;
          const resolved = freshTenant ?? (tenants.length === 1 ? tenants[0] : null);
          if (resolved) localStorage.setItem('tenant', JSON.stringify(resolved));
          set({
            user: data.user,
            token,
            tenants,
            currentTenant: resolved,
          });
          syncTenantLanguage(resolved);
          if (!resolved) {
            clearPrintPolicyBootstrap();
            resetPrintPolicies();
            return [];
          }
          return registerPrintPolicyBootstrap(
            syncPrintPoliciesAtBootstrap(
              resolved,
              usePosSettingsStore,
              () => policyOperation === printPolicyOperation,
            ),
          );
        })
        .then((failedLanguages) => {
          if (policyOperation !== printPolicyOperation || failedLanguages === null) return;
          set({ loading: false, printLanguageLoadErrors: failedLanguages });
        })
        .catch((error: unknown) => {
          if (operation !== authOperation) return;
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (status === 401 || status === 403) {
            const currentStoredToken = readStoredToken();
            if (currentStoredToken === null || currentStoredToken === token) {
              try {
                localStorage.removeItem('token');
                localStorage.removeItem('tenant');
              } catch {
                // Ignore storage removal errors in non-browser contexts.
              }
              set({
                user: null,
                token: null,
                tenants: [],
                currentTenant: null,
                loading: false,
                printLanguageLoadErrors: [],
              });
              return;
            }
          }
          set({
            loading: false,
            printLanguageLoadErrors: [],
          });
        });
    } else {
      set({ loading: false, printLanguageLoadErrors: [] });
    }
  },
}));
