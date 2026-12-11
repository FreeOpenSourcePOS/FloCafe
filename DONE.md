# Partner menu and availability sync (backend)

## Done
- Adapter interface: `pushMenu` (neutral snapshot in, external ids out) and `pushStoreOpen`; implemented in the mock adapter.
- `menu-snapshot.ts` reshapes `buildPublicMenu()` (the gateway's public menu; `main/services/menu-sync.ts` does not exist, the website-write `integrations/menu-sync.ts` is unrelated) into a partner-neutral snapshot. No second menu model.
- `menu-push.ts` pushes and upserts external ids into `partner_menu_mappings`; inbound mock orders for pushed ids map without the fix-up screen.
- `menu-sync.ts`: pushes to partners with `menuSync`; debounced (5 s) automatic push on `menu.product|category|addon_group.*` events (stock flips keep their own push); `channel_ordering_paused` changes push open/closed to partners with `availabilitySync`.
- Failures use `push-queue.ts` (new kinds `menu`, `store`; migration 148 widens the CHECK, rows kept, idempotent).
- `POST /api/partners/:provider/menu/sync` (`settings.manage`).
- Docs: `docs/reference/api.md` Partner hub section.
- Tests: `tests/partner-menu-sync.test.ts` (wired into `test:partner-hub`), v148 checks added to the v145-v147 migration test.

## Checks run
lint, build, check:ratchets, docs:check, test:script-coverage, test:partner-hub, test:migration-v145-v147-partner-hub, test:migration-registry, test:channel-orders, test:upgrade-path, git diff --check. i18n:check not run (no UI strings). test:gateway not run (gateway code untouched).

## Gaps
See GAPS.md.
