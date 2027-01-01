/** Strict input: a field the API does not define is refused, never ignored. */
import { IntegrationError } from './errors';

export type Input = Record<string, unknown>;

export function objectInput(value: unknown, allowed: readonly string[], field = 'body'): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new IntegrationError(400, 'invalid_request', `${field} must be an object`);
  }
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new IntegrationError(400, 'unknown_field', `Unknown field in ${field}`, {
      fields: unknown.slice(0, 10),
    });
  }
  return value as Input;
}

export function textInput(value: unknown, field: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) {
    throw new IntegrationError(
      400,
      'invalid_request',
      `${field} must be a string of 1 to ${max} characters`,
    );
  }
  return text;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new IntegrationError(
      400,
      'invalid_request',
      `${field} must be one of ${allowed.join(', ')}`,
    );
  }
  return value as T;
}

export function optionalText(value: unknown, field: string, max: number): string | undefined {
  return value === undefined || value === null || value === ''
    ? undefined
    : textInput(value, field, max);
}
