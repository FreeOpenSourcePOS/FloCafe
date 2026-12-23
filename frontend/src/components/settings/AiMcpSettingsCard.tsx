'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Copy, ShieldCheck } from 'lucide-react';
import type { McpTokenSummary } from '@shared/ai-mcp';
import type { PermissionId } from '@shared/permissions';
import api from '@/lib/api';
import { copyTextToClipboard } from '@/lib/error-boundary';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useAgentRequestStore } from '@/store/agent-requests';
import { AiMcpTokenForm } from './AiMcpTokenForm';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from './SettingsSectionCard';

type AiMcpStatusPayload = {
  enabled: boolean;
  tenantId: string | null;
  tokens: McpTokenSummary[];
  lookupPermissions: PermissionId[];
  endpointPath: string;
  endpointUrl: string | null;
  bindError: string | null;
};

const CONNECT_COMMAND = (url: string): string =>
  `claude mcp add --transport http flocafe ${url} --header "Authorization: Bearer $FLOCAFE_MCP_TOKEN"`;

function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

export function AiMcpSettingsCard({ isActive }: { isActive: boolean }) {
  const canManageAi = useAuthStore((s) => tenantCan(s.currentTenant, 'ai.manage'));
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const tIntegrations = useTranslations('integrations');
  const { formatDate } = useFormatDate();
  const { confirm, ConfirmDialog } = useConfirm();
  const refreshRequests = useAgentRequestStore((s) => s.refresh);

  const [status, setStatus] = useState<AiMcpStatusPayload | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeRef = useRef(false);

  useEffect(() => {
    if (!isActive || !canManageAi) {
      activeRef.current = false;
      return;
    }
    activeRef.current = true;
    let cancelled = false;
    api
      .get('/ai/mcp/status')
      .then(({ data }) => {
        if (cancelled) return;
        setStatus(data as AiMcpStatusPayload);
        setRevealedToken(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
      activeRef.current = false;
      setRevealedToken(null);
    };
  }, [isActive, canManageAi, tCommon]);

  if (!canManageAi) {
    return null;
  }

  const visibleToken = isActive ? revealedToken : null;

  const loaded = status !== null;
  const controlsDisabled = !loaded || busy;

  const copyText = async (value: string) => {
    const copied = await copyTextToClipboard(value);
    if (copied) {
      toast.success(t('mcpCopied'));
    } else {
      toast.error(tCommon('saveFailed'));
    }
  };

  const toggleEnabled = async (nextEnabled: boolean) => {
    if (controlsDisabled) return;
    setBusy(true);
    try {
      const { data } = await api.put('/ai/mcp/config', { enabled: nextEnabled });
      const { token, ...nextStatus } = data as AiMcpStatusPayload & { token?: string };
      setStatus(nextStatus);
      setRevealedToken(activeRef.current && typeof token === 'string' && token ? token : null);
      void refreshRequests();
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const saveTokens = async (request: () => Promise<{ data: unknown }>): Promise<boolean> => {
    if (controlsDisabled) return false;
    setBusy(true);
    try {
      const { data } = await request();
      const { token, ...nextStatus } = data as AiMcpStatusPayload & { token?: string };
      setStatus(nextStatus);
      if (activeRef.current && token) setRevealedToken(token);
      return true;
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: McpTokenSummary) => {
    const accepted = await confirm(t('mcpRevokeConfirm', { name: token.label }), {
      destructive: true,
    });
    if (accepted) await saveTokens(() => api.delete(`/ai/mcp/tokens/${token.id}`));
  };

  const connectCommand = status?.endpointUrl ? CONNECT_COMMAND(status.endpointUrl) : null;

  return (
    <SettingsSectionCard
      as="section"
      id="settings-section-ai-local-mcp"
      data-setting-section="ai-local-mcp"
      className="space-y-4"
    >
      <SettingsSectionHeader
        title={t('mcpTitle')}
        description={t('mcpHint')}
        icon={<ShieldCheck className="h-5 w-5 text-brand" />}
        actions={
          status && (
            <span
              data-testid="ai-mcp-status-badge"
              className={
                status.enabled
                  ? 'rounded-full border border-brand/30 bg-brand/10 px-2.5 py-0.5 text-xs font-medium text-brand'
                  : 'rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground'
              }
            >
              {status.enabled ? t('mcpEnabledBadge') : t('mcpDisabledBadge')}
            </span>
          )
        }
      />

      {!loaded && (
        <div role="status" className="text-sm text-muted-foreground">
          {tSettings('loading')}
        </div>
      )}

      {status && (
        <>
          <SettingsControlRow
            title={t('mcpEnable')}
            control={
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  data-testid="ai-mcp-enabled-toggle"
                  disabled={controlsDisabled}
                  checked={status.enabled}
                  onChange={(event) => void toggleEnabled(event.target.checked)}
                />
                <span>{status.enabled ? t('mcpEnabledBadge') : t('mcpDisabledBadge')}</span>
              </label>
            }
          />

          {status.enabled && !status.endpointUrl && status.bindError && (
            <div
              role="alert"
              data-testid="ai-mcp-bind-error"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {status.bindError}
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
            {status.endpointUrl && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">{t('mcpEndpointLabel')}</span>
                <Ltr
                  as="code"
                  className="rounded bg-background px-2 py-0.5 font-mono text-foreground"
                >
                  {status.endpointUrl}
                </Ltr>
              </div>
            )}
          </div>

          {visibleToken && (
            <div
              role="status"
              data-testid="ai-mcp-token-once-banner"
              className="space-y-2 rounded-lg border border-brand/40 bg-brand/5 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium text-foreground">{t('mcpTokenOnceNotice')}</p>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setRevealedToken(null)}
                >
                  {tCommon('close')}
                </button>
              </div>
              <Ltr
                as="code"
                data-testid="ai-mcp-revealed-token"
                className="block overflow-x-auto rounded border border-border bg-background p-2 font-mono text-foreground select-all"
              >
                {visibleToken}
              </Ltr>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void copyText(visibleToken)}
              >
                <Copy className="me-1.5 h-3.5 w-3.5" />
                {t('mcpCopyToken')}
              </Button>
            </div>
          )}

          {connectCommand && (
            <div className="space-y-1.5 text-sm">
              <p className="font-medium text-foreground">{t('mcpConnect')}</p>
              <p className="text-xs text-muted-foreground">{t('mcpConnectHint')}</p>
              <Ltr
                as="pre"
                data-testid="ai-mcp-connect-command"
                className="rounded-lg border border-border bg-background p-3 font-mono text-xs break-words whitespace-pre-wrap text-foreground"
              >
                {connectCommand}
              </Ltr>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyText(connectCommand)}
              >
                <Copy className="me-1.5 h-3.5 w-3.5" />
                {tIntegrations('copy')}
              </Button>
            </div>
          )}

          {status.enabled && (
            <>
              {status.tokens.length > 0 && (
                <ul className="divide-y divide-border border-t border-border text-sm">
                  {status.tokens.map((token) => (
                    <li
                      key={token.id}
                      data-testid="ai-mcp-token"
                      className="flex flex-wrap items-start justify-between gap-2 py-3"
                    >
                      <div className="min-w-0">
                        <p className="font-medium">
                          {token.label}{' '}
                          <Ltr className="font-mono text-xs text-muted-foreground">
                            {token.hint}…
                          </Ltr>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {[
                            token.active ? null : tCommon('inactive'),
                            token.user_name,
                            token.last_used_at
                              ? tIntegrations('lastUsed', { date: formatDate(token.last_used_at) })
                              : tIntegrations('neverUsed'),
                            token.expires_at
                              ? t('mcpExpiresOn', { date: formatDate(token.expires_at) })
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => void revoke(token)}
                      >
                        {tIntegrations('revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <AiMcpTokenForm
                lookupPermissions={status.lookupPermissions}
                busy={busy}
                onCreate={(draft) => saveTokens(() => api.post('/ai/mcp/tokens', draft))}
              />
            </>
          )}
        </>
      )}
      {ConfirmDialog}
    </SettingsSectionCard>
  );
}
