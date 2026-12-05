# Ordering gateway protocol

How a POS and an ordering gateway talk. The POS never listens for the internet: it dials out to a
gateway, which serves the store's own domain, holds a copy of the menu and passes customer requests
back over the connection it opened. The reference gateway is in [`gateway/`](../../gateway/README.md); the POS side
is `main/services/gateway/`; the shared types are
[`shared/gateway-protocol.ts`](../../shared/gateway-protocol.ts). For the surrounding behaviour
(Offline mode, Demo mode, restore) see [Cloud integrations](../architecture/cloud-integrations.md#ordering-gateway).
The phone link for live reports is a separate connection with its own server, described in the
[FloConnect protocol](connect-protocol.md).

## Roles

| Party   | Does                                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POS     | Holds the one WebSocket, owns every order, price and menu rule, and answers the gateway's requests from an allow-list. Nothing on the POS accepts a connection from the internet.     |
| Gateway | Authenticates the POS, checks the store's domain, serves the public paths, keeps the last menu the POS sent, and relays requests to the POS. It never prices an order or decides one. |

The gateway is trusted to carry orders, not to decide them. A submitted order only reaches the
[order inbox](../architecture/order-lifecycle.md#channel-orders), where prices, availability, stock and
add-on rules are checked again when staff accept it.

## Enrollment and credential

The operator of a gateway sets `GATEWAY_ENROLLMENT_TOKEN`. The owner enters it once as the setup
code, together with the gateway address and a domain. A gateway that sets `GATEWAY_OPEN_ENROLLMENT`
also enrolls a store that sends no setup code, on the **free** plan; a store enrolled with the setup
code is **paid**.

1. The POS sends `POST /v1/enroll` with the setup code, if it has one, as a bearer token and
   `{ "domain", "name" }`. `domain` may be left out when the gateway offers free names, and `name` is
   the store's name, from which the gateway makes `<name>-<four characters>.<free domain>`.
2. The gateway answers `201` with `store_id`, `domain`, `plan`, a `credential` and the DNS records to create (a free
   name needs none). The
   credential is `flo_gw_<store_id>_<secret>`, where `store_id` is 16 hex characters and the secret is
   43 base64url characters. It is shown once. The gateway keeps only its SHA-256.
3. The POS stores the credential in Electron `safeStorage` and the other facts in settings. The setup
   code is not stored.

Enrolling a domain that is already enrolled replaces the earlier enrollment when the setup code is
used, because the setup code is the operator's authority. Without it, active enrollments answer
`409` `domain_taken`, while unverified free claims expire after 24 hours. A domain must be a
lowercase host name of at least two labels. IP addresses, ports, paths, credentials, the gateway's
own host (and subdomains/parents of it), and explicitly named free-domain hosts (apex, subdomains,
or parents of `GATEWAY_FREE_DOMAIN`) are refused. International names are converted to punycode.

Comparing a credential or setup code never depends on how many characters match.

## Management requests

These go to the gateway's own host, `GATEWAY_HOST`. On any other host they answer `404`.

| Request                          | Auth                                   | Answer                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/enroll`                | setup code, or none on an open gateway | `201` `{ store_id, domain, plan, credential, dns }`; `400` `invalid_domain` or `domain_required`; `401` `invalid_setup_code`; `409` `domain_taken`; `429`; `503` `enrollment_disabled` or `gateway_full` |
| `GET /v1/pos/status`             | credential                             | `{ domain, plan, dns, tls, connected, last_seen, checked_at, detail }`                                                                                                                                   |
| `POST /v1/pos/verify`            | credential                             | Runs the domain checks and answers like status. `429` `verify_too_soon`; `503` `gateway_full`                                                                                                            |
| `DELETE /v1/pos/enrollment`      | credential                             | `{ revoked: true }`. Closes the connection and forgets the store.                                                                                                                                        |
| `GET /v1/tls/allow?domain=&key=` | `GATEWAY_TLS_ASK_KEY`                  | `200` when the domain is verified or is the gateway's own host, else `403`. For the TLS proxy's on-demand certificate check.                                                                             |
| `GET /v1/admin/stores`           | `GATEWAY_ADMIN_TOKEN`                  | `{ stores }`: domain, plan, checks, whether connected. No secrets.                                                                                                                                       |
| `PUT /v1/admin/plan`             | `GATEWAY_ADMIN_TOKEN`                  | Body `{ domain, plan }`, `plan` being `free` or `paid`.                                                                                                                                                  |
| `GET /healthz`                   | none                                   | `{ ok: true }`                                                                                                                                                                                           |

`dns` and `tls` are `unknown`, `pending`, `ok` or `failed`. The gateway is the authority on both.

**Domain checks.** The domain is `ok` when it has a CNAME to the gateway host (or an address listed in
`GATEWAY_PUBLIC_IPS`) and a TXT record at `_flo-verify.<domain>` equal to `flo-verify=<token>`. The
TLS check opens a real TLS connection to the domain and needs a trusted certificate. `detail` is
`no_records`, `cname_missing`, `txt_missing` or `tls_pending`.

A free store may not use the integration API relay, and is held to `GATEWAY_FREE_ORDERS_PER_HOUR`
orders an hour and `GATEWAY_FREE_REQUESTS_PER_MINUTE` requests a minute for the whole store (`429`
`plan_limit`). Three enrollments an hour are accepted without a setup code from one address.

Failed credentials and setup codes are limited to 10 per minute for each client address, and a client
over the limit is refused even with a correct code.

## The connection

`GET /v1/pos/connect` on the gateway host, upgraded to a WebSocket with
`Authorization: Bearer <credential>`. A refused credential answers `401`. A second connection for a
store replaces the first. Frames are JSON text, at most 8 MiB.

Every frame has `v: 1`. A request has an `id` and a `type`:

```json
{ "v": 1, "id": "7b0f…", "type": "order.quote", "payload": {} }
```

Each request is answered by one reply with the request's `id` in `re`:

```json
{ "v": 1, "type": "reply", "re": "7b0f…", "ok": true, "payload": { } }
{ "v": 1, "type": "reply", "re": "7b0f…", "ok": false, "error": { "code": "…", "message": "…", "status": 409 } }
```

A frame that is not valid JSON, has another `v`, or lacks `id` and `type` closes the connection with
code `1008`. An unknown `type` is answered with error `unknown_type`.

The gateway pings the POS every 25 seconds and closes a connection silent for 70 seconds. The POS
closes a connection it has heard nothing from for 70 seconds and reconnects with exponential backoff
(2 s to 2 minutes, with jitter). After the machine sleeps it drops the connection and dials again at
once. A refused credential waits the longest delay before it tries again. Nothing connects while
Offline mode or Demo mode is on, or before the owner has enrolled.

### Messages the POS sends

| Type            | Payload                                                                                                   | Reply                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `hello`         | `protocol`, `app_version`, `capabilities` (`orders`, and `api` when the owner allowed it), `menu_version` | `protocol`, `domain`, `resync`, `server_time`. `resync` asks the POS to send a full snapshot. |
| `menu.snapshot` | `version`, `menu`                                                                                         | `ok`                                                                                          |
| `menu.delta`    | `base_version`, `version`, optional `store`, `changes`                                                    | `ok`, or `base_mismatch` (send a snapshot) or `invalid_payload`                               |
| `store.status`  | `accepting`, `paused`                                                                                     | `ok`                                                                                          |
| `order.status`  | `gateway_order_id`, `status`, `reason`, `display_number`, `order_number`, `updated_at`                    | `ok`                                                                                          |

After `hello` the POS sends a snapshot when asked to or when it has none, then `store.status`, then
the status of every gateway order from the last 48 hours that the gateway has not acknowledged.

**The menu.** `menu` is `{ store, categories, products, addon_groups, tables }` as typed in
`PublicMenu`. It holds what a customer may see: names, descriptions, prices, variants, add-on groups
with their selection rules (including each add-on's `max_quantity`, `null` when unlimited), availability, whether a product has a photo (and the `image_version` that
changes with it), and table labels. It never holds costs, stock counts, SKUs, barcodes, staff or
customers. Each table the customer may order for carries `token_hash`, the SHA-256 of its code's token
(`null` while the code is off), and the store carries `counter_token_hash` and `ordering`: whether the
page takes orders or only shows the menu, the owner's payment note, which help buttons are shown, and
whether a name or phone number is asked. The POS keeps the tokens; the gateway holds only hashes. Products that are archived, inactive or
in an inactive category are left out; a product whose tracked stock has run out is listed as
unavailable. A `menu.delta` names, for each changed collection, the entries to set, the ids to drop
and the final order of ids. The POS sends a delta only for changes it has seen since the last version
the gateway acknowledged, and rebuilds the menu at most every two seconds after a change and every
five minutes regardless.

**Order status.** `status` is `received`, `accepted`, `preparing`, `ready`, `completed`, `rejected`,
`expired` or `cancelled`. `reason` is one of the fixed reject reasons, never free text. The gateway
learns nothing about the customer from it.

### Messages the gateway sends

| Type              | Payload                                                                                                                                                                                              | Reply                                                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order.submit`    | an order: `gateway_order_id`, `source`, `order_type`, `table_id`, `customer`, `note`, `items`, optional `payment_intent` (`pay_later` or `pay_now`) and, with `pay_now`, optional `manual_method_id` | `{ status, duplicate }` once the order is written to the inbox, plus `checkout_url` and `expires_at` for a provider checkout or `manual_payment` for a Manual-confirm method |
| `order.quote`     | `order_type`, `items`                                                                                                                                                                                | `{ currency, fraction_digits, subtotal, tax, total, lines }`                                                                                                                 |
| `api.request`     | `method`, `path`, `query`, `headers`, `body_base64`, optional `client_id`                                                                                                                            | `{ status, headers, body_base64 }`                                                                                                                                           |
| `payment.claim`   | `gateway_order_id`, `reference`                                                                                                                                                                      | `{ claimed, reference, expires_at }`; refusals `invalid_reference`, `unknown_order`, `payment_not_open`, `reference_already_sent`, `reference_in_use`                        |
| `webhook.forward` | `provider_id`, `body_base64`, `headers` (the raw provider webhook)                                                                                                                                   | `{ duplicate, status }` after the POS verifies the signature and re-fetches the payment                                                                                      |
| `table.assist`    | `request_id`, `kind` (`call_waiter` or `request_bill`), `table_id`                                                                                                                                   | `{ duplicate }`; refusals `assist_disabled`, `table_unavailable`, `inbox_full`                                                                                               |
| `image.get`       | `product_id`, `version`                                                                                                                                                                              | `{ version, content_type, data_base64 }`: a photo of at most 400 KiB as `webp`, `png` or `jpeg`; `404` `not_found`                                                           |
| `ping`            | `{}`                                                                                                                                                                                                 | `{}`                                                                                                                                                                         |

**Submitting.** The POS replies only after the order is durably in the inbox. The same
`gateway_order_id` always returns the order already held with `duplicate: true`, so a resend after a
lost reply makes no second order. `source` must be `qr` or `orderflow:<name>`. `order.submit` rejects
unknown fields and any price: lines name products, variants and add-ons by id and a quantity, and the
POS prices them. Refusals carry the inbox error codes (`ordering_paused`, `table_unavailable`,
`table_busy`, `inbox_full`, `product_unavailable`, `invalid_items` and others) with an HTTP-style
`status`.

**Orders from the page.** The gateway sends them as `source` `qr`. A table code makes a `dine_in` order
for that table; the counter code makes a `takeaway` order and must carry a name (and a phone number
when the owner asks for one). The POS refuses a `qr` order when the code is off, the page is menu-only,
ordering is paused, or the table is not available, with `ordering_unavailable`, `ordering_paused`,
`table_unavailable` or `contact_required`.

**Provider checkout.** With `payment_intent` `pay_now` and no `manual_method_id` the POS creates a hosted
checkout for the amount it computed and answers with `checkout_url` and `expires_at`; the customer
page redirects to it. The gateway serves `POST /webhooks/<provider>/<store id>` on a store's domain,
accepts only a provider id from the registry's automated providers (and the simulator), stores the raw
body and headers (at most 64 KiB) in the gateway's data directory, and only then answers `202`.
Each store holds at most 2 MiB and 500 entries, the gateway 32 MiB; beyond that the answer is `503`
before the body is read. One delivery loop per store sends them in order as `webhook.forward` whenever
the POS is connected. An entry is removed after the POS accepts it or refuses it with a `4xx` (bad
signature, unknown reference); an offline POS or a `5xx` keeps it, entries survive a gateway restart,
and an entry older than 6 hours is dropped (the POS reconciliation sweep covers it). The POS verifies the signature
and re-fetches the payment from the provider; the gateway never holds a provider secret. A `pay_now`
submission is answered `409` `pay_now_unavailable` before any inbox order exists when the POS has no
usable hosted checkout. The simulator provider is for Demo and unpackaged developer builds only: the
gateway serves `GET` and `POST /simulator/checkout/<reference>` only when `GATEWAY_ALLOW_SIMULATOR` is
`true`, and the POS resolves the simulator only in those builds.

**Manual-confirm payment.** With `payment_intent` `pay_now` and a `manual_method_id` the POS answers
with `manual_payment`: the method `name`, `instructions`, an https `payment_url`, a base64 SVG of the
standard QR with the exact amount (UPI, PIX or PromptPay, only when the store currency matches), the
`amount`, `currency` and `expires_at`. `payment.claim` stores the customer's reference for staff and
extends the order's expiry; it never marks anything paid. Only a cashier's confirmation in the inbox
does that, and the payment is then recorded through the normal payment path with the reference as
`transaction_id`. A reference another payment or claim already uses is refused. The public menu lists
the offered methods as `store.payments.manual_methods` (`id`, `name`) and the provider as
`store.payments.pay_now` and `provider_id`.

**Asking for help.** `table.assist` makes one open request per table and kind; a repeat, or a request
already open, answers `duplicate: true` and changes nothing. Staff hear the `table_assist` alert and
clear the request in the inbox.

**Quoting.** `order.quote` prices a basket with the till's own tax, charge and rounding rules and the
catalog's own prices. It writes nothing. It is refused for an unavailable product or any field the
request is not allowed to carry, so a client cannot name a price.

**Relaying the API.** `api.request` reaches only the
[integration API](api.md#integration-api) on this computer, over loopback. The POS refuses a request
unless all of these hold:

- the method is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`;
- the path starts with `/api/integrations/v1/`, is at most 300 characters and uses only letters,
  digits and `/ _ . -`, with no `..` and no `//`;
- the query is at most 1,000 characters of letters, digits and `_ . ~ % & = + , : -`;
- `authorization` is an API key (`Bearer flo_ik_…`), never a staff token;
- only `authorization`, `idempotency-key` and a JSON `content-type` travel, and the body is at most
  256 KiB;
- the owner has allowed API access through the gateway.

The reply carries only `content-type`, `retry-after` and `etag`, and is at most 1 MiB. Refusals use
the codes `path_not_allowed`, `query_not_allowed`, `method_not_allowed`, `invalid_api_key`,
`invalid_request`, `body_too_large`, `reply_too_large`, `pos_unavailable` and `api_disabled`.
Staff routes are never forwarded.

### Delivery

Requests are delivered at least once. The POS acknowledges `order.submit` only after the write, and
deduplicates by `gateway_order_id`. `order.status` is repeated on every reconnect until the gateway
has acknowledged the current status, which the POS records per order. A request with no reply within
15 seconds fails with `pos_timeout`, and the sender may resend it.

## Public paths on a store's domain

A store's domain is served only when its checks passed. Any other host answers `404`, and the
management paths do not exist on a store's domain.

| Request                                                     | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`, `GET /t/<code>`, `GET /o/<order>`                  | The ordering page, one static document for all three. `<code>` and `<order>` are 22 URL-safe characters or the path is `404`.                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /assets/order.js`, `order.css`, `i18n/<language>.json` | The page's script, styles and words. Nothing else under `/assets/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /api/v1/status`                                        | `{ connected, accepting, paused }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/v1/menu`                                          | `{ version, ordering_available, paused, menu }`, or `503` before the POS has sent a menu. The table list and the code hashes are left out. The menu stays available while the POS is away; `ordering_available` is false then.                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/table/<code>`                                  | `{ kind, label, closed, call_waiter, request_bill, ask_name, ask_phone, name_required, phone_required, pay_note }`. `closed` is `null`, `menu_only`, `offline`, `paused` or `closed`. `404` `unknown_code`.                                                                                                                                                                                                                                                                                                               |
| `GET /api/v1/images/<product>?v=<version>`                  | The photo, fetched from the POS once per version and cached by the gateway (64 MiB in all).                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/v1/quote`                                        | `{ token, items }` → the POS's `order.quote` reply.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/v1/orders`                                       | `{ token, client_ref, items, customer?, note?, payment_intent?, manual_method_id? }` → `201` `{ order_token, status, duplicate, checkout_url?, expires_at?, manual_payment? }`. The same `client_ref` with the same request returns the same order and payment details; a different request, payment choice included, answers `409` `client_ref_conflict`. `manual_method_id` must be one the menu offers and needs `pay_now`; `pay_now` without a method needs the store to offer Pay now (`409` `pay_now_unavailable`). |
| `GET /api/v1/orders/<order>`                                | `{ status, reason, display_number, order_number, updated_at, connected, can_assist, manual_payment? }`. The gateway keeps the most recent 500 `manual_payment` instructions in memory so a reload can show them again.                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/orders/<order>/payment`                       | `{ reference }` → `payment.claim`. `reference` is 3 to 64 letters, digits, spaces or any of `.`, `_`, `:`, `/`, `#`, `-`. Limited to 10 requests a minute per address.                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/assist`, `POST /api/v1/orders/<order>/assist` | `{ token, kind }` or `{ kind }` → `table.assist`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/api/integrations/v1/*`                                    | Relayed as `api.request`. Answers `404` `api_disabled` unless the POS advertised `api`, `503` `pos_offline` when it is away.                                                                                                                                                                                                                                                                                                                                                                                              |

A customer's request carries a code or an order token and never a price, a name for a product or any
field not listed; items name products, variants and add-ons by id and a quantity. A body must be JSON
(`415` otherwise) and at most 64 KiB (`413`). The order token is the order's `gateway_order_id`, 128
random bits, and the gateway keeps it, the table it was for and the latest status in memory for 48
hours. A gateway that restarts loses them, answers the next `hello` with `resync: true`, and the POS
then sends every recent order's status again. The gateway holds no customer name, phone or order
contents beyond forwarding and confirmation. Only an unconfirmed submission with an uncertain reply
may remain briefly in memory (up to an hour) for immediate retry; it is cleared on confirmation or
expiry and never written to disk.

The page's limits, per client address: 6 orders, 30 quotes, 10 help requests, 60 code lookups and 120
order lookups a minute, and 30 unknown codes a minute (then every code lookup is refused). Per code:
one new order every 15 seconds and one help request of a kind a minute. Refusals are `429`
`rate_limited` or `slow_down`. The gateway sends a content policy that allows only its own script and
styles, no referrer, and no caching of pages or answers.

The gateway limits each client address to 120 public requests and 300 API requests a minute, and
stops forwarding API requests from an address that has failed authentication 10 times in a minute. It
refuses bodies over 256 KiB, sets `Cache-Control: no-store`, and forwards a key only when it has the
`flo_ik_` shape. The client address is the socket address, or the last `X-Forwarded-For` entry when
`GATEWAY_TRUST_PROXY` is `true`.

## Versioning

`v` is the protocol version. A change that old peers cannot ignore raises it. A POS or gateway that
receives another `v` closes the connection.

## Verification

```sh
npm run test:gateway
```
