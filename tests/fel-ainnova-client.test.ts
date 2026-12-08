/**
 * Ainnova REST client against a local fake server (no real credentials).
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/fel-ainnova-client.test.ts
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import { withAinnovaParams } from './helpers/ainnova-fake';
import {
  anulaDte,
  generaDte,
  parseAinnovaError,
  type AinnovaAuth,
} from '../main/services/fel/ainnova-client';
import type { DocElectronico } from '../main/services/fel/types';

const auth: AinnovaAuth = {
  basicUser: 'basic-u',
  basicPass: 'basic-p',
  wsUser: 'ws-u',
  wsPass: 'ws-p',
};
const header = { nitEmisor: '1234567', establecimiento: 1, tipoDoc: 1, maquina: '1' };
const doc = {
  Encabezado: { InfoDoc: { Referencia: 'FC-abc12345-7-0' } },
  Detalles: { Productos: [{ Descripcion: 'Té café ñandú €' }] },
} as unknown as DocElectronico;
const anulaParams = {
  nitEmisor: '1234567',
  serie: 'S1',
  preimpreso: '99',
  nitComprador: 'CF',
  fechaAnulacion: '20250717',
  motivo: 'Error de captura',
};

interface Captured {
  headers: http.IncomingHttpHeaders;
  body: string;
}
let captured: Captured | null = null;
let respond: (res: http.ServerResponse) => void = () => undefined;

function json(res: http.ServerResponse, payload: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    captured = { headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
    respond(res);
  });
});

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/fel`;
  const okBody = {
    Resultado: {
      Serie: 'dbb51ae2',
      Preimpreso: '979518519',
      Nombre: 'JUAN PEREZ',
      Direccion: 'Ciudad',
      NumeroAutorizacion: 'auth-1',
    },
  };

  respond = (res) => json(res, okBody);
  const ok = await generaDte(url, auth, header, doc, 2000);
  const raw = captured!.headers;
  assertEqualOrThrow(
    raw.parametros,
    '<Servicio>GeneraDTERest</Servicio><Usuario>ws-u</Usuario><Clave>ws-p</Clave><TipoDoc>1</TipoDoc>' +
      '<NitEmisor>1234567</NitEmisor><Establecimiento>1</Establecimiento>' +
      '<Referencia>FC-abc12345-7-0</Referencia><Maquina>1</Maquina><TipoRespuesta>R</TipoRespuesta>' +
      '<OPCION>GeneraDTE</OPCION>',
    'all service parameters travel in the single PARAMETROS header',
  );
  for (const name of ['servicio', 'usuario', 'clave', 'nitemisor']) {
    assertEqualOrThrow(raw[name], undefined, `no separate ${name} header`);
  }
  const h = withAinnovaParams(raw);
  assertEqualOrThrow(
    h.authorization,
    `Basic ${Buffer.from('basic-u:basic-p').toString('base64')}`,
    'basic auth header',
  );
  assertEqualOrThrow(h.servicio, 'GeneraDTERest', 'Servicio header');
  assertEqualOrThrow(h.tiporespuesta, 'R', 'TipoRespuesta header');
  assertEqualOrThrow(h.usuario, 'ws-u', 'Usuario header');
  assertEqualOrThrow(h.clave, 'ws-p', 'Clave header');
  assertEqualOrThrow(h.nitemisor, '1234567', 'NitEmisor header');
  assertEqualOrThrow(h.establecimiento, '1', 'Establecimiento header');
  assertEqualOrThrow(h.tipodoc, '1', 'TipoDoc header');
  assertEqualOrThrow(h.maquina, '1', 'Maquina header');
  assertEqualOrThrow(
    String(h['content-type']).startsWith('text/plain'),
    true,
    'raw text content type, as Ainnova documents for the body',
  );
  assertEqualOrThrow(
    JSON.stringify(JSON.parse(captured!.body)),
    JSON.stringify({ DocElectronico: doc }),
    'body is the document',
  );
  assertOrThrow(
    [...Buffer.from(captured!.body, 'utf8')].every((byte) => byte < 0x80),
    'body is pure ASCII: Ainnova reads it as Latin-1, so accents travel as JSON escapes',
  );
  assertOrThrow(captured!.body.includes('T\\u00e9'), 'é is sent as a \\u00e9 escape');
  assertEqualOrThrow(
    JSON.stringify(ok),
    JSON.stringify({
      kind: 'ok',
      value: {
        serie: 'dbb51ae2',
        preimpreso: '979518519',
        autorizacion: 'auth-1',
        nombre: 'JUAN PEREZ',
        direccion: 'Ciudad',
      },
    }),
    '200 Resultado object is ok',
  );

  const answerFor = async (referencia: string) => {
    respond = (res) => json(res, { Resultado: { ...okBody.Resultado, Referencia: referencia } });
    return generaDte(url, auth, header, doc, 2000);
  };
  assertEqualOrThrow(
    (await answerFor(' FC-abc12345-7-0 ')).kind,
    'ok',
    'an answer for the Referencia sent is ok',
  );
  assertEqualOrThrow(
    JSON.stringify(await answerFor('FC-abc12345-8-0')),
    JSON.stringify({ kind: 'unavailable', message: 'Ainnova answered for a different document' }),
    "another document's answer is never taken as this one's certification",
  );

  respond = (res) => json(res, { Resultado: '\n82-ERROR CALCULO DE IMPORTE BRUTO INCORRECTO\n' });
  const rej = await generaDte(url, auth, header, doc, 2000);
  assertOrThrow(rej.kind === 'rejected', 'error string is rejected');
  if (rej.kind === 'rejected') {
    assertEqualOrThrow(rej.code, '82', 'code parsed');
    assertEqualOrThrow(rej.message, 'ERROR CALCULO DE IMPORTE BRUTO INCORRECTO', 'message parsed');
  }

  respond = (res) => json(res, { Resultado: '\n82-ERROR\n' }, 500);
  assertEqualOrThrow(
    (await generaDte(url, auth, header, doc, 2000)).kind,
    'unavailable',
    '500 is unavailable',
  );

  respond = (res) => json(res, okBody, 400);
  assertEqualOrThrow(
    (await generaDte(url, auth, header, doc, 2000)).kind,
    'ok',
    'status code is not trusted',
  );

  respond = (res) =>
    json(res, { Resultado: { ERROR: 'NO EXISTE EL DOCUMENTO QUE SE DESEA ANULAR' } });
  const anuRej = await anulaDte(url, auth, anulaParams, 2000);
  assertOrThrow(anuRej.kind === 'rejected', 'anula ERROR object is rejected');
  assertEqualOrThrow(
    captured!.headers.parametros,
    '<Servicio>AnulaDTE</Servicio><Usuario>ws-u</Usuario><Clave>ws-p</Clave><NitEmisor>1234567</NitEmisor>' +
      '<Serie>S1</Serie><Preimpreso>99</Preimpreso><NitComprador>CF</NitComprador>' +
      '<FechaAnulacion>20250717</FechaAnulacion><MotivoAnulacion>Error de captura</MotivoAnulacion>',
    'anula parameters travel in the single PARAMETROS header',
  );
  assertEqualOrThrow(
    withAinnovaParams(captured!.headers).servicio,
    'AnulaDTE',
    'anula Servicio header',
  );
  assertEqualOrThrow(withAinnovaParams(captured!.headers).serie, 'S1', 'Serie header');
  assertEqualOrThrow(withAinnovaParams(captured!.headers).preimpreso, '99', 'Preimpreso header');
  assertEqualOrThrow(
    withAinnovaParams(captured!.headers).nitcomprador,
    'CF',
    'NitComprador header',
  );
  assertEqualOrThrow(
    withAinnovaParams(captured!.headers).fechaanulacion,
    '20250717',
    'FechaAnulacion header',
  );

  respond = (res) => json(res, { Resultado: '\nDOCUMENTO ANULADO\n' });
  assertEqualOrThrow(
    JSON.stringify(await anulaDte(url, auth, anulaParams, 2000)),
    JSON.stringify({ kind: 'ok', value: true }),
    'DOCUMENTO ANULADO is ok',
  );

  // What the test environment really answers, both on the first void and on a repeat.
  respond = (res) =>
    json(res, {
      Resultado: {
        Estado: 'ANULADO',
        Emisor: '1234567',
        Comprador: 'CF',
        Serie: 'S1',
        Preimpreso: '99',
      },
    });
  assertEqualOrThrow(
    JSON.stringify(await anulaDte(url, auth, anulaParams, 2000)),
    JSON.stringify({ kind: 'ok', value: true }),
    'Resultado object with Estado ANULADO is ok',
  );
  respond = (res) =>
    json(res, { Resultado: { Estado: 'ANULADO', Serie: 'OTRA', Preimpreso: '99' } });
  assertEqualOrThrow(
    (await anulaDte(url, auth, anulaParams, 2000)).kind,
    'unavailable',
    'ANULADO for a different document is not taken as success',
  );
  respond = (res) => json(res, { Resultado: { Estado: 'VIGENTE', Serie: 'S1', Preimpreso: '99' } });
  assertOrThrow(
    (await anulaDte(url, auth, anulaParams, 2000)).kind !== 'ok',
    'any other Estado is not a void',
  );

  respond = (res) => json(res, { Resultado: '\n94-DOCUMENTO ANULADO PREVIAMENTE\n' });
  assertEqualOrThrow(
    (await anulaDte(url, auth, anulaParams, 2000)).kind,
    'ok',
    'error 94 is idempotent ok',
  );

  respond = (res) => json(res, { Resultado: '\n47-ANULACION DEBE SER DEL MISMO MES\n' });
  const r47 = await anulaDte(url, auth, anulaParams, 2000);
  assertOrThrow(r47.kind === 'rejected' && r47.code === '47', 'other anula errors are rejected');

  respond = () => undefined;
  const started = Date.now();
  const timedOut = await generaDte(url, auth, header, doc, 200);
  assertEqualOrThrow(timedOut.kind, 'unavailable', 'timeout is unavailable');
  assertOrThrow(Date.now() - started < 2000, 'timeout fires promptly');
  server.closeAllConnections();

  respond = (res) => {
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('Bad Gateway');
  };
  assertEqualOrThrow(
    (await generaDte(url, auth, header, doc, 2000)).kind,
    'unavailable',
    '502 is unavailable',
  );

  respond = (res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>Login</body></html>');
  };
  assertEqualOrThrow(
    (await generaDte(url, auth, header, doc, 2000)).kind,
    'unavailable',
    'HTML is unavailable',
  );
  assertEqualOrThrow(
    (await anulaDte(url, auth, anulaParams, 2000)).kind,
    'unavailable',
    'HTML anula unavailable',
  );

  let redirectedHits = 0;
  respond = (res) => {
    redirectedHits += 1;
    res.writeHead(307, { Location: `${url}?moved=1` });
    res.end();
  };
  const redirected = await generaDte(url, auth, header, doc, 2000);
  assertEqualOrThrow(redirected.kind, 'unavailable', 'a redirect is unavailable');
  assertEqualOrThrow(redirectedHits, 1, 'the redirect is not followed');
  const redirectedVoid = await anulaDte(url, auth, anulaParams, 2000);
  assertEqualOrThrow(redirectedVoid.kind, 'unavailable', 'a redirected void is unavailable');

  respond = (res) => json(res, { Resultado: '\nDOCUMENTO ANULADO\n' });
  await anulaDte(url, auth, { ...anulaParams, motivo: 'á'.repeat(300) }, 2000);
  const motivo = String(withAinnovaParams(captured!.headers).motivoanulacion);
  assertEqualOrThrow(motivo.length, 200, 'motivo truncated to 200');
  assertEqualOrThrow(motivo, 'a'.repeat(200), 'motivo accents stripped');

  assertEqualOrThrow(parseAinnovaError('\n82-ERROR X\n').code, '82', 'parse code');
  assertEqualOrThrow(parseAinnovaError('algo raro').code, null, 'no code');
  assertEqualOrThrow(parseAinnovaError('algo raro').message, 'algo raro', 'no code message');

  await new Promise<void>((resolve) => server.close(() => resolve()));
  const refused = await generaDte(url, auth, header, doc, 2000);
  assertEqualOrThrow(refused.kind, 'unavailable', 'connection refused is unavailable');
}

main()
  .then(() => {
    console.log('fel-ainnova-client: all assertions passed');
  })
  .catch((error) => {
    console.error(error);
    server.closeAllConnections();
    server.close();
    process.exit(1);
  });
