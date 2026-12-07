# Hosting the ordering gateway (FloConnect)

How to run the gateway for others: the free hosted instance that FloCafe points at by default, a paid
tier, and a copy that someone hosts for themselves. The wire contract is the
[gateway protocol](../reference/gateway-protocol.md); what the POS does is in
[Cloud integrations](../architecture/cloud-integrations.md#ordering-gateway). The package is
[`gateway/`](../../gateway/README.md), MIT licensed, and not part of the desktop app.

## What runs where

| Host | Runs | Notes |
| --- | --- | --- |
| `blue.flopos.com` | The gateway: POS connections, enrollment, store pages and relay. | FloCafe's default address, `DEFAULT_GATEWAY_URL` in `shared/gateway-protocol.ts`. An owner can enter another public HTTPS address in Settings → Online ordering. |
| `*.order.flopos.com` | Free store names, `<name>-<four characters>.order.flopos.com`. | A wildcard CNAME to `blue.flopos.com`. The gateway treats these names as already verified. |
| `relay.flopos.com` | Telemetry, diagnostics, store registry and everything else FloAdmin does. | Not part of the gateway. The POS settings for it are unchanged. |

The gateway stores no customer orders. On disk it keeps `stores.json` (domains, a hash of each
credential, the plan) plus transient pending payment-provider webhook spool files (see the
[gateway README](../../gateway/README.md#what-it-does)), and in memory only it holds menus, order
tracking for 48 hours, and product photos. Back up `stores.json`; losing it disconnects every store
until its owner enrolls again. Losing memory costs nothing lasting: the POS sends its menu and recent
order statuses again when it reconnects.

## Plans

| | Free | Paid |
| --- | --- | --- |
| How it starts | The owner enrolls with no setup code (open enrollment). | Enrolled with the operator's setup code, or moved by the operator. |
| Address | A free name under `GATEWAY_FREE_DOMAIN`, or their own domain with DNS records. | Their own domain, or a free name. |
| Orders | `GATEWAY_FREE_ORDERS_PER_HOUR` for the whole store (60 by default). | The per-address limits only. |
| Requests | `GATEWAY_FREE_REQUESTS_PER_MINUTE` for the whole store (600 by default). | The per-address limits only. |
| Integration API relay | Off. | On when the owner allows it. |

An open enrollment cannot replace any active enrollment (unverified free claims expire after
24 hours); only the setup code can. See
[Enrollment and credential](../reference/gateway-protocol.md#enrollment-and-credential). A free
store is moved to paid with the admin API; a store saved before plans existed is paid.

```sh
# List stores (no secrets in the answer)
curl -H "Authorization: Bearer $GATEWAY_ADMIN_TOKEN" https://blue.flopos.com/v1/admin/stores
# Move a store to the paid plan
curl -X PUT -H "Authorization: Bearer $GATEWAY_ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"domain":"mycafe.order.flopos.com","plan":"paid"}' https://blue.flopos.com/v1/admin/plan
```

The gateway does not bill anyone. Billing calls the admin API after a payment and again when a
subscription ends. `GATEWAY_ADMIN_TOKEN` and `GATEWAY_ENROLLMENT_TOKEN` are different secrets, at least
24 characters each.

## Settings for the hosted instance

```sh
GATEWAY_HOST=blue.flopos.com
GATEWAY_BIND=127.0.0.1
GATEWAY_PORT=8787
GATEWAY_DATA_DIR=/var/lib/flocafe-gateway
GATEWAY_TRUST_PROXY=true
GATEWAY_ENROLLMENT_TOKEN=...   # the operator's setup code, for paid and custom-domain stores
GATEWAY_TLS_ASK_KEY=...        # shared with the proxy
GATEWAY_ADMIN_TOKEN=...        # for billing
GATEWAY_OPEN_ENROLLMENT=true
GATEWAY_FREE_DOMAIN=order.flopos.com
GATEWAY_MAX_FREE_STORES=5000
```

The full list is in the [gateway README](../../gateway/README.md#run-it).

## DNS and certificates

1. `blue.flopos.com` points at the server.
2. `*.order.flopos.com` is a CNAME to `blue.flopos.com`.
3. The proxy asks the gateway before it issues a certificate for any name
   (`GET /v1/tls/allow`, authenticated with `GATEWAY_TLS_ASK_KEY`). The gateway agrees only for its own
   host and for names it has verified, so the proxy cannot be made to issue certificates for strangers.
   See [`Caddyfile.example`](../../gateway/Caddyfile.example).
4. A store with its own domain creates the CNAME and TXT record that the POS shows, then chooses Verify.

## Running it

- One process holds every connection, so it runs on one machine. Restarting it drops the connections
  and the POS computers reconnect with exponential backoff; the public pages show the last menu from
  the next connection on, so restart outside service hours.
- Rate limits, order tracking and the photo cache are in memory and reset on restart.
- Logs are one JSON line per error and carry no credentials, tokens or customer data. Do not add the
  request URL to them: a table code and an order tracking token are in the path.
- Put nothing else on the gateway's port. Management paths exist only on `GATEWAY_HOST`.
- Update by `git pull`, `npm ci` and `npm run build` in `gateway/`, then restart the service.

## Hosting it yourself

Leave `GATEWAY_OPEN_ENROLLMENT` unset, set the setup code, and give it only to the people who may use
your gateway. Every store you enroll is paid. They enter your address in Settings → Online ordering
instead of the default.

## Before you open it to the public

- The free plan limits are per store, not per customer; tune them against your server.
- Decide who answers for the content of free stores' pages: the pages show only what the owner's POS
  sent, and owners can be disconnected with `DELETE /v1/pos/enrollment` by their credential or by
  removing the record from `stores.json` with the service stopped.
- FloAdmin's own pairing, relay and store pages are not served from here. Anything FloAdmin still
  needs from a gateway store (its online status and plan) comes from the admin API.
