# AI credits gateway specification

What a server must do to implement the [credits protocol](credits-protocol.md). The gateway is a
private service; its wire contract is public and its provider keys, prices and margins live only in
its secret store and database, never in files or the app. The ledger is the financial source of
truth.

## Principles

- **Server-authoritative.** Balances, prices, holds and grants live on the server.
- **Private by design.** The gateway stores no prompts, attachments or replies, only metadata:
  store, model, capability, tokens, credits, status and duration. No log line carries content.
- **One identity.** Requests are authenticated with the FloAdmin install signature; there is no
  second login.
- **Optional.** An unreachable or disabled gateway never blocks a POS order, bill, KDS or print path.

## Request flow

1. Verify the signature, the timestamp skew and the nonce replay cache.
2. Map the install to a credit account and check it is enabled and not suspended.
3. Apply per-account rate limits and the request size limit.
4. Replay a stored reply when the `Idempotency-Key` and body hash match a finished request.
5. Estimate the cost from input size and `max_tokens`, and create a hold atomically. Reject with
   `insufficient_credits` when the available balance is short.
6. Call the upstream provider.
7. Compute the real cost from upstream usage and the price table, settle it, release the
   difference, and return `credits_charged` and `balance` in the final event.

An aborted request settles only the usage actually incurred. An upstream failure settles nothing and
releases the whole hold. A sweeper releases holds that outlive their request.

## Tables

| Table | Holds |
| --- | --- |
| `credit_accounts` | One row per store: settled balance, enabled and suspended flags, per-account limits |
| `credit_ledger` | Append-only lines of type `grant`, `purchase`, `promo`, `hold`, `settle`, `release`, `refund`, `adjustment` or `expiry`. Each has a unique idempotency key, an actor and a reference. `amount` is the signed change to the settled balance; `hold` and `release` lines record the reservation and carry no amount. |
| `credit_holds` | Open reservations: account, estimate, request, expiry. Available balance is the settled balance minus open holds. |
| `credit_packages` | Admin-managed packages with prices per currency |
| `credit_pricing` | Per model and capability: input and output rate per million tokens, per image, per audio second, markup and `effective_from` |
| `purchases` | Checkout sessions and payment-provider event ids |
| `promo_codes` | Code, amount, usage limit, expiry |
| `grant_campaigns` | Admin-run grants with eligibility filters |
| `abuse_flags` | Flags raised by limits, refunds of spent credits and reconciliation drift |

## Integrity

- The balance never goes negative except through an admin adjustment.
- Every mutation is one database transaction and is safe under concurrent requests: two requests
  that each fit alone but not together cannot both be held.
- Spend expiring credits first. Expiry is configurable: welcome grants may expire; purchased
  credits default to never.
- Each ledger line's idempotency key makes retries and webhook replays no-ops.

## Free credits and abuse control

- A new store gets a one-time welcome grant. Amount and on/off are admin settings. Claiming
  requires a verified owner email; until then the balance endpoint reports
  `requires_verified_email`.
- Existing stores get grants through campaigns with eligibility filters (app version, last seen,
  plan), idempotent per campaign and account.
- Limits: one welcome grant per verified email and per install fingerprint (`X-Flo-POS-Hash`),
  registration velocity limits, per-account rate and daily spend caps, abuse flags and suspension.
- Free credits work only on models marked free-tier-eligible, with capped output tokens. Image
  generation is excluded unless an admin enables it.

## Buying credits

- Checkout is a hosted page; no card data touches the POS or the gateway. Packages and prices are
  admin data.
- Payment goes through a provider abstraction with `createCheckout`, `verifyWebhook` and `refund`.
- Webhooks verify their signature, are idempotent by provider event id, and add credits only after
  confirmed payment.
- Refunds and chargebacks write negative ledger entries. When the credits are already spent, the
  balance clamps to zero and an abuse flag is raised.
- Receipts are sent and purchase history is available to the store and the admin.
- Builds distributed through the Mac App Store and Microsoft Store hide purchase buttons by
  default; existing balances and grants still work.

## Webhooks

Verify the provider signature before reading the body. Store the provider event id with a unique
constraint; a replayed event returns success and changes nothing. Credit a purchase only for a
paid, confirmed event.

## Reconciliation

A scheduled job compares ledger usage against upstream provider usage per model and period and
alerts on drift beyond a configured tolerance. Drift raises an abuse flag for review and never
changes balances by itself.

## Security

- Provider keys live only in the server's secret manager, with rotation from the admin.
- Signatures use a timestamp skew window and a nonce replay cache; rate limits and request size
  limits apply per account.
- Admin adjustments need a reason and are audited; a second approver may be required above a
  threshold.
- The ledger has an export for accounting.

## Retention and deletion

Request metadata is kept under an admin-configurable retention policy. Account deletion through the
FloAdmin flow deletes or anonymises gateway metadata and keeps only the financial records the law
requires.

## Verification

A server implementation passes the same fixtures and validators as the POS
(`shared/credits-fixtures.ts`, `shared/credits-protocol.ts`) and tests concurrent holds and
settlement arithmetic, idempotent retries, hold expiry, abuse limits, webhook replay and the refund
clamp. `tests/helpers/mock-credits-gateway.ts` is the in-process reference for the client-visible
behaviour.
