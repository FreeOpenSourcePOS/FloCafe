# FloCafe ordering gateway

The reference gateway for FloCafe online ordering. A FloCafe POS connects **out** to it, and the
gateway serves the store's own domain: it checks the domain, keeps a copy of the menu, and relays
allow-listed requests back over the connection the POS opened. The POS never listens for the internet.

The wire contract is [docs/reference/gateway-protocol.md](../docs/reference/gateway-protocol.md).
This package is MIT licensed, has its own dependencies, and is not part of the desktop app.

## What it does

- Enrolls stores with a one-time **setup code** you give their owners, and issues each a credential.
- Verifies that a store's domain points at it (CNAME and a TXT record) and serves a certificate.
- Holds the last menu each POS sent, and serves it at `GET /api/v1/menu` with `GET /api/v1/status`.
- Serves the **customer ordering page** (`site/`) on each store's domain: `/t/<code>` for a table or
  the counter, `/o/<order>` to follow an order, `/` for the menu alone. Customers see categories,
  photos, variants and add-ons, send an order, follow it, and ask for the waiter or the bill.
- Relays `/api/integrations/v1/*` to the POS when the owner allowed it.
- Passes order submissions, quotes and help requests to the POS, which owns every price and decision.

It stores no customer details and no orders. It keeps one small file, `stores.json`, with each store's
domain, a hash of its credential and the result of the last domain check. In memory only, for 48
hours, it keeps an order's tracking token, its table and its latest status; a table code is kept only
as a SHA-256, so the gateway cannot print or guess one. Product photos are cached in memory (64 MiB).

## Run it

You need Node 22.12 or later, a host name for the gateway (`gateway.example.com`) with DNS pointing at
this machine, and a reverse proxy that terminates TLS.

```sh
cd gateway
npm ci
npm run build
GATEWAY_HOST=gateway.example.com \
GATEWAY_ENROLLMENT_TOKEN="$(openssl rand -hex 24)" \
GATEWAY_TLS_ASK_KEY="$(openssl rand -hex 24)" \
GATEWAY_DATA_DIR=/var/lib/flocafe-gateway \
GATEWAY_TRUST_PROXY=true \
npm start
```

Keep the two secrets in your service manager's environment, not in a repository. Give the enrollment
token to store owners as their setup code; anyone who holds it can enroll or take over a domain.

| Variable                           | Meaning                                                                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_HOST`                     | The gateway's own host name. Required. Store domains CNAME to it.                                                                      |
| `GATEWAY_PORT`                     | Port to listen on. Default `8787`.                                                                                                     |
| `GATEWAY_BIND`                     | Address to listen on. Default `127.0.0.1`, for a proxy on the same machine.                                                            |
| `GATEWAY_DATA_DIR`                 | Where `stores.json` lives. Default `./data`. Keep it private.                                                                          |
| `GATEWAY_ENROLLMENT_TOKEN`         | The setup code, at least 24 characters. Leave it unset to turn enrollment off.                                                         |
| `GATEWAY_TLS_ASK_KEY`              | At least 24 characters. The proxy presents it when it asks whether to issue a certificate. Leave it unset to refuse all such requests. |
| `GATEWAY_TRUST_PROXY`              | `true` when one trusted proxy sets `X-Forwarded-For`. Otherwise the socket address is the client address.                              |
| `GATEWAY_PUBLIC_IPS`               | Comma-separated addresses a store domain may use instead of a CNAME, for example for an apex domain.                                   |
| `GATEWAY_OPEN_ENROLLMENT`          | `true` lets any store enroll with no setup code, on the free plan, three an hour per address. Default off.                             |
| `GATEWAY_FREE_DOMAIN`              | Free names are `<name>-<four characters>.<this>`. You own the wildcard DNS for it. Unset means no free names.                          |
| `GATEWAY_ADMIN_TOKEN`              | At least 24 characters. Lets billing list stores and move one between plans. Unset disables it.                                        |
| `GATEWAY_FREE_ORDERS_PER_HOUR`     | Orders a free store may take an hour. Default 60.                                                                                      |
| `GATEWAY_FREE_REQUESTS_PER_MINUTE` | Requests a free store's domain may serve a minute. Default 600.                                                                        |
| `GATEWAY_MAX_FREE_STORES`          | Free stores allowed. Default 5000.                                                                                                     |
| `GATEWAY_ALLOW_SIMULATOR`          | `true` serves the simulator checkout page. For demos and development only; the page signs with a public secret. Default off.           |
| `GATEWAY_SITE_DIR`                 | Where the ordering page's files are. Default: `site/` beside this package.                                                             |

## Running it for others

[Hosting the ordering gateway](../docs/guides/hosting-the-gateway.md) covers the free and paid plans,
free names, the admin API for billing and what to set up around the process.

## TLS

The gateway speaks plain HTTP on a local port. Put a proxy in front that obtains a certificate for each
store's domain on demand, and only for domains the gateway has verified. With Caddy that is
[`Caddyfile.example`](Caddyfile.example). The `ask` request carries `GATEWAY_TLS_ASK_KEY`, and the
gateway answers `200` only for its own host and for domains whose DNS records it has checked. Do not
expose the gateway's port directly.

## A store's setup

The owner opens Settings → Online ordering in FloCafe and enters the gateway address, their domain
(a subdomain they own, such as `order.mycafe.com`) and the setup code. FloCafe shows the two DNS
records to create. After the owner creates them and chooses **Verify**, the gateway reports the domain
and certificate as ready and starts serving the store.

## Limits

| Limit                                                     | Value                                                                                                                                                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failed credentials or setup codes                         | 10 a minute per client address                                                                                                                                                                            |
| Public requests                                           | 120 a minute per client address (page files and photos: 600)                                                                                                                                              |
| Orders, quotes, help requests                             | 6, 30 and 10 a minute per client address                                                                                                                                                                  |
| One table's orders                                        | one new order every 15 seconds; one help request of a kind a minute                                                                                                                                       |
| Unknown table codes                                       | 30 a minute per client address, then code lookups are refused                                                                                                                                             |
| Order and quote body                                      | 64 KiB, JSON only                                                                                                                                                                                         |
| API requests                                              | 300 a minute per client address; 10 failed authentications a minute stop forwarding                                                                                                                       |
| API request body                                          | 256 KiB                                                                                                                                                                                                   |
| Provider webhook (`POST /webhooks/<provider>/<store id>`) | 64 KiB; stored on disk before `202`, at most 2 MiB and 500 per store and 32 MiB overall (`503` beyond), delivered in order on reconnect; a webhook the POS refuses, or one older than 6 hours, is dropped |
| Frame from a POS                                          | 8 MiB                                                                                                                                                                                                     |
| POS silent                                                | closed after 70 seconds                                                                                                                                                                                   |

The limits are held in memory and reset when the process restarts.

## The ordering page

`site/` holds `index.html`, `order.js`, `order.css` and `i18n/<language>.json`. There is no build step
and no dependency. The page is served with a content policy that allows only its own script and
styles, `Referrer-Policy: no-referrer` and no caching, so a code in a link is not passed on. To change
the wording of a language, edit its JSON file; a language with a missing word shows the English one.
Keep the script small; `npm run test:ordering-page` fails when it grows past 60 KiB.

## Verify

```sh
npm run typecheck
```

The protocol, the gateway and the POS connector are tested together by `npm run test:gateway` in the
repository root, with `npm run test:ordering-page` for the ordering page.
