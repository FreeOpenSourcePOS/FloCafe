# Online payments

Online payments are an optional extension of customer ordering. They are disabled by default and
do not sit on the POS, billing, kitchen, or printing paths. The provider catalogue and its
verification state are in the generated [payment provider registry](../reference/payment-providers.md).

## Trust boundaries

FloCafe uses hosted checkout. Card details go from the customer's browser to the provider and do
not pass through the POS or reference gateway. The POS computes the amount and currency and remains
the payment authority. A provider webhook is only a notification: an adapter verifies it,
deduplicates its event id, and fetches provider status before a payment may be recorded.

Provider secret keys and webhook signing secrets are encrypted with Electron `safeStorage` in
`online-payment-credentials.bin` under the app's `userData` directory and bound to the database's
`online_payment_credential_id` setting. Reads expose only the last four characters. Database export
does not include the file and redacts `online_payment_provider`, `online_payment_enabled`,
`online_payment_auto_accept`, and `online_payment_credential_id` (keeping
`online_payment_expiry_minutes`). Database restore, import, initialize, and currency reset delete
`online-payment-credentials.bin` (reporting `cleanupPending: true` and blocking in-process reuse if
file deletion fails), and `invalidateIntegrationCredentials()` switches Pay now off and clears
`online_payment_provider`, `online_payment_auto_accept`, and `online_payment_credential_id`.
Diagnostic log sanitization covers the credential field names and known provider key prefixes.

## Provider availability

An automated provider is usable only when its registry entry has status `verified` and names a
recorded conformance run. The adapters for the providers in the registry stay `unverified`, hidden in packaged builds, and
cannot be enabled until their entry changes; the registry is the source for each status. `FLO_SHOW_UNVERIFIED_PAYMENT_PROVIDERS=1` makes their metadata visible for
adapter development but does not bypass the enablement check.

Demo mode exposes only the simulator. The simulator signs with a public secret, so
`paymentProvider('simulator')` resolves only in Demo mode or an unpackaged build; a restored
`simulator` setting in a packaged build neither advertises Pay now nor accepts its webhooks. Changing
provider never reuses the previous provider's stored secrets. Manual-confirm methods never claim automatic verification:
staff verify the customer-supplied reference outside FloCafe before recording it through the normal
payment path.

## Money representation

Provider boundaries use decimal strings. `main/services/online-payments/money.ts` converts with
`decimal.js` and rejects values with more fractional digits than the ISO currency permits. It
handles zero-decimal and three-decimal currencies explicitly.

## Stored state and configuration

Migration `add_online_payments` adds attempts, provider-event deduplication, and manual methods.
Attempts retain the quoted amount and currency, provider reference, expiry, the manual customer
reference and claim time, and reconciliation state. Manual methods carry their QR fields and sort
order. Provider fees are not represented.

`GET` and `PUT /api/online-payments` require `online-payments.manage`, which ships owner-only. The
Online ordering settings page shows provider status, write-only credential inputs, Pay now and
auto-accept switches (clearing the provider with Pay now off deletes the stored keys), and checkout expiry. An unverified provider cannot turn Pay now on.

## Payment lifecycle

`main/services/online-payments/lifecycle.ts` owns the flow. Money that was verified as received is
always settled on a bill, refunded, or flagged `needs_attention`; no path may leave it unaccounted for.
Pay now first requires a usable hosted checkout (`pay_now_unavailable` otherwise, before any inbox
order exists). It creates one open checkout per inbox entry for the quote the POS computed; concurrent
requests share it, while opening a checkout is refused (`payment_not_open`, re-checked inside the
transaction) if another `pending`, `succeeded`, `refunded`, or `needs_attention` attempt (including
a manual-confirm attempt) already exists on the inbox entry. A retry after a failed or expired attempt is a new attempt with its own reference
(`flo-<id>`, `flo-<id>-2`, ...), quote, expiry and status, and a late payment on an older attempt is
still matched to its row. A webhook is verified by the adapter, deduplicated by provider
event id, and never trusted directly: the adapter then fetches the provider's status for the stored
provider reference. A paid status whose amount or currency differs from the quote moves the attempt
and inbox entry to `needs_attention` and never auto-accepts. A paid attempt is not downgraded by a
late pending, failed, or expired event; a provider `refunded` status on a `succeeded` attempt flags
`needs_attention` (`refunded_after_accept`) if the order was already accepted, or audits
`online_payment.refunded` and returns a `pending_review` entry to `pay_later` (or `paid` if another
paid attempt exists) when no attempt still needs attention. Statuses are applied with the row re-read inside the same
transaction. A verified payment on an order that was rejected or expired is refunded (see Refunds); one
that repeats another `succeeded`, `refunded`, or `needs_attention` attempt, or whose amount differs, is flagged `needs_attention`.

Accepting a `paid` inbox entry requires a verified `succeeded` attempt (`payment_not_open`
otherwise), and records the payment through the normal bill payment route with the managed
"Online payment" method, the provider reference as `transaction_id`, and a channel actor. If the
paid amount no longer equals the current quote, acceptance is refused with `paid_total_changed`
before any POS order exists, and rejecting the entry refunds the customer. If the bill total still
differs after the order was created, the order is linked and the payment is flagged
`needs_attention` (`accepted_total_mismatch`); nothing is thrown half done. Every attempt transition
is a compare-and-set on the expected status. An order may be accepted
while its checkout is open; a payment verified afterwards is recorded on its bill, or flagged when
that fails (for example no bill exists yet), and accept flags any payment that landed unsettled while
it ran. Rejecting holds the order's decision lock, so accept and a second reject return `in_progress`.
Rejecting or expiring an order closes its open hosted checkout and returns an unpaid
`pay_now_pending` entry to `pay_later`. If creating the checkout fails, the inbox entry is expired and
the customer is told Pay now is unavailable, so no live order remains behind a failed submission. An abandoned checkout expires with no
charge. A paid order expires like any other when staff do not decide in time. After a hosted payment is
verified on a pending order, it is accepted with a channel actor when the owner enabled
"auto-accept paid orders", or when the acceptance mode is automatic for its order type; otherwise it
waits for cashier approval as paid. A failed automatic accept leaves it in the inbox with the reason.

### Refunds

Rejecting or expiring a paid order, and a payment verified on an order that is already rejected or
expired, refund the money. The intent is recorded first and synchronously, in the same transaction as
the decision: the attempt becomes `needs_attention` with `last_error` `refund_pending` (the adapter
can refund) or `manual_refund_required` (it cannot, or the provider is not available), with an audit
entry (`online_payment.refund_requested` or `online_payment.manual_refund_required`). No transaction
spans the provider call. The refund then runs once per attempt at a time: the provider status is read
first, so a refund the provider already made before a crash is recorded instead of repeated. Success
sets the attempt `refunded` and audits `online_payment.refunded`. A provider failure or an offline
provider leaves `refund_pending`, audits `online_payment.refund_failed` once, and the
reconciliation sweep retries it. The sweep also keeps polling attempts closed in the last day, so a
payment whose webhook was lost is found and refunded. Rejecting never waits on or fails because of the
provider.

Staff see `manual_refund_required` and a failing refund as the order's `payment_state`
`needs_attention`: a red warning on the order's card, including under Recent for rejected and expired
orders, and on top of the inbox page while any order needs attention (`payments_attention` in the
summary). The warning clears when the refund completes and no other attempt on the inbox entry still
needs attention.

One reconciliation pass expires abandoned checkouts, re-fetches open references and closed ones from
the last day, then retries recorded refunds. It runs at startup, when the gateway connects, and every
five minutes; overlapping triggers share the running pass. Pending and recently closed attempts each
get a slice per pass, least recently checked first, so a busy store cannot starve newer attempts and a
lost webhook does not strand a payment.

Online payments are an ordinary named payment method, so the payment-method breakdown and Z-report
list "Online payment" separately. It is not classified as cash and does not affect the drawer.

## Adapters

`main/services/online-payments/adapters/` holds plain-`fetch` adapters for the automated providers in the
registry behind the `PaymentProvider` interface. Each takes an injected `fetch`, so tests replay the fixtures
in `tests/fixtures/online-payment-adapters.ts` and CI never contacts a provider. Provider error
messages carry only the HTTP status. Runtime resolution in `providers.ts` stays fail-closed: an
adapter becomes callable only after a maintainer verifies it against the provider sandbox, records
the run in the registry, and wires it in. Fixtures and signature schemes follow each provider's
public documentation and are not sandbox-verified.

`runProviderConformance` is the shared kit. It accepts `idOnlyPing` for providers whose webhook
carries no signature (Mollie) and `unsigned` for providers whose signature travels in the body
(Adyen). Adyen cannot refund from a payment link, so its adapter reports no refund capability.

## Manual-confirm payments

A Manual-confirm method is the honest option for a payment FloCafe cannot verify. It never
marks anything paid by itself. The owner configures any number of methods beside the one
automated provider: a name, instructions, an optional https payment link, and an optional standard
QR (UPI for INR, PIX for BRL, PromptPay for THB) that carries the exact amount. Methods live in
`manual_payment_methods`; `main/services/online-payments/manual.ts` owns the flow and
`/api/online-payments/manual-methods` configures it. A QR format is refused unless the store
currency matches, and Demo mode offers no manual method.

1. The customer chooses a method with Pay now. The POS quotes the order, opens one attempt with
   provider id `manual:<method id>`, and returns the instructions, link and a QR image generated
   from `shared/payment-qr.ts`. The attempt is pending and the order stays in the inbox. If
   starting the manual payment fails on a new order, the inbox entry is expired immediately.
2. The customer pays outside FloCafe and enters a reference. `payment.claim` stores it on the
   attempt and extends the order's expiry. Resending the same reference (case-insensitively) on an
   already-claimed open attempt returns the stored claim without extending expiry or writing a
   second audit entry; a different reference is refused with `reference_already_sent`. A reference
   that another payment or open claim already uses is refused (a partial unique index and
   `payment_transaction_refs`).
3. The inbox shows "Customer says paid, verify" with the reference. A cashier with
   `channel-orders.manage` and `payments.take` chooses Payment received or Not received.
   Receiving marks the attempt succeeded and the entry paid; the payment is then recorded through
   the normal bill payment route as "Online payment" with the reference as `transaction_id`, the
   attempt id as the idempotency key, and the audit actor `channel:manual`. When the order is
   already accepted it is recorded immediately, provided its bill exists. Not received closes the
   attempt and the order continues as pay later. Starting a manual payment is refused
   (`payment_not_open`) while any `pending`, `succeeded`, `refunded`, or `needs_attention` attempt
   already exists on the inbox entry; resuming, claiming, or confirming an open manual attempt is
   refused (`payment_not_open`) if another `succeeded`, `refunded`, or `needs_attention` attempt
   exists, and confirming or declining returns `in_progress` while an accept or reject decision is
   running on that order.

Rejecting or expiring an order closes an open manual attempt and charges nothing. Rejecting an
order whose payment was already confirmed flags a manual refund; no provider is called. The
provider reconciliation sweep and the webhook route ignore manual attempts.

The audit actions are `online_payment.manual_started`, `manual_claimed`, `manual_confirmed` and
`manual_declined`; the confirmation emits `payment.online.succeeded`. Customer pages carry the
payment choice in the order submission, so a resent submission shows the same checkout or
instructions. The integration API cannot submit a Pay now order.

## Manual-confirm QR payloads

`shared/payment-qr.ts` builds the text for UPI deep links, PIX static BR Codes, and PromptPay
credit-transfer QR codes, each with the amount. It produces a payload only.
