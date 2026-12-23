/** The connection to one FloCafe store: its address, its key and its documented operations. */
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

const API_PATH = '/api/integrations/v1';
const TIMEOUT_MS = 30_000;
const DOCUMENT_TTL_MS = 60_000;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function isPrivateHost(host) {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  return isIP(host) === 6 && (host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host));
}

/** Accepts the store's address with or without the API path. */
export function parseStoreUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('FLOCAFE_URL must be a web address, such as http://192.168.1.20:3001');
  }
  if (url.username || url.password) throw new Error('FLOCAFE_URL must not contain a password');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateHost(host))) {
    throw new Error('FLOCAFE_URL must use https, except on this computer or a private network');
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path.endsWith(API_PATH) ? path : `${path}${API_PATH}`}`;
}

/** OpenAPI 3.0 marks null with `nullable`; JSON Schema lists it as a type. */
export function toJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  const { nullable, ...rest } = schema;
  const next = Object.fromEntries(
    Object.entries(rest).map(([name, value]) => [
      name,
      name === 'properties'
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJsonSchema(item)]))
        : toJsonSchema(value),
    ]),
  );
  if (!nullable) return next;
  if (Array.isArray(next.enum)) next.enum = [...next.enum, null];
  return next.type ? { ...next, type: [next.type, 'null'] } : next;
}

const toolName = (method, path) =>
  `${method}_${path
    .replace(/[{}]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')}`;

function toTool(method, path, operation) {
  const parameters = operation.parameters ?? [];
  const inputs = parameters.filter((entry) => entry.in === 'path' || entry.in === 'query');
  const repeatable = parameters.some((entry) => entry.name === 'Idempotency-Key');
  const body = operation.requestBody?.content?.['application/json']?.schema;
  const properties = Object.fromEntries(
    inputs.map((entry) => [entry.name, toJsonSchema(entry.schema)]),
  );
  if (body) properties.body = toJsonSchema(body);
  if (repeatable) {
    properties.repeat_key = {
      type: 'string',
      description: 'Only to retry a change that may not have arrived: the repeat_key it returned',
    };
  }
  const scope = operation['x-required-scope'];
  return {
    method,
    path,
    scope: scope ?? null,
    inputs,
    repeatable,
    definition: {
      name: toolName(method, path),
      description: `${operation.summary}. ${method.toUpperCase()} ${path}`,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties,
        required: [
          ...inputs.filter((entry) => entry.required).map((entry) => entry.name),
          ...(body?.required?.length ? ['body'] : []),
        ],
      },
      annotations: {
        readOnlyHint: method === 'get',
        destructiveHint: method === 'delete',
        idempotentHint: method === 'get',
        openWorldHint: false,
      },
    },
  };
}

export function createStore({ url, key }) {
  const base = parseStoreUrl(url);
  if (!/^[\x21-\x7e]{8,300}$/.test(key ?? '')) {
    throw new Error('FLOCAFE_API_KEY must hold the API key of the store');
  }
  let cached = null;

  async function send(method, path, { body, headers } = {}) {
    let response;
    try {
      response = await fetch(`${base}${path}`, {
        method: method.toUpperCase(),
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect could carry the key to another address.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('The store did not answer. Check that FloCafe is running and reachable.');
    }
    const type = response.headers.get('content-type') ?? '';
    if (type.startsWith('image/')) {
      const data = Buffer.from(await response.arrayBuffer()).toString('base64');
      return { status: response.status, image: { data, mimeType: type.split(';')[0] } };
    }
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      throw new Error(`The address answered ${response.status}, but not as a FloCafe store.`);
    }
  }

  async function tools() {
    if (cached && Date.now() - cached.at < DOCUMENT_TTL_MS) return cached.tools;
    const [document, store] = await Promise.all([
      send('get', '/openapi.json'),
      send('get', '/store'),
    ]);
    for (const reply of [document, store]) {
      if (reply.status !== 200) {
        throw new Error(reply.body?.error?.message ?? `The store answered ${reply.status}`);
      }
    }
    const scopes = new Set(store.body.scopes ?? []);
    const found = new Map();
    for (const [path, operations] of Object.entries(document.body.paths)) {
      if (path === '/openapi.json') continue;
      for (const method of METHODS) {
        if (!operations[method]) continue;
        const tool = toTool(method, path, operations[method]);
        if (tool.scope === null || scopes.has(tool.scope)) found.set(tool.definition.name, tool);
      }
    }
    cached = { at: Date.now(), tools: found };
    return found;
  }

  async function call(name, args = {}) {
    const tool = (await tools()).get(name);
    if (!tool) throw new Error('This key has no such tool. List the tools again.');
    const known = tool.definition.inputSchema.properties;
    const unknown = Object.keys(args).find((entry) => !Object.hasOwn(known, entry));
    if (unknown) throw new Error(`Unknown argument: ${unknown}`);
    const query = new URLSearchParams();
    let { path } = tool;
    for (const input of tool.inputs) {
      const value = args[input.name];
      if (value === undefined || value === null || value === '') {
        if (input.required) throw new Error(`${input.name} is required`);
      } else if (input.in === 'path') {
        const segment = encodeURIComponent(String(value));
        if (/^\.{1,2}$/.test(segment)) throw new Error(`${input.name} is not valid`);
        path = path.replace(`{${input.name}}`, () => segment);
      } else {
        query.set(input.name, String(value));
      }
    }
    const repeatKey = tool.repeatable ? String(args.repeat_key ?? randomUUID()) : null;
    const reply = await send(tool.method, query.size ? `${path}?${query}` : path, {
      body: tool.method === 'get' ? undefined : (args.body ?? {}),
      headers: repeatKey ? { 'Idempotency-Key': repeatKey } : {},
    }).catch((error) => {
      if (repeatKey) error.message += ` Retry with repeat_key ${repeatKey}.`;
      throw error;
    });
    return { ...reply, repeatKey };
  }

  return { tools, call };
}
