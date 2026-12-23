'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useTranslations } from 'use-intl';
import {
  MAX_MCP_LABEL_LENGTH,
  MCP_ACCESS_LEVELS,
  MCP_TOKEN_DEFAULT_DAYS,
  MCP_TOKEN_EXPIRY_CHOICES,
  SENSITIVE_MCP_PERMISSIONS,
  type McpAccess,
} from '@shared/ai-mcp';
import { PERMISSION_DEFINITIONS, type PermissionId } from '@shared/permissions';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { permissionLabel } from '@/lib/i18n/permission-labels';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { SelectAllControl } from './SelectAllControl';
import { INPUT_CLASS } from './integrations/shared';

const ACCESS_KEYS = {
  lookups: 'mcpAccessLookups',
  read: 'mcpAccessRead',
  write: 'mcpAccessWrite',
} as const satisfies Record<McpAccess, string>;

export type McpTokenDraft = {
  label: string;
  access: McpAccess;
  permissions: PermissionId[];
  expires_in_days: number;
};

/** Every option is one the signed-in person holds: a token never exceeds its owner. */
export function AiMcpTokenForm({
  lookupPermissions,
  busy,
  onCreate,
}: {
  lookupPermissions: PermissionId[];
  busy: boolean;
  onCreate: (draft: McpTokenDraft) => Promise<boolean>;
}) {
  const t = useTranslations('ai');
  const tIntegrations = useTranslations('integrations');
  const tMatrix = useTranslations('permissionMatrix');
  const tenant = useAuthStore((s) => s.currentTenant);
  const [label, setLabel] = useState('');
  const [access, setAccess] = useState<McpAccess>('read');
  const [days, setDays] = useState(MCP_TOKEN_DEFAULT_DAYS);
  const [picked, setPicked] = useState<PermissionId[]>([]);

  const options = useMemo(
    () =>
      PERMISSION_DEFINITIONS.map(({ id }) => id).filter(
        (id) =>
          id !== 'ai.use' &&
          tenantCan(tenant, id) &&
          (access !== 'lookups' || lookupPermissions.includes(id)),
      ),
    [access, lookupPermissions, tenant],
  );
  const selected = picked.filter((id) => options.includes(id));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const created = await onCreate({
      label,
      access,
      permissions: selected,
      expires_in_days: days,
    });
    if (!created) return;
    setLabel('');
    setPicked([]);
  };

  return (
    <form className="space-y-3 border-t border-border pt-4 text-sm" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="font-medium">{tIntegrations('name')}</span>
          <input
            required
            maxLength={MAX_MCP_LABEL_LENGTH}
            data-testid="ai-mcp-token-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium">{t('mcpExpiry')}</span>
          <Select value={String(days)} onChange={(event) => setDays(Number(event.target.value))}>
            {MCP_TOKEN_EXPIRY_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <fieldset className="space-y-1">
        <legend className="font-medium">{t('mcpAccess')}</legend>
        {MCP_ACCESS_LEVELS.map((level) => (
          <label key={level} className="flex min-h-9 items-center gap-2">
            <input
              type="radio"
              name="mcp-access"
              value={level}
              checked={access === level}
              onChange={() => setAccess(level)}
            />
            {t(ACCESS_KEYS[level])}
          </label>
        ))}
        {access === 'write' && <p className="text-muted-foreground">{t('mcpWriteNote')}</p>}
      </fieldset>
      <fieldset>
        <legend className="font-medium">{t('mcpPermissions')}</legend>
        <SelectAllControl
          options={options}
          sensitive={SENSITIVE_MCP_PERMISSIONS}
          selected={selected}
          onChange={setPicked}
        />
        <div className="grid max-h-80 overflow-y-auto sm:grid-cols-2">
          {options.map((id) => (
            <label key={id} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                name={id}
                checked={selected.includes(id)}
                onChange={(event) =>
                  setPicked(
                    event.target.checked
                      ? [...selected, id]
                      : selected.filter((entry) => entry !== id),
                  )
                }
              />
              <span>
                {permissionLabel(id, tMatrix)}
                {SENSITIVE_MCP_PERMISSIONS.includes(id) && (
                  <span className="ms-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                    {tIntegrations('sensitive')}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <Button type="submit" disabled={busy || selected.length === 0} data-testid="ai-mcp-create">
        {t('mcpCreateToken')}
      </Button>
    </form>
  );
}
