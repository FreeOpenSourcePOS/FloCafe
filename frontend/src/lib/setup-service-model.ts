import type { OrderTypeId } from '@shared/order-types';
import type { ServiceModel } from '@/store/pos-settings';

export type DineInPay = 'first' | 'after';

/** The store's payment flow follows the order types and when dine-in guests pay. */
export function serviceModelFor(types: readonly OrderTypeId[], dineInPay: DineInPay): ServiceModel {
  if (dineInPay !== 'after' || !types.includes('dine_in')) return 'qsr';
  return types.length === 1 ? 'finedine' : 'hybrid';
}
