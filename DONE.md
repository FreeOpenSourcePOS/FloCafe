# Done: Custom API partner

- Inbound: `POST /api/integrations/v1/partners/custom-api/orders` (ingestPartnerOrder) and `POST .../partners/custom-api/deliveries/:id/updates` (applyJobUpdate), under the Integration API key auth with `orders:write` and an `Idempotency-Key`.
- Outbound: `delivery.requested` and `delivery.cancelled` webhooks signed with HMAC-SHA256 over `<timestamp>.<raw body>` (`X-Flo-Signature`, `X-Flo-Timestamp`, shared signer and outbound URL rules). Failures go to `partner_push_queue` (migration 148 allows kind `webhook`) and are re-signed on each retry. URL and secret live in the encrypted credentials file.
- Docs: Partner hub section of `docs/reference/api.md`.
- Tests: `tests/partner-custom-api.test.ts` (bad signature, replay window, idempotency, retries, no secrets in the database), wired into `test:partner-hub`; migration test extended for v148.

Checks passed: docs:check, lint, build, check:ratchets, i18n:check, test:script-coverage, test:partner-hub, test:channel-orders, test:gateway, test:integrations, test:migration-registry, test:upgrade-path, git diff --check. `format:check:backend` fails only on files this branch does not touch.

See GAPS.md for what is left.
