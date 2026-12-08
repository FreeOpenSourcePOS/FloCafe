'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Copy, RefreshCw, ShieldCheck } from 'lucide-react';
import api from '@/lib/api';
import { copyTextToClipboard } from '@/lib/error-boundary';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from './SettingsSectionCard';

type AiMcpStatusPayload = {
  enabled: boolean;
  configured: boolean;
  tokenHint: string | null;
  tokenCreatedAt: string | null;
  tenantId: string | null;
  boundRole: string | null;
  allowedPermissions: string[];
  availableTools: string[];
  endpointPath: string;
  endpointUrl: string | null;
  bindError: string | null;
};

function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

function buildClientConfigSnippet(status: AiMcpStatusPayload, token: string | null): string | null {
  if (!status.enabled || !status.endpointUrl) return null;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token || 'YOUR_FLOCAFE_MCP_TOKEN'}`,
  };
  if (status.tenantId) {
    headers['X-FloCafe-Tenant-Id'] = status.tenantId;
  }
  return JSON.stringify(
    {
      mcpServers: {
        flocafe: {
          url: status.endpointUrl,
          headers,
        },
      },
    },
    null,
    2,
  );
}

export function AiMcpSettingsCard({ isActive }: { isActive: boolean }) {
  const canManageAi = useAuthStore((s) => tenantCan(s.currentTenant, 'ai.manage'));
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');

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
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const rotateToken = async () => {
    if (controlsDisabled) return;
    setBusy(true);
    try {
      const { data } = await api.post('/ai/mcp/rotate', {});
      const { token, ...nextStatus } = data as AiMcpStatusPayload & { token?: string };
      setStatus(nextStatus);
      setRevealedToken(activeRef.current && typeof token === 'string' && token ? token : null);
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const configSnippet = status ? buildClientConfigSnippet(status, visibleToken) : null;
  const rotateDisabled = controlsDisabled || !status?.enabled || !status?.configured;
  const copyConfigDisabled = controlsDisabled || !configSnippet;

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

            {status.tokenHint && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">{t('mcpTokenHintLabel')}</span>
                <Ltr
                  as="code"
                  className="rounded bg-background px-2 py-0.5 font-mono text-muted-foreground"
                >
                  {status.tokenHint}…
                </Ltr>
              </div>
            )}

            <div className="space-y-1">
              <p className="font-medium text-foreground">
                {t('mcpToolsLabel', { count: status.availableTools.length })}
              </p>
              {status.availableTools.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {status.availableTools.map((toolName) => (
                    <Ltr
                      key={toolName}
                      as="code"
                      className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                    >
                      {toolName}
                    </Ltr>
                  ))}
                </div>
              )}
            </div>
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

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="ai-mcp-rotate-btn"
              disabled={rotateDisabled}
              onClick={() => void rotateToken()}
            >
              <RefreshCw className="me-1.5 h-3.5 w-3.5" />
              {t('mcpRotateToken')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="ai-mcp-copy-config-btn"
              disabled={copyConfigDisabled}
              onClick={() => {
                if (configSnippet) void copyText(configSnippet);
              }}
            >
              <Copy className="me-1.5 h-3.5 w-3.5" />
              {t('mcpCopyConfig')}
            </Button>
          </div>

          {configSnippet && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-foreground">{t('mcpClientConfigLabel')}</p>
              <Ltr
                as="pre"
                data-testid="ai-mcp-client-config"
                className="overflow-x-auto rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground"
              >
                {configSnippet}
              </Ltr>
            </div>
          )}
        </>
      )}
    </SettingsSectionCard>
  );
}
