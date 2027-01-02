# Cloud integrations

Every network feature FloCafe has, what it talks to, what enables it, and what happens when the
network is absent. The principle that keeps all of them optional is
[0001: offline-first core](../decisions/0001-offline-first-core.md); this page is the current
inventory, not the rationale.

All outbound work is either an outbox flush or a best-effort background task. Nothing on this page
sits on a path between an order and a paid bill.

[Demo mode](demo-mode.md) turns every one of them off. Offline mode is forced on, the main process
refuses connections to other hosts, and writes to the routes behind these features answer `403`
`demo_mode`. Each section states its own behaviour.

## Offline mode

The owner can switch every optional outbound connection off with the `offline_mode` setting
(`PUT /api/settings/offline-mode`, permission `offline-mode.manage`, Settings → Privacy). It is off
by default and is restore-protected across database restore and import.
`main/services/offline-mode.ts` exposes `isOfflineMode()`, which is also true when
`FLO_MATRIX_OFFLINE` is `1`, and `getOfflineModeAbortSignal()`, which aborts when Offline mode turns
on. While it is on:

- FloAdmin cloud sync starts no timers (including auto-registration retries) and `trackedFetch`
  refuses or aborts every request; turning the mode off reloads sync and refreshes registration.
- Google Drive scheduled backups do not run, and connecting, listing, backing up and restoring fail
  with the `offline` error code, and in-flight Drive work is cancelled. Disconnecting retains the
  local tokens and records the revoke as unconfirmed, which blocks further Drive access.
- WhatsApp closes its socket without unpairing, cancels in-flight connection and version-lookup
  work, refuses to connect and does not start; turning the mode off reconnects it.
- Update checks report the `offline` update state, an in-flight update check or download is
  cancelled into the `offline` state, and the startup tax pack check and tax pack catalog and
  artifact downloads (including in-flight requests) are refused or aborted.
- Telemetry, diagnostics and PostHog send nothing (stopping the daily ping timer, aborting in-flight
  telemetry, diagnostics and PostHog requests, and shutting down the PostHog client without flushing
  queued events; turning the mode off resumes the daily telemetry timer without resending
  `app_launch`), and web image import returns `503` (aborting in-flight fetches).
- [Webhooks](#webhooks) keep queueing events and send nothing, cancelling a request in flight.
- The [ordering gateway](#ordering-gateway) connection closes, and enrolling, checking the domain and
  other gateway calls are refused. Turning the mode off reconnects it.

The Express API, KDS and Server App stay bound to `0.0.0.0`, so devices on the local network keep
working.

**Demo mode.** Always on, and it cannot be turned off.

## Google Drive backup

Backs up the local database to a folder in the merchant's own Google Drive, and restores from it.

**Enabled by** an OAuth flow the merchant completes. The redirect is served from an ephemeral
loopback listener bound to `127.0.0.1` on a kernel-assigned port, and the authorization request uses
PKCE with `code_challenge_method: 'S256'`.

**Scope rule.** `DRIVE_FILE_SCOPE` is `https://www.googleapis.com/auth/drive.file`, requesting access
only to files the app creates, alongside `openid` and `email` for identity. The scope must not be
widened: `drive.file` is what keeps a compromised token from being able to enumerate the merchant's
whole Drive. Authorization URLs are additionally checked by `isSafeGoogleAuthorizationUrl()` before
the browser is opened.

**Credential storage.** Tokens are encrypted with Electron's `safeStorage` before being written, and
decrypted on read. Backup directories, including the staging area, are created with mode `0o700`.

**Warning gate.** Before a backup runs, the merchant must acknowledge a warning, recorded under the
`google_drive_warning_acknowledged` setting. A backup attempt without that acknowledgement fails
with `warning_acknowledgement_required`.

**Revoke on disconnect.** Disconnecting revokes the grant at Google rather than only deleting the
local token. Google answers `invalid_token` when access was already removed from the Google account;
FloCafe treats that as revoked, clears the local token, and allows a new connection. Any other refusal
or a network error keeps the token and offers a retry.

**Failure log.** `logDriveFailure()` in `main/services/drive-errors.ts` writes the HTTP status, Google's
reason, and a sanitized message to `main.log` when a backup fails. The interface shows only the safe
error code.

**Two-step backup and retention pruning.** Each backup separates snapshot upload from retention
cleanup: the upload step writes the database snapshot to Google Drive and immediately stamps
`last_backup_status` as `'success'` (`last_backup_at` and `last_success_at`), while the retention
step (`applyRetention`) moves older automatic backups beyond `retention_count` to Google Drive
Trash. If a transient error interrupts retention pruning, the completed snapshot upload remains
valid (`last_backup_status` stays `'success'`) and the service records `retention_pending`
(`retention_status = 'pending'`) so automatic background retries finish pruning older backups
without invalidating the backup.

**Offline behaviour.** Every operation fails with a `driveError` code rather than hanging. The last
error code is persisted so the settings screen can explain the failure after a restart.

**Demo mode.** The service is not started. Connecting, backing up, restoring and disconnecting are refused.

## Unified backups and Dropbox

Settings → Backup & Data begins with one Backups card showing local, Google Drive and Dropbox status.
`GET /api/settings/cloud-backup` returns that combined status and the shared schedule. Local safety
copies used for upload staging, migrations and restore recovery stay on the POS computer.

Dropbox is optional and off by default. It uses OAuth 2.0 PKCE with a fixed-port loopback redirect,
requests only the account and file scopes needed by an **App Folder** application, and stores refresh
tokens in a separate `safeStorage`-encrypted file under `userData/dropbox/`. The build supplies only
`DROPBOX_APP_KEY`; provisioning is documented in [Dropbox setup](../dropbox-setup.md).

Each upload is paired with a manifest containing its byte count, SHA-256 digest, schema version and
FloCafe version. Restore downloads both files and validates all four before using the ordinary
database replacement path. Uploads larger than 8 MiB use Dropbox upload sessions. Retention removes
only older automatic backups; manual backups are retained until explicitly deleted. A failed upload
removes its database file when Dropbox is reachable, and neither a cancelled run nor a retention
error counts as a failed backup. Disconnect stops any running connect flow or job first and clears the local tokens
even when Dropbox is unreachable or remote revocation fails. Remote revocation is best-effort and its failure is logged
rather than reported to the caller, so the remote Dropbox authorization may remain active until revoked in Dropbox
account settings. `dropbox_*` settings are not readable through the settings API.

The shared schedule supports an hourly interval, a store-local daily time, or a chosen weekday. It
drives Dropbox only; Google Drive keeps its own frequency. Automatic triggers can run after day
close, a fixed delay after the first unsaved domain change, and during graceful quit. Google Drive joins a trigger only
when the owner has saved that trigger as on. Changing the shared schedule requires `database.manage`. The minimum interval counts failed attempts too, so a
failing provider is not retried continuously. The schedule is set through the API; the settings card
shows status, connect, back up now and disconnect. Both providers may be connected together. Three consecutive failures raise the backup banner, and a failed run emits the
`backup.failed` domain event and sound alert.

Offline mode cancels in-flight provider work. Demo mode starts neither provider and refuses network
operations. Database restore (local, Google Drive, or Dropbox) prepares, completes, and releases
both providers through the unified restore hooks and Google Drive's restore-participant hook, so
transient credentials cannot survive replacement. If post-restore Dropbox credential cleanup fails,
a `userData/dropbox/restore-cleanup-pending` marker keeps Dropbox blocked until cleanup succeeds on
retry.

## Google Drive QR menu

Settings → QR Menu publishes a customer-facing PDF from the catalog or replaces it with a merchant
PDF up to 15 MB. It uses the existing `drive.file` grant. The generated menu defaults to the
phone-oriented Mobile-First Cafe template; Classic Bistro and Standard layouts are also available.

The menu lives in a dedicated `<store>_flocafe_menu` folder marked with
`flo_destination_kind=flocafe_menu`. The folder remains private. Only the PDF marked
`flo_file_kind=public_menu_pdf` receives an `anyone`/`reader` permission. Backup discovery excludes
the menu folder, and every overwrite or permission change revalidates the PDF marker, MIME type,
installation marker, trash state, and parents before touching the stored file ID.

The first publish creates a six-character menu ID and one Drive file. Later generated or uploaded
publishes update that same file ID, including after a store-name change, so the public URL and
printed QR codes remain stable. Pausing sharing removes the public permission without deleting the
file; resuming restores it on the same file. Disconnect and database-restore cleanup remove the
Drive-bound menu IDs while preserving the local generator preferences and short ID.

Publishing and sharing require `catalog.manage` or `google-drive.manage`; connecting and
disconnecting the account still require `google-drive.manage`. Offline mode fails these operations
with `offline` and serializes them with backup and restore work.

**Demo mode.** Generating, uploading and sharing are refused.

## AI assistant

The assistant is the only outbound traffic that carries store text, and it sends nothing until the
owner has consented to the specific saved provider. Requests go to that provider's address
(OpenRouter, OpenAI, Gemini, a custom OpenAI-compatible HTTPS endpoint, or a local or LAN server)
through the outbound URL rules: public DNS for remote hosts, no redirects, a 2 MB response cap.
Model lists, connection tests and image generation are separate owner-initiated calls to the same
host. Details are in [AI assistant](ai-assistant.md).

**Flo Credits.** When cloud services are on, the POS is online and demo mode is off, the built-in
`flo-credits` provider sends assistant requests through Flo's gateway, signed with the FloAdmin
identity, so the owner needs no provider key. The request passes through Flo's service to an
upstream model provider, so it needs the owner's consent first. The gateway base URL is the cloud
server setting; the balance shown is the last one the server reported. See
[AI assistant](ai-assistant.md#flo-credits) and [AI credits protocol](../reference/credits-protocol.md).

**Failure behaviour.** A rate limit, 5xx, timeout or dropped connection is retried once on the
same model after a short pause, then each fallback model of the capability that has its own consent
is tried once. Nothing is retried after reply text started streaming. Failures are reported with a
code and a plain message, never a key, header value or provider body. The POS does not depend on
any of this: orders, billing, the KDS and printing run unchanged when the provider is down.

**Offline behaviour.** In Offline mode the assistant sends nothing: in-flight provider work is
aborted, new requests answer the `offline` code, and the panel says so while the rest of the POS keeps
working. Demo mode uses the mock provider and makes no network requests.

**Data.** The key lives only in the encrypted vault file. The `ai_*` tables are never exported, are
erased from backups and pre-restore copies, and are cleared on restore, import and factory reset.

## Roadmap

Staff see the FloCafe feature roadmap in the POS, on the KDS and in the Server App, and vote on it.
The POS backend is the only caller of FloAdmin
([`main/services/roadmap.ts`](../../main/services/roadmap.ts)); screens call
[`/api/roadmap`](../reference/api.md#roadmap), which the KDS server and the Server App forward to it.

**Enabled by** cloud services: a registered store that has not stopped them and has no cloud
deletion in progress. Requests go to the cloud server setting, signed with the FloAdmin identity.

**What is sent, and when.** Only when a signed-in staff member opens or searches the list, or votes:

- A list request sends the tab, the search text, the page number and an opaque staff ID.
- A vote sends the feature ID, the choice and the same staff ID.

The staff ID is an HMAC-SHA256 of the user ID under a random secret (`roadmap_staff_secret`) created
on this POS. No name, email address or user ID is sent. The secret is masked in settings, redacted
from JSON exports and logs, and kept in database backups. A restored backup brings its own secret,
so one made before the secret existed gives staff new IDs and they could vote a second time.

Lists are kept in memory for about an hour per person and query, and expire when a vote is sent.

**Offline and failure behaviour.** With cloud services off, or in Offline or demo mode, nothing is
sent. The POS shows the last list it received in this run, else the list bundled with the release
([`shared/roadmap-snapshot.json`](../../shared/roadmap-snapshot.json)), with voting locked. The same
happens when the server cannot be reached.

## Anonymous telemetry

Posts anonymous usage and error events to `https://telemetry.flopos.com/collect`.

**Enabled by** the `telemetry_enabled` setting, read as on when the value is `'true'`. It ships
**on** for a new install, which writes `telemetry_enabled` as `'true'`. An install that already
carries an explicit value keeps it, because the `telemetry_default_on_for_new_installs` migration
that flips the default uses `INSERT OR IGNORE`; an install that already ran the earlier
`seed_telemetry_settings` migration therefore still holds `'false'`.

**Offline behaviour.** Events are dropped, not queued. There is no telemetry outbox.

The same `telemetry_enabled` switch also gates PostHog usage events and the installation email,
described under PostHog below. The collector at `https://telemetry.flopos.com/collect` sends no name
and no email.

**Run mode and install source.** Every telemetry event and every FloAdmin registration carries two
provenance fields, so a merchant install is distinguishable from a developer's local run. `run_mode`
is `packaged` or `dev`, read from `app.isPackaged`. `install_source` is `github`, `ms_store`,
`mac_app_store`, `snap`, `appimage`, `flatpak`, `deb`, `rpm`, `linux_package`, or `dev`, resolved in
this order:

1. An unpackaged build reports `dev` for both fields, which also covers non-Electron hosts.
2. `process.windowsStore` -> `ms_store`; `process.mas` -> `mac_app_store`.
3. `SNAP` -> `snap`; `APPIMAGE` -> `appimage`; `FLATPAK_ID` -> `flatpak`. An empty or whitespace
   variable is not a signal.
4. `win32` or `darwin` -> `github`, the GitHub-release installers.
5. Anything else is a native Linux package, and its format is read from `/etc/os-release`:
   `ID` first, then the `ID_LIKE` family list, giving `deb` for the Debian/Ubuntu families and `rpm`
   for the RHEL/Fedora/SUSE families. Derivatives resolve through `ID_LIKE`, so Rocky or Linux Mint
   are classified without being listed themselves.

An unreadable or unrecognised `/etc/os-release` reports `linux_package`. That is a real value, not a
placeholder for "unknown": the distribution could not be identified, so the format is not guessed and
neither `deb` nor `rpm` is claimed. Detection is total - outside Electron, in unit tests and scripts,
it degrades to `dev` rather than throwing.

**Demo mode.** Not started; the demo database has telemetry and anonymous data consent off.

## PostHog

Optional product analytics and error tracking, next to the anonymous collector. The client sends
only when a project token and a host resolve. `readPostHogConfig()` in
`main/services/posthog-config.ts` takes the token from `FLO_POSTHOG_DEV_TOKEN` (development only),
then the `posthog_project_token` setting, then `posthog_project_token` in
`dist/main/build-identity.json`; the host comes from the `posthog_host` setting, then
`posthog_host` in `build-identity.json`, then the EU Cloud public capture host
`https://eu.i.posthog.com`. No migration seeds either setting. `scripts/copy-runtime-assets.cjs`
writes the build-time `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST` into `build-identity.json`, and
only the release and Mac App Store workflows set them, so local builds and forks carry no token. No
environment variable configures the client at runtime other than the development overrides below.
A host that is not `http` or `https`, or that includes credentials, is ignored, and the client sends
nothing.

**Only released builds count.** `postHogEnvironment()` in `main/services/posthog-config.ts`
decides, and only for an Electron main process (`process.type === 'browser'`); test suites run as
plain Node and never connect, even when they stub `app.isPackaged`.

| Run                                                                               | Environment         |
| --------------------------------------------------------------------------------- | ------------------- |
| Packaged build whose `dist/main/build-identity.json` has `official_release: true` | `production`        |
| Any Electron run with `FLO_POSTHOG_DEV=1`                                         | `development`       |
| Anything else: `npm run dev`, local `release:*` packages, CI and matrix packages  | none; no connection |

`official_release` is written by `scripts/copy-runtime-assets.cjs` only when the build runs with
`FLO_OFFICIAL_RELEASE=1`, which only the release and Mac App Store workflows set. Every event and
the person carry `environment` and `release_channel` (`stable` or `beta`). In development,
`FLO_POSTHOG_DEV_TOKEN` (and optionally `FLO_POSTHOG_DEV_HOST`) sends to a separate project
instead of the release one. The client also sends nothing when `CI` is set, when
`FLO_MATRIX_OFFLINE` is `1`, or when the e2e harness is running (`E2E_TASK_LOCAL_PORTS`).

In the PostHog project, **Settings → Project → Filter out internal and test users** should exclude
person property `environment` = `development` and the team's email domain, with **Enable this
filter on all new insights** turned on.

Every event passes through `scrubPostHogEvent` in `shared/posthog-scrub.ts`, in the main process
(`posthog-node`) and in the renderer (`posthog-js`). It is an allowlist: an event name, property, or
person property it does not list is dropped. Every event carries `app_version`, `platform`,
`run_mode`, `install_source`, `environment`, and `release_channel`; `install_ref` is added at the
`anonymous` and `full` levels, and `store_ref` at `full` only (see **Sharing levels** below).
`process_type` names the process that failed: `main` for the main-process handlers, `api` for a
local API 5xx, and `renderer` for the window (`kds` and `server-app` are allowed for later use).
`$release_id` is kept when the SDK sends one. Release builds use `--release-mode symbol-set`, so
chunk code carries no release id and PostHog binds an exception to its release through the symbol
set uploaded for it.

**Sharing levels** (`product_analytics_level`, read by `readProductAnalyticsLevel()` in
`main/services/posthog-identity.ts`).

| Level       | Distinct id                | Person properties                         | Links                                                                           |
| ----------- | -------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------- |
| `full`      | Account (`acct_`)          | Store email and store configuration       | `install_ref`, `store_ref`, `staff_ref`; the device is aliased into the account |
| `anonymous` | Device (`inst_`)           | Store configuration only, never the email | `install_ref`, `staff_ref`                                                      |
| `off`       | Diagnostics only (`anon_`) | None                                      | None; only exceptions, when diagnostics transmission is on                      |

`telemetry_enabled` set to anything but `true` means `off`. Otherwise a stored `full` is `full`,
any other stored value is `anonymous`, and a store with no stored level is `anonymous` once
`onboarding_completed` is `true` and `off` before setup. `PUT /api/settings/product-analytics`
(`settings.manage`) stores the level and writes `telemetry_enabled` and `anonymous_data_consent`
(`false` for `off`, `true` otherwise), so the anonymous collector follows the same choice.
`product_analytics_level` is restore-protected like `telemetry_enabled`. The scrubber's
`accountLinked` option is on only at `full`; below it the scrubber drops `$create_alias`, any event
on an `acct_` id, and `email` and `store_ref` wherever they appear.

Setup asks for the level with two equal options, "Link my email" (`full`) and "Keep it anonymous"
(`anonymous`), plus "Don't share usage data" (`off`); none is preselected and setup cannot
continue without one. A setup request without a level stores none. An onboarded store with
telemetry on and no stored level, such as one upgraded from a release without PostHog, shares
anonymously and shows `ProductAnalyticsDialog` once to users with `settings.manage`. The dialog
opens outside POS and KDS, only when `readProductAnalyticsChoice()` reports `choice_pending` (a
configured client that can send), and offers the same two options with the error-report switch.
Closing it without an answer asks again on the next launch. Settings → Privacy offers all three
levels.

A store that chose `off` is asked again 30 days after its answer. `PUT
/api/settings/product-analytics` writes `product_analytics_answered_at`, and the dialog opens when
`productAnalyticsReaskDue()` (`main/services/product-analytics-reask.ts`) reports 30 days or more
since that date; `readProductAnalyticsChoice()` marks the response `reask`, and the dialog then
shows an extra line saying the question was asked before, only when the response's `asked_before`
is true (a stored level or an answer date exists, so the owner did see the question), and offers the
three levels then, not on the first-time question. A store that was already `off` with no stored date is due once, because
the answer date falls back to the owner row, which setup writes; a store that chose `off` at setup
is due 30 days after setup, and one that turned telemetry off before the level setting existed has
no stored level and is still asked. A store that stopped all cloud services
(`cloud_services_disabled_by_user`) is not asked: that was a deliberate stop, not a sharing answer.
Closing the re-ask without an answer stores `off` again, so a refusal is kept but the question does
not return on every launch. The first-time question keeps its own behaviour and still returns on
the next launch. An off store that answers `full` or `anonymous` sends one
`product_analytics_opted_in` with `from: 'off'` after the level is saved, and answers of `off` send
nothing. `via` is `reask` only when the dialog sent it: the dialog puts `via: 'reask'` in the PUT
body, the server turns anything else into `settings`, so an answer given in Settings → Privacy is
not counted as the question.

**Identities** (`main/services/posthog-identity.ts`). The collector keeps `telemetry_anon_id`;
PostHog does not use it.

| Id               | Value                                                                                                        | Lifetime                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account (person) | `acct_` + 16 hex of SHA-256 over the lower-cased store email                                                 | Same for every terminal and every reinstall that uses that email                                                                                                                     |
| Device           | `inst_` + 16 hex of SHA-256 over `posthog_install_seed`, a random UUID generated once and stored in settings | Same for the life of the database; a new database gets a new device id                                                                                                               |
| Diagnostics only | `anon_` + 16 hex of SHA-256 over the install seed and the text `:diagnostics`                                | Same for the life of the database; a different id from the device, and `$session_id` and `$window_id` are stripped at this level, so a crash report cannot be joined to usage events |

At `full`, the account is the person once a store email exists. Main sends one `$create_alias`
that folds the device into the account (`posthog_aliased` records the pair), so events the device
sent at `anonymous` join the account. The first account key a database derives is kept in
`posthog_account_ref`, so editing the store email does not split the person; a reinstall derives it
again from the current email. At `anonymous`, main sets store configuration on the device person
with a `$set` event and never derives the account key. Moving from `full` to `anonymous` stops new
links; events already linked stay linked. At `off`, exceptions use the diagnostics-only id with person processing off
(`options.process_person_profile` set to `false` in `posthog-node` and `$process_person_profile`
set to `false` in `posthog-js`), so they group per install without a person. Stopping cloud services or requesting cloud deletion
turns telemetry off and rotates `telemetry_anon_id`, but `posthog_install_seed` does not rotate, so
a later opt-in on the same database links to the same device again.

Only the main process sets the person, on launch and when the level, email or store settings change.
The renderer does not call `posthog.init` until main returns the id over `get-posthog-bootstrap`;
init disables persistence and bootstraps that id, so the SDK cannot mint another one. Main checks
consent and the id on every send (cached for up to 30 seconds and invalidated immediately when
`settings` or `users` rows change via `getSettingsRevision()` or `invalidatePostHogConsentCache()`);
the renderer re-reads both every 30 seconds and on focus and
stamps the current id on each event, so a level change takes effect without a reload. When usage
and diagnostics were both off at load, the same check starts PostHog once either is turned on, and
the current screen is recorded then. At `off`, renderer events move to the diagnostics-only id and
the scrubber drops `install_ref`, `store_ref`, and `staff_ref`; below `full` it drops `store_ref`. Only the Electron main window loads PostHog; the Server App,
KDS, and customer display do not.

**Staff are dimensions, not persons.** Many staff share one terminal, and group analytics is a paid
add-on, so a person is never a staff member. The renderer tags events with `staff_role` (the
signed-in role) and `staff_ref` (the first 16 hex characters of SHA-256 over the distinct id and the
user id), and drops both on logout; logout never changes the distinct id. One email shared by
several branches is one account; terminals are told apart by `install_ref`. A database restored
onto another terminal brings its seed, so both terminals share a device id.

**Usage follows the sharing level.** At `anonymous` and `full`:

- Person properties are store configuration (`country`, `currency`, `language`, `service_model`,
  `kds_enabled`), plus the store email at `full`. The email is `settings.email`, the store email
  cloud registration also sends, or the email of the earliest `users` row when that setting is
  empty. No name is sent.
- A usage event keeps only the properties in `POSTHOG_USAGE_PROPERTY_KEYS`; any other property is
  dropped. `slowest_query` is the one free-text field: it must be a normalized statement (string,
  number, and double-quoted literals replaced by `?`, comments removed, white space collapsed, 400
  characters at most), and a value that still holds a literal or a `"` is dropped.
- `app_launch` and `feature_used` mirror the collector events. `daily_ping` runs on the
  collector's hourly check but does not depend on the collector: it is sent at most once every 24
  hours (`posthog_last_daily_ping_at`) with counts for the last 24 hours (orders by type, including
  `online`, cancelled orders, paid bills, staff who rang up an order) and totals (active staff,
  products, tables, customers, printers, kitchen stations). The same ping counts feature use in
  the last 24 hours: bills printed by the backend (`bill_prints_24h`: every 2xx answer from
  `POST /api/printers/print-bill` without a preview, from the till, the orders screen, and the
  Server App, taken from an in-memory counter and sent as the delta since the last ping), bill
  rows in the print history (`print_logs_24h`: the rows the orders screen writes after a print,
  browser printing included), orders that moved in the
  kitchen (`kds_orders_moved_24h`), orders taken through the Server App
  (`server_app_orders_24h`), file downloads (`exports_24h`: every 2xx answer that offers a file,
  so reports, menu CSV exports and templates, and print templates all count; a database backup
  under `/api/db`, the network certificate and the demo file do not),
  WhatsApp messages the server accepted for sending (`whatsapp_sent_24h`), backups that worked (`backups_ok_24h`), restores
  (`restores_24h`, 0 or 1, read from the pre-restore snapshot a successful restore keeps),
  expenses (`expenses_written_24h`), and stock adjustments (`inventory_adjustments_24h`). It
  counts the big features the same way. The AI assistant:
  whether chat has an active provider configured (`ai_configured`, checking an enabled chat setup
  and readable required key, while owner consent is checked separately before chat runs), and that
  provider's kind
  (`ai_provider_kind`, sent only when `ai_configured` is true: the id only, and only when this build knows
  it, so never a key or a URL). Chat uses the provider assigned to it once saved non-credit providers,
  capability assignments, or prior registry adoption exist,
  else the single-provider settings, so `openai`, `gemini`, and `flo-credits` appear only when the provider registry is active. A
  provider that needs a key counts only when its key reads back, and the demo provider never counts. Then come
  `ai_messages_24h` (rows: one user row and one assistant row per exchange),
  `ai_conversations_count`, `ai_proposals_applied_24h`, and
  `ai_proposals_rejected_24h` (the database word for a rejected proposal is `discarded`, and it
  keys on `created_at`), plus
  `ai_image_messages_24h` and `ai_file_messages_24h`. Those two count a message with a photo or
  with a file of any other kind, as an in-memory counter from the moment the message is
  accepted for sending, so a provider that then fails still counts the intent, and a restart
  inside the window loses what it held. `ai_tool_calls_24h` and `ai_tool_calls_failed_24h`
  (`error`, `timeout`, or `invalid`; a `denied` or `disabled` call is a refusal) read
  `ai_tool_calls`; a build without that table leaves both out. The
  online ordering gateway: `gateway_enabled` when a gateway address is saved, `qr_codes_count`
  (enabled table codes), and `channel_orders_24h` (orders that arrived from outside the till).
  Online payments: `online_payments_ok_24h` and `online_payments_failed_24h`. The partner hub:
  `partner_connections_count` (enabled connections), `partner_orders_24h` (delivery platform
  connectors' orders included), and
  `partner_push_failed_24h` (every row of `partner_push_queue` is a push waiting for a retry).
  FloConnect: `connect_enabled`, `connect_pairings_count` and `connect_pairings_24h`, which
  count the `connect.device_paired` audit rows, because the paired-device list lives only on
  the FloConnect server. An owner prune of the audit log lowers the total, and a revoke does
  not subtract the pairing it ends. A menu loaded by file: `menu_imports_24h`, the count of 2xx
  answers on `/api/menu-csv/import/*`. Delivery and webhooks: `delivery_jobs_24h` and
  `webhook_endpoints_count`. One property from the plan is not sent, because this build has no
  source for it: `connect_devices_count`, since pairing leaves an audit row, not a row per device.
  Four limits are
  deliberate: the kitchen count only sees orders
  created in the same window, so an order held overnight is missed; the Server App, export, and
  menu-import counts live in memory in hourly buckets and are sent as the delta since the last
  ping, at most the current hour and the 24 before it, so a restart loses the counts it held;
  and the WhatsApp count keys on `queued_at`, so a message queued before the
  window and delivered inside it is not counted; and the partner push count keys on `created_at`,
  so a row that waits for days was counted on its first day. It carries `analytics_level`
  (`full` or `anonymous`), so a `daily_ping` without `store_ref` explains itself: `store_ref` is
  only set at `full`, and a `full` install with no email in settings or staff rows has none either. It also reports the state the updater
  last reached (`update_status`), whether an update is waiting (`update_available`), the channel
  this install follows (`update_channel`), and, when a check or download failed, why
  (`update_reason`). `update_status` and `update_available` are left out until a check has
  answered in this process. When this install checks for updates itself, the launch ping waits up
  to a minute for the startup check; with automatic checks off, it does not wait.
  `store-managed`, `linux-managed`, and `dev-mode` are permanent states, not failures. `setup_completed` records the setup
  profile, service model, and business type. Five milestones are sent once per installation with
  `hours_since_setup`, read from the database at start, hourly, five minutes after setup, and on quit: `first_order_created`, `first_bill_paid`,
  `first_product_created` (`products.created_at`), `first_receipt_printed`
  (`print_logs.printed_at`), and `first_day_closed` (`cash_closures` with `scope = 'day'`). Every
  milestone carries `setup_profile`, so seeded installs (`express`, `demo`), which create products
  during setup, are told apart from live activation; the key is absent when no profile was stored,
  as in a store upgraded from a release that never wrote one. `posthog_milestones_since` is
  written when setup completes, so a fact from setup is live; a store that chose `off` at setup
  stamps it the first time sharing is on, so the facts from before that carry `backfilled: true`. A milestone older than that
  stamp, such as an upgraded store's first order on an install with no stamp, carries
  `backfilled: true`. `first_receipt_printed` uses `print_logs.printed_at`, or a bill print since this
  process started when no row exists, because the main print route writes no row; a print with no
  row is `backfilled` when the store's first order is older than the stamp, so an upgraded store's
  first print after the release stays out of the live funnel. A store that prints kitchen tickets
  alone never reports it. The setup wizard sends
  nothing, because the level is `off` until setup finishes: there is no step funnel, and these
  five milestones are the whole setup signal, so installs that never finish setup stay invisible. `api_slow_request` is sent for a local API
  request that takes 200 ms or more only when the time spent in SQL (`db_ms`) is 200 ms or more, so
  a request that is slow for another reason, such as a printer or the network, sends nothing. The
  same route (method and route pattern) sends one event per hour per process; the requests folded
  into that event are counted in `occurrences`. The properties are `http_method`, the route pattern
  (`http_route`), `http_status`, `duration_ms`, `db_ms`, the statement count (`db_queries`),
  `occurrences`, and the slowest statement (`slowest_query_ms`, `slowest_query`). Every such request
  writes one `console.warn` line, whether or not telemetry is on.
- First use of a big feature is one `feature_used` per installation. On each ping, every feature
  whose number has gone from zero to more than zero sends `feature_used` with `feature` and
  `action: 'first_used'`; the settings row `telemetry_features_first_seen` holds the JSON array of
  what was already sent, so a feature reports once and never again. The features are
  `ai_assistant`, `ai_image`, `ai_proposal_applied`, `gateway`, `online_payment`, `partner_hub`,
  `flo_connect` (the switch), `flo_connect_paired` (a device was approved), and `menu_import`. The
  first ping ever that records a first use also writes `telemetry_features_first_seen`, even when
  the store uses nothing yet, so only that ping can carry `backfilled: true`: it does when the
  install is more than a day old, because those features were used before the ping existed. Every
  feature first seen after that ping is live and carries no `backfilled`. The numbers cover the
  last 24 hours, so a feature used on a day the ping skipped reports on its next use: a later date,
  not a wrong one, and it costs no extra read.
- The error-report card counts `diagnostics_prompt_shown` each time it appears and
  `diagnostics_prompt_accepted` only after Send reports saves `diagnostics_consent` and
  `diagnostics_transmission_enabled`, under the same usage consent as every other usage event. While
  cloud deletion blocks consent (`cloud_deletion_blocked`), the prompt stays suppressed, `shown`
  does not record or emit, and `accepted` returns `409` (`cloud_deletion_pending`). The device-side
  counters, not these events, enforce the ask cap.
- The renderer sends at most one `$pageview` per screen per staff member every 30 minutes
  (`shared/posthog-screen-views.ts`); views inside the window are folded into the next pageview's
  `repeat_views`. A screen is the route path with id-like segments removed, plus `settings_tab` on
  Settings. No other query value, hash, or title is sent.

At `off`, nothing is identified and no usage event or pageview is sent. Autocapture, heatmaps, dead clicks, performance events, session replay,
surveys, and feature-flag requests are off. `disable_external_dependency_loading` stops the renderer
SDK from loading remote scripts.

GeoIP enrichment is on in both SDKs (`posthog-node` needs `disableGeoip: false`), so PostHog adds
`$geoip_*` location properties from the store's public IP at ingestion. Whether the IP itself is
stored follows the project's IP data capture setting.

**Exceptions follow diagnostics transmission.** `isDiagnosticsTransmissionEnabled()` is the existing
"Sending diagnostics automatically" check: `diagnostics_consent` is on unless it is the string
`false`, and `diagnostics_transmission_enabled` must be the string `true`. A scrubbed exception is
sent when that check is on, at every sharing level. When the check is off, the
exception stays on the machine. The client itself is disabled only at `off` with diagnostics
transmission also off. `sendAnonymousDiagnosticReport` is unchanged and still requires
both checks.

**Failures follow the same check.** Two diagnostics events leave PostHog's exception stream and
follow transmission. `printer_failed` carries the failure class, connection type, job kind, release,
OS, install source, and correlation id, plus the scrubbed error text, and never the queue name.
`operation_failed` reuses each sealed v2 report queued in `store_diagnostics_outbox` (grouped by
capture point, outcome, validated facts, release, and hour window, and split across report-count
bounds or subsequent flushes): one event per sealed report, carrying `reason_code`, `operation`,
`stage`, `outcome`, `classification`, `count`, `capture_point`, the report's `app_version` and
`platform`, and the report's validated `facts`. It carries no correlation id and no free text, and
a printer capture point (`fc.backend.printer.*`) is left out because `printer_failed` already covers
it. The event uses `report_id` as its PostHog `uuid`, so a resend after a restart deduplicates to
the same event. The report flush runs only while a diagnostics transport is set up (anonymous
telemetry or a cloud account), so with neither there is no `operation_failed`.

| Capture point                             | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uncaughtException`, `unhandledRejection` | Main process handlers in `main/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `renderer-autocapture`                    | Unhandled errors and rejections in the main window (bundled `posthog-js` extension, always loaded; the scrubber drops them while diagnostics is off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `react-error-boundary`                    | `reportRendererError`, called by the dashboard and global error boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `api-5xx`                                 | A local API response with status 500 or higher: method, route pattern (mount prefix included, also for errors from the global handler, or `<unmatched>` when no route matched), and status. The error a route caught, or the global handler saw, gives its type and its stack frames, and its chained cause gives its type and frames too; the message is always the route pattern, never the error's own text, which can name a customer. A 5xx sent without one keeps the frames of the code that sent it. Requests under `/api/settings/cloud` are never reported, because they fail for every store without a cloud subscription. A 502 or 503 from `/api/products/fetch-url` is not reported either, because that route answers that way while offline. One exception per method, route, and status is sent per process per hour |

An exception keeps its type, a redacted first line of the message, the mechanism, and stack frames
with a project-relative file (`_next/static/...` for the packaged renderer), line, column, function
name, and chunk id. The mechanism keeps `handled`, `synthetic`, `type`, the cause indexes
`exception_id` and `parent_id`, and a short `source`. Message redaction replaces emails, API
secrets (`redactApiSecrets()` in [`shared/secret-redaction.ts`](../../shared/secret-redaction.ts)),
URLs, quoted text, and digit runs. A chained `cause` is kept, scrubbed the same way, and a rejection
reason that is a plain string becomes the message. A renderer or API exception carries `screen`,
the route pattern it happened on. Renderer exceptions also carry `$pathname` and `$current_url`,
scrubbed the same way: no host, no query, and an all-digit segment is `:id`; PostHogBootstrap fills
in the window's current path for an exception that arrives without one. A main-process crash has
no path to read, so it carries no `screen`. A local API 5xx has no URL, so its
`screen` is the route pattern it failed on (`/api/orders/:id`), and none when no route matched. An error
captured through `capturePostHogBoundaryError`, or a rejection `posthog-js` autocaptures, from axios carries
`http_method`, `http_route`, and `http_status`, because its frames are all inside
`node_modules/axios`; `http_route` keeps only the first path segment followed by `/*`, because a
call can put a customer name, phone number, or search term in the next one. An error that
`posthog-js` autocaptures from a synchronous throw is sent without those three fields. Request
params, query, body, digest, log tail, and any order or customer field are dropped. Release builds
upload source maps when PostHog credentials are configured; see
[PostHog release builds](../maintainers/releases.md#posthog-release-builds).

**Offline behaviour.** Sends are best-effort. A failed send is dropped; there is no PostHog outbox,
and a send does not sit on the path between an order and a paid bill. Shutdown waits at most
`POSTHOG_SHUTDOWN_TIMEOUT_MS` (2 s) for pending events, so an unreachable host cannot hold up the
database close.

**Demo mode.** Not started.

## Store-attributed diagnostics

Diagnostics have a local support view and a separate automatic aggregate channel. Capture does not
depend on either transmission setting. The local `local_diagnostics` log is capped at 200 rows. Its
access controls, legacy event intake, and clearing behavior are documented in the
[API reference](../reference/api.md#diagnostics).

Automatic reports come from the closed capture registry in
[`main/lib/operation-failure.ts`](../../main/lib/operation-failure.ts). A report contains the
registered reason, operation, stage, classification, outcome, count, bounded time window, optional
UUID correlation references, and allowlisted facts. It contains no exception text, SQL, request path,
customer or order identifiers, payment amounts, or transaction references. Frontend, Electron, and
backend capture call sites use the registry; it owns the exact list and normalized tuples. Legacy
source-derived signatures remain local support evidence and are never sent through the v2 automatic
channel.

Menu CSV imports capture malformed input and row rejections with only bounded failed and changed-row
counts; the outcome is `partial` only when the import actually changed at least one row. Routine
login failures, authentication middleware rejections, and ordinary empty query results are not
capture points.

Reports are aggregated by UTC hour, sealed with immutable report IDs, and stored in
`store_diagnostics_outbox` before sending. The outbox holds at most 200 rows, and each flush sends at
most 20 reports. If reports are evicted, permanently rejected, or cannot be acknowledged, bounded
delivery-gap counters remain visible locally and are retried as safe aggregate reports when space is
available. Retries honor server `Retry-After` hints up to one hour. A report with an invalid or
mismatched acknowledgment is retained as a visible permanent rejection.

**Transmission gates.** Automatic delivery requires both `diagnostics_consent` and
`diagnostics_transmission_enabled`. The one-time upgrade migration enables transmission for
unconfigured legacy installs that already have users while preserving an explicit refusal; a fresh
install keeps transmission off until the merchant opts in through Settings. A merchant can change the
choice at any time through Settings. Consent changes synchronize with FloAdmin
using an idempotent change ID, and remote opt-out takes precedence over startup initialization. Cloud
deletion blocks all diagnostics delivery. With a configured signed cloud connection reports go to
FloAdmin. Without one, they use the anonymous collector only when `telemetry_enabled` is also on;
otherwise they remain local. Consent and transmission are separate from anonymous usage telemetry.

The health endpoint's response contract is documented in the
[API reference](../reference/api.md#diagnostics). Support tickets remain a separate user-initiated
channel and their outbox is unaffected by diagnostics preferences.

**Demo mode.** Nothing is sent.

## WhatsApp receipt delivery

Sends receipts, owner reports, and automated customer follow-ups over WhatsApp ([`main/services/whatsapp.ts`](../../main/services/whatsapp.ts),
[`shared/whatsapp-automation.ts`](../../shared/whatsapp-automation.ts)).

**Enabled by** the merchant through the WhatsApp settings route, which calls `enable()`. The module
starts with `state.enabled` false, so nothing is connected until a merchant turns it on.

Receipt outcome is summarised on the order as `whatsapp_receipt_status`, which `GET /api/orders`
returns per order.

**Templates and automated rules.** `whatsapp_automation_config` in `settings` stores customizable
templates (`receipt`, `feedback`, `loyalty_milestone`, `visit_milestone`, `winback`), six trigger
rules, and safety settings. `renderWhatsAppTemplate()` performs single-pass `{...}` placeholder
substitution across customer, order, loyalty, and store fields (formatting monetary amounts and
rounding loyalty points to the tenant currency's `currencyFractionDigits`) so substituted values are
never re-parsed as tokens. All six automated rules ship disabled (`enabled: false`):

- When a bill transitions to `paid` (through `POST /api/bills/:id/payment`,
  `POST /api/bills/:id/payments`, or committed exact-balance auto-settlement via
  `completeExactBalanceSettlement()`), `triggerBillPaidAutomation()` runs asynchronously in the
  background to evaluate `after_payment`, `points_threshold`, and `nth_visit` (`nth_visit` is
  deduplicated per order and customer across concurrent and sequential split-bill settlements).
- While WhatsApp is enabled and connected, a 5-minute background timer (`runScheduledAutomationSweep()`,
  also callable on demand via `POST /api/whatsapp/automation/run-sweep`) evaluates `feedback_delay`
  (bills settled at least `delayHours` ago and within 7 days of becoming due) and `winback` (active
  customers whose last paid visit was at least `inactiveDays` ago).
- When a store-level day close commits (`POST /api/cash-closures` with `scope = 'day'`; never on a
  per-staff shift close), `claimDayCloseZReportAttempt()` claims the `queued` row inside a SQLite
  savepoint in the close transaction and `triggerDayCloseZReport()` dispatches it after commit,
  formatting the stored day-close Z-report snapshot via `formatStoredZReportWhatsAppMessage()` (using
  the store `language`, regional formatting, and `timezone`, bounded to 4096 characters while preserving
  financial and drawer-reconciliation totals) rather than rendering a customer template. Configuring
  `z_report_day_close` requires role `owner` with `reports.view` and an explicit E.164 `recipientPhone`
  (never inferred from `business_phone`). Each day close claims at most one row in `whatsapp_messages`
  keyed by `cash_closure_id` (`idx_whatsapp_messages_auto_z_closure`) so repeated close requests or
  restarts cannot send duplicates, and claim/send errors are isolated so closing never rolls back. When
  WhatsApp is disabled or explicit Offline mode is on, automatic day-close dispatch is suppressed
  without queuing a row or triggering a delayed send on reconnection. When WhatsApp is disconnected or
  delivery fails, the single row is recorded as `failed` without automatic retry or opening a manual
  share window, leaving manual retry available through `POST /api/whatsapp/messages/:messageId/retry`.
- **Shift-close notice.** When the owner enables `shift_close_notice_config` (managed through
  `PUT /api/cash-variances/settings`, owner only) with an explicit E.164 recipient, closing a shift
  sends one short message after the response (closer, Z number, expected, counted, variance, flag).
  `onlyFlagged` (default on) limits it to flagged closes; system-closed shifts never notify. It uses
  kind `z_report` with `created_by_user_id = 'rule:shift_close_notice'` and claims one row per
  `cash_closure_id` (`idx_whatsapp_shift_close_notice_closure`). It is skipped, without queuing a
  row, when WhatsApp is off, Offline mode is on, or quiet hours apply, and it never blocks or fails
  the close.
- `POST /api/whatsapp/automation/broadcast` sends a selected template to up to 50 active customers
  matching visit, inactivity, and loyalty-point filters.
- Automated sends record `created_by_user_id` as `rule:<trigger>` (or `rule:broadcast`), which
  `GET /api/whatsapp/messages` exposes as `trigger_rule`. Report message kinds require
  `reports.view` for `z_report` and both `reports.view` and `reports.daily-sales.export` for
  `daily_sales_report` across history visibility, sending, and retry.

**Safety and anti-ban controls.** Inbound non-group DMs matching opt-out keywords (`STOP`,
`UNSUBSCRIBE`, `OPT OUT`, `OPTOUT`) automatically add the sender to `whatsapp_blocklist` when
`autoOptOutEnabled` is on. Customer-campaign automated sends check store-timezone quiet hours
(`quietHoursEnabled`, `quietHoursStart` to `quietHoursEnd`) and a per-customer 7-day automated message
cap (`maxPerCustomerPerWeek`), returning `quiet_hours` or `weekly_cap` when blocked; owner report sends
(`z_report` and `daily_sales_report`, manual or `z_report_day_close`) bypass quiet hours and weekly
customer caps and do not consume customer caps. Outbound sends to the
same recipient are serialized through `sendLocks` (`sendMessageWithLock()`), keeping the lock tail
chained onto the active send even when a waiting request cancels or aborts. All outbound sends enforce
disabled WhatsApp (`whatsapp_enabled`), Offline mode, `MAX_BODY_CHARS` (4096 characters on report
kinds `z_report` and `daily_sales_report`), transport
cooldown (`isInCooldown()`), the blocklist, a per-recipient hourly cap (`RATE_LIMIT_MAX_PER_HOUR`,
plus `RATE_LIMIT_MIN_GAP_MS` spacing on manual and report sends), a 10-minute duplicate-body filter,
simulated typing delay, and a content filter that rejects non-HTTPS URLs and URL shorteners.

**ACK timeout, late ACKs, and retry.** Outbound messages remain in `typing` (refreshing `typing_at` when
`socket.sendMessage` completes) until a Baileys `messages.update` server ACK (`status = 2/3/4`) arrives,
and every submitted attempt's external ID is persisted in `whatsapp_message_attempts`
(`recordMessageAttemptExternalId()`). `sweepAckTimeouts()` runs every 60 seconds
(`ACK_SWEEP_INTERVAL_MS`) while connected, on socket open, during scheduled automation sweeps, and on
startup (`initFromDb()`) to mark non-in-flight outbound rows still in `queued`, `seen`, or `typing` past
`ACK_TIMEOUT_MS` (5 minutes, or any unfinished pre-restart or unsubmitted rows on startup) as `failed`
with `error = 'ack_timeout'`. If a late ACK arrives after a row was marked `failed`, `advanceStatus()`
resolves the row by `external_message_id` or `whatsapp_message_attempts` (across retries and service
restarts), promotes it to `sent`, `delivered`, or `read`, clears `error` and `failed_at`, backfills
earlier timestamps via `COALESCE`, and ignores out-of-order lower-rank updates.
`POST /api/whatsapp/messages/:messageId/retry` (`retryMessage()`) coalesces concurrent retry requests and
atomically re-queues a `failed` row in place without creating duplicate rows, enforcing Offline mode
(`offline_mode`), `RATE_LIMIT_MIN_GAP_MS`, and all safety controls while excluding the retried row from
self-blocking in the 1-hour message count (`RATE_LIMIT_MAX_PER_HOUR`), weekly-cap, and duplicate-body
checks.

**Offline behaviour.** No work is started when the module is disabled, when Offline mode is on, when
it is in a terminal shutdown state, or when the request signal is aborted. Work already in flight is
cancelled when Offline mode turns on or during shutdown rather than left to fail late.

**Credential handling and session lifecycle.** Session files live under
`path.join(app.getPath('userData'), 'whatsapp-auth')`, created with mode `0o700`. On macOS DMG and ZIP
builds this resolves to `~/Library/Application Support/Flo Cafe/whatsapp-auth`; on Mac App Store
sandbox builds (`com.flo.desktop`) it resolves inside the app container at
`~/Library/Containers/com.flo.desktop/Data/Library/Application Support/Flo Cafe/whatsapp-auth`. The
session credential is not encrypted at rest, which is a consequence of the protocol library FloCafe
uses and a reason the containing filesystem matters:

- **Pairing and restart sequence (`515`).** Credential writes queued from an active socket's
  `creds.update` are serialized through `credentialWriteTail` (surviving a same-tick `515` socket
  replacement or shutdown unless disabled or invalidated by an auth wipe), and `startSocket()` awaits
  both `authCleanupPromise` and `credentialWriteTail` before calling `useMultiFileAuthState()`. When
  WhatsApp completes pairing with status `515` (`restartRequired`), the service reconnects immediately
  without surfacing a disconnect error banner.
- **Unpaired timeout (`408`), pairing-code fallback, and non-destructive cancel.** If an unpaired QR
  or pairing-code attempt closes with `408` (`timedOut`), the service returns to `disconnected` so
  the merchant can request a fresh code on demand. `connectWithPairingCode()` validates socket
  identity and cancellation before publishing a pairing code and restores QR mode if code generation
  fails while the socket remains open. Cancelling an in-progress pairing attempt via
  `cancelPairing()` (`POST /api/whatsapp/cancel-pairing`) closes the pairing socket without calling
  `logout()` or wiping `whatsapp-auth/`.
- **Transient disconnect and sleep/wake recovery.** When a paired session drops for a non-`401`
  reason, the service enters `connecting` with `lastErrorReason: 'reconnecting'` and retries after
  `RECONNECT_DELAY_MS`. On system resume (`powerMonitor.on('resume')` -> `handleSystemResume()`), the
  service reconnects immediately if the socket is absent or stale, and runs a bounded presence probe
  on an open socket to replace half-open connections left behind by macOS sleep.
- **Remote device unlink (`401`).** When WhatsApp closes the session with `401` (`loggedOut`), the
  service clears timers, sets `state: 'disconnected'` and `lastErrorReason: 'logged_out'`, clears
  `whatsapp_connected_phone`, and wipes `whatsapp-auth/` via `scheduleAuthWipe()` so the next
  connection attempt starts a clean pairing flow.

**Demo mode.** Connecting, sending and the share link are refused.

## FloAdmin cloud sync

Optional synchronisation with the FloAdmin back office, plus account deletion and recovery.

**Enabled by** `cloud_sync_enabled`, the switch in Settings → Privacy → Cloud Services. It ships
**on**: a fresh install writes it as `'1'`. Other
flags in the same group are `cloud_reports_enabled` and `cloud_command_polling_enabled` (legacy
`cloud_orders_enabled` rows on upgraded installs are ignored; marketplace integrations run through
the [Ordering Gateway](../reference/gateway-protocol.md) instead of `/api/pos/events`).

**Upgrade behaviour.** Migration 40, `v2_cloud_defaults_and_tax_toggle`, flips a store that had
`cloud_sync_enabled` set to `'0'` back on, but only when the setting's `updated_at` still lacks a
`T`. Seed-written SQLite timestamps have no `T`; an ISO timestamp means a merchant deliberately
changed it. The discriminator is that timestamp shape, and the migration deletes the obsolete
`cloud_pending_store_id` setting in the same step.

**Registration is zero-touch.** `start()` calls `maybeAutoRegister()` once at boot. The code states
the contract directly: the v2 endpoint creates or finds the live store and returns a working API
key immediately, so **there is no claim step, no pending state, and no human approval**. The
`cloud_registration_status` values in use are `unregistered`, `registered`, `registration_failed`,
`deletion_pending`, and `deleted`.

**Payment outcomes stay local-authoritative.** Payment routes capture typed diagnostics only after
the operation's outcome is known. A rollback is recorded as not applied; a notification failure
after commit is recorded as applied. Captures are queued asynchronously, and delivery does not
participate in the bill transaction or change its financial result.

**Offline behaviour.** `reload()` starts the signed support-ticket flusher when cloud sync is
configured. The diagnostics flusher runs when consent and transmission are enabled and either a
signed connection or permitted anonymous telemetry is available. It uses its own timer and does not
require an API key for the anonymous path. A failure in one flusher does not stop the others.

**Deletion and recovery.** A deletion request puts the store into `deletion_pending` or `deleted`.
`isCloudDeletionBlocking()` reports whether the current status blocks normal cloud work, and while
it does, `start()` returns without starting and queueing refuses with `queued: false`. Deletion
clears `cloud_sync_outbox`, `support_ticket_outbox`, and `store_diagnostics_outbox` together, so a
store that has asked for deletion is not holding queued payload for it.

**Demo mode.** Not started, and account and sync changes are refused.

## FloConnect

FloConnect is the optional link between the POS and the RevFlo phone app. The owner enables it in
Settings → Mobile Access, and it is off until then. The wire contract, pairing flows, limits and
settings API are in the [FloConnect protocol](../reference/connect-protocol.md); the code is
`main/services/connect/`.

The POS dials out to a relay server and holds one WebSocket, so nothing listens for the phone. A
phone is paired with a QR scan or a typed code, and the owner approves a typed code after comparing
a six-digit number. Reports are encrypted with a per-phone key that only the POS and that phone
hold, so the server relays them without reading them. The owner can name each paired phone; the name
stays on this POS.

**Offline and degraded states.** Without internet the connector retries with a growing delay and
the settings page shows `disconnected` and the next attempt time. Offline mode and demo mode do not
start it. When the operating system's secure storage is unavailable it does not start either, and
the page says so. A server that requires a newer protocol stops the connector for an hour and the
page asks for an update. Orders, billing, KDS and printing do not depend on it.

**Backup and restore.** The credential and phone keys are in secure storage, not the database.
A restore deletes every `connect_*` setting, so the restored store starts disabled and unenrolled
and the phones are paired again.

**Activation nudge.** A store that has never paired a phone sees a RevFlo button in the title bar
and an occasional card; both open the RevFlo card in Settings. The rules are in
[`shared/revflo-nudge.ts`](../../shared/revflo-nudge.ts) and
[`main/services/revflo-nudge.ts`](../../main/services/revflo-nudge.ts).

- *Activation* is the `revflo_activated` setting, written when a phone pairs or the paired-phone list
  is not empty. A store without it is recognised from a named phone or a `connect.device_paired`
  audit entry. It removes both surfaces for good, even if the phones are later revoked. Turning
  FloConnect on without pairing is not activation.
- *Audience:* `mobile-access.manage`, and also the owner with `cloud.manage` while FloConnect is off.
  Neither surface appears when FloConnect cannot run, or before onboarding completes. The button
  also hides while the cart has items and on kitchen, standalone and customer-facing screens.
- *Card:* `REVFLO_NUDGE_DEFAULTS` holds the thresholds and the maintainer kill switch. The card uses
  the same screen checks as the [review card](review-prompts.md) and also stays off the Mobile Access tab.
- *One at a time:* the review card, this card, the sponsor thank-you, diagnostics and What's New
  share the lock in [`proactive-surface.ts`](../../frontend/src/lib/proactive-surface.ts). If the
  review and RevFlo cards are ready together, the one that loses is not queued behind the other; it
  is checked again on a page change after 15 minutes.
- *State* is the `revflo_nudge_state` setting. `GET /api/revflo-nudge/eligibility` reads it and
  `POST /api/revflo-nudge/events` records `shown`, `accepted`, `snoozed` or `declined`, with `409`
  from anyone who is not eligible. `accepted` only snoozes; `declined` stops the card, not the button.

**Live reports.** `CloudSyncService.runCommand()` in
[`main/services/cloud-sync.ts`](../../main/services/cloud-sync.ts) serves five live report commands
for FloAdmin commands and, through the same builders, FloConnect (`report.dashboard`, `report.hourly`, `report.sales`, `report.items`, `report.payments`),
emitting `meta.report_contract_version: 1` payloads on `meta.basis: 'daily-sales-export'`. Store
`currency`, optional `currency_symbol`, `fraction_digits`, and `timezone` come from
`resolveRegionalSnapshot()` (see [regional settings](regional-settings.md)), and day bounds use
`business_day_start_time` (see [business time](business-time.md)). Single-day views (`dashboard`,
`hourly`) accept `date` or `range` (`today` or `yesterday`); range views (`sales`, `items`,
`payments`) accept `range` (`today`, `yesterday`, `last7` default, `last30`) or paired `from`/`to`
dates up to 370 inclusive days (`MAX_COMMAND_RANGE_DAYS`), plus `group_by` (`day`, `week`, `month`)
on `sales` and `sort_by` (`revenue`, `qty`) and `limit` (`1` to `100`, default `50`) on `items`.
`dashboard`, `sales`, `items`, and `payments` share `buildDailySalesExportDataset()` (see
[daily sales export](../reference/daily-sales-export.md)), while `hourly` aggregates paid `bills`
and `refunds` across the day's `[start, end)` UTC window bucketed by store-local hour.

## Integration API

Outside systems read the menu, send orders and keep records in step through
`/api/integrations/v1`. Routes and shapes are in the [API reference](../reference/api.md#integration-api);
the code is `main/services/integrations/` and [`shared/integrations.ts`](../../shared/integrations.ts).

**Enabled by** the owner in Settings → Integrations (`integrations.manage`). It is off by default.
The API listens where the rest of the POS does: this computer, the local network and Tailscale. A
server on the public internet cannot reach a POS behind a router, and browsers on other sites are
refused by CORS.

**Keys.** A key is `flo_ik_<id>_<secret>`. Only its HMAC-SHA256 verifier is stored and it is compared in constant
time. It is not a staff token and reaches no staff route. Each key names one external system, which
marks its orders and mappings. A key acts with the authority of the active staff member accountable
for it: a scope that person no longer holds is dropped, and deactivating that staff account revokes
the key rather than escalating it to an owner. "Select all" in the key form leaves out
`SENSITIVE_SCOPES` (recording payments, and changing coupons, customers or webhooks, and reading
reports), which the owner ticks separately.

**Writes** run the same handlers as the POS, so prices, tax, stock and the prepayment rules have one
implementation. The audit log and domain events name the key as actor. Where a record must name a
user, such as stock movements and order history, it names the accountable staff member and the entry
also carries the key id. Orders created with a key have no owning staff member.

**Orders.** A paid order must be `takeaway` or `dine_in` and needs multi-counter ordering to be on. It
follows the [prepayment rules](order-lifecycle.md): it reaches the kitchen once the payment is
recorded, without completing. Only `card` and configured payment methods are accepted, never drawer
cash or a customer wallet, and the amount must equal the total the POS calculates. If recording fails
the order waits unreleased, and the payment can be sent again. A cancel request succeeds only for an
order the same system created and only where staff would not need a manager's approval.

**Orders from outside platforms.** Two Integration API routes put an order in the
[order inbox](order-lifecycle.md#channel-orders). Both need a key with `orders:write`, and the owner's
acceptance setting decides whether staff accept the order. A new delivery platform connector uses
`channel-orders` with a `platform` block.

|                        | `POST /channel-orders`                            | the same with a `platform` block                          | `POST /partners/custom-api/orders`                                                            |
| ---------------------- | ------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Needs                  | the Integration API                               | also a key whose system name is not a built-in partner id | also the [Custom API partner](../reference/api.md#custom-api-partner) with `inboundOrders` on |
| Items named by         | FloCafe `product_id`, `variant_id` and add-on ids | the sender's own `external_id` codes                      | the sender's own `external_id` codes                                                          |
| Unknown item           | the order is refused                              | the order is held until staff link its item or discard it | the order is held until staff match its item or discard it                                    |
| Order types            | `dine_in`, `takeaway`, `delivery`                 | `takeaway`, `delivery`                                    | `takeaway`, `delivery`                                                                        |
| A resend is matched by | `gateway_order_id`                                | `gateway_order_id`                                        | `external_order_id`                                                                           |

A platform order's source is `partner:<external system>` and needs no partner connection. Its
`prepaid` is a note on the order and records no payment. See
[platform orders](../reference/api.md#platform-orders-on-the-inbox).

Each route has its own idea of a link. `PUT /mappings` and menu sync write `integration_mappings`.
The Custom API route reads only `partner_menu_mappings`, where links are per partner; only the
held-order screen creates the Custom API ones. A platform order looks for a link under its system name
in `partner_menu_mappings` first, then in `integration_mappings`. A `channel-orders` request without
`platform` uses no links.

Neither route takes a delivery address or the platform's prices: FloCafe prices the items from its own
catalogue. The Integration API reads an inbox order back by the sender's id
(`GET /channel-orders?gateway_order_id=`, with `orders:read`; on the Custom API route that id is the
`external_order_id`, and only a key whose system name is `custom_api` finds it), and has no call to
list them all, change one or cancel one. The sender can also
follow `channel_order.*` events through `GET /events`, with a key that has both `events:read` and
`orders:read`, or through a webhook.

Integration API menu sync goes one way, from the outside system into FloCafe. The Custom API partner
does not publish the FloCafe menu to a delivery platform.

**Menu sync.** The POS is authoritative. The owner allows website writes per field group: prices,
availability, names and descriptions, images. All are off by default.

- A write must carry `updated_at`, the time of the change on the website. It is refused as stale when
  the POS changed that field group later. Triggers record those times in `menu_field_changes`, so a
  sale that moves stock does not count as a change.
- A write that matches the current values changes nothing and raises no event.
- A new product needs prices and descriptions allowed, and starts unavailable unless availability is
  also allowed.
- `integration_mappings` links POS records to external ids. Deleting or archiving a record clears its
  mappings. Add-on groups and options keep a second entry, so
  [sync by external reference](../reference/api.md#menu-sync-by-external-reference) can revive a
  retired one.
- Inventory links, recipes and add-on stock have their own `inventory:` scopes. Menu scopes neither
  read nor change them.

**Events.** `GET /events` reads `integration_events`, which keeps at most 20,000 rows and 14 days. A
reader behind `oldest_available_seq` has to read the records again. Names of people and free text are
removed from events.

**Own webhooks.** With `webhooks:manage` a key sees, tests and resends only the webhooks linked to it.
It cannot create one: it leaves a request in [Agent requests](ai-assistant.md#agent-requests), and the
accountable person approves it and copies the signing secret. Revoking the key ends its requests.

**Connection check.** `main/services/integrations/connection-check.ts` proves both directions. The
store sends a signed `webhook.test` event with a one-time `data.check_code`, and the outside system
sends the code back to `POST /connection-checks` with its key. The result names the step that failed:
`event`, `answer` or `wrong_key`. A check changes no store data, ends after five minutes and is kept in
memory only.

**Demo mode.** The API answers `403`, and keys cannot be managed.

## Webhooks

Signed notices to a server the owner names, sent when selected domain events happen. The code is
[`main/services/integrations/webhooks.ts`](../../main/services/integrations/webhooks.ts) and
[`main/security/outbound-url.ts`](../../main/security/outbound-url.ts).

**Enabled by** adding a webhook in Settings → Integrations. None exist by default. A webhook starts
at the newest event, and events that happen while it is switched off are not sent later.

**Request.** An HTTPS `POST` with the event as JSON and these headers:

| Header             | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| `X-Flo-Webhook-Id` | The event id. A retry or replay keeps it, so a receiver can ignore repeats |
| `X-Flo-Timestamp`  | Unix seconds at sending time                                               |
| `X-Flo-Signature`  | `v1=` and the hex HMAC-SHA256 of `<timestamp>.<body>` with the secret      |

A receiver verifies the signature and rejects timestamps more than five minutes old. The secret
(`whsec_...`) is shown once and stored encrypted with Electron `safeStorage`; where that is
unavailable, webhooks cannot be added. Naming a source API key stops that key's own changes from being
sent back.

**Delivery.** Events are copied into `webhook_deliveries` after the business transaction commits, so
no sale waits on a receiver. Any `2xx` answer is success. Otherwise the delivery is retried after
10 s, 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h, then marked failed. Deliveries can be sent again
from the log. Delivered rows are kept for 7 days, failed rows for 30, and each webhook holds at most
5,000 waiting events.

**Address rules.** HTTPS only (a development build may also use `http://localhost`), no credentials in
the address, and only public addresses, checked again on the resolved address at connect time.
Redirects are not followed, a request times out after 10 s, and at most 64 KB of the answer is read.

**Offline behaviour.** Delivery pauses in Offline mode and resumes afterwards.

**Demo mode.** Nothing is queued or sent.

## Ordering gateway

Customers reach the menu and order at a domain the owner chooses, through a gateway that the POS dials
out to. The POS never accepts a connection from the internet. The wire contract is the
[gateway protocol](../reference/gateway-protocol.md); the code is `main/services/gateway/` and the
reference gateway in [`gateway/`](../../gateway/README.md).

**Enabled by** the owner in Settings → Online ordering (`settings.manage`). The gateway address is
`https://blue.flopos.com` unless the owner enters another; it must be a public HTTPS origin with no
credentials, path, query, or fragment (loopback HTTP is accepted only in unpackaged builds), resolved
addresses are checked as public at connect time, and redirects are not followed. The domain may be
left empty to get a free name from the gateway, and the setup code is needed only if the gateway's
operator gave one. A
store without a setup code is on the gateway's free plan, whose limits the card shows. Nothing connects before that, and
nothing about the feature runs in a store that never does it. Disconnecting revokes the credential at
the gateway when it can be reached and always clears this computer.

**Credential.** The gateway issues `flo_gw_<store>_<secret>`, shown once. It is stored in Electron
`safeStorage` in its own file in `userData`, never in the database, so a backup or export cannot carry
it. Where secure storage is unavailable, enrolling is refused. The settings that name the store sit in
the `settings` table under `gateway_*`; the credential file is ignored, and deleted, when they are
missing or name another store. `invalidateIntegrationCredentials` clears them on every restore and
import, so the owner connects again, and resets online payment configuration (see
[Online payments](online-payments.md#trust-boundaries)). The log sanitizer redacts credentials and
setup codes.

**What the POS sends.** The public menu (no costs, stock counts, SKUs or staff), whether it is taking
orders, and the status of each order that came through the gateway. It sends no customer details.
Telemetry and diagnostics carry no domain, address, key or order content from this feature.

**What the POS answers.** Order submissions go to the [order inbox](order-lifecycle.md#channel-orders)
as channel orders and wait for staff unless the owner chose automatic acceptance. A delivery platform
order with items FloCafe does not know is held for item linking first. Quotes use the
till's pricing. Requests for the [integration API](#integration-api) are forwarded over loopback only
when the owner has also allowed API access through the gateway, which is off by default, and only to
paths under `/api/integrations/v1/` with an API key. Nothing reaches a staff route.

**Domain.** The gateway checks that the domain points at it and that the owner published a
verification record, then that a certificate is served. The settings screen shows the records to
create, a Verify button and the gateway's own report. The POS does not look up DNS itself.

### Customer ordering page

The gateway serves a small page on the store's domain, with no POS code and no staff call, at
`/t/<code>` for a table, `/o/<order>` to follow an order and `/` for the menu alone. It is plain
script and styles in [`gateway/site/`](../../gateway/site), in the 32 languages of the app, right to
left where the language is, using the browser's language and the owner's as the fallback. It shows
categories, search, photos, variants and add-on groups with their rules, a cart, special instructions,
and tracking. The totals come from `order.quote`, which prices with the till's tax and charge rules.
The owner's Settings → Online ordering → Customer ordering page choose between **Browse and order**
and **Browse the menu only**, the note about paying, the Call waiter and Request bill buttons, a
counter or takeaway code that asks for a name, and whether a name or phone is asked at a table.
Payment is at the counter or to the server unless the owner enabled online payment: then the page
offers Pay now, which hands the customer to the provider's hosted checkout (the page has no card
fields), and any Manual-confirm methods the owner configured, which only record a reference for staff
to verify. See [online payments](online-payments.md).

**Table codes.** Each active table has a code with a 128-bit token, and so does the counter. The POS
keeps the token so it can print it again, and tells the gateway only its SHA-256, so the gateway
cannot print or guess a code. A code can be switched off, replaced (the printed one then stops
working), or replaced for every table at once; archiving a table revokes its code, so bringing the
table back never revives it. Unknown codes are counted against the client address and refused. **Printed
codes are physical, so they come back with a backup or a JSON import**; restore disconnects the gateway
but does not touch them, and a code made or replaced after the backup is not in it. Settings →
Online ordering → Table QR codes lists them with copy, on, replace and select; designs the card
(text above and below with `{table_name}`, `{store_name}` and `{url}`, a logo, an accent colour or
black and white, size, error correction, a Wi-Fi line, language and direction); and outputs a receipt
slip at 58 or 80 mm through the printer, an A6 card or A4 or Letter sheets to print, or PDF, PNG and
SVG files. Printing needs a connected domain. A logo on the code forces error correction level H, and
an accent too light to scan is kept off the code itself. See
[printing](printing.md#table-qr-slips).

**Asking for help.** Call waiter and Request bill reach the POS as one open request per table and
kind. Staff hear the `table_assist` alert, see the request on the order inbox and clear it; an
unanswered request closes itself after a day.

**Photos.** The menu carries only whether a product has a photo and its version. The gateway fetches
each photo from the POS when a customer first needs it, keeps it by version, and never sends a photo
the product no longer has.

**Offline behaviour.** The connection closes and the public site shows the last menu with ordering
off. Queuing orders while the POS is away is not offered. Provider webhooks that arrive meanwhile are queued
on the gateway and delivered in order on reconnect; the POS also asks the provider about every open
checkout when it reconnects.

**Demo mode.** Nothing connects, and enrolling is refused.

**Alerts.** A customer asking for the waiter or the bill raises `table.assist_requested` and the
`table_assist` alert for staff who can take orders. A connection that drops without the owner asking raises the `gateway.disconnected`
event and the `gateway_disconnected` sound alert for staff who manage settings, at most once every
five minutes.

## Support ticket outbox

A support request is written to the `support_ticket_outbox` table with a `status` of `pending`,
`sending`, `delivered`, or `failed`, plus `attempt_count`, `next_attempt_at`, and `last_error`. The
endpoint returns HTTP 202 when the ticket was queued and HTTP 503 when it could not be, so the
merchant gets a distinct answer for "saved, will send later" and "not accepted".

### The `log_tail` field

A ticket may carry a `log_tail` string holding the tail of the current session's log file.

- **Cap.** `LOG_TAIL_MAX_BYTES` is 200,000. The tail is cut from the end, keeping the most recent
  bytes, in both the IPC handler and the route. In the POS one-click help flow, the client bounds
  the attached log tail to 16,384 UTF-16 code units (`SUPPORT_LOG_TAIL_MAX_CHARS`) when opted in.
- **Window.** `LOG_TAIL_MAX_AGE_MS` is 7 days. The cut is made at the first line whose timestamp
  falls inside the window, not at a byte offset, so a quiet store's log is not cut mid-record. The
  byte cap is the backstop when the windowed content is still large.
- **Absent, not null.** A ticket with no log tail omits the field rather than sending an empty
  string. `logTail` is `undefined` when the request body has no non-blank `log_tail`.
- **Where it is persisted.** In the outbox row's `payload`, alongside the ticket's other fields,
  and sent by `queueSupportTicket()` as the `log_tail` property.
- **Redaction.** Both the `get-log-tail` IPC handler and `POST /api/support-ticket` pass the tail
  through `sanitizeLogTail()` in [`main/lib/log-sanitizer.ts`](../../main/lib/log-sanitizer.ts)
  (which first runs `redactApiSecrets()` in
  [`shared/secret-redaction.ts`](../../shared/secret-redaction.ts)) to redact AI provider API keys,
  URL userinfo and query-string secrets, bearer JWTs, `Authorization` headers,
  PIN/password/API-key/secret fields, and OAuth tokens while preserving stack traces, timestamps,
  and error codes. `POST /api/support-ticket` also sanitizes `cloud_last_error` and recursively
  sanitizes caller-supplied `diagnostics` (stripping `__proto__`/`constructor`/`prototype` keys,
  redacting `isSecretKey()` fields, and passing string values through `sanitizeLogTail()`).

### Linking a ticket to a known operation failure

When a cashier opens help from a structured failure, `POST /api/support-ticket` may include a
top-level `operation_failure` object:

```json
{
  "correlation_id": "550e8400-e29b-41d4-a716-446655440000",
  "client_ticket_id": "a stable UUID for this ticket submission",
  "operation_failure": {
    "capture_point": "fc.backend.payment.create.validation",
    "operation_id": "550e8400-e29b-41d4-a716-446655440000",
    "outcome": "not_applied",
    "facts": { "display_code": "customer_mismatch" }
  }
}
```

`operation_id` must be a UUID and must exactly match the top-level `correlation_id`. The server
validates the capture point, outcome, and optional facts against its closed operation-failure
registry, then stores the normalized tuple under `diagnostics.operation_failure`. The normalized
tuple contains the server-owned reason, operation, stage, classification, outcome, correlation ID,
and validated facts; callers cannot supply or override those fields. Invalid or unregistered
context is rejected without queuing a ticket. `client_ticket_id` remains the independent replay key,
so retrying the same ticket does not replace its original correlation or operation context.

For hardware printer dispatch failures, `operation_failure` captures
(`fc.backend.printer.{receipt,kot}.{queue,timeout}`) carry validated `kind`, `connection_type`, and
`failure_class` facts only when returned with a trusted backend correlation ID and approved capture
stage. Client-side printer errors without backend dispatch failure context omit `operation_failure`
while preserving sanitized diagnostics in the ticket body. Expected validation rejections (such as
insufficient stock, closed cash days, or required cash sessions) surface actionable guidance in the
POS and are classified as operational guidance rather than defects.

Tickets without `operation_failure` retain the existing manual-help contract. The optional
structured context does not add raw automatic logs or change the permission required to submit a
support ticket.

**Demo mode.** Ticket submission is refused.

## Error taxonomy and correlation

[`shared/error-recovery.ts`](../../shared/error-recovery.ts) declares `FloErrorCode` and the
canonical plain-language error recovery registry; [`main/errors.ts`](../../main/errors.ts)
re-exports `FloErrorCode` and adds backend error correlation helpers.

- `FloErrorCode` combines the canonical `ErrorRecoveryCode` buckets (`db.locked`, `db.disk_full`,
  `backup.pin_missing`, `backup.pin_invalid`, `backup.failed`, `print.tcp_timeout`,
  `print.webusb_permission_revoked`, `print.offline`, `tls.cert_mismatch`,
  `whatsapp.session_expired`, `update.signature_invalid`, `update.network_failed`,
  `offline.mode_active`, `network.offline`, and `unknown`) with subsystem-namespaced
  template-literal prefixes: `db.`, `print.`, `tax.`, `migration.`, `backup.`, `cloud.`, `update.`,
  `tls.`, `whatsapp.`, `offline.`, and `network.`. A new subsystem adds a namespace rather than a
  new ad hoc string.
- `ERROR_RECOVERY_REGISTRY` and `resolveErrorRecovery(errorOrCode, options?)` in
  [`shared/error-recovery.ts`](../../shared/error-recovery.ts) are dependency-free and classify
  structured error payloads, Axios rejections, and `FloErrorCode` values into localized
  `errorRecovery.*` message keys (`titleKey`, `causeKey`, `nextStepKey`) and optional typed
  recovery actions (`open-settings`, `open-diagnostics`, `open-printer-test`, `retry`) without
  exposing stack traces, file paths, or PII.
- [`frontend/src/lib/error-recovery-ui.ts`](../../frontend/src/lib/error-recovery-ui.ts) formats
  resolved entries into localized views and actionable toasts (`formatErrorRecoveryView`,
  `showErrorRecoveryToast`), failing closed on navigation buttons through `tenantCan()` and
  `SETTINGS_PAGE_ENTRY_PERMISSIONS` in [`shared/permissions.ts`](../../shared/permissions.ts).
- `correlationId()` returns a `randomUUID()`.
- `correlatedError(code, message, cause?)` builds an error named `FloOperationError` carrying the
  code, the correlation id, and optionally the cause.
- `errorDetails(error, fallbackCode)` reads a code and correlation id off any thrown value, falling
  back to a supplied code and a fresh correlation id, and always returns a `message`.

For support-ticket correlation, see
[Linking a ticket to a known operation failure](#linking-a-ticket-to-a-known-operation-failure).

## Verification

```sh
npm run test:offline-mode
npm run test:google-drive
npm run test:dropbox-backup
npm run test:telemetry
npm run test:support-ticket
npm run test:cloud-account-status
npm run test:cloud-live-orders-batching
npm run test:cloud-live-reports
npm run test:integrations
npm run test:mcp-integrations
npm run test:ai-resilience
npm run test:ai-degraded-mode
npm run test:recovery-cloud   # includes tests/cloud-deletion-recovery.test.ts
npm run test:gateway
npm run test:error-recovery
```
