import type { PartnerAdapter } from './types';
import { mockAdapter } from './mock-adapter';

const ADAPTERS: Record<string, PartnerAdapter> = { mock: mockAdapter };

/** Only partners with a verified adapter appear here; the rest stay manual-confirm. */
export function adapterFor(provider: string): PartnerAdapter | undefined {
  return ADAPTERS[provider];
}
