# Partner money: done

- Migration 148 (`partner_order_money`, integer minor units) via `migration148` in `main/db-extra-migrations.ts`.
- `main/services/partners/money.ts`: set/get per-order money, per-channel breakdown.
- `PUT/GET /api/partners/orders/:id/money`; `GET /api/reports/partners` (store-timezone day bounds).
- Z-report extras gain `partnerSales`.
- `orders.fulfilled_by` verified: written on acceptance (asserted in `tests/partner-hub.test.ts`).
- Tests: `test:partner-money`, `test:migration-v148-partner-order-money` (wired into `npm test`).
- Docs: `docs/reference/api.md`.

Checks passed: lint, build, check:ratchets, docs:check, test:script-coverage, partner-hub, channel-orders, cash-report-extras, cash-closures, migration-registry, upgrade-path. i18n:check not run (no UI strings).

Gaps: see GAPS.md.
