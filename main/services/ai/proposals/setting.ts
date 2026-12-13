import { containsUnsupportedClaim } from '../../../../shared/ai';
import { TABLE_QR_LIMITS, normalizeTableQrDesign } from '../../../../shared/table-qr';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { recordAudit } from '../../audit-log';
import { readTableQrDesign } from '../../table-qr';
import { auditSource, isPrimitiveOrNull } from './shared';
import type { ProposalAdapter } from './types';

const SETTING_FIELDS = new Set(['receipt_footer', 'qr_card_text']);
const TABLE_QR_DESIGN_KEY = 'table_qr_design';
const RECEIPT_FOOTER_KEY = 'bill_footer_message';
const UPSERT_SQL =
  'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at';

export const settingAdapter: ProposalAdapter = {
  entityType: 'setting',
  allowsTarget: (tool, field) =>
    (tool === 'settings.text.propose' && SETTING_FIELDS.has(field)) ||
    (tool === 'setup.propose' && field === 'receipt_footer'),
  isKnownField: (field) => SETTING_FIELDS.has(field),
  requiredPermissions: () => ['settings.manage'],
  normalizeEdit(item, field) {
    if (item.before !== undefined && item.before !== null && typeof item.before !== 'string') {
      throw new AiError(400, `Invalid before value for ${field}`);
    }
    const raw = item.after;
    if (raw !== undefined && raw !== null && !isPrimitiveOrNull(raw)) {
      throw new AiError(400, `Invalid after value for ${field}`);
    }
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      throw new AiError(
        400,
        field === 'qr_card_text'
          ? 'QR card text must be a string'
          : 'Receipt footer must be a string',
      );
    }
    const max = field === 'qr_card_text' ? TABLE_QR_LIMITS.text : 1000;
    if (typeof raw === 'string' && raw.length > max) {
      throw new AiError(
        400,
        field === 'qr_card_text'
          ? `QR card text must be at most ${max} characters`
          : 'Receipt footer must be at most 1000 characters',
      );
    }
    return {
      entityId: field,
      before: (item.before as string | null | undefined) ?? null,
      after: raw ?? '',
    };
  },
  assertSafeClaims(change) {
    if (
      containsUnsupportedClaim(String(change.after ?? ''), [
        String(this.current(change).value ?? ''),
      ])
    ) {
      throw new AiError(
        400,
        'Generated text contains an unverified dietary, allergen, nutrition, origin, or health claim',
      );
    }
  },
  current(change) {
    const db = getDatabase();
    if (change.field === 'qr_card_text') {
      const row = db
        .prepare('SELECT updated_at FROM settings WHERE key = ?')
        .get(TABLE_QR_DESIGN_KEY) as { updated_at: string | null } | undefined;
      return { value: readTableQrDesign().footer, updatedAt: row?.updated_at ?? null };
    }
    const row = db
      .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
      .get(RECEIPT_FOOTER_KEY) as { value: string | null; updated_at: string | null } | undefined;
    return { value: row?.value ?? null, updatedAt: row?.updated_at ?? null };
  },
  versionKey: (change) =>
    `setting:${change.field === 'qr_card_text' ? TABLE_QR_DESIGN_KEY : RECEIPT_FOOTER_KEY}`,
  write(change, value, ctx) {
    const db = getDatabase();
    const details = auditSource(ctx).auditDetails;
    if (change.field === 'qr_card_text') {
      const updatedDesign = normalizeTableQrDesign({
        ...readTableQrDesign(),
        footer: String(value ?? ''),
      });
      db.prepare(UPSERT_SQL).run(TABLE_QR_DESIGN_KEY, JSON.stringify(updatedDesign), ctx.timestamp);
      recordAudit({
        db,
        action: 'settings.updated',
        entityId: TABLE_QR_DESIGN_KEY,
        before: { qr_card_text: change.before },
        after: { qr_card_text: updatedDesign.footer },
        details,
        actor: { type: 'staff', id: ctx.userId },
        source: 'ai',
        events: null,
      });
      return { updatedAt: ctx.timestamp };
    }
    db.prepare(UPSERT_SQL).run(RECEIPT_FOOTER_KEY, String(value ?? ''), ctx.timestamp);
    recordAudit({
      db,
      action: 'settings.updated',
      entityId: RECEIPT_FOOTER_KEY,
      before: { value: change.before },
      after: { value: String(value ?? '') },
      details,
      actor: { type: 'staff', id: ctx.userId },
      source: 'ai',
      events: null,
    });
    return { updatedAt: ctx.timestamp };
  },
};
