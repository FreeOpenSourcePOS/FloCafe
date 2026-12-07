/**
 * Shared wire contracts for operation-failure correlation IDs and closed enum
 * vocabularies exchanged between the frontend renderer and Express backend.
 */

export const OPERATION_REFERENCE_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isOperationReference(value: unknown): value is string {
  return typeof value === 'string' && OPERATION_REFERENCE_V4.test(value);
}

export const NETWORK_FAILURE_CLASSES = [
  'timeout',
  'dns',
  'connection_refused',
  'connection_reset',
  'aborted',
  'offline',
  'unreachable',
  'invalid_response',
  'unknown',
] as const;

export type NetworkFailureClass = (typeof NETWORK_FAILURE_CLASSES)[number];

export const PRINT_FAILURE_CLASSES = [
  'not_configured',
  'offline',
  'needs_attention',
  'queue_unavailable',
  'spooler_error',
  'driver_error',
  'permission_denied',
  'timeout',
  'write_error',
  'unsupported',
  'unknown',
] as const;

export type PrintFailureClass = (typeof PRINT_FAILURE_CLASSES)[number];

export const PRINT_CONNECTION_TYPES = ['network', 'usb', 'webusb', 'unknown'] as const;

export type PrintConnectionType = (typeof PRINT_CONNECTION_TYPES)[number];
