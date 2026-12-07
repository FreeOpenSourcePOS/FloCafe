# Runtime and lifecycle

The main process owns startup, shutdown, and recovery. This page describes the order each phase
runs in and the rules that make a partially-started runtime safe to observe.

The relevant code is [`main/index.ts`](../../main/index.ts) (orchestration),
[`main/runtime-recovery.ts`](../../main/runtime-recovery.ts) (the pure decision functions),
[`main/window-recovery.ts`](../../main/window-recovery.ts) (failed-load, unresponsive-renderer, and
crash-dialog recovery), [`main/hang-watchdog.ts`](../../main/hang-watchdog.ts) (main-thread stall
detection), and [`main/shutdown.ts`](../../main/shutdown.ts) (drain and timeout primitives).

## Runtime state

`runtimeState` is one of `starting`, `ready`, `stopping`, or `failed`, and it is only ever set in
`main/index.ts`. Two pure functions in `main/runtime-recovery.ts` read it:

- `isRuntimeHealthy(state, services, shutdownRequested)` is true only when the state is `ready`,
  shutdown has not been requested, and all three servers report running. The `services` argument is
  built by `getRuntimeServices()`, which asks `isServerRunning()`, `isKdsServerRunning()`, and
  `isServerAppRunning()`. A server that is still binding therefore makes the runtime unhealthy.
- `decideRuntimeActivationAction(...)` maps state onto one of `show`, `create`, `wait`,
  `relaunch`, or `ignore`.

Both functions are deliberately pure and exported, and the suite in `tests/` exercises them without
booting Electron.

## Startup order

`initialize()` runs once, from `app.whenReady()`. Every step checks the shutdown flag before
continuing, so a quit during startup unwinds instead of half-starting. Before it,
[`main/early-startup.ts`](../../main/early-startup.ts), the first import of the main process, sets
`userData`, takes the single-instance lock, and selects live or
[Demo mode](demo-mode.md#selecting-the-environment).

1. `initDatabase()`. Demo mode then applies its training data; a live start writes any recorded Demo
   mode changes to the audit log.
2. `await startServer()` - the main API on `:3001`.
3. `cloudSync.start()`, `telemetry.start()`, `startPostHog()`, `startCloudBackup()`, `startWebhooks()`
   (skipped in Demo mode), followed by `startChannelOrderSweep()` and `localBackup.start()`
   (local-only, so they run in Demo mode too). `gatewayConnector.start()` follows: it starts no
   connection until the owner has enrolled, never connects in Demo or Offline mode, and is not
   started when `FLO_E2E_SKIP_OPTIONAL_NETWORK` is `1`. It reconciles again every 30 seconds, when
   Offline mode changes, when the database is replaced, and when the machine resumes from sleep. These are launched without
   `await`: no optional or background service may delay or fail startup.
4. `await startKdsServer()` - the KDS server on `:3002`.
5. `await startServerApp()` - the server app on `:3003`.
6. `await startSecureNetwork()`, then `startMdns()`, both unless `FLO_E2E_SKIP_OPTIONAL_NETWORK` is
   `1`. Secure Network needs the three bound HTTP ports and runs first so the mDNS record can carry
   the HTTPS endpoints. Demo mode does not start it. It never throws: a certificate, port, or encryption failure leaves HTTP
   serving and is reported in Settings.
7. `await initPrinter()`.
8. IPC handler registration.
9. `runtimeState = 'ready'`, and the relaunch guard is marked recovered.
10. `createWindow()`, then power-monitor recovery, child-process crash telemetry, the main-thread
    hang watchdog (`hangWatchdog.start()`), the tray, and the application menu.
11. On a non-store build, the auto-updater is configured and a delayed update check runs. Store
    builds report a `store-managed` one-shot status instead. Demo mode skips the updater setup and the
    tax pack check.

Nothing restarts FloCafe after a Windows restart: HTTPS, like every other surface, is available only
while the app is running.

If `initDatabase()` throws `SchemaVersionMismatchError`, `initialize()` intercepts it before the
generic startup-error dialog, quiesces database access, and enters `runDowngradeRecoveryFlow` in
[`main/downgrade-recovery.ts`](../../main/downgrade-recovery.ts); restoring a validated compatible
backup restarts `initialize()` from step 1, while choosing to update or exit runs cleanup and exits
with code `0` without modifying any files (see
[Data and migrations](data-and-migrations.md#the-two-fail-closed-rules)). If any other step throws,
the state becomes `failed`, `dialog.showErrorBox` reports the startup error, a safe failure
classification is captured for diagnostics on a best-effort basis, cleanup runs, and the process
exits with code `1`. A failed start in Demo mode also makes the next start live. A shutdown that interrupts startup is not treated as a failure.

## No window without a healthy runtime

`createWindow()` returns early and requests a relaunch unless `isRuntimeHealthy()` holds. The rule
is deliberate: a window whose data plane is not listening would show a broken POS, and the app
would have no way to recover from it. The same guard runs in `showMainWindow()` and in
`recoverFailedWindow()`.

## Activation

`handleMainWindowActivation()` asks `decideRuntimeActivationAction` what to do, and the mapping is
the whole policy:

| Situation | Action |
| --- | --- |
| Shutdown requested, or state is `stopping` | `ignore` |
| State is `failed` | `relaunch` |
| State is `starting` | `wait` |
| Not healthy, for any other reason | `relaunch` |
| Healthy and a window exists | `show` |
| Healthy and no window exists | `create` |

If the user activates the app while startup is still running, the request is recorded as pending and
replayed when `initialize()` settles. If startup fails while an activation is pending, a relaunch is
requested instead.

## Relaunch gating

Relaunches are gated on three levels so a broken install cannot loop.

1. **Within a process.** `createRelaunchGate` returns a one-shot function; every later call in the
   same process is ignored.
2. **Across process restarts.** `RUNTIME_RELAUNCH_ATTEMPT_FLAG` is appended to the relaunch argv.
   `hasRelaunchAttemptFlag` detects it on the next boot.
3. **Until recovery.** `createRelaunchAttemptGuard` treats the attempt as exhausted only while the
   process has not yet recovered. `markRuntimeRecovered()` is called the moment the runtime reaches
   `ready`, so a later, genuine failure can still relaunch.

When the gate reports exhaustion, `showRuntimeStuckDialog` presents the service states, the last
window load error if there was one, and the platform and version, and offers a diagnostic report
that carries no order, customer, or business data.

`performAppRelaunch` preserves the flags a relaunch depends on: `--disable-gpu` when GPU fallback
was triggered, and `--no-sandbox` and `--disable-dev-shm-usage` when they were already set, so
Playwright and CI runs survive the restart.

A [mode switch](demo-mode.md#entering-and-leaving) is a separate restart: it drops the relaunch
flag and `--live` from the arguments, and store builds ask the user to reopen the app.

## Window load failures

A window whose document URL has become `chrome-error://` is treated as a failed load.
`recoverFailedWindow` allows one in-place rebuild while the runtime is healthy. A second failure, or
a runtime that is not healthy, requests a relaunch rather than looping.

## Main-thread hang watchdog and renderer recovery

- **Main-thread hang watchdog.** [`main/hang-watchdog.ts`](../../main/hang-watchdog.ts) pairs an
  inline `worker_threads` heartbeat over a `SharedArrayBuffer` (250 ms heartbeat and check
  intervals) with `perf_hooks.monitorEventLoopDelay()` sampled every 5 seconds, using a 2-second
  stall threshold (`DEFAULT_STALL_THRESHOLD_MS`). It pauses on `powerMonitor` `suspend`,
  `lock-screen`, and `shutdown` events, treats worker timer jumps (`sleepJumpThresholdMs`) as OS
  suspension, and enforces a 3-second resume grace window (`DEFAULT_RESUME_GRACE_MS`) so lid-sleep
  and screen lock do not trigger false stall alerts. Stalls are deduplicated bidirectionally across
  both probes and captured as zero-PII `fc.electron.main.stall` diagnostics (`duration_bucket`,
  `source`).
- **Unresponsive renderer and crash dialogs.** `attachRendererUnresponsiveRecovery` in
  [`main/window-recovery.ts`](../../main/window-recovery.ts) tracks `unresponsive` and `responsive`
  events on the main window, pauses on `powerMonitor` `suspend` and `lock-screen`, and after 10
  seconds (`DEFAULT_UNRESPONSIVE_PROMPT_THRESHOLD_MS`) opens a localized non-destructive dialog
  offering **Wait** or **Reload Screen**. Reloading calls `webContents.reload()` only, leaving the
  local `:3001` backend and active shift intact. Each episode records a zero-PII
  `fc.electron.renderer.unresponsive` diagnostic (`duration_bucket`, `resolution`: `recovered`,
  `wait`, or `reload`). On a non-`clean-exit` `render-process-gone` event,
  `buildRendererCrashDialogOptions` displays a localized crash dialog from
  [`main/recovery-messages.ts`](../../main/recovery-messages.ts) (falling back safely to English)
  before replacing the window.

## Shutdown order

`createShutdownCoordinator` runs an ordered step list exactly once and shares a single promise
across all callers, so `before-quit`, `will-quit`, `SIGINT`, and `SIGTERM` cannot run cleanup twice.
`onShutdownRequested` pauses `hangWatchdog` with reason `'shutdown'` before the coordinator begins
stopping services.

The steps run in this order, which drains dependents before the things they depend on:

| # | Step | Blocks the database |
| --- | --- | --- |
| 1 | hang watchdog | no |
| 2 | tray | no |
| 3 | shared raster renderer surface | no |
| 4 | Secure Network (HTTPS fronts) | yes |
| 5 | Server App | yes |
| 6 | Main server | yes |
| 7 | KDS server | yes |
| 8 | cloud sync | yes |
| 9 | channel orders | yes |
| 10 | gateway | yes |
| 11 | connect | yes |
| 12 | webhooks | yes |
| 13 | telemetry | yes |
| 14 | PostHog | yes |
| 15 | cloud backup on quit | yes |
| 16 | cloud backup | yes |
| 17 | local backup | yes |
| 18 | WhatsApp | yes |
| 19 | shutdown backup | yes |
| 20 | Bonjour / mDNS | no |
| 21 | HTTP handler drain | yes |
| 22 | database admission | yes |
| 23 | database request drain | yes |
| 24 | close the database | close step |

Every HTTP listener is stopped before the database so that no handler can begin new database work
after the drain starts. The close step is skipped if any earlier step that blocks the database
failed, which leaves the file handle open rather than closing it under an in-flight request.

Each step is bounded by `SHUTDOWN_TIMEOUT_MS` (10 seconds). A timeout is fatal: the coordinator
calls `onFatalTimeout` and rethrows. The app exits with code 1 on a fatal timeout, except during
update installation or a relaunch, where the caller still needs the process alive.

Closing the main window does not quit the app. The window `close` handler calls `preventDefault()`
and hides the window unless quitting, so a hidden POS keeps serving. `window-all-closed` quits on
every platform except macOS, and even then only when startup has finished (`runtimeState !== 'starting'`)
and no window recovery is in progress.

The native Playwright harness launches the real app with the POS window held hidden
(`FLO_E2E_HIDDEN_WINDOW=1`, which the harness sets unless `FLO_E2E_SHOW_WINDOW=1`), so a local
`npm run test:e2e:electron` does not take over the developer's desktop. The renderer still runs
unthrottled. macOS only delivers native window-state changes and `prefers-color-scheme` updates to
a shown window, so those tests are skipped in hidden mode; CI sets `FLO_E2E_SHOW_WINDOW=1` because
its virtual display has no desktop to disturb.

## `node dev-server.js` diverges from the packaged app

`dev-server.js` is the supported way to run the backend without Electron, and it is useful for API
work. It is **not** a faithful subset of startup: a developer debugging against it sees a
materially different service set than a packaged install.

`dev-server.js` mocks the `electron` module and then calls `startStandaloneServers` from
[`main/standalone-startup.ts`](../../main/standalone-startup.ts), which does exactly this:

1. `initDatabase()`
2. `startServer()`
3. `startKdsServer()`
4. `startServerApp()`

Everything else that `initialize()` starts is absent:

| Service | Started by `dev-server.js`? |
| --- | --- |
| Main API, KDS, Server App, database | yes |
| cloud sync, telemetry, cloud backup (Google Drive and Dropbox), webhooks, channel-order sweep | no |
| mDNS advertisement | no |
| Secure Network (HTTPS) | no |
| Printer initialization | no |
| Electron windows, tray, menu, auto-updater, hang watchdog, power-monitor recovery | no, there is no Electron runtime |

Its shutdown path is a hand-written sequence that mirrors the drain order but skips the hang
watchdog, tray, raster surface, cloud sync, channel orders, gateway, connect, webhooks, telemetry,
cloud backup, and mDNS steps, because those services were never started.

**Practical rule:** reproduce a cloud-sync, backup, printer, or LAN-discovery bug against a packaged
build, not against `dev-server.js`. If a behaviour only appears under `npm run dev`, check whether
`initialize()` does something `startStandaloneServers` does not.

## Uncaught failures outside the lifecycle

`uncaughtException` and `unhandledRejection` are logged and reported to telemetry. They do not by
themselves trigger cleanup; the shutdown entrypoints decide whether the process is exiting.
