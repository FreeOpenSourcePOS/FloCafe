/** Contracts of the local MCP server's tokens, shared by the backend and the renderer. */
import type { AiConfirmationStatus } from './ai-confirmations';
import { PERMISSION_DEFINITIONS, type PermissionId } from './permissions';

export const MCP_ACCESS_LEVELS = ['lookups', 'read', 'write'] as const;
/** `lookups`: the assistant's summaries. `read`: any permitted record. `write`: changes too. */
export type McpAccess = (typeof MCP_ACCESS_LEVELS)[number];

export const MAX_MCP_TOKENS = 20;
export const MCP_TOKEN_DEFAULT_DAYS = 90;
export const MCP_TOKEN_MAX_DAYS = 365;
export const MCP_TOKEN_EXPIRY_CHOICES = [7, 30, 90, 365] as const;
export const MAX_MCP_LABEL_LENGTH = 60;

const EXTRA_SENSITIVE = new Set<PermissionId>([
  'integrations.manage',
  'staff.operational.manage',
  'staff.credentials.reset',
  'audit.export',
  'reports.customer-sales.export',
]);

/** Never picked by "Select all": the owner ticks these one by one. */
export const SENSITIVE_MCP_PERMISSIONS: readonly PermissionId[] = PERMISSION_DEFINITIONS.filter(
  ({ id, configurable, risk }) =>
    !configurable || risk === 'destructive' || EXTRA_SENSITIVE.has(id),
).map(({ id }) => id);

export type McpTokenSummary = {
  id: string;
  label: string;
  hint: string;
  access: McpAccess;
  permissions: PermissionId[];
  user_id: string;
  user_name: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  /** False when expired, or when its staff member can no longer use it. */
  active: boolean;
};

export function isMcpAccess(value: unknown): value is McpAccess {
  return (MCP_ACCESS_LEVELS as readonly unknown[]).includes(value);
}

/** `tool_id` of a request an outside agent prepared. */
export const MCP_OPERATION_TOOL = 'mcp.operation';

export type McpApprovalPreview = {
  kind: 'mcp.operation';
  /** `approve` runs once agreed; `screen` is finished by a person on `screen`. */
  how: 'approve' | 'screen';
  operation: string;
  summary: string;
  /** Name of the record it is about, when it has one. */
  subject: string | null;
  path: Record<string, string>;
  query: Record<string, string>;
  /** Each field to be sent, with the value it has now when the record shows it. */
  fields: { name: string; value: unknown; current?: unknown }[];
  /** The agent's own words on why; never trusted as fact. */
  reason: string | null;
  screen: { href: string; search: string | null } | null;
  confirmIdentity: boolean;
  approverFields: readonly string[];
  /** Fingerprint of the record, so a later change cancels the request. */
  version: string;
};

export type McpApprovalResult = { status: number; body: unknown };

export type McpApprovalView = {
  id: string;
  tokenId: string;
  agent: string;
  status: AiConfirmationStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  preview: McpApprovalPreview;
  error: { code: string; message: string } | null;
};
