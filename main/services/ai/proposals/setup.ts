import type { AiProposalChange } from '../../../../shared/ai';
import { AiError } from '../../ai-error';
import type { AiToolExecutionContext } from '../../ai-tools-shared';
import { assertChargeEditValid } from './charge';
import { settingAdapter } from './setting';
import { editChanges, stage } from './tools';

type Args = Record<string, unknown>;

/** Setup areas the assistant only points at: they change what is owed or reach hardware. */
const PREPARE_ONLY = {
  tax: { openPage: 'settings_tax', where: 'Settings > Tax' },
  printers: { openPage: 'settings_receipts', where: 'Settings > Receipts and printers > Printers' },
} as const;

function chargeCreates(args: Args): AiProposalChange[] {
  const list = args.new_charges;
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length === 0) throw new AiError(400, 'new_charges is empty');
  return list.map(
    (record) =>
      ({
        tool: 'setup.propose',
        entityType: 'charge',
        operation: 'create',
        entityId: '',
        field: 'record',
        before: null,
        after: null,
        record,
        expectedUpdatedAt: null,
      }) as unknown as AiProposalChange,
  );
}

function footerChange(value: unknown): AiProposalChange {
  const snapshot = settingAdapter.current({ field: 'receipt_footer' } as AiProposalChange);
  const edit = settingAdapter.normalizeEdit(
    { before: snapshot.value, after: value },
    'receipt_footer',
  );
  return {
    tool: 'setup.propose',
    entityType: 'setting',
    entityId: edit.entityId,
    field: 'receipt_footer',
    before: edit.before,
    after: edit.after,
    expectedUpdatedAt: snapshot.updatedAt,
  } as AiProposalChange;
}

/**
 * Stages charge and receipt footer changes for the owner to review. Tax and printers are never
 * staged: the result points at their screens instead.
 */
export function executeSetupPropose(ctx: AiToolExecutionContext, args: Args) {
  const changes: AiProposalChange[] = [...chargeCreates(args)];
  if (args.charge_changes !== undefined) {
    const edits = editChanges(
      { changes: args.charge_changes },
      {
        tool: 'setup.propose',
        entityType: 'charge',
        idKey: 'charge_id',
        fields: ['name', 'value', 'is_active'],
      },
    );
    edits.forEach(assertChargeEditValid);
    changes.push(...edits);
  }
  if (args.receipt_footer !== undefined) {
    if (typeof args.receipt_footer !== 'string') {
      throw new AiError(400, 'receipt_footer must be a string');
    }
    changes.push(footerChange(args.receipt_footer));
  }
  if (changes.length === 0) {
    throw new AiError(400, 'Give at least one of new_charges, charge_changes or receipt_footer');
  }
  const staged = stage(ctx, changes);
  return {
    ...staged,
    data: {
      ...staged.data,
      prepareOnly: PREPARE_ONLY,
      note: 'Nothing is applied until the owner reviews the change and presses Apply. Tax settings and printers are not proposed: point the user at the screen in prepareOnly.',
    },
  };
}
