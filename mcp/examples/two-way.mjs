/**
 * Sample two-way integration, for Node.js 20 or later with no dependencies.
 *
 *   Website to FloCafe: POST /orders here creates the order in the store.
 *   FloCafe to website: a signed webhook, then a read, keeps `orders` up to date.
 *
 * Environment: FLOCAFE_URL (ends in /api/integrations/v1), FLOCAFE_API_KEY,
 * FLOCAFE_WEBHOOK_SECRET, WEBSITE_ORDER_TOKEN, PORT (8787). Put it behind public https.
 * Your website sends WEBSITE_ORDER_TOKEN as a bearer token, so visitors cannot order directly.
 * This sample keeps its data in memory.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const {
  FLOCAFE_URL,
  FLOCAFE_API_KEY,
  FLOCAFE_WEBHOOK_SECRET,
  WEBSITE_ORDER_TOKEN,
  PORT = '8787',
} = process.env;
if (!FLOCAFE_URL || !FLOCAFE_API_KEY || !FLOCAFE_WEBHOOK_SECRET || !WEBSITE_ORDER_TOKEN) {
  console.error('Set FLOCAFE_URL, FLOCAFE_API_KEY, FLOCAFE_WEBHOOK_SECRET and WEBSITE_ORDER_TOKEN');
  process.exit(1);
}
const MAX_BODY_BYTES = 256 * 1024;
const REPLAY_WINDOW_SECONDS = 300;

/** Website order id to what the store last said about it. */
const orders = new Map();
const seenEvents = new Set();
let lastSeq = 0;

async function flocafe(method, path, { body, repeatKey } = {}) {
  const response = await fetch(`${FLOCAFE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${FLOCAFE_API_KEY}`,
      'Content-Type': 'application/json',
      ...(repeatKey ? { 'Idempotency-Key': repeatKey } : {}),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error?.code ?? `store answered ${response.status}`);
  return reply;
}

function same(given, expected) {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const isFromWebsite = (headers) =>
  same(String(headers.authorization ?? ''), `Bearer ${WEBSITE_ORDER_TOKEN}`);

function isFromStore(headers, rawBody) {
  const time = String(headers['x-flo-timestamp'] ?? '');
  if (!(Math.abs(Date.now() / 1000 - Number(time)) < REPLAY_WINDOW_SECONDS)) return false;
  const hmac = createHmac('sha256', FLOCAFE_WEBHOOK_SECRET).update(`${time}.${rawBody}`);
  return same(String(headers['x-flo-signature'] ?? ''), `v1=${hmac.digest('hex')}`);
}

async function refresh(storeOrderId) {
  const { order } = await flocafe('GET', `/orders/${encodeURIComponent(storeOrderId)}`);
  if (order.external_order_id) {
    orders.set(order.external_order_id, { id: order.id, status: order.status });
  }
}

async function handleEvent(event) {
  if (seenEvents.has(event.id)) return;
  if (event.data?.check_code) {
    await flocafe('POST', '/connection-checks', { body: { code: event.data.check_code } });
  } else if (event.data?.entity_type === 'order') {
    // Events hold ids only, so read the order. The order of arrival then does not matter.
    await refresh(event.data.entity_id);
  }
  seenEvents.add(event.id);
}

/** Picks up anything missed while this program was not running. */
async function catchUp() {
  for (;;) {
    const page = await flocafe('GET', `/events?after=${lastSeq}&limit=100`);
    for (const event of page.data) await handleEvent(event);
    lastSeq = page.next_after ?? lastSeq;
    if (!page.has_more) return;
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = createServer(async (req, res) => {
  const answer = (status, body) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body ?? {}));
  try {
    const isOrder = req.url === '/orders' || req.url?.startsWith('/orders/');
    if (isOrder && !isFromWebsite(req.headers)) return answer(401);
    const raw = await readBody(req);
    if (raw === null) return res.writeHead(413, { Connection: 'close' }).end();
    if (req.method === 'POST' && req.url === '/flocafe') {
      if (!isFromStore(req.headers, raw)) return answer(401);
      // Answer first: the store waits 10 seconds and retries later.
      answer(200);
      await handleEvent(JSON.parse(raw)).catch((error) => console.error(error.message));
    } else if (req.method === 'POST' && req.url === '/orders') {
      const { website_order_id: websiteId, items } = JSON.parse(raw);
      const { order } = await flocafe('POST', '/orders', {
        body: { type: 'takeaway', external_order_id: websiteId, items },
        // The same website order always uses the same key, so a retry cannot order twice.
        repeatKey: `website-order-${websiteId}`,
      });
      orders.set(websiteId, { id: order.id, status: order.status });
      answer(201, orders.get(websiteId));
    } else if (req.method === 'GET' && req.url?.startsWith('/orders/')) {
      const found = orders.get(decodeURIComponent(req.url.slice('/orders/'.length)));
      answer(found ? 200 : 404, found);
    } else {
      answer(404);
    }
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent) answer(502, { error: error.message });
  }
});

await catchUp();
server.listen(Number(PORT), () => console.log(`Listening on port ${PORT}`));
