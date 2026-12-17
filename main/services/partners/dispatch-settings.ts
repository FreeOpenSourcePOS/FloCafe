import { getDatabase, getSettingValue, upsertSettings, withTxn } from '../../db';
import { getConnection } from './connections';
import { PartnerError } from './credentials';

type Db = ReturnType<typeof getDatabase>;

export const DISPATCH_POLICIES = ['manual', 'when_accepted', 'when_ready'] as const;
export type DispatchPolicy = (typeof DISPATCH_POLICIES)[number];

export interface DispatchSettings {
  default_provider: string;
  fallback_provider: string;
  policy: DispatchPolicy;
  /** Lets automatic dispatch send riders for orders not yet paid (cash on delivery). */
  auto_dispatch_unpaid: boolean;
}

const KEYS = {
  default_provider: 'partner_dispatch_default',
  fallback_provider: 'partner_dispatch_fallback',
  policy: 'partner_dispatch_policy',
  auto_dispatch_unpaid: 'partner_dispatch_unpaid',
} as const;

export function readDispatchSettings(): DispatchSettings {
  const read = (key: string) => getSettingValue(key) || '';
  const policy = read(KEYS.policy) as DispatchPolicy;
  return {
    default_provider: read(KEYS.default_provider),
    fallback_provider: read(KEYS.fallback_provider),
    policy: DISPATCH_POLICIES.includes(policy) ? policy : 'manual',
    auto_dispatch_unpaid: read(KEYS.auto_dispatch_unpaid) === '1',
  };
}

function providerInput(db: Db, value: unknown): string {
  if (value === '') return '';
  const connection = typeof value === 'string' ? getConnection(db, value) : null;
  if (!connection?.enabled || !connection.capabilities.outboundDispatch) {
    throw new PartnerError(
      400,
      'Choose a partner that is set up to dispatch riders',
      'invalid_input',
    );
  }
  return connection.provider;
}

/** Saves the fields given; omitted fields keep their value. */
export function saveDispatchSettings(db: Db, input: Record<string, unknown>): DispatchSettings {
  const next = readDispatchSettings();
  // A stored partner that was since disconnected must not block saving the other fields.
  for (const key of ['default_provider', 'fallback_provider'] as const) {
    if (input[key] !== undefined && input[key] !== next[key])
      next[key] = providerInput(db, input[key]);
  }
  if (input.policy !== undefined) {
    if (!DISPATCH_POLICIES.includes(input.policy as DispatchPolicy)) {
      throw new PartnerError(400, 'Unknown dispatch policy', 'invalid_input');
    }
    next.policy = input.policy as DispatchPolicy;
  }
  if (input.auto_dispatch_unpaid !== undefined) {
    next.auto_dispatch_unpaid = input.auto_dispatch_unpaid === true;
  }
  if (next.fallback_provider && next.fallback_provider === next.default_provider) {
    throw new PartnerError(400, 'The fallback must be a different partner', 'invalid_input');
  }
  if (next.policy !== 'manual' && !next.default_provider) {
    throw new PartnerError(400, 'Automatic dispatch needs a default partner', 'invalid_input');
  }
  withTxn(() =>
    upsertSettings({
      [KEYS.default_provider]: next.default_provider,
      [KEYS.fallback_provider]: next.fallback_provider,
      [KEYS.policy]: next.policy,
      [KEYS.auto_dispatch_unpaid]: next.auto_dispatch_unpaid ? '1' : '0',
    }),
  );
  return next;
}
