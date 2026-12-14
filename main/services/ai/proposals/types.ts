import type { PermissionId } from '../../../../shared/permissions';
import type {
  AiProposalChange,
  AiProposalEntityType,
  AiProposalRecord,
  AiToolId,
} from '../../../../shared/ai';

export type ProposalValue = string | number | null;

export type ChangeSnapshot = {
  value: ProposalValue;
  updatedAt: string | null;
  entityName?: string;
  priorAiGenerated?: number;
};

export type WriteContext = {
  userId: string;
  modelId: string;
  batchId: string;
  timestamp: string;
  operation: 'apply' | 'undo';
  aiGenerated: number;
  recordVersion: boolean;
};

export type NormalizedEdit = { entityId: string; before: ProposalValue; after: ProposalValue };

/** How one entity type is validated, read, written and reversed by AI proposals. */
export interface ProposalAdapter {
  readonly entityType: AiProposalEntityType;
  /** Customer data: only listed to users who can still act on it, and never sent to the model. */
  readonly private?: boolean;
  /** Fields a tool may edit, or `record` when the tool creates; false rejects the target. */
  allowsTarget(tool: AiToolId, field: string): boolean;
  isKnownField(field: string): boolean;
  /** Permissions needed now, beyond the tool's own, to apply or undo this change. */
  requiredPermissions(change: AiProposalChange): PermissionId[];
  /** Validates an edit and returns its canonical target and values. */
  normalizeEdit(item: Record<string, unknown>, field: string): NormalizedEdit;
  /** Validates the whole new record of a create and returns it in canonical form. */
  normalizeRecord?(tool: AiToolId, raw: unknown): AiProposalRecord;
  assertSafeClaims?(change: AiProposalChange): void;
  current(change: AiProposalChange): ChangeSnapshot;
  write(change: AiProposalChange, value: ProposalValue, ctx: WriteContext): { updatedAt: string };
  /** Version key shared by edits that touch the same stored row. */
  versionKey(change: AiProposalChange): string;
  create?(
    change: AiProposalChange,
    ctx: WriteContext,
  ): { entityId: string; updatedAt: string; entityName: string };
  /** Throws 409 when the created record changed or is now referenced. */
  assertArchivable?(change: AiProposalChange): void;
  archive?(change: AiProposalChange, ctx: WriteContext): void;
  entityName?(entityId: string): string | undefined;
}

export type RecordReader = (raw: unknown, label: string) => Record<string, unknown>;
