# Demo mode

Demo mode is a training environment in the same installation. It has its own database and folder,
sends nothing to a printer or an online service, and leaves the live data untouched. Switching modes
restarts the app, and one process is only ever live or demo.

The relevant code is [`main/early-startup.ts`](../../main/early-startup.ts), the
[`main/demo/`](../../main/demo) modules, [`main/routes/demo.ts`](../../main/routes/demo.ts), and
[`shared/demo.ts`](../../shared/demo.ts).

## The rule for new code

Every path that opens an outbound connection or drives a physical device must check `isDemoMode()`
from [`main/demo/runtime.ts`](../../main/demo/runtime.ts) (the renderer uses
[`frontend/src/lib/demo.ts`](../../frontend/src/lib/demo.ts)) and do nothing, refuse, or use the
virtual printer. The network guard and the request guard below are backstops, not a substitute.

All three servers report `demo` on `GET /api/health`.

## Selecting the environment

The marker `flo-mode.json` in the live `userData` directory records which environment starts next,
any pending reset or delete, and mode changes the live audit log has not recorded yet. A missing or
damaged marker means live.

`main/early-startup.ts` is the first import of the main process. It:

1. Sets the `userData` directory.
2. Takes the single-instance lock on the live directory, in both modes, so a live and a demo
   instance cannot run together.
3. Reads the marker and applies `--live` and any pending reset or delete.
4. In Demo mode, points `userData` and the log directory at `<live userData>/demo-environment` and
   installs the network guard.

In Demo mode the database is `flo.db` in the demo folder, whatever the development project root or
`FLO_E2E_DB_PATH` say. Local backups go to `FloCafe/Backups` inside the demo folder, so they never
add to or prune live backups.

## Entering and leaving

The controls are in Settings → Demo mode and require `demo-mode.manage`, which only the owner role
holds and which cannot be reassigned. The change endpoints accept requests from the POS computer
only.

| Action | Where | Confirmation | Effect |
| --- | --- | --- | --- |
| Start | Live | Master PIN and a checkbox | Writes the training data, records the change, restarts |
| Exit | Demo | None | Restarts into live mode |
| Reset | Demo | Dialog | Restarts the demo and rebuilds it from its starting data |
| Delete | Demo | Dialog | Restarts into live mode and removes the demo folder |
| Delete | Live | Master PIN | Removes the demo folder |

Starting is refused while a shift is open or an order is unfinished, and the response lists them.
Reset and delete remove files only inside `demo-environment`, never follow a link out of it, and do
not use the live database initialize or reset paths. A pending reset or delete is applied before the
demo database is opened.

A restart drops `--live` and the runtime relaunch flag from the arguments. Store builds do not
relaunch themselves: they ask the user to open the app again. A crash leaves the marker unchanged, so
the app reopens in the same mode. If startup fails in Demo mode, the next start is live.

To force live mode from a command line, start the app with `--live`.

`dev-server.js` has no restart handler and does not read the marker: it always runs live, and the
change endpoints return `demo_unsupported`.

## Training data

The live app writes `demo-seed.json` into the demo folder before it restarts, so the demo process
never opens the live database. The demo database is created by the normal migrations, and the seed is
applied only while it has no accounts.

| Choice | Contents |
| --- | --- |
| Copy of this store | Store, regional, tax, receipt and workflow settings on an allowlist; menu, variants, add-ons, supplies and recipes; tax configuration; kitchen stations; tables and counters; payment methods and expense categories; names, roles and category assignments of active staff |
| Sample cafe | The same allowlisted settings with the built-in demo setup profile, including made-up staff and customers |
| Continue | The earlier demo database, unchanged |

Credentials, keys, tokens, real customers, transactions and printer devices are never copied. Uploaded
alert sounds, merchant print templates and changed role permissions are not copied either, so the demo
uses the defaults. An optional week of paid sample orders, numbered `TRAIN-`, gives reports and day
close something to show.

Every demo account has the password `training` and the PIN `1234`. The owner signs in as
`owner@demo.local`; copied staff are `staff1@demo.local` onwards. The demo has no Master PIN. These
values are public: while the demo runs, anyone on the local network who can reach it can read the
copied menu and staff names.

## What is switched off

| Area | Behaviour in Demo mode |
| --- | --- |
| Optional online services | Offline mode is forced on. Cloud sync, telemetry, PostHog and cloud backups (Google Drive and Dropbox) are not started; the updater, tax pack check and Secure Network are skipped. See [Cloud integrations](cloud-integrations.md). |
| Requests that act outside the demo | Writes to WhatsApp, cloud, cloud backup, Google Drive, Dropbox, Offline mode, support ticket, Secure Network, FloConnect, database restore, import, initialize, currency reset and cloud recovery routes return `403` with code `demo_mode` |
| Integration API and webhooks | The [integration API](cloud-integrations.md#integration-api) answers `403`, keys and webhooks cannot be changed, and no webhook is queued or sent |
| Desktop actions | Restore, the restore file picker, database initialize and the WhatsApp share link are refused over IPC. External links do not open. |
| Ordering gateway | Enrolling is refused and nothing connects, so no menu or order leaves the computer. See [Cloud integrations](cloud-integrations.md#ordering-gateway). |
| Online payments | Only the simulator is offered; provider keys are ignored and cannot be configured, and Manual-confirm methods are not offered. See [Online payments](online-payments.md). |
| Network | The main process can open connections to this computer only, which also excludes network printers. Renderer requests outside loopback and this computer's bound HTTP listeners are cancelled, and the desktop KDS window loads over `127.0.0.1`. Devices on the local network can still connect to the app. |
| Printers | Everything goes to the [virtual printer](printing.md#virtual-printer) |

## Marking

Every surface shows a persistent banner and a coloured frame. Window titles and the tray tooltip
start with `[DEMO]`, downloaded and exported file names start with `DEMO-`, rendered PDF documents
carry a `DEMO` watermark, and the mDNS record carries `demo=1`.

Eligible signed-in dashboard surfaces also show the interactive Demo Mode walkthrough, whose
virtual-printer step connects to [`DemoBanner`](../../frontend/src/components/demo/DemoBanner.tsx)
and whose device-local walkthrough and Demo tour progress clear when entering, leaving, resetting,
or deleting Demo mode; see [Getting Started walkthrough](frontend.md#getting-started-walkthrough).

## Audit

A demo session writes only to the demo audit log. Entering, exiting, resetting and deleting are
recorded in the live audit log: the marker holds who and when, and the next live start writes the
entries. Deleting demo data from live mode records its entry immediately.

## Verification

```sh
npm run test:demo-mode
npm run test:demo-frontend
npm run test:e2e:demo
```

`test:e2e:demo` runs `*.demo.spec.ts` against the browser test server started with `E2E_DEMO=1`,
which serves the demo database with the sample seed. It needs `npm run build` and
`npm run build:frontend` first.
