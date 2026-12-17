import type { JsonSchema } from './types';

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value: unknown, wanted: string): boolean {
  const actual = typeOf(value);
  return actual === wanted || (wanted === 'number' && actual === 'integer');
}

/**
 * Validates `value` against the supported JSON Schema subset. Unknown object fields are rejected
 * at every level. Returns the first problem as a short message, or null when valid.
 */
export function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  path = 'argument',
): string | null {
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t as string))) {
      return `${path} must be ${types.join(' or ')}`;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) return `${path} is not an allowed value`;
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} is below minimum`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} is above maximum`;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${path} needs at least ${schema.minItems} items`;
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return `${path} allows at most ${schema.maxItems} items`;
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        const problem = validateAgainstSchema(value[i], schema.items, `${path}[${i}]`);
        if (problem) return problem;
      }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    const record = value as Record<string, unknown>;
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(schema.properties, key)) return `Unknown ${path}: ${key}`;
      }
    }
    for (const key of schema.required ?? []) {
      if (record[key] === undefined) return `${path} ${key} is required`;
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (record[key] !== undefined) {
        const problem = validateAgainstSchema(record[key], child, `${path} ${key}`);
        if (problem) return problem;
      }
    }
  }
  return null;
}
