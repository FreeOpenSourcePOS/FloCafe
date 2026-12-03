'use client';

import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { auditActionParts, type AuditEntry } from '@shared/audit';
import { ROLE_LABEL_KEYS } from '@/lib/i18n-enums';
import { auditVerbKey } from '@/lib/audit';

// Categories that already have a navigation label reuse it.
const NAV_CATEGORIES: Readonly<Record<string, string>> = {
  orders: 'orders',
  catalog: 'products',
  inventory: 'inventory',
  customers: 'customers',
  staff: 'staff',
  tables: 'tables',
  expenses: 'expenses',
  settings: 'settings',
};

// Product and protocol acronyms are the same in every language.
const SOURCE_ACRONYMS: Readonly<Record<string, string>> = {
  pos: 'POS',
  kds: 'KDS',
  api: 'API',
  qr: 'QR',
  ai: 'AI',
};

/** Translated names for the ids the audit API returns. Unknown ids are shown as is. */
export function useAuditLabels() {
  const t = useTranslations('audit');
  const tNav = useTranslations('nav');
  const tStaff = useTranslations('staff');

  const lookup = useCallback(
    (group: string, id: string): string => {
      const key = `${group}.${id}`;
      return t.has(key as never) ? t(key as never) : id.replace(/_/g, ' ');
    },
    [t],
  );

  const category = useCallback(
    (id: string) =>
      NAV_CATEGORIES[id] ? tNav(NAV_CATEGORIES[id] as never) : lookup('category', id),
    [lookup, tNav],
  );

  const entity = useCallback((id: string) => lookup('entity', id), [lookup]);

  const action = useCallback(
    (id: string) =>
      `${lookup('entity', auditActionParts(id).entity)} · ${lookup('verb', auditVerbKey(id))}`,
    [lookup],
  );

  const role = useCallback(
    (id: string | null) => {
      if (!id) return '';
      const key = ROLE_LABEL_KEYS[id];
      return key ? tStaff(key as never) : id;
    },
    [tStaff],
  );

  const actor = useCallback(
    (entry: AuditEntry) => {
      if (entry.actor.name) return entry.actor.name;
      if (entry.actor.type === 'system') return t('system');
      return entry.actor.id ?? t('system');
    },
    [t],
  );

  return {
    action,
    actor,
    category,
    entity,
    role,
    verb: useCallback((id: string) => lookup('verb', id), [lookup]),
    severity: useCallback((id: string) => lookup('severity', id), [lookup]),
    outcome: useCallback((id: string) => lookup('outcome', id), [lookup]),
    source: useCallback((id: string) => SOURCE_ACRONYMS[id] ?? lookup('sourceName', id), [lookup]),
  };
}
