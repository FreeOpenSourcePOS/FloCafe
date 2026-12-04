import type { DocElectronico } from './types';

export interface AinnovaAuth {
  basicUser: string;
  basicPass: string;
  wsUser: string;
  wsPass: string;
}

export type AinnovaResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'rejected'; code: string | null; message: string }
  | { kind: 'unavailable'; message: string };

export interface GeneraOk {
  serie: string;
  preimpreso: string;
  autorizacion: string;
  nombre: string;
  direccion: string;
}

const MOTIVO_MAX = 200;
const ALREADY_VOIDED_CODE = '94';

export function parseAinnovaError(text: string): { code: string | null; message: string } {
  const trimmed = text.trim();
  const match = /^(\d+)\s*-\s*([\s\S]*)$/.exec(trimmed);
  return match ? { code: match[1], message: match[2].trim() } : { code: null, message: trimmed };
}

function toHeaderValue(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '?');
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

async function post(
  url: string,
  auth: AinnovaAuth,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AinnovaResult<unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response = await fetch(url, {
      method: 'POST',
      // A redirect would resend the credentials to another endpoint.
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${auth.basicUser}:${auth.basicPass}`).toString('base64')}`,
        Usuario: toHeaderValue(auth.wsUser),
        Clave: toHeaderValue(auth.wsPass),
        ...headers,
      },
      body,
    });
    if (response.status >= 500) {
      return { kind: 'unavailable', message: `Ainnova HTTP ${response.status}` };
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: 'unavailable', message: 'Unreadable Ainnova response' };
    }
    if (!parsed || typeof parsed !== 'object' || !('Resultado' in parsed)) {
      return { kind: 'unavailable', message: 'Unexpected Ainnova response' };
    }
    return { kind: 'ok', value: (parsed as { Resultado: unknown }).Resultado };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      kind: 'unavailable',
      message: signal?.aborted
        ? 'Ainnova request cancelled'
        : aborted
          ? 'Ainnova request timed out'
          : 'Ainnova unreachable',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function rejectionFrom(resultado: unknown): AinnovaResult<never> {
  if (typeof resultado === 'string') {
    const parsed = parseAinnovaError(resultado);
    return parsed.message
      ? { kind: 'rejected', ...parsed }
      : { kind: 'unavailable', message: 'Empty Ainnova result' };
  }
  if (resultado && typeof resultado === 'object' && 'ERROR' in resultado) {
    return { kind: 'rejected', ...parseAinnovaError(str((resultado as { ERROR: unknown }).ERROR)) };
  }
  return { kind: 'unavailable', message: 'Unexpected Ainnova result' };
}

export async function generaDte(
  url: string,
  auth: AinnovaAuth,
  h: { nitEmisor: string; establecimiento: number; tipoDoc: number; maquina: string },
  doc: DocElectronico,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AinnovaResult<GeneraOk>> {
  const res = await post(
    url,
    auth,
    {
      Servicio: 'GeneraDTERest',
      NitEmisor: toHeaderValue(h.nitEmisor),
      Establecimiento: String(h.establecimiento),
      TipoDoc: String(h.tipoDoc),
      Maquina: toHeaderValue(h.maquina || '1'),
      TipoRespuesta: 'R',
    },
    JSON.stringify({ DocElectronico: doc }),
    timeoutMs,
    signal,
  );
  if (res.kind !== 'ok') return res;
  const r = res.value;
  if (
    r &&
    typeof r === 'object' &&
    'NumeroAutorizacion' in r &&
    (r as Record<string, unknown>).NumeroAutorizacion
  ) {
    const o = r as Record<string, unknown>;
    return {
      kind: 'ok',
      value: {
        serie: str(o.Serie),
        preimpreso: str(o.Preimpreso),
        autorizacion: str(o.NumeroAutorizacion),
        nombre: str(o.Nombre),
        direccion: str(o.Direccion),
      },
    };
  }
  return rejectionFrom(r);
}

export async function anulaDte(
  url: string,
  auth: AinnovaAuth,
  p: {
    nitEmisor: string;
    serie: string;
    preimpreso: string;
    nitComprador: string;
    fechaAnulacion: string;
    motivo: string;
  },
  timeoutMs: number,
): Promise<AinnovaResult<true>> {
  const res = await post(
    url,
    auth,
    {
      Servicio: 'AnulaDTE',
      NitEmisor: toHeaderValue(p.nitEmisor),
      Serie: toHeaderValue(p.serie),
      Preimpreso: toHeaderValue(p.preimpreso),
      NitComprador: toHeaderValue(p.nitComprador),
      FechaAnulacion: toHeaderValue(p.fechaAnulacion),
      MotivoAnulacion: toHeaderValue(p.motivo).slice(0, MOTIVO_MAX),
    },
    '',
    timeoutMs,
  );
  if (res.kind !== 'ok') return res;
  const r = res.value;
  if (typeof r === 'string' && r.includes('DOCUMENTO ANULADO') && !/^\s*\d+\s*-/.test(r)) {
    return { kind: 'ok', value: true };
  }
  const rejection = rejectionFrom(r);
  if (rejection.kind === 'rejected' && rejection.code === ALREADY_VOIDED_CODE) {
    return { kind: 'ok', value: true };
  }
  return rejection;
}
