/** Every API route an agent may reach, how far it may go, and why the others are left out. */
import { isPermissionId, type PermissionId } from '../../../../shared/permissions';
import { MENU_OPERATIONS } from './menu';
import { NOT_OFFERED } from './not-offered';
import { REPORT_OPERATIONS } from './reports';
import { SALES_OPERATIONS } from './sales';
import { STORE_OPERATIONS } from './store';

/**
 * `read` and `write` run at once. `approve` runs after a person agrees in the app.
 * `screen` is only prepared: a person finishes it on the normal screen.
 */
export const OPERATION_CLASSES = ['read', 'write', 'approve', 'screen'] as const;
export type OperationClass = (typeof OPERATION_CLASSES)[number];
export type OperationArea = 'sales' | 'menu' | 'store' | 'reports';

export type Operation = {
  id: string;
  method: string;
  /** Route pattern, such as `/api/products/:id`. */
  path: string;
  area: OperationArea;
  class: OperationClass;
  /** Every one of these is needed. */
  all: readonly PermissionId[];
  /** One of these is needed, when not empty. */
  any: readonly PermissionId[];
  summary: string;
  pathFields: readonly string[];
  body: readonly string[];
  query: readonly string[];
};

const words = (text = ''): string[] => text.split(' ').filter(Boolean);

function permissions(text: string, line: string): PermissionId[] {
  return text
    .split(/[+/]/)
    .filter(Boolean)
    .map((id) => {
      if (!isPermissionId(id)) throw new Error(`Unknown permission ${id} in: ${line}`);
      return id;
    });
}

function parseLine(line: string, area: OperationArea): Operation {
  const [kind = '', id = '', needs = '', summary = '', body, query] = line
    .split('|')
    .map((part) => part.trim());
  const [method = '', route = ''] = id.split(' ');
  if (!(OPERATION_CLASSES as readonly string[]).includes(kind) || !route || !summary || !needs) {
    throw new Error(`Invalid operation: ${line}`);
  }
  const [first = '', second] = needs.split('?');
  const alternatives = second ?? (first.includes('/') ? first : '');
  const path = `/api/${route}`;
  return {
    id: `${method} ${path}`,
    method,
    path,
    area,
    class: kind as OperationClass,
    all: alternatives === first ? [] : permissions(first, line),
    any: permissions(alternatives, line),
    summary,
    pathFields: [...path.matchAll(/:(\w+)/g)].map((match) => match[1] as string),
    body: words(body),
    query: words(query),
  };
}

const parse = (text: string, area: OperationArea): Operation[] =>
  text
    .trim()
    .split('\n')
    .map((line) => parseLine(line, area));

export const OPERATIONS: readonly Operation[] = [
  ...parse(SALES_OPERATIONS, 'sales'),
  ...parse(MENU_OPERATIONS, 'menu'),
  ...parse(STORE_OPERATIONS, 'store'),
  ...parse(REPORT_OPERATIONS, 'reports'),
];

/** Route id to the reason no agent is offered it. */
export const NOT_OFFERED_REASONS: ReadonlyMap<string, string> = new Map(
  Object.entries(NOT_OFFERED).flatMap(([reason, routes]) =>
    routes
      .trim()
      .split('\n')
      .map((line): [string, string] => [line.replace(' ', ' /api/'), reason]),
  ),
);

const byId = new Map(OPERATIONS.map((operation) => [operation.id, operation]));

export function operationById(id: string): Operation | undefined {
  return byId.get(id.trim());
}

const literalCount = (pattern: string): number =>
  pattern.split('/').filter((part) => part && !part.startsWith(':')).length;

const known = [...byId.keys(), ...NOT_OFFERED_REASONS.keys()].map((id) => {
  const [method = '', pattern = ''] = id.split(' ');
  return {
    id,
    method,
    literals: literalCount(pattern),
    match: new RegExp(
      `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:\w+/g, '[^/]+')}/?$`,
      'i',
    ),
  };
});

/**
 * Another route that would answer this concrete path. Express picks the first
 * match, so a value such as `refunds` in `/settings/:key` lands somewhere else.
 */
export function shadowingRoute(operation: Operation, concretePath: string): string | null {
  const own = literalCount(operation.path);
  return (
    known.find(
      (route) =>
        route.id !== operation.id &&
        route.method === operation.method &&
        route.literals >= own &&
        route.match.test(concretePath),
    )?.id ?? null
  );
}

export function mayUse(operation: Operation, held: ReadonlySet<PermissionId>): boolean {
  return (
    operation.all.every((id) => held.has(id)) &&
    (operation.any.length === 0 || operation.any.some((id) => held.has(id)))
  );
}
