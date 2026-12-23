/** The OpenAPI document is built from the route table, so the two cannot differ. */
import { INTEGRATION_API_BASE, type IntegrationScope } from '../../../shared/integrations';

export type ApiRoute = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  scope: IntegrationScope | null;
  summary: string;
  query?: readonly string[];
  body?: Record<string, object>;
  required?: readonly string[];
  direct?: boolean;
};

const errorResponse = {
  description: 'Refused or failed',
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
};

function operation(route: ApiRoute) {
  const parameters = [
    ...[...route.path.matchAll(/:([A-Za-z_]+)/g)].map(([, name]) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    ...(route.query ?? []).map((name) => ({ name, in: 'query', schema: { type: 'string' } })),
    ...(route.method === 'get' || route.direct
      ? []
      : [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }]),
  ];
  return {
    summary: route.summary,
    ...(route.scope ? { 'x-required-scope': route.scope } : {}),
    parameters,
    ...(route.body
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: route.body,
                  ...(route.required ? { required: route.required } : {}),
                },
              },
            },
          },
        }
      : {}),
    responses: { '2XX': { description: 'Success' }, default: errorResponse },
  };
}

export function buildOpenApi(routes: readonly ApiRoute[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    const path = route.path.replace(/:([A-Za-z_]+)/g, '{$1}');
    paths[path] = { ...paths[path], [route.method]: operation(route) };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'FloCafe integration API', version: '1' },
    servers: [{ url: INTEGRATION_API_BASE }],
    security: [{ apiKey: [] }],
    paths,
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: { type: 'object' },
              },
            },
          },
        },
      },
    },
  };
}
