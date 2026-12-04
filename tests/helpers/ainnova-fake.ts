import type http from 'node:http';

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/** Parses Ainnova's single PARAMETROS header (`<Servicio>…</Servicio>…`) into lowercase keys. */
export function parseAinnovaParams(raw: unknown): Record<string, string> {
  const params: Record<string, string> = {};
  const text = typeof raw === 'string' ? raw : '';
  for (const match of text.matchAll(/<([A-Za-z]+)>([^<]*)<\/\1>/g)) {
    params[match[1].toLowerCase()] = match[2].replace(/&(lt|gt|amp);/g, (e) => ENTITIES[e]);
  }
  return params;
}

/** Request headers with the PARAMETROS entries spread in, so fakes can read `headers.servicio`. */
export function withAinnovaParams(
  headers: http.IncomingHttpHeaders,
): http.IncomingHttpHeaders & Record<string, string> {
  return { ...headers, ...parseAinnovaParams(headers.parametros) };
}
