# Guatemala electronic invoicing (FEL)

FloCafe can certify each paid bill as a Guatemalan electronic invoice (FEL, Factura Electronica en
Linea) through the Ainnova (GuateFacturas) certifier. FEL is an optional network feature: the
register keeps selling without it, and a sale that cannot be certified is retried in the background
or handed to the customer as a contingency document. This page covers the document state machine,
the checkout and contingency flows, sales invoiced outside FloCafe, refunds, the print block, and
where configuration lives.

Invoices go to the Ainnova test or production environment, chosen in Settings. See
[Test and production environments](#test-and-production-environments).

## Module map

| Part | Source | Responsibility |
| --- | --- | --- |
| HTTP client | [`ainnova-client.ts`](../../main/services/fel/ainnova-client.ts) | `GeneraDTERest` and `AnulaDTE` calls: `POST` with Basic auth and every service parameter (including the service user and password) in one `PARAMETROS` header of `<Name>value</Name>` pairs. The JSON body is sent as pure ASCII, with accents as `\u` escapes, because Ainnova decodes the body as Latin-1. Timeout and parsing of `Resultado`. No business logic. |
| Document builder | [`document-builder.ts`](../../main/services/fel/document-builder.ts) | Pure function from a bill source to the `DocElectronico` JSON, with `decimal.js` amounts. |
| Bill source | [`bill-source.ts`](../../main/services/fel/bill-source.ts) | Reads persisted bill lines, charges, discount, and refunds into FEL lines. |
| Service | [`fel-service.ts`](../../main/services/fel/fel-service.ts) | State machine, certify, contingency, void, reissue, receiver correction, print snapshots. |
| Sweeper | [`fel-sweeper.ts`](../../main/services/fel/fel-sweeper.ts) | Background backfill, retries, and review flags. |
| Settings | [`fel-settings.ts`](../../main/services/fel/fel-settings.ts), [`credentials.ts`](../../main/services/fel/credentials.ts) | Non-secret settings, access-number range, encrypted credentials. |
| Routes | [`main/routes/fel.ts`](../../main/routes/fel.ts) | `/api/fel/*`, see the [API reference](../reference/api.md#fel). |

FEL is separate from the tax engine and tax packs. The document takes its VAT from the FEL formulas
below, never from the tax engine ([Taxation](taxation.md)). The backend owns document assembly,
amounts, and credentials; the renderer only asks to certify and shows the result.

## Data

Migration 139 (`add_fel_schema` in [`main/db.ts`](../../main/db.ts)) adds three tables.

| Table | Holds |
| --- | --- |
| `fel_documents` | One row per document. `UNIQUE (bill_id, sequence)` and `UNIQUE (nit_emisor, referencia)`; a partial unique index on `(nit_emisor, numero_acceso)`. Stores the exact `payload_json` sent, the receiver, the certifier answer (`serie`, `preimpreso`, `autorizacion`, `certified_at`), void data, `needs_review`, `last_error`, `attempts`, and `next_attempt_at`. |
| `fel_access_number_ranges` | One row per establishment: `range_from`, `range_to`, `next_value`. Bounds are `100000000` to `999999999`. |
| `fel_contingency_events` | One row per outage: `started_at`, `ended_at`, `motivo`, `document_count`, `reported_at`, `reported_by`. |

Migration 140 (`add_fel_external_sales`) adds `fel_external_sales`: one row per bill invoiced outside
FloCafe (`bill_id` primary key, `marked_by`, `marked_at`). See
[Sales invoiced outside FloCafe](#sales-invoiced-outside-flocafe).

Migration 141 (`add_fel_document_environment`) adds `fel_documents.environment`, `pruebas` or
`produccion`, set when the document is created. Documents from before it are `pruebas`.

Non-secret settings live in `settings` under `fel_*` keys, including `fel_installation_id`, an
eight-character identifier generated once. `referencia` is
`FC-<installation id>-<bill id>-<sequence>` and never exceeds 40 characters. Ainnova treats
`Referencia` as an idempotency key per issuer, so resending a document with the same `referencia`
returns the existing certification instead of issuing a second invoice. A certification whose answer
carries a different `Referencia` is not recorded: the document stays `pending` and is retried.

`sequence` is `0` for the first document of a bill and increments for each reissue. The current
document of a bill is the row with the highest `sequence`.

## Document states

```mermaid
stateDiagram-v2
  [*] --> pending: create (checkout, sweep backfill)
  pending --> certifying: send
  certifying --> certified: Ainnova accepts
  certifying --> pending: network error or timeout
  certifying --> rejected: Ainnova rejects the data
  rejected --> certifying: certify again (document rebuilt)
  certified --> voiding: refund or receiver correction
  voiding --> voided: AnulaDTE ok
  voiding --> certified: AnulaDTE failed
  pending --> voided: refund before any send (superseded)
  voided --> [*]: replaced by next sequence
```

| State | Meaning |
| --- | --- |
| `pending` | Stored and waiting to be sent. Either never sent, or the last send did not get an answer. |
| `certifying` | A send is in flight, or was in flight when the app stopped. `attempts` is incremented before the request leaves. |
| `certified` | Ainnova returned `NumeroAutorizacion`. The bill is locked against discount and charge edits. |
| `rejected` | Ainnova rejected the data, or the bill could not be turned into a valid document. `last_error` holds the reason. |
| `voiding` | An `AnulaDTE` request is in flight. |
| `voided` | The invoice was annulled, or an uncertified document was superseded without calling Ainnova. |
| `void_rejected` | Accepted by the schema and by `VOIDABLE_STATUSES`; the service does not write it. A failed void returns the document to `certified`. |

A bill needs FEL when FEL is enabled, the bill is `paid` or `partially_refunded` with a `paid_at`
at or after the activation time, `total - service_charge - round_off` is greater than zero, and the
bill is not marked as invoiced outside FloCafe. Bills below that threshold, or paid before
activation, report `not_required`; marked bills report `external`.

## Checkout and certification

1. The cashier pays the bill as usual. Payment logic does not change. With FEL enabled, the
   payment screens (normal and prepaid) offer **Invoice here** (the default, with the NIT field)
   or **Invoiced outside (SAT portal)**, which hides the NIT field.
2. The renderer calls `POST /api/fel/bills/:billId/certify` with the optional receiver NIT, before
   it prints, on every screen that completes a payment. When the cashier chose **Invoiced outside**,
   it calls `POST /api/fel/bills/:billId/external` instead, as described in
   [Sales invoiced outside FloCafe](#sales-invoiced-outside-flocafe).
3. `certifyBill` takes a per-bill lock, so two simultaneous requests for one bill (double click, two
   terminals) share one result and one `referencia`.
4. The receiver is normalized: upper case, spaces and hyphens removed. An empty value, `CF`, and
   `C/F` all mean consumidor final. A 13-digit value is a CUI (DPI) and is sent with
   `TipoReceptor` 2; it must pass the CUI check digit and have a valid department and municipality
   code, otherwise the request fails with `fel_invalid_cui`. Any other value is a NIT, sent with
   `TipoReceptor` 4, and must pass SAT's mod-11 check digit (the last character, `K` for 10),
   otherwise the request fails with `fel_invalid_nit`. Both checks run before any call to Ainnova,
   because Ainnova keeps every refused attempt as a `CREADO` draft in its portal. For both, Ainnova returns the registered name, which the ticket prints. A CF receiver on a document of Q2,500.00 or more fails with `fel_nit_required`
   before any call to Ainnova. Checkout enforces the same rule first: when the sale is invoiced in
   FloCafe and the amount excluding the tip is Q2,500.00 or more, the pay button stays disabled
   until a NIT is entered. The NIT / CUI field runs the same check-digit rules as the backend
   (`shared/fel-receiver.ts`), so a mistyped NIT or CUI also keeps the pay button disabled. If the backend still holds a bill for a missing or invalid NIT, the
   certify dialog asks for the NIT and says the invoice was not sent to the certifier.
5. The service builds the document, stores it as `pending`, and sends it. The send marks the row
   `certifying`, calls `GeneraDTERest` with an eight-second timeout, and repeats the call once
   immediately when Ainnova is unreachable.
6. Success stores serie, preimpreso, authorization, the receiver name and address Ainnova returned,
   and `certified_at`, and the response carries the print snapshot. A rejection stores
   `rejected` with the Ainnova message. An unreachable certifier leaves the document `pending` with
   `next_attempt_at` set by the backoff below.

Ainnova's `Resultado` decides the outcome, never the HTTP status. A `Resultado` object with
`NumeroAutorizacion` is success; an `HTTP 5xx`, an unreadable body, or an unexpected shape counts as
unavailable and is retried; anything else is a rejection.

A request that changes the receiver of a document that was already sent without a confirmed answer
fails with `fel_send_unresolved`, because the earlier send may already be a valid invoice for the
old receiver. Retry with the same NIT, or wait for the answer. A request that changes the receiver
of a contingency document (one with an access number) fails with `fel_contingency_receiver_locked`
unless the document is `rejected`, because the customer already holds it with that receiver.

A `rejected` document is sent again through the same certify endpoint with a corrected receiver.
The service rebuilds the payload with the stored `referencia`; a contingency document also keeps its
access number and issue date. The checkout dialog asks for the NIT when Ainnova rejects the data or
when the document is held with `internal:fel_nit_required` or `internal:fel_invalid_nit`; any other
`internal:` hold shows a review message. The order detail panel and the Settings document list offer
**Correct NIT and resend** on `rejected` documents to staff with `payments.take`.

### Amounts

The builder works from the persisted bill lines, not from the tax engine.

- Each active item is a line of kind `B`; delivery and packaging charges are lines of kind `S`.
- The tip (`service_charge`) and rounding (`round_off`) are excluded from the document. The receipt
  prints a note for the tip only; rounding has no note.
- The bill discount is allocated across lines in proportion to gross, in cents, with a deterministic
  residue.
- General regime, per line, prices include VAT: net is `(gross - discount) / 1.12` and VAT is
  `(gross - discount) - net`, each rounded to two decimals.
- Small taxpayer (FPEQ): `gross - discount` goes as exempt, with net and VAT `0`. SAT refuses any
  VAT on a FPEQ, even zero, and Ainnova emits one for every net amount. This rule lives only in
  `regimeLineAmounts`. The general regime always sends exempt `0`.
- The document total must equal the bill total minus tip and rounding to the cent. If not, the
  document is not sent and is held as `rejected` with `needs_review` set and `last_error`
  `internal:fel_total_mismatch`.
- `Fecha` is the store-local date at send time, and `Referencia`, `Moneda`, `Tasa` and `Reversion`
  are fixed by the builder. With a NIT receiver the document sends `Nombre` empty and Ainnova
  returns the registered name; CF sends `Consumidor Final` and `Ciudad`.

`TipoDoc` is `1` (FACT) for the general regime and `3` (FPEQ) for the small taxpayer regime.

### Immutability of certified bills

While the current document is `pending`, `certifying`, `certified`, or `voiding`, the bill rejects
discount and charge changes with `409 fel_bill_locked`. The guard covers the bill discount routes
(`POST /api/bills/:id/applyDiscount` and `/discount`), `PATCH /api/bills/:id/charges`, and, for
every bill of an order, `PATCH /api/orders/:id/discount` and `PATCH /api/orders/:id/convert-to-takeaway`.
A refund is the only way to change a certified sale.

## Sales invoiced outside FloCafe

A restaurant may invoice some sales itself on the SAT portal. Marking such a bill keeps FloCafe from
issuing a second invoice for it. The mark records only who marked the bill and when; the portal
invoice number is not stored.

- `POST /api/fel/bills/:billId/external` marks the bill and `DELETE` on the same path removes the
  mark. Both need `payments.take`, take the per-bill lock, answer with the FEL view, and change
  nothing when the bill is already in the requested state. They are audited as
  `fel.external_marked` and `fel.external_unmarked`.
- The mark is refused with `409 fel_external_not_allowed` when FloCafe may already have issued an
  invoice: the current document is `certified` or `voiding`, carries an access number, or was sent
  without a confirmed answer (`attempts` above zero, not `rejected`). A bill that does not need FEL
  is refused the same way.
- A `pending` document that was never sent, or a `rejected` one without an access number, is retired
  by the mark: it becomes `voided` with `void_reason` `superseded_external`, without calling
  Ainnova. Unmarking and certifying later builds the next sequence.
- While marked, certify returns the `external` view without calling Ainnova; contingency and
  receiver correction answer `409 fel_bill_external`; the sweeper never backfills the bill;
  discounts and charges stay editable; refunds are recorded without calling Ainnova. Each part of a
  split check is marked separately.
- The ticket prints the title `COMPROBANTE NO FISCAL` with no serie, authorization, access number,
  or FEL phrases, plus the tip note when there is a tip. A WhatsApp share sends the same non-fiscal
  receipt.

At checkout the renderer marks the bill as soon as the payment settles it, without waiting for the
cashier to print, share, or close the success screen, so the sweeper cannot certify it first. Later
prints and shares of that checkout reuse the result and never post the mark again. When the mark is
refused, the cashier sees the reason and the bill is certified as usual. Any other failure opens the
FEL dialog at once, which warns that the sweeper will certify the sale if it stays unmarked and
offers to retry the mark, invoice the sale in FloCafe, or close without printing; it never certifies
on its own. If an earlier mark did go through, **Invoice in FloCafe** gets the `external` view back
and the dialog says the sale was already marked before printing the non-fiscal receipt. The order
detail panel offers **Invoice in FloCafe** on a marked bill, which removes the mark and certifies
with the NIT entered; when that certification fails, the panel says the mark was removed and the
sweeper will certify the sale. The panel never offers to mark a bill: the choice to invoice outside
is made only at checkout, and a sale charged with **Invoice here** is always certified by FloCafe.
Settings lists marked bills under the **Invoiced outside** filter
(`GET /api/fel/documents?status=external`, newest first, up to 500).

Marks live in the database. Restoring a backup taken before a mark loses that mark, and the sweeper
then certifies a sale that was already invoiced on the SAT portal. After a restore, the owner should
review recent sales and mark the ones invoiced outside FloCafe again.

## Contingency

Contingency covers connectivity and certifier availability, never data rejection. The cashier
requests it with `POST /api/fel/bills/:billId/contingency` after a certification attempt fails.

- Allowed only while the document is `pending` or `certifying`. A `rejected` document fails with
  `fel_contingency_not_allowed`.
- In one transaction the service takes `next_value` from the establishment's range, increments it,
  writes the number as `numero_acceso` and `InfoDoc.NumeroAcceso`, fixes `Fecha` to the issue date,
  and assigns the document to the open contingency event of that establishment (opening one when
  none is open). A number is never reused, even if the document is later annulled.
- No range configured returns `409 fel_access_range_missing`. An exhausted range returns
  `409 fel_access_range_exhausted` and consumes nothing.
- After a database restore or import, contingency returns `409 fel_access_range_needs_review` and
  consumes nothing until the owner saves the range again with `PUT /api/fel/access-range`, which
  clears the flag. Settings shows a warning while the flag is set. The restored counter may be
  behind numbers already given to customers, so the owner checks the range before reuse.
- `PUT /api/fel/access-range` accepts `from` and `to` between `100000000` and `999999999`. A range
  that starts at or after the next number moves ahead; otherwise the range must still contain the
  next number. `GET` reports `remaining`, `total`, and `lowWarning`, which is true below 10 percent
  remaining.
- The printed Documento en Contingencia carries the issuer, NIT, access number, issue date,
  receiver, and the configured legend. It has no serie, number, or authorization.
- The sweeper certifies contingency documents first. The stored issue date is kept when the document
  is sent, because Ainnova refuses dates older than five days. Documents older than 96 hours since the
  issue date (`CONTINGENCY_DEADLINE_HOURS`) are flagged `nearDeadline` in the document list.
- A contingency document that Ainnova rejects stays `rejected` with `needs_review = 1`. Staff
  correct the receiver with **Correct NIT and resend** and it is certified again with the same access
  number and issue date.
- An event closes when none of its documents is still `pending` or `certifying`. `ended_at` is the
  first successful certification after `started_at`, or the close time when none exists. A new
  contingency request after certification has recovered starts a new event.
- `POST /api/fel/contingency-events/:id/reported` records that the owner filed the SAT notice.
  FloCafe does not file it.
- A bill with an uncertified contingency document cannot be refunded or have its receiver corrected
  until it certifies (`fel_contingency_pending`).

## Sweeper

The sweeper in `fel-sweeper.ts` runs every 60 seconds from startup and stops on shutdown, aborting
any request in flight. Each run does nothing while Offline mode or Demo mode is on or FEL is
disabled.

1. **Backfill.** Paid bills that need FEL, are not marked as invoiced outside FloCafe, and have no
   live document become `pending` CF documents, in batches of 100 ordered by bill id with a cursor.
   A bill must have been paid at least five minutes earlier, which leaves a just-paid bill to the
   cashier, who may still enter the customer's NIT. A bill that cannot be read as FEL lines becomes
   `rejected` with `needs_review` and `internal:fel_source_unreadable`.
2. **Send.** With credentials present, it sends `pending` documents whose `next_attempt_at` is empty
   or due, and `certifying` documents untouched for two minutes (an interrupted send). It reuses the
   stored payload and `referencia`, so a document that already reached Ainnova comes back certified
   instead of duplicated. Contingency documents go first, then by id.
3. **Review flags.** A `voided` document with no later sequence and no refund recorded after the void
   gets `needs_review` and `internal:voided_without_refund`: the app stopped between the void and
   the refund, and the manager decides. A document `voiding` for more than two minutes gets
   `internal:void_unconfirmed`. The sweeper never voids or reissues on its own.
4. **Close events.** Finished contingency events get their `ended_at`.

Each send round makes up to two requests. Retries after an unreachable certifier back off by round:
1, 2, 5, 10, then 30 minutes for every later round.

## Refunds and receiver correction

A refund of a bill with a document runs inside `refundWithFel` from `POST /api/refunds`, under the
per-bill lock, in this order:

1. Replay check for the `Idempotency-Key` and refund preconditions.
2. **Void first.** A `certified` document is annulled with `AnulaDTE`; `FechaAnulacion` is today in
   the store timezone and the reason is the refund reason (default `Reembolso`). A document
   certified in an earlier calendar month fails with `409 fel_void_month_closed`. Offline mode,
   missing credentials, or a certifier failure fail with `502 fel_void_failed`, and the document
   returns to `certified`. In every failure the refund is not recorded, so a refunded sale never
   keeps a live invoice.
   An uncertified document that was never sent is superseded (`voided` with reason
   `superseded_before_certification`) without calling Ainnova. One that was sent without an answer
   is sent again first; if still unresolved the refund fails with `fel_send_unresolved`.
3. **Register the refund** with the existing refund logic.
4. **Reissue.** When money remains after refunds, the next sequence is built from the remaining
   lines (refunded items and amounts excluded), with the same receiver, and sent. If sending fails
   the new document is `pending` and the sweeper retries it. If it cannot even be built, the voided
   document is flagged `internal:reissue_failed` for the manager. A full refund leaves the voided
   document as the last one.

If registering the refund throws after the void, the sale is reissued as it stands and the error
propagates. The void is a network call and cannot sit inside the refund's SQLite transaction, which
is why a crash between steps 2 and 3 is handled by the sweeper flag above.

`POST /api/fel/bills/:billId/correct-receiver` voids a certified document (reason
`Corrección de receptor`, same month rule) and reissues the same amount to the new receiver. It
needs the same permission as a refund. A call with the NIT the document already has changes nothing.
A bill without a certified document fails with `fel_not_certified`.

## Receipt block

A bill with a `certified` document, or an uncertified one with an access number, includes a `fel`
snapshot in the bill returned to printing. `GET /api/bills/:id` returns it as `bill.fel`, and the
print route attaches it. `buildBillDocument` turns it into a `fel` block
([Printing](printing.md#document-models)).

- Certified title: `FACTURA`, or `FACTURA PEQUEÑO CONTRIBUYENTE` for `TipoDoc` 3. Rows: serie, number,
  authorization, certification date, receiver NIT and name. Phrases: the regime phrases and the
  certifier's name and NIT, as Ainnova's certified XML gives them.
- Contingency title: `DOCUMENTO EN CONTINGENCIA`. Rows: access number, issue date, receiver NIT
  and name. The configured legend is printed after the phrases.
- External title: `COMPROBANTE NO FISCAL`, with no rows, phrases, or legend, for a bill invoiced
  outside FloCafe.
- A tip note, `Propina (no incluida en la factura)`, appears when the bill has a tip.
- The text is Spanish, composed by the backend, and not translated.
- The block is not selectable in merchant templates, which cannot hide it. It is always printed after
  the last `totals` or `tax-breakdown` block, or at the end when neither is present
  ([Merchant print templates](../reference/merchant-print-templates.md)).

Reprints read stored data and never call Ainnova. If reading the FEL data fails, the receipt and
bill reads continue without the block.

## Configuration and credentials

Settings are edited in Settings under electronic invoicing and require `settings.manage`.

| Setting | Notes |
| --- | --- |
| Enabled | Turning it on records `fel_enabled_at`; only bills paid at or after that instant are invoiced. Enabling requires a NIT. |
| Environment | `pruebas` (default) or `produccion`, see [Test and production environments](#test-and-production-environments). |
| Regime | `general` or `pequeno`. |
| NIT, establishment, machine | NIT is upper case without spaces or hyphens; establishment is a positive integer up to 9999; machine defaults to `1`. |
| Trade name, legal name, address | Printed in the receipt block. |
| Contingency legend | Defaults to the SAT verifier text. |
| Access-number range | Per establishment, see Contingency. |

Credentials are four values: the HTTP Basic user and password, and the service user and password.
Each environment has its own set. `PUT /api/fel/credentials` stores the current environment's with
Electron `safeStorage` under the app data directory, in `fel-credentials.enc` for tests or
`fel-credentials-produccion.enc` for production, written through a temporary file with mode `0600`. They are never stored in
the database, so they are not part of backups. Saving fails when secure storage is unavailable. API
responses expose only the two usernames and the last four characters of the service password.
Without credentials, sending leaves documents `pending` with `last_error` `credentials_missing`.

`POST /api/fel/settings/test` sends an `AnulaDTE` for a document that cannot exist and treats the
answer `NO EXISTE EL DOCUMENTO` as proof that URL and credentials work.

Settings and credential changes, certifications, rejections, voids, reissues, contingency issues,
SAT report marks, and outside-invoice marks are written to the audit log, attributed to the authenticated staff member, or
to the system actor for sweeper work.

### Test and production environments

`felServiceUrl()` in [`fel-settings.ts`](../../main/services/fel/fel-settings.ts) returns the URL of
the selected environment. Ainnova's secondary production URL is not used: resending an unanswered
document there could issue a second invoice unless both URLs share the `Referencia`.

Settings asks for confirmation before a switch, and the two environments never mix:

- A switch is refused with `409 fel_environment_unresolved` while any document is `pending`,
  `certifying`, or `voiding`, or a FEL operation is running. Leaving production is also refused while
  a production document is `rejected` or needs review, or a paid sale has no invoice yet.
- A switch resets `fel_enabled_at`, so sales paid before it are never invoiced in the new
  environment.
- Sending, voiding, or correcting a document of the other environment fails with
  `409 fel_environment_mismatch`, so a refund of a sale certified there is not recorded. After a
  refund, a sale from the other environment is not reissued.

## Offline and demo behavior

- With Offline mode or Demo mode on, no request reaches Ainnova. Sends mark the document `pending`
  with `last_error` `offline`, and the sweeper does not start in Demo mode. `settings/test` answers
  `reason: "offline"`.
- Checkout waits for at most two certify requests (the send and its immediate retry), each with an
  eight-second timeout, so about 16 seconds. A failed certification does not undo the payment.
- Refunds of invoiced bills need the certifier (the void comes first), so they fail with
  `fel_void_failed` while offline.
- Pending documents survive restarts and backups, and are sent with the same `referencia`.
- A database restore or import removes `fel_installation_id`, so documents created afterwards get a
  new installation id in their `referencia` and cannot repeat one from before the restore. Stored
  documents keep their `referencia`. Contingency is held as described under Contingency.
- A paid bill is shared over WhatsApp only after the same check as printing: it must be certified,
  issued in contingency, marked as invoiced outside FloCafe, or not need an invoice. The message
  adds the serie, number, and authorization, the access number, or `COMPROBANTE NO FISCAL`.

## Error codes

Errors answer `{ "error": message, "code": code }`. Messages for cashier-facing cases are in
Spanish.

| Code | Status | Cause |
| --- | --- | --- |
| `invalid_bill_id`, `invalid_id`, `invalid_receptor`, `invalid_motivo`, `invalid_status`, `invalid_settings`, `invalid_credentials`, `invalid_access_range` | 400 | Request validation. |
| `fel_settings_incomplete` | 400 | Enabling FEL without a NIT. |
| `fel_nit_required` | 400 | CF receiver on a total of Q2,500.00 or more. |
| `fel_invalid_cui` | 400 | 13-digit receiver that is not a valid CUI (DPI). |
| `fel_invalid_nit` | 400 | NIT format. |
| `not_found` | 404 | Bill, document, or contingency event does not exist. |
| `fel_bill_locked` | 409 | Discount or charge change on an invoiced bill. |
| `fel_send_unresolved` | 409 | Receiver change, or refund, while an earlier send is unconfirmed. |
| `fel_contingency_not_allowed` | 409 | Contingency on a rejected, certified, or voided document. |
| `fel_contingency_pending` | 409 | Refund or correction while a contingency document is uncertified. |
| `fel_contingency_receiver_locked` | 409 | Receiver change on a contingency document that is not `rejected`. |
| `fel_access_range_missing`, `fel_access_range_exhausted` | 409 | No range, or no numbers left. |
| `fel_access_range_needs_review` | 409 | Contingency after a database restore, before the range is saved again. |
| `fel_void_month_closed` | 409 | Void of a document from an earlier month. |
| `fel_not_certified` | 409 | Receiver correction without a certified document. |
| `fel_reissue_unavailable` | 409 | The corrected document cannot be built. |
| `fel_external_not_allowed` | 409 | Marking a bill FloCafe may already have invoiced, or one that needs no invoice. |
| `fel_bill_external` | 409 | Contingency or receiver correction on a bill marked as invoiced outside. |
| `fel_environment_mismatch` | 409 | Send, void, or receiver correction of a document issued in the other environment. |
| `fel_environment_unresolved` | 409 | Environment switch with unresolved invoices. |
| `fel_void_failed` | 502 | `AnulaDTE` failed, offline, or no credentials. |

Internal hold reasons are stored in `last_error` with the prefix `internal:`
(`fel_total_mismatch`, `fel_empty_document`, `fel_invalid_line`, `fel_source_unreadable`,
`fel_nit_required`, `fel_invalid_nit`, `voided_without_refund`, `void_unconfirmed`,
`reissue_failed`) and listed with `needs_review`. While a document is `voiding`, the ticket is not
printed or shared; the checkout dialog says the invoice is being voided.

## Verification

```sh
npm run test:fel-schema
npm run test:fel-builder
npm run test:fel-settings
npm run test:fel-bill-source
npm run test:fel-client
npm run test:fel-service
npm run test:fel-contingency
npm run test:fel-refunds
npm run test:fel-external
npm run test:fel-frontend
```

`npm run test:script-coverage` fails when a FEL suite is not wired into `npm test`.
