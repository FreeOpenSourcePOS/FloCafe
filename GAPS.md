# Gaps: Custom API partner

- No UI work: the connect form is generated from the registry's `credentialFields`, so `webhook_url` and `webhook_secret` appear with their English registry labels only. Their translation was not checked or added.
- Inbound routes reuse the `orders:write` scope; a dedicated scope would need new strings in all 32 locales.
- Inbound requests are protected by the bearer key, `Idempotency-Key` and per-event ids, not by a timestamp window. Only outbound webhooks carry a signed timestamp.
- Webhook URLs follow the shared outbound rules (public HTTPS in packaged builds), so a receiver on the shop LAN is refused outside development builds.
- Only `delivery.requested` and `delivery.cancelled` are sent. `pickup_address` is empty because the hub has no store address for dispatch yet.
- `npm run format:check:backend` fails on 149 files that this branch does not touch; all files changed here pass.
