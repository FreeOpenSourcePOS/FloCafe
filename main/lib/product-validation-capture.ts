import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';

export function captureProductValidation(
  capturePoint: 'fc.backend.product.create.validation' | 'fc.backend.product.update.validation',
  validationCode:
    | 'required_fields'
    | 'numeric_fields'
    | 'weighted_fields'
    | 'cashback_invalid'
    | 'tax_behavior_invalid'
    | 'tax_category_invalid'
    | 'image_url_invalid'
    | 'inventory_link_invalid'
    | 'category_invalid'
    | 'dietary_tags_invalid'
    | 'variants_invalid'
    | 'barcode_conflict'
    | 'addon_groups_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: capturePoint,
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change product validation responses.
  }
}

export function captureProductStockValidation(
  validationCode: 'action_required' | 'action_invalid' | 'quantity_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.product.stock.validation',
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change stock validation responses.
  }
}
