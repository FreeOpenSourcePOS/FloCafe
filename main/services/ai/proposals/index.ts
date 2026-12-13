import type { AiProposalEntityType } from '../../../../shared/ai';
import { categoryAdapter } from './category';
import { chargeAdapter } from './charge';
import { customerAdapter } from './customer';
import { productAdapter } from './product';
import { settingAdapter } from './setting';
import type { ProposalAdapter } from './types';

const ADAPTERS: Readonly<Record<AiProposalEntityType, ProposalAdapter>> = {
  product: productAdapter,
  setting: settingAdapter,
  category: categoryAdapter,
  customer: customerAdapter,
  charge: chargeAdapter,
};

export function proposalAdapterFor(entityType: unknown): ProposalAdapter | null {
  return typeof entityType === 'string' && Object.hasOwn(ADAPTERS, entityType)
    ? ADAPTERS[entityType as AiProposalEntityType]
    : null;
}

export type { ChangeSnapshot, ProposalAdapter, ProposalValue, WriteContext } from './types';
