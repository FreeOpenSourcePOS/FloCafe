import {
  AI_PROPOSAL_MAX_RECORDS,
  type AiProposalChange,
  type AiProposalEntityType,
  type AiToolId,
} from '../../../../shared/ai';
import { AiError } from '../../ai-error';
import { createOrStageProposal } from '../../ai-tools-catalog';
import type { AiToolExecutionContext } from '../../ai-tools-shared';
import { isSensitiveKey } from '../reads/privacy';
import { proposalAdapterFor } from './index';

type Args = Record<string, unknown>;

function entries(args: Args, key: string, max: number): Args[] {
  const list = args[key];
  if (!Array.isArray(list) || list.length === 0 || list.length > max) {
    throw new AiError(400, `${key} must contain 1-${max} entries`);
  }
  return list.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AiError(400, `Each entry in ${key} must be an object`);
    }
    return entry as Args;
  });
}

/**
 * What the model may see of a staged change. Customer contact data, notes and stored values
 * never leave the server: the reviewing person sees them in the proposal itself.
 */
function modelView(change: AiProposalChange): Record<string, unknown> {
  const adapter = proposalAdapterFor(change.entityType);
  const base = {
    operation: change.operation ?? 'update',
    entityType: change.entityType,
    ...(change.entityId ? { entityId: change.entityId } : {}),
    field: change.field,
  };
  if (adapter?.private) {
    if (change.operation === 'create') {
      const filled = Object.entries(change.record ?? {})
        .filter(([, value]) => value !== null && value !== '')
        .map(([key]) => key);
      return { ...base, name: change.entityName, fields: filled };
    }
    return {
      ...base,
      ...(change.field === 'name' ? { after: change.after } : {}),
    };
  }
  if (change.operation === 'create') return { ...base, record: change.record };
  return { ...base, after: isSensitiveKey(change.field) ? undefined : change.after };
}

export function stage(ctx: AiToolExecutionContext, changes: AiProposalChange[]) {
  const proposalId = createOrStageProposal(ctx, changes);
  return {
    proposalId,
    data: {
      proposalId,
      status: 'pending',
      requiresHumanApproval: true,
      changeCount: changes.length,
      changes: changes.map(modelView),
    },
  };
}

type CreateSpec = {
  tool: AiToolId;
  entityType: AiProposalEntityType;
  key: string;
  fields: readonly string[];
};

function createChanges(args: Args, spec: CreateSpec): AiProposalChange[] {
  return entries(args, spec.key, AI_PROPOSAL_MAX_RECORDS).map((entry) => {
    const record: Args = {};
    for (const key of Object.keys(entry)) {
      if (!spec.fields.includes(key))
        throw new AiError(400, `Unknown ${spec.key} property: ${key}`);
      record[key] = entry[key];
    }
    return {
      tool: spec.tool,
      entityType: spec.entityType,
      operation: 'create',
      entityId: '',
      field: 'record',
      before: null,
      after: null,
      record,
      expectedUpdatedAt: null,
    } as unknown as AiProposalChange;
  });
}

export function editChanges(
  args: Args,
  spec: {
    tool: AiToolId;
    entityType: AiProposalEntityType;
    idKey: string;
    fields: readonly string[];
  },
): AiProposalChange[] {
  const adapter = proposalAdapterFor(spec.entityType)!;
  return entries(args, 'changes', 50).map((entry) => {
    for (const key of Object.keys(entry)) {
      if (key !== spec.idKey && key !== 'field' && key !== 'value') {
        throw new AiError(400, `Unknown change property: ${key}`);
      }
    }
    const id = entry[spec.idKey];
    if (typeof id !== 'string' || !id.trim() || id.length > 128) {
      throw new AiError(400, `${spec.idKey} is required`);
    }
    const field = entry.field;
    if (typeof field !== 'string' || !spec.fields.includes(field)) {
      throw new AiError(403, `${spec.tool} only supports fields: ${spec.fields.join(', ')}`);
    }
    if (entry.value === undefined) throw new AiError(400, 'value is required');
    const change = {
      tool: spec.tool,
      entityType: spec.entityType,
      entityId: id.trim(),
      field,
    } as AiProposalChange;
    let snapshot;
    try {
      snapshot = adapter.current(change);
    } catch {
      throw new AiError(404, `${spec.entityType} ${id.trim()} was not found`);
    }
    return {
      ...change,
      before: snapshot.value,
      after: entry.value,
      expectedUpdatedAt: snapshot.updatedAt,
    } as AiProposalChange;
  });
}

export const executeProductCreate = (ctx: AiToolExecutionContext, args: Args) =>
  stage(
    ctx,
    createChanges(args, {
      tool: 'catalog.product.create',
      entityType: 'product',
      key: 'products',
      fields: ['name', 'price', 'description', 'category_id', 'is_available'],
    }),
  );

export const executeCategoryCreate = (ctx: AiToolExecutionContext, args: Args) =>
  stage(
    ctx,
    createChanges(args, {
      tool: 'catalog.category.create',
      entityType: 'category',
      key: 'categories',
      fields: ['name', 'description', 'parent_id'],
    }),
  );

export const executeCategoryUpdate = (ctx: AiToolExecutionContext, args: Args) =>
  stage(
    ctx,
    editChanges(args, {
      tool: 'catalog.category.update',
      entityType: 'category',
      idKey: 'category_id',
      fields: ['name', 'description', 'is_available'],
    }),
  );

export const executeCustomerCreate = (ctx: AiToolExecutionContext, args: Args) =>
  stage(
    ctx,
    createChanges(args, {
      tool: 'customers.create',
      entityType: 'customer',
      key: 'customers',
      fields: ['name', 'phone', 'email', 'address', 'notes'],
    }),
  );

export const executeCustomerUpdate = (ctx: AiToolExecutionContext, args: Args) =>
  stage(
    ctx,
    editChanges(args, {
      tool: 'customers.update',
      entityType: 'customer',
      idKey: 'customer_id',
      fields: ['name', 'phone', 'email', 'address', 'notes'],
    }),
  );
