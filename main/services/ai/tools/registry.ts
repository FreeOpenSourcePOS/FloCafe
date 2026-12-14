import type { AiTool } from './types';
import { AUDIT_TOOLS } from './definitions/audit';
import { CATALOG_TOOLS } from './definitions/catalog';
import { CATALOG_WRITE_TOOLS } from './definitions/catalog-writes';
import { CUSTOMER_WRITE_TOOLS } from './definitions/customer-writes';
import { IMAGE_TOOLS } from './definitions/images';
import { MENU_IMPORT_TOOLS } from './definitions/menu-import';
import { OPERATION_TOOLS } from './definitions/operations';
import { PARTNER_MAPPING_TOOLS } from './definitions/partner-mapping';
import { PREPARED_ACTION_TOOLS } from './definitions/prepared-actions';
import { INVENTORY_TOOLS } from './definitions/inventory';
import { REPORT_TOOLS } from './definitions/reports';
import { READ_BUSINESS_TOOLS } from './definitions/read-business';
import { READ_GUIDANCE_TOOLS } from './definitions/read-guidance';
import { READ_INSIGHT_TOOLS } from './definitions/read-insights';
import { READ_CATALOG_TOOLS } from './definitions/read-catalog';
import { READ_CUSTOMER_TOOLS } from './definitions/read-customers';
import { READ_DAILY_SUMMARY_TOOLS } from './definitions/read-daily-summary';
import { READ_SALES_TOOLS } from './definitions/read-sales';
import { SETTINGS_TOOLS } from './definitions/settings';
import { SETUP_TOOLS } from './definitions/setup';

/** Provider-safe function name for a dotted tool id (`reports.sales_summary` -> `reports_sales_summary`). */
export function toolNameForId(id: string): string {
  return id.replace(/\./g, '_');
}

const TOOLS: readonly AiTool[] = [
  ...REPORT_TOOLS,
  ...CATALOG_TOOLS,
  ...CATALOG_WRITE_TOOLS,
  ...CUSTOMER_WRITE_TOOLS,
  ...OPERATION_TOOLS,
  ...IMAGE_TOOLS,
  ...PARTNER_MAPPING_TOOLS,
  ...PREPARED_ACTION_TOOLS,
  ...MENU_IMPORT_TOOLS,
  ...INVENTORY_TOOLS,
  ...AUDIT_TOOLS,
  ...SETTINGS_TOOLS,
  ...SETUP_TOOLS,
  ...READ_CATALOG_TOOLS,
  ...READ_SALES_TOOLS,
  ...READ_DAILY_SUMMARY_TOOLS,
  ...READ_CUSTOMER_TOOLS,
  ...READ_BUSINESS_TOOLS,
  ...READ_INSIGHT_TOOLS,
  ...READ_GUIDANCE_TOOLS,
];

const BY_ID = new Map<string, AiTool>();
const BY_NAME = new Map<string, AiTool>();
for (const tool of TOOLS) {
  const name = toolNameForId(tool.id);
  if (!/^[a-z][a-z0-9_.]*$/.test(tool.id) || name.length > 64) {
    throw new Error(`Invalid AI tool id: ${tool.id}`);
  }
  if (BY_ID.has(tool.id) || BY_NAME.has(name)) {
    throw new Error(`Duplicate AI tool: ${tool.id}`);
  }
  BY_ID.set(tool.id, tool);
  BY_NAME.set(name, tool);
}

export function listAiTools(): readonly AiTool[] {
  return TOOLS;
}

/** Resolves either the dotted id or the provider-safe name. */
export function findAiTool(idOrName: string): AiTool | undefined {
  return BY_NAME.get(idOrName) ?? BY_ID.get(idOrName);
}

export function listReadToolIds(): string[] {
  return TOOLS.filter((tool) => tool.tier === 0).map((tool) => tool.id);
}
