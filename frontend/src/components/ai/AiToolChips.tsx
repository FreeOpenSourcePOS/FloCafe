'use client';

import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import type { AiToolChip } from './panel-helpers';

const TOOL_LABEL_KEYS = {
  reports_sales_summary: 'toolReportsSalesSummary',
  reports_menu_performance: 'toolReportsMenuPerformance',
  shifts_summary: 'toolShiftsSummary',
  catalog_inspect: 'toolCatalogInspect',
  inventory_status: 'toolInventoryStatus',
  audit_filter: 'toolAuditFilter',
  catalog_describe: 'toolCatalogDescribe',
  catalog_propose: 'toolCatalogPropose',
  settings_text_propose: 'toolSettingsTextPropose',
} as const;

export function toolLabelKey(name: string) {
  return (TOOL_LABEL_KEYS as Record<string, string | undefined>)[name] as
    | (typeof TOOL_LABEL_KEYS)[keyof typeof TOOL_LABEL_KEYS]
    | undefined;
}

const STATUS_KEY = { running: 'toolRunning', done: 'toolDone', failed: 'toolFailed' } as const;

export function AiToolChips({ tools }: { tools: readonly AiToolChip[] }) {
  const t = useTranslations('ai');
  if (tools.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" data-testid="ai-tool-chips">
      {tools.map((tool) => (
        <li
          key={tool.id}
          data-status={tool.status}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs',
            tool.status === 'failed'
              ? 'border-destructive/50 text-destructive'
              : 'border-border text-muted-foreground',
          )}
        >
          {tool.status === 'running' ? (
            <Loader2
              size={12}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : tool.status === 'done' ? (
            <Check size={12} aria-hidden="true" />
          ) : (
            <AlertTriangle size={12} aria-hidden="true" />
          )}
          <span className="truncate">{t(toolLabelKey(tool.name) ?? 'toolGeneric')}</span>
          <span className="sr-only">{t(STATUS_KEY[tool.status])}</span>
        </li>
      ))}
    </ul>
  );
}
