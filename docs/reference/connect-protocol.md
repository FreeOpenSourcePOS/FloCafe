# FloConnect protocol

FloConnect lets the owner's phone read live reports from the POS through a relay server. The POS
dials out to the server and holds one WebSocket. The phone talks to the server over HTTPS. Reports
cross the server encrypted with a key only the POS and the paired phone hold. The code is
[`main/services/connect/`](../../main/services/connect/), the shared constants and wire types are in
[`shared/connect-protocol.ts`](../../shared/connect-protocol.ts), and the settings routes are in
[`main/routes/connect.ts`](../../main/routes/connect.ts).

FloConnect is separate from the FloAdmin cloud features and from the
[ordering gateway](gateway-protocol.md). It is off by default and runs only when the owner enables
it. See [Cloud integrations](../architecture/cloud-integrations.md#floconnect) for how it degrades
offline.

## Roles

| Party | Does |
| --- | --- |
| POS | Enrolls once, holds the WebSocket, answers pairing steps and report requests, and keeps the report keys. Nothing in the connector listens on a port. |
| Server | Authenticates the POS, relays requests to it and enforces rate limits. It cannot read a report. |
| Phone | Pairs with a QR scan or a typed code, then requests reports and decrypts them. |

## Enrollment and connection

The POS enrolls with `POST /v1/enroll` on the configured server and receives a `store_id` and a
credential. The credential is shown once. The POS then connects to `/v1/pos/connect?proto=1` with
the credential as a bearer token and sends a `hello` frame before any other request.

- `PROTO` is `1`. A server or peer that requires a newer protocol closes with `4426`.
- After `hello` succeeds, the POS reconciles local device and pending keys against `hello.devices`
  (or falls back to `devices.list` when the server omits `devices`) before marking the connection
  ready.
- Frames are text JSON of at most `MAX_FRAME_BYTES` (1 MiB). The POS sends the text `ping` every
  `PING_INTERVAL_MS` (30 s) and the store counts as online while a pong is less than
  `OFFLINE_AFTER_MS` (75 s) old.
- Reconnects back off from `RECONNECT.minMs` (2 s) to `RECONNECT.maxMs` (120 s). The backoff
  clears only after a connection has stayed up for 60 s after `hello`, or on wake, restore and
  FloConnect settings changes. Each closed socket logs its close code and reason.
- Close code `4426` (update required) or `4403` (blocked) stops reconnecting for `RECONNECT.stopMs`
  (1 hour). The stop survives a restart in the `connect_stop` setting and shows as `update_required`
  or `blocked` in the status.
- Redirects are never followed during enrollment or WebSocket upgrade, resolved addresses are
  checked as public at connect time (`publicLookup`), and a stored credential is sent only to the
  origin that issued it (`connect_enrolled_origin`). Changing the server URL therefore requires
  pairing again.

## Server URL

The default server is `DEFAULT_SERVER_ORIGIN` in `shared/connect-protocol.ts`. The owner can enter
another address in Settings → Mobile Access → Advanced. `normalizeServerUrl()` accepts only a bare
`https` origin: no credentials, path, query or fragment, no IP literal, and no `localhost`,
`.local`, `.internal`, or single-label host. Any other value is refused with `invalid_server_url`.
If an existing saved URL becomes disallowed after an upgrade, FloConnect stays disconnected with
`last_error: "invalid_server_url"` without enrolling at `DEFAULT_SERVER_ORIGIN` or wiping existing
credentials until the owner selects a valid server.

## Pairing

Pairing is available only while the POS is connected. `POST /api/connect/pairing` sends `pair.open`
and returns an 8-character code and a QR. Both expire after `LIMITS.pairTtlMs` (5 minutes). The
POS keeps at most `LIMITS.maxDevices` (10) paired phones.

**QR route.** The phone scans the QR, which carries a one-time secret, and redeems it. The POS
generated the device key `K_dev` and wrapped it with that secret, so the phone unwraps it without
the server learning it.

**Manual route.** The owner types the code on the phone. The phone and POS run a commitment,
key exchange and reveal through the server. Both derive the same six-digit number from the
transcript. The POS settings page shows a prompt with that number, and the owner approves only
after checking that the phone shows the same number. A server that relays the exchange cannot make
the two numbers match without being seen.

The POS enforces these limits itself, because the relay can send pairing messages as often as it
likes:

- It accepts a claim only while the session from its own `pair.open` is live.
- It allows one open attempt at a time. A prompt on screen is never replaced by a later message.
- It allows `LIMITS.maxAttemptsPerCode` (3) attempts per code. The count survives a reconnect.
- It allows `LIMITS.posClaimsPerDay` (20) accepted claims in 24 hours over all codes. The log is
  the `connect_claim_log` setting.
- It accepts only the first reveal of an attempt, and an attempt lasts `LIMITS.attemptDeadlineMs`
  (120 s).

Approve is available only after the phone revealed its key. `POST /api/connect/pairing/decision`
with `approve: true` fails with `409` (`pair_unavailable`) until `attempt.sas` is set, and the
settings page keeps the button disabled until then.

## Reports

A phone requests a report through the server, and the POS answers with an encrypted payload. The
views are `LIVE_REPORT_VIEWS` in [`main/services/live-reports.ts`](../../main/services/live-reports.ts):
`dashboard`, `hourly`, `sales`, `items`, `payments` and `staff`. The query keys are `QUERY_KEYS`, serialised
by `canonicalQuery()` so both sides authenticate the same bytes. Data comes from the same builders
FloAdmin live reports use (see the [daily sales export](daily-sales-export.md)). The reply
carries `meta.generated_at`, which the phone displays.

The `staff` view takes the range selectors of `sales` (`range` or `from`/`to`) and returns one row per
staff member: collected, refunded, net, bill count, orders taken, average ticket and a payment-method
split. Money is credited to the staff member who collected the payment, read from `collected_by` on
the bill's payment line. A line without it falls back to the opener of its cash shift, then to the
order's creator, and the row then carries `estimated: true`. Refunds go to `refunds.created_by`,
and orders taken to `orders.user_id`. Amounts are decimal currency units like the other views.
A POS that predates the view answers `bad_request`.

The reply body is AES-256-GCM ciphertext under `K_dev`. An unknown view fails with `bad_request`. A
phone whose key the POS no longer holds gets `not_found` ("pair it again") and no data.

| Limit | Value |
| --- | --- |
| Report requests per phone | `LIMITS.reportsPerDevicePerMin` (30 per minute) |
| Report requests per store | `LIMITS.reportsPerStorePerMin` (120 per minute) |
| Requests in flight to the POS | `LIMITS.maxInFlight` (4) |
| POS reply time | `LIMITS.posReplyTimeoutMs` (15 s) |
| Requests per socket | `LIMITS.posRequestsPerMin` (60 per minute) |

## Secrets and storage

| Item | Where |
| --- | --- |
| Credential | Operating-system secure storage, in `connect-credential.bin` under the app data directory. |
| `K_dev` per phone | Operating-system secure storage, in `connect-keys.bin`. |
| Settings | `connect_enabled`, `connect_server_url`, `connect_store_id`, `connect_enrolled_origin`, `connect_claim_log`, `connect_stop`, `connect_device_names`. |

Neither secret is in the database. When secure storage is unavailable, the connection state is
`secure_storage_unavailable` and the connector does not start. The seven `connect_*` settings are
redacted from the database export in `main/routes/database.ts`.

A restore removes every `connect_*` setting (`invalidateIntegrationCredentials()` in
[`main/db.ts`](../../main/db.ts)). The restored store therefore comes up disabled and not enrolled,
and a credential or key file left on the machine is ignored because no setting names its store. The
owner enables FloConnect and pairs the phones again.

## Settings API

All routes are under `/api/connect`.

| Method | Path | Access | Body | Result |
| --- | --- | --- | --- | --- |
| `GET` | `/status` | `cloud.manage` or `mobile-access.manage` | none | The status. `pairing` and `attempt` are `null` unless the caller has `mobile-access.manage`. |
| `PUT` | `/enabled` | `cloud.manage`, owner role | `enabled` | The status. |
| `PUT` | `/server` | `cloud.manage`, owner role | `url` | The status. `400` with `invalid_server_url` for a refused address. |
| `POST` | `/pairing` | `mobile-access.manage` | `revoke_all?` | The status with a code, a QR and its expiry. |
| `POST` | `/pairing/decision` | `mobile-access.manage` | `attempt_id`, `approve` | The status. |
| `GET` | `/devices` | `mobile-access.manage` | none | `{ devices }`, each with `device_id`, `name`, `platform`, `key_id`, `created_at`, `last_used_day` and `label`, the local name or `null`. |
| `PUT` | `/devices/:deviceId/name` | `mobile-access.manage` | `name`, at most 40 characters; empty clears it | `{ devices }`. `400` for an invalid name, `404` for a phone that is not paired. |
| `DELETE` | `/devices/:deviceId` | `mobile-access.manage` | none | The count of revoked devices. |
| `DELETE` | `/devices` | `mobile-access.manage` | none | Revokes every device. |

`connection` in the status is one of `disabled`, `demo`, `offline_mode`,
`secure_storage_unavailable`, `not_enrolled`, `connecting`, `connected`, `disconnected`,
`update_required` or `blocked`. `retry_at` is the next automatic attempt in epoch milliseconds.

A phone's `label` is a name the owner gives it in Settings → Mobile Access. It stays in the
`connect_device_names` setting, is sent to neither the server nor the phone, and is removed when the
phone is revoked.

Settings → Mobile Access polls the status only while a code is shown or a phone is waiting, and
the pairing prompt is mounted for the whole dashboard so it appears on any screen.
