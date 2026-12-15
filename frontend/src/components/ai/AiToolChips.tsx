'use client';

import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import type { AiToolChip } from './panel-helpers';

const TOOL_LABEL_KEYS = {
  reports_sales_summary: 'toolReportsSalesSummary',
  reports_menu_performance: 'toolReportsMenuPerformance',
  reports_daily_summary: 'toolReportsDailySummary',
  shifts_summary: 'toolShiftsSummary',
  catalog_inspect: 'toolCatalogInspect',
  inventory_status: 'toolInventoryStatus',
  audit_filter: 'toolAuditFilter',
  catalog_describe: 'toolCatalogDescribe',
  catalog_propose: 'toolCatalogPropose',
  settings_text_propose: 'toolSettingsTextPropose',
  catalog_search: 'toolCatalogSearch',
  catalog_product_get: 'toolCatalogProductGet',
  catalog_categories_list: 'toolCatalogCategoriesList',
  inventory_history: 'toolInventoryHistory',
  supplies_list: 'toolSuppliesList',
  sales_records: 'toolSalesRecords',
  sales_transaction_get: 'toolSalesTransactionGet',
  sales_compare_periods: 'toolSalesComparePeriods',
  sales_trend: 'toolSalesTrend',
  sales_busiest_periods: 'toolSalesBusiestPeriods',
  sales_unusual_days: 'toolSalesUnusualDays',
  reports_performance_summary: 'toolReportsPerformanceSummary',
  products_margins: 'toolProductsMargins',
  inventory_restock: 'toolInventoryRestock',
  customers_search: 'toolCustomersSearch',
  customers_get: 'toolCustomersGet',
  customers_purchase_history: 'toolCustomersPurchaseHistory',
  customers_activity: 'toolCustomersActivity',
  customers_lapsed: 'toolCustomersLapsed',
  orders_list: 'toolOrdersList',
  orders_get: 'toolOrdersGet',
  bills_get: 'toolBillsGet',
  payments_get: 'toolPaymentsGet',
  business_info: 'toolBusinessInfo',
  settings_get: 'toolSettingsGet',
  staff_directory: 'toolStaffDirectory',
  ops_summary: 'toolOpsSummary',
  shifts_cash_status: 'toolShiftsCashStatus',
  reports_anomalies: 'toolReportsAnomalies',
  ops_drive_through_speed: 'toolDriveThroughSpeed',
  partners_costs: 'toolPartnersCosts',
  partners_mapping_candidates: 'toolPartnersMappingCandidates',
  partners_map_item: 'toolPartnersMapItem',
  marketing_draft: 'toolMarketingDraft',
  setup_checklist: 'toolSetupChecklist',
  setup_propose: 'toolSetupPropose',
  catalog_product_create: 'toolCatalogProductCreate',
  catalog_product_update: 'toolCatalogProductUpdate',
  catalog_category_create: 'toolCatalogCategoryCreate',
  catalog_category_update: 'toolCatalogCategoryUpdate',
  customers_create: 'toolCustomersCreate',
  customers_update: 'toolCustomersUpdate',
  inventory_adjust: 'toolInventoryAdjust',
  inventory_propose: 'toolInventoryPropose',
  menu_import_propose: 'toolMenuImportPropose',
  orders_create: 'toolOrdersCreate',
  orders_set_status: 'toolOrdersSetStatus',
  receipts_print: 'toolReceiptsPrint',
  invoices_export: 'toolInvoicesExport',
  actions_prepare: 'toolActionsPrepare',
  images_generate: 'toolImagesGenerate',
  images_edit: 'toolImagesEdit',
  images_remove_background: 'toolImagesRemoveBackground',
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
