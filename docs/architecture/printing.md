# Printing architecture

FloCafe prints through one semantic document model, several renderers, and several transports. This
page describes how those layers divide responsibility, so a change lands in the right one.

For the merchant-authored template wire contract see
[merchant print templates](../reference/merchant-print-templates.md). For the pack-signed
compliance template contract see
[compliance print templates](../reference/print-templates-compliance.md). For script and code-page
constraints that apply to translated label text, see the
[translation terminology reference](../reference/translation-terminology.md).

## The kernel

The print kernel is `shared/print/**`. It contains types and pure functions only: no Electron, no
DOM, no React, no Node built-ins, no database, no filesystem, no network, no transport IO. It
imports nothing outside `shared/print/`.

The kernel holds no knowledge of which languages exist. `PrintLanguageCode` is a structural
`string`, and callers inject the answer to "is this code a registered, selectable language?" as the
`LanguageRegistryFacts.isSelectableLanguage` predicate. The renderer injects its view of
`frontend/src/lib/i18n/languages.ts`; the backend injects its view derived from the generated print
label table in `main/print/print-labels.generated.ts`. This keeps the dependency direction strictly
one-way:

```text
registry  ->  call site  ->  kernel
```

**A limit worth knowing:** the static purity audit in `tests/print-document.test.ts` checks a
hard-coded list of five kernel modules, `document.ts`, `direction.ts`, `bilingual.ts`, `types.ts`,
and `policy.ts`. The other kernel modules are not covered by that audit, so an import of an IO
module in, for example, `raster.ts` or `width.ts` is not caught by it. `tests/kernel-purity.test.ts`
checks the consumer boundary from outside the kernel; it does not close this gap.

### Module map

| File                                                     | Contents                                                                                                                                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                                               | `PrintLanguageCode`, `TextDirection`, `DirectionScope`, the policy shapes, and `LanguageRegistryFacts`.                                                                                                    |
| `concepts.ts`                                            | `PRINT_CONCEPT_IDS`, the typed concept-id catalog boundary.                                                                                                                                                |
| `document.ts`                                            | `PrintDocument` v1, `KotDocument` v1, and `DeliverySlipDocument` v1, the block types, and the pure `buildBillDocument` / `buildKotDocument` / `buildDeliverySlipDocument` builders.                        |
| `direction.ts`                                           | Per-scope direction resolution and LTR-island classification.                                                                                                                                              |
| `policy.ts`                                              | `parsePrintLanguagePolicy`, `parseKotLanguagePolicy`, and the language resolvers.                                                                                                                          |
| `bilingual.ts`                                           | `BilingualLabel` and width-fit strategies.                                                                                                                                                                 |
| `width.ts`                                               | Grapheme- and display-cell-aware measurement and truncation.                                                                                                                                               |
| `thermal-capabilities.ts`                                | Capability shape, code pages, representability, and warning policy.                                                                                                                                        |
| `merchant-template.ts`                                   | Merchant template payload validation and canonical serialization.                                                                                                                                          |
| `raster.ts`, `raster-canvas.ts`, `image-raster.ts`       | Raster band construction, shared canvas painter (`paintRasterRequest`), ESC/POS raster encoding, and 1-bit logo trimming, contrast normalization, dithering, and packing.                                  |
| `z-report.ts`, `layout.ts`, `currency.ts`, `warnings.ts` | Z-report and interim X-report assembly (one document builder; X is stamped interim, omits count, variance and signature, and never pulses the drawer), column layout, currency tokens, and warning shapes. |
| `text-size.ts`                                           | `PrinterTextSize`, column halving (`layoutColumnsForTextSize`), ESC/POS enlargement (`applyTextSizeToLines`), and encoder wrapping (`configureEncoderTextSize`).                                           |

## Document models

`PrintDocument` v1 is a renderer-independent receipt: an ordered list of blocks, each carrying its
own resolved direction, plus the ordered languages the labels were resolved in. The block
vocabulary is `business-header`, `document-meta`, `customer`, `item-table`, `tax-breakdown`,
`totals`, `payments`, and `message`.

`KotDocument` v1 is the same shape for a kitchen ticket, with a reduced block vocabulary:
`kot-header` (carrying station and order metadata, an optional large bold order number callout banner,
a reprint or cancellation `statusBanner`, plus an optional order-level notes banner) and
`kot-items`.

`DeliverySlipDocument` v1 is a courier handout: `delivery-slip-header`,
`delivery-slip-contact`, optional `delivery-slip-notes` and
`delivery-slip-payment`, then `delivery-slip-items`. The payment block shows the paid method(s) and
total with zero due, or the selected bill balance(s) as amount due. Refund status stays visible and
does not hide a refund-marked bill's positive stored balance; when no bill exists, the slip falls
back to the order total. An unpaid balance also names the order's `expected_payment_method`: Cash on
Delivery for cash, otherwise the method, Pending, or Unknown when none was recorded. It is an
expectation, never a payment, and a paid slip shows the captured method instead. When the order
carries an `expected_payment_method_id`, the stored name is the historical snapshot of a configured
method and prints literally instead of resolving through a builtin or sentinel label, so a configured
method named Pending or Unknown keeps its own meaning on the slip even when the method is later
renamed or deactivated. The notes block
carries the courier-only `delivery_note` beside the order note; neither the delivery note nor the
expected method is printed on a kitchen ticket or receipt. It is a **separate kind, not a receipt
template**, and that is load-bearing. It carries the delivery address and the full customer number
when the caller's visibility rule permits it. The API route and browser/WebUSB hook include the
number when either `bill_delivery_show_customer_phone_always` or `bill_show_customer_phone` is on,
and omit it only when both are off; see [product invariants](../reference/product-invariants.md).
The contact block also records
`addressSource`, so a printed slip records whether the address came from the order or from the
customer's standing record.

### Labels are semantic

A label is a `SemanticLabel`: an optional `conceptId`, a `primary` string, and an optional
`secondary` string holding the same concept in the receipt's second language. The model never
pre-concatenates a bilingual pair. Renderers decide how the two variants share a line.

`print-labels.generated.ts` is derived, never hand-edited. Run `npm run generate:print-labels` to
regenerate it, and `npm run generate:print-labels -- --check` to assert it is not stale.

### The message block

`MessageBlock` carries five semantic entries:

| Entry               | Type                      | Present when                                      |
| ------------------- | ------------------------- | ------------------------------------------------- |
| `reprintBanner`     | `SemanticLabel \| null`   | The receipt is a reprint.                         |
| `onlineOrderBanner` | object or `null`          | The order carries a platform or external id.      |
| `footerNote`        | `DirectionalText \| null` | The merchant configured a footer note.            |
| `thankYou`          | `SemanticLabel \| null`   | A thank-you line applies.                         |
| `taxIncluded`       | `SemanticLabel`           | Required; carries the tax-inclusive pricing note. |

## Language policy

Four language domains are stored and resolved independently, so a receipt, a kitchen ticket, and a
Z-report can each be in a different language from the same store:

| Setting key                | Policy type             | Languages |
| -------------------------- | ----------------------- | --------- |
| `bill_language_policy`     | `ReceiptLanguagePolicy` | 1 or 2.   |
| `kot_language_policy`      | `KotLanguagePolicy`     | 1.        |
| `z_report_language_policy` | Z-report policy         | 1.        |

A receipt's two-language maximum is enforced at the type level: `ReceiptLanguagePolicy` is
`PrintLanguagePolicy<readonly []> | PrintLanguagePolicy<readonly [PrintLanguageCode]>`, so a
three-language receipt is not representable.

`parsePrintLanguagePolicy` returns a result frozen only at the outer level. The outer `policy`
object is safe to persist verbatim, but its nested `primary` and `additional` values are not
runtime-frozen.

An invalid or missing policy does not fail. It falls back silently to the store language, so a
corrupt policy degrades to a single-language document rather than a blank receipt. Settings
normalization in `main/lib/print-language-settings.ts` and the renderer bootstrap in
`frontend/src/lib/print-policy-bootstrap.ts` both apply that fallback.

## Direction and LTR islands

A printed document carries one base direction. Blocks inherit it, and individual values inside an
RTL document may be LTR islands: an invoice number, a phone number, a SKU, a URL, an amount.

`isLtrIsland()` in `shared/print/direction.ts` classifies a value as a confident LTR island only
when all of the following hold:

- The trimmed value is between 1 and 64 characters. Longer than 64 is false.
- It contains no RTL-script character. Any Hebrew, Arabic, or extended Arabic-range letter is
  false.
- It matches a URL, an email, a phone with at least one digit, or an amount with at least one
  digit; or it matches the identifier pattern with at least one digit and at most three
  whitespace-separated tokens.

The token limit is what keeps ordinary prose out: a single word with a digit is an identifier, but
four whitespace-separated tokens read as a sentence.

## Renderers

| Renderer                 | Source                                                                               | Consumes                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classic                  | `main/printers/document-classic.ts`                                                  | `PrintDocument`                                                                                                                                                            |
| Compact                  | `main/printers/document-compact.ts`                                                  | `PrintDocument`                                                                                                                                                            |
| Kitchen ticket           | `main/printers/document-kot.ts`                                                      | `KotDocument`                                                                                                                                                              |
| Delivery slip            | `main/printers/document-delivery-slip.ts`                                            | `DeliverySlipDocument`                                                                                                                                                     |
| Merchant                 | `main/printers/document-merchant.ts`                                                 | Wraps the classic renderer and applies a merchant template's block selection and order.                                                                                    |
| Compliance line template | `escposLineTemplateV1Lines` in `main/printers/thermal.ts`                            | A pack-signed `escpos-line-template-v1` payload, as a plugin inside the thermal pipeline.                                                                                  |
| Browser HTML             | `frontend/src/lib/printer/web-print.ts` and `kot-web-print.ts`                       | A `PrintDocument` or `KotDocument`, rendered as HTML.                                                                                                                      |
| WebUSB                   | `frontend/src/lib/printer/PrinterService.ts`                                         | Encoder output, sent over the browser's WebUSB API.                                                                                                                        |
| Delivery slip            | `frontend/src/lib/printer/delivery-slip-encoder.ts` and `delivery-slip-web-print.ts` | A `DeliverySlipDocument`'s contact facts, rendered as bytes or HTML.                                                                                                       |
| Tax bill                 | `frontend/src/lib/printer/tax-bill-encoder.ts`                                       | A raw `Bill` and `Tenant`, not a document.                                                                                                                                 |
| Payment ticket slip      | `printPaymentTicket` in `main/printers/thermal.ts`                                   | Order metadata, item lines, balance due, centered `FLOCAFE-TICKET:<order_number>` text, and (when `raster.enabled` is true) an ESC/POS QR code for multi-counter ordering. |

The tax bill encoder and payment ticket slip generator are exceptions to "renderers consume
documents": the tax bill encoder reads `Bill` directly for per-component tax detail, while
`printPaymentTicket` formats a compact payment ticket slip and optional QR code from order items
and totals.

### Browser HTML printing

`web-print.ts` is the full-Unicode path. It emits `direction` and `unicode-bidi: isolate` on
numeric and LTR spans, so an invoice number or amount inside an RTL receipt renders in the right
visual order.

**Every visible label resolves from a document slot first.** `documentLabel()` reads the
semantic label's `primary` and falls back to the print-label catalog only when the document does
not carry one. `surfaceLabel()` does the same for browser-specific wording: it takes the semantic
override only when the merchant document actually changed the text, otherwise it uses the
browser concept's own catalog entry. A browser-print label is not a string hardcoded in the
renderer.

### Receipt logos

The business settings `receipt_logo` and `receipt_logo_raster` carry the browser image and the
precomputed thermal data; `bill_show_logo` controls whether a bill renderer includes the logo.
`processReceiptLogoFile()` uses a browser canvas to composite transparency on white, trim
surrounding transparent or white margins with a 4 px pad (`findLogoContentBounds()`), scale the
cropped content to at most 576x240 dots (384x240 for 58 mm), normalize grayscale contrast
(`normalizeGrayscaleContrast()`), and generate Floyd-Steinberg dithered 1-bit raster variants for
384- and 576-dot printers. `receipt_logo` stores an adaptively compressed data URL (`<= 200 KB`
target, `250 KB` cap) while `receipt_logo_raster` stores only the packed variants (`originalDataUrl`
is left empty in new payloads, with `parseReceiptLogoData()` accepting both empty and populated
values). Browser bills center the image above the business header. When `rasterCapabilityEnabled()`
is true, the classic and compact ESC/POS renderers and frontend receipt encoders select a raster
variant for the paper width and emit it with `GS v 0` via `{RAW_BYTES:...}`, which the mixed-mode
text rasterizer skips so non-Latin headers never overwrite the logo bitmap. Logo bands are at most
`LOGO_MAX_BAND_HEIGHT` (32) rows, so each command fits a printer with a 4 KB buffer. Browser printing
waits up to 1.5 seconds for the logo image before it opens the print dialog. Profiles with
`raster.enabled: false` (such as `escpos-impact-76`) omit `{RAW_BYTES:...}` logo bitmaps. Whether a
bill carries the logo is decided once by `resolveReceiptLogo()` in `shared/print/receipt-logo.ts`.
When a logo is requested but the bitmap cannot be printed (printer without raster, or a stored logo
without raster data) and the business-name line is hidden, the classic and compact renderers print
the business name centred in larger text instead of leaving a gap. Kitchen tickets do not use the
bill logo setting.

When the logo is on, the print method is ESC/POS and the default printer's profile cannot print raster images, Settings → Printers warns that bills print without the logo.

### Order number banners

The business setting `bill_show_large_order_number` controls whether customer receipts and kitchen
tickets print a prominent, bold order number banner. On customer receipts (classic, compact,
merchant, browser HTML, and WebUSB/tax-bill paths), the banner renders centered, double-height, bold
`#<number>` below the invoice header, while preserving the underlying order number in
`DocumentMetaBlock.orderNumber` when `invoiceNumber` is an invoice sequence. On kitchen tickets
(`document-kot`, `kot-encoder`, and `kot-web-print`), it renders centered, double-height, bold
`#<number>` in the header block. When the formatted banner text exceeds the printable width of
narrow or enlarged paper profiles (such as 16-column extra-large KOT), the line layout wraps without
dropping sequence digits. Signed compliance pack receipts (`pluginReceiptLines`) intentionally omit
the callout banner. The compact kitchen ticket has no banner: the setting sizes its footer number.

### Who took the order

`bill_show_staff_name` and `kot_show_staff_name` (both off by default) add a "Served by" line beside
the table and order type on built-in and merchant receipts and on kitchen tickets. The name is
`users.name` of `orders.user_id`, resolved by `main/services/order-staff-name.ts`: `printReceipt`,
`prepareReceipt`, and `printKOT` set it on the order, and `usePrinter` asks
`GET /api/printers/staff-name/:orderId` for browser and WebUSB prints. Only the name leaves the
backend. There is no line for an order without a user or a name, for accepted channel orders (even
when a staff member accepted them), or for integration API orders. A name the printer cannot print
never costs the document: the line falls back or drops like other non-financial text, and a receipt
that the rasterizer would then refuse is rendered again without it. Signed compliance pack receipts
(`pluginReceiptLines`) and the payment ticket and delivery slips do not print it.

### Kitchen ticket layouts

The business setting `kot_layout` (`classic` or `compact`, default `classic`) selects a built-in
layout. It is a renderer option, not part of `KotDocument`: `printKOT()` reads it for every backend
ticket, and `usePrinter` passes the hydrated value to `buildKotBytes()`, `generateKotHtml()`, and
the `rasterize-kot-document` IPC. `shared/print/kot-layout.ts` owns the values, the short order
number, and the cut feed.

On the backend, compact dividers are a 3-dot solid bitmap when the profile can print raster and a
dashed text rule otherwise; the WebUSB encoder uses the native box-drawing rule. The raw ESC/POS
paths feed four lines before the cut instead of the standard five.

## Transports

| Transport           | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Network             | Raw socket (`printViaNetwork()` in `main/printers/thermal.ts`). Payloads over 4096 bytes (`NETWORK_PRINT_CHUNK_SIZE`) are sent in 4096-byte chunks with a 10 ms delay between chunks (`NETWORK_PRINT_CHUNK_DELAY_MS`), so a large receipt does not overrun the printer's buffer; smaller payloads are written in a single pass. After writing the payload, `printViaNetwork()` sends `DLE_EOT[1]` (`0x10 0x04 0x01`) and waits for a reply, peer close, or `NETWORK_PRINT_DRAIN_TIMEOUT_MS` (600 ms) before closing the socket so slower printer microcontrollers finish draining trailing commands without stalling silent printers. `validateNetworkPrinterTarget()` and `createValidatedPrinterLookup()` in `main/printers/network-target.ts` (enforced on `/api/printers` configuration, `/:id/status` and `openSocket()` probes in `main/printers/escpos-status.ts`, LAN discovery in `main/printers/lan-discovery.ts`, and `printViaNetwork()` dispatch, including DNS-resolved addresses at connect time) reject cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `fd00:ec2::254`, and metadata hostnames), unspecified/broadcast addresses, and FloCafe's own local HTTP and HTTPS listening ports across canonical and non-canonical (shorthand, octal, hexadecimal, and integer) IPv4 forms while preserving hostnames, custom ports, LAN/Tailscale/IPv6 addresses, and link-local printers. |
| CUPS                | `lp -d <printer> -o raw -- <tmpfile>`, using an exclusive (`wx`, `0600`) temporary file with a per-job UUID suffix that is unlinked only if created. `isUnsafeCupsPrinterName()` in `main/printers/print-failure-facts.ts` rejects queue names starting with `-` (including after leading whitespace) or containing control characters before invoking `lp`, `lpstat`, or `lpoptions`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Windows             | `OpenPrinterW` with `pDataType` set to `RAW`, reading an exclusive (`wx`, `0600`) temporary file with a per-job UUID suffix that is unlinked only if created. Before `StartDocPrinter`, the helper refuses a queue that reports out of paper, paper jam, cover open, Use Printer Offline, offline, not available, or needs attention. The generic error status flag alone does not block the job; `StartDocPrinter`, `StartPagePrinter`, and `WritePrinter` failures still fail it. For the Use Printer Offline, offline, and not-available refusals only, when the queue's port is a Standard TCP/IP port in RAW mode, `main/printers/windows-queue-bypass.ts` sends the same bytes once to that port with `printViaNetwork()`. No job exists in the spool at that point, so the bypass cannot print a ticket twice. When the port has SNMP status enabled, the failure detail says so and the POS shows how to turn it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| macOS Mac App Store | IPP over the local CUPS UNIX domain socket `/private/var/run/cupsd` (with loopback HTTP fallback on `127.0.0.1:631`) using `main/printers/ipp-client.ts` and `document-format` `application/vnd.cups-raw`, because the macOS App Sandbox blocks shelling out to `lp` and blocks outbound TCP to `localhost:631` while permitting `/private/var/run/cupsd` under `com.apple.security.print`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| WebUSB              | The browser WebUSB API through the frontend bridge. A browser terminal needs a secure origin, so it opens FloCafe over the [Secure Network](overview.md#secure-network-https-for-lan-devices) HTTPS address; the desktop app uses `localhost`, which is already secure. Permissions are per origin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Dispatch failures are classified by `classifyPrintFailure()` into a stable, privacy-safe set:
`not_configured`, `offline`, `needs_attention`, `queue_unavailable`, `spooler_error`, `driver_error`,
`permission_denied`, `timeout`, `write_error`, `unsupported`, and `unknown`. The classification is what fleet telemetry reports,
so it must not embed device names or user data.

### Printer status and discovery

`main/printers/escpos-status.ts` probes a network printer with `DLE EOT` (`0x10 0x04 n`) over one
socket and decodes the answer into online, cover open, paper out, paper near end, and error states.
The probe never throws, and it returns when the first query gets no answer, so a printer that does
not implement `DLE EOT` costs one timeout. `statusToFailureCause()` maps the result to one cause:
`paper_out`, `cover_open`, `printer_error`, `offline`, or `unreachable`. USB queues report
`queue_offline` or `queue_missing` from OS detection. On Windows a queue is offline only when
`Win32_Printer.WorkOffline` is true or `PrinterStatus` is 6 (Stopped Printing) or 7 (Offline);
Other and Unknown count as not offline. After a test print to a network printer, the
route probes that printer and treats `paper_out`, `cover_open`, `printer_error`, and `offline` as
failures (preserving `failure_class` from dispatch when more specific, such as `timeout`), because a
raw socket can accept bytes that an offline or faulted printer drops. The frontend turns the cause,
or else the failure class and the operating system, into one fix step
(`frontend/src/lib/printer/print-failure-help.ts`).

`main/printers/lan-discovery.ts` finds printers when the Printers page opens. It scans port 9100 on
up to four private /24 networks of this machine, skipping virtual adapters and link-local
addresses, and browses mDNS for `_pdl-datastream._tcp`, `_ipp._tcp`, and `_printer._tcp`, within a
3 s budget. `probePort()`, `scanPort9100()`, and `discoverLanPrinters()` validate each target's
port (`1`-`65535`) and `validateNetworkPrinterTarget()` before acquiring the port lock, opening a
probe socket, or returning merged entries, so disallowed mDNS or scan targets are never probed or
listed. Both `probePort()` and `DLE EOT` status probes share the per-`host:port` FIFO mutex in
`main/printers/network-port-lock.ts` (`withNetworkPortLock()`) with `printViaNetwork()`, so discovery
and status checks serialize behind active print jobs on single-connection `:9100` printers. The macOS
builds declare those services in `NSBonjourServices`.

### Virtual printer

In [Demo mode](demo-mode.md) no job reaches a device. `printViaNetwork()` and `printViaUSB()` hand
their bytes to [`main/demo/virtual-printer.ts`](../../main/demo/virtual-printer.ts), printer
status probes skip device checks and report no fault (`connection_type: 'webusb'`, `cause: null`),
and printer discovery (`GET /api/printers/discover`) and OS printer detection
(`GET /api/printers/detect`) return an empty list without scanning the LAN or enumerating OS queues.
In the renderer, WebUSB jobs and the browser print dialogs for receipts and menus post to
`/api/demo/virtual-prints` instead. A virtual printer that cannot accept a job never falls back to a
device.

The banner's printer button on the POS shows the last 50 jobs as text, flags a drawer pulse or
raster graphics, and offers a watermarked PDF stored in `virtual-prints/` inside the demo folder. The
KDS and Server App servers have no virtual printer, so a browser print from them is discarded.

## Printer profiles

`main/printers/profiles.ts` ships five profiles:

| Id                        | Make and model               | Paper            | Font A columns |
| ------------------------- | ---------------------------- | ---------------- | -------------- |
| `xprinter-xp-v320m-v330m` | Xprinter XP-V320M / XP-V330M | 72 mm, `cols-48` | 48             |
| `escpos-impact-76`        | Epson TM-U220 / 76mm Impact  | 64 mm, `cols-32` | 32             |
| `epson-tm-series`         | Epson TM Series ESC/POS      | `cols-48`        | 48             |
| `generic-escpos-80`       | Generic ESC/POS 80 mm        | `cols-42`        | 42             |
| `generic-escpos-58`       | Generic ESC/POS 58 mm        | `cols-32`        | 32             |

The four thermal profiles declare `raster.enabled: true` with modes `mixed` and `whole-receipt`, at
576 dots of width except the 58 mm profile, which declares 384. `escpos-impact-76` targets 76 mm
ribbon impact printers (`TM-U220`, `SRP-275`, `XP-76`) with `raster.enabled: false` (`widthDots: 0`,
`modes: []`), so bitmap logos (`GS v 0`), `GS ( k` QR codes, and text-to-bitmap raster bands are
never sent to an impact head.

`resolvePrinterProfile()` resolves in four steps: an explicit `profile_id` persisted on `printers`
(exposed as `configured_profile_id` alongside the resolved `profile_id` on `/api/printers`
responses) if it names a known profile, then a substring match against each profile's make, model,
and aliases, then a model match in `main/printers/escpos-printer-db.json` (a trimmed snapshot of
escpos-printer-db, CC BY 4.0, regenerated by `scripts/sync-escpos-printer-db.cjs`), then the paper
width, which selects `generic-escpos-58` for a width starting `58mm` and
`generic-escpos-80` otherwise. A name that matches nothing does not produce "generic for
everything": it produces one of the two generic profiles, chosen by paper width. OS printer
detection (`detectConnectedPrinters()`) also annotates each queue with
`compatibility: 'escpos_thermal' | 'escpos_impact' | 'driver_only'` via
`classifyDetectedPrinterCompatibility()`, keeping driver-only queues (such as Star `TSP100` /
`TSP143` / `SP700` / `mC-Print`, Epson `EcoTank` / `WorkForce` / `Stylus` inkjets, label printers,
and PDF queues) visible in Settings with a browser-print switch instead of misclassifying them as
raw ESC/POS thermal printers.

`capabilitiesForPrinter()` then caps the profile's raster width to the configured paper width when
that width is narrower than the profile's hardware, so a 42-column configuration on 80 mm hardware
does not raster at full width.

At 36 columns or fewer on wider hardware (58 mm paper in an 80 mm printer), it also sets
`printAreaDots`. `buildEscPos()` then sends `GS W` after every reset, so the printer centres text, QR
codes, and logos on the configured width instead of on 80 mm. Other configurations send no `GS W`.

### Capabilities and refusal

`GENERIC_THERMAL_CAPABILITIES` is the conservative baseline: ASCII only, no shaping, representable
scripts limited to `ascii`, transliteration enabled, unsupported text on a non-financial row is
skipped, and unsupported text on a financial row refuses the print.

When raster rendering is disabled or fails, an ASCII-only printer prints Latin letters without their
accents (`Espèces` as `Especes`, `N°` as `No`). While raster rendering works, the same text prints
as an image with its accents. A job that falls back because raster rendering failed returns one
`configuration` notice (`mergeRasterFallbackWarnings()`); with raster rendering disabled there is no
notice. Currency symbols are never reduced to plain letters: `zł` prints as
`PLN`.

`buildEscPos()` chooses the code page for a line from the whole line, currency symbol included, so
`€` prints from a page that contains it.

When a financial row contains other text the printer cannot represent natively and raster rendering
is disabled or fails, FloCafe refuses the whole receipt rather than printing a total that is not the
real total. The refusal message names the affected row, explains whether raster rendering failed or
is unavailable, confirms that nothing was sent to the printer, and suggests retrying or using
system/browser printing:

```text
Receipt not printed: a financial row contains unsupported printer text: <text>. The printer cannot print these characters as text, and no image fallback is available on this print path. Nothing was printed, so no amount is missing. Try again, or use system/browser printing.
```

`arabicShaping` on a profile is a deprecated compatibility input. Read `capabilities.shaping.arabic`
instead; `getPrinterCapabilities()` merges the override into the capability set.

### Text size

`printers.text_size` (`normal`, `large`, `extra_large`; default `normal`) enlarges text per printer.
On the backend, `resolvePrinterContext()` reads it (`printerShape()` and `printerReadinessShape()`
also expose normalized `text_size`, and `printerShape()` sets `capabilities.textSize`, on
`/api/printers` responses) and returns two things:
`columns`, the layout width every document renderer targets, and `capabilities.textSize`, which
`buildEscPos()` and the raster path read. On the frontend, `usePrinterStore` resolves the active
printer's `text_size` (`resolveActivePrinterTextSize()` and `resolveWebUsbCapabilities()`) and passes
it to WebUSB encoders (`capabilities.textSize`, applied via `configureEncoderTextSize()` and
`layoutColumnsForTextSize()`), WebUSB main-process raster IPC (`rasterizePrintDocument` and
`rasterizeKotDocument`), and browser HTML renderers (`web-print.ts`, `kot-web-print.ts`,
`delivery-slip-web-print.ts`, and `order-slip-web-print.ts`). `shared/print/text-size.ts` owns the
ESC/POS and column rules:

- `normal` changes nothing; on the backend `resolvePrinterContext()` path the capability field is
  left unset so output is byte-identical to a printer with no setting.
- `large` wraps each text line in `{DOUBLE_HEIGHT}`. The column count is unchanged.
- `extra_large` also wraps lines in `{DOUBLE_WIDTH}` and halves the layout columns, so renderers
  wrap at half the paper's characters. `buildEscPos()` fits against the physical column count
  (layout columns doubled).
- `{FONT_B}` is dropped at both enlarged sizes, and blank, control, and raw-byte lines pass through.
  `{DOUBLE_WIDTH}` is removed only from a line whose text is wider than the halved layout width and
  still fits the physical width; that line prints at double height and single width. Text wider
  than the physical width keeps double width and is truncated.
- Tax-pack width profiles are selected against the physical column count, then laid out at the
  text-size-adjusted columns; when `extra_large` narrows the column count,
  `selectTemplateRenderProfile()` reflows the profile's `lineItems` and `taxSummary` column widths
  to fit the halved width. When formatted financial values (`quantity`, `rate`, `taxRate`, `amount`,
  addon prices, tax breakdown `@rate%` tokens, or summary amounts) across standard, compliance-pack,
  or raster receipt rows still cannot fit on a single row after borrowing spare column width, the
  renderer stacks the label and right-aligned financial continuation lines within the line budget
  instead of truncating or ellipsizing digits, and fails before sending bytes with an explicit
  overflow error if an unbreakable financial value is wider than the full line width.

The enlargement is idempotent. The raster path applies it to the lines and to each group's
`sourceControlLines` before `renderUnsupportedRasterLines()`, so rasterized rows render with the
same `double-height` and `double-width` styles as native rows. On the browser HTML path,
`web-print.ts`, `kot-web-print.ts`, `delivery-slip-web-print.ts`, and `order-slip-web-print.ts`
render thermal output in solid `#000` (so 203 DPI GDI thermal drivers do not halftone-dither text or
borders) with `@page` sizing (`58mm` or `80mm`), wrap 58 mm receipt item rows onto full-width item
lines above their numeric columns across all text sizes, and scale font sizes and weights
(`600`/`700`) for `normal`, `large`, and `extra_large`. `tests/printer-text-size.test.ts` and
`tests/browser-receipts.test.ts` cover these paths; the ESC/POS column math is also pinned by the
receipt column oracle.

## Cash drawer

The drawer pulse is the ESC/POS sequence `ESC p 0 0x19 0xFA`. It is emitted only when the global
`cash_drawer_pulse_enabled` setting is on and the bill's payments include a method in the
`cash_drawer_pulse_methods` allowlist. An unset or unparseable allowlist falls back to `cash` and
`card`.

## Measurement and truncation

`shared/print/width.ts` measures in grapheme clusters and display cells, not UTF-16 code units. A
combining mark attaches to its base, an Indic conjunct is never split at a virama
(U+094D, U+09CD, U+0A4D, U+0C4D), and a ZWNJ stays with the grapheme it follows. Measuring in code units silently
breaks every non-BMP and every combining-script receipt, which is why every renderer in the
pipeline uses this helper rather than `String.length`.

## Tax reconciliation

Tax components are resolved into the printed receipt by `resolveTaxComponents()`. This is
display-only reconciliation: it lines the recorded tax up against the components for printing.

It happens in the classic renderer and in the frontend browser normalizer. It deliberately does
**not** happen in the KOT normalizer: a kitchen ticket carries no tax breakdown, and adding one
would put monetary data on the kitchen display.

## KOT item eligibility

A first ticket prints only items still waiting for the kitchen. A reprint that staff ask for
(`isReprint`, or `reprint: true` on `/api/printers/print-kot`) may also carry `ready` and `served`
items they pick, never cancelled or voided ones, and prints the `receipt.reprint` label under the
banner. `isKotItemPrintable()` in `shared/print/kot-items.ts` holds that choice for every KOT path;
the rules below are the first-ticket rules it applies by default.

A cancellation ticket (`isCancellation`, or `cancellation: true` on `/api/printers/print-kot`) carries
only cancelled and voided items and prints the `print.kot.cancelled` label in the same place. It
routes to the same stations as the first ticket. Its time is when the items were cancelled, and the
`print.kot.cancelledBy` line names the signed-in person who cancelled them, not a manager who only
approved it. `kotCancellation()` in `main/services/kitchen-notice.ts` reads both from
`order_audit_log`. Without an audit row the ticket falls back to the time of the original items and
names nobody.
`kitchenNoticeItemIds()` in `main/services/kitchen-notice.ts` decides which items need one: the
store prints kitchen tickets automatically, the order was released, and the kitchen still had the
item to make. A first ticket that failed at one station does not stop the cancellation, because another
station may have it. The item cancel and order cancel
routes return those ids as `kitchen_ticket_item_ids`, with `kot_cancellation` (`at` and `by`) for
printers the browser drives, and `useKitchenNotice()` prints them from the
Orders and POS screens. Restoring a cancelled item returns its id the same way and prints an
ordinary ticket. Cancelling through the API alone prints nothing, and quantity edits print no
ticket.

`isKotItemPending()` in `shared/print/kot-items.ts` returns false for `served`, `ready`, cancelled,
voided, and refunded items, and `isKitchenItem()` in `shared/order-item-status.ts` excludes ready-made (`requires_kitchen = 0`)
lines. Every KOT path applies these checks so an item that never goes to the kitchen or has already
left it does not print on a ticket, and orders with no pending kitchen items skip KOT printing
without failing (`{ success: true, skipped: true, warnings: [] }` on `/api/printers/print-kot` and
`[]` in `usePrinter.ts`):

- `shared/print/document.ts`, in `buildKotDocument`
- `main/routes/printers.ts`, the backend KOT print route and scheduled-order auto-print helper
- `frontend/src/hooks/usePrinter.ts`, the frontend `printKOT` entry point
- `frontend/src/lib/printer/print-document.ts`, the browser KOT normalizer
- `frontend/src/lib/printer/kot-web-print.ts`, the browser KOT HTML path
- `frontend/src/lib/printer/kot-encoder.ts`, the browser KOT encoder

The time on a kitchen ticket comes from `resolveKotTicketTime()` in `shared/print/kot-time.ts`: the
earliest valid `created_at` among the items printing on that ticket, falling back to the order's
`created_at`, and never before the order's `released_at`. A later batch therefore shows its own time
and a reprint of it matches; a cancellation ticket shows the cancellation time instead. Every KOT path above uses the helper. `/api/printers/print-kot` takes
`created_at` only from stored rows: a requested item that matches none prints, but its
client-supplied time is ignored. An item cancelled in its stored row does not print even when the
client sends it as pending. Bills and delivery slips keep the order's time.

## Missed kitchen tickets

`dispatchKitchenTicket()` in `main/services/kot-failures.ts` sends every ticket the main process
prints: `/api/printers/print-kot`, automatic tickets, and retries. A failed ticket becomes a row in
`kot_print_failures` with its station and item ids; printing those items at that station removes it.
A failed staff reprint or cancellation ticket adds no row and is never retried, because the person
sees the result.

- **What counts as not printed.** `printViaNetwork()` reads the answer to the `DLE EOT 1` it sends
  after the job. When the printer answers offline, `testPrintCause()` asks again, and a confirmed
  physical fault fails the ticket.
- **What may be retried.** `notSent` is set only when no byte reached the printer: the connection was
  never made, or a Windows queue refused the job before spooling and no direct attempt began sending.
  `main/services/kot-retry.ts` retries only those rows, every 20 seconds for ten minutes from the first
  failure. One attempt that may have printed, or a staff reprint of the same items, ends the retries.
- **What staff see.** `GET /api/kitchen-tickets/unprinted` lists rows from the last 12 hours whose
  items still wait for the kitchen on an order that is not cancelled. Printing from there marks the
  ticket as a reprint only when part of it may have printed.

WebUSB and browser prints run in the renderer, which reports their failures itself.

## Menu catalog printing

A product with active variants prints one sale row per active variant, in the catalog's variant
order, named `Parent (Variant)` at the variant's own price, so the menu never advertises the
parent's unsellable price. A product with no active variants keeps its single parent row. A
variant that links to a recipe ingredient is not gated by its own pool, and `includeOutOfStock`
decides whether a sold-out variant row is emitted; the printed item count counts emitted rows on
every destination.

Unless `includeHidden` is set, products in an inactive category or with a missing or inactive
ancestor category are omitted. Both renderers order root categories by sibling `sort_order, name`
and group each root's subcategories immediately beneath it in sibling `sort_order, name` order,
followed by uncategorized items. A root category with no direct visible products of its own emits
its root heading once before its first visible subcategory section, while flat catalogs without
subcategories emit only root headings.

Products and POS expose a filtered menu print dialog with optional descriptions and effective
add-on groups. The dialog can send ESC/POS to a selected receipt printer and roll width, open the
system print dialog for A4 or Letter paper, or save a structured PDF. In Electron, the PDF uses the
`save-html-as-pdf` IPC capability; in a browser it uses the system print dialog's Save as PDF
option. `main/printers/document-menu.ts` builds the thermal menu; `printMenuDocument` uses the
profile-owned raster path for unsupported text. A failed receipt print can fall back to
`frontend/src/lib/printer/menu-web-print.ts` with the selected A4 or Letter page size. Operator
steps are in the [printer setup guide](../printers.md#menu-printing).

## Table QR slips

A table code prints as a receipt-printer slip through `printTableQrDocument` in
`main/printers/thermal.ts`, from `main/printers/document-table-qr.ts`. It is two bounded text
segments around one raster band, not a receipt template: the header lines (the owner's text, or the
`print.tableQr.scanToOrder` concept in the design's language), the QR code, then the footer, an
optional Wi-Fi line, a feed and the cut. Text goes through the same writer and, where the profile
cannot represent it, the same profile-owned raster path as other documents; a slip whose text the
printer cannot print is refused with the warnings, as the menu print is. The code itself is always a
raster: modules are scaled to whole dots, centered in a band as wide as the paper
(`dotsForPaperWidth`, 384 dots at 58 mm and 576 at 80 mm), and sent as GS v 0 bands of at most 200
rows, so no printer needs a native QR command. A logo forces error correction H. For a WebUSB printer
the route returns the bytes, as it does for menus. The design's size (small, medium, large) sets the
share of the paper width the code takes. Slip widths come from the printer's paper width, so the
[receipt column oracle](../guides/testing-printers.md) is unaffected.

The A6 card and the A4 or Letter sheets are drawings (`main/services/table-qr-render.ts`) that the
browser prints, saves as PDF through the `save-html-as-pdf` capability, or saves as PNG or SVG. Each
card is embedded as an image, so no part of a design can run code. A PDF of an A6 card is a centered
card on an A4 page.

## Raster printing

Raster is an additive, profile-owned capability, not a rendering mode a document selects. A
profile that declares `raster.enabled` may render text it cannot represent as bitmaps; a profile
that does not never takes that path. The two declared modes are `mixed`, which rasterizes only the
rows that need it (across core classic/compact, merchant, and `escpos-line-template-v1` compliance
pack receipts, Z-reports, kitchen tickets, delivery slips, payment tickets, menu prints, and printer
test pages on the backend, and via `paintRasterRequest` canvas fallback on browser/WebUSB encoders),
and `whole-receipt`, which rasterizes the entire receipt and must be opted into explicitly by the
caller.

If the backend raster window is not ready in time, `ChromiumRasterRenderer` writes one line to
`app.log` with the time each start-up step took: preload run, preload error, and page load. A step
that did not happen reads `never`. The line has no receipt content and is not sent as telemetry.

### The diagnostic probe is not reachable from the UI

`buildRasterDiagnosticBands()` in `shared/print/raster.ts` builds a banded diagnostic pattern for
capability-gated printer testing. It is referenced from exactly one place, the
`rasterProbe` request-body flag on a printer route in `main/routes/printers.ts`.

**It has no user-interface caller and no test.** The flag is accepted by the route, and nothing in
the renderer sends it. Treat the band specification in the
[printer testing guide](../guides/testing-printers.md) as the design record for a diagnostic path,
not as a feature a merchant can reach today.

### Test page price

The test page prints a sample price in the store's currency (`main/printers/test-page-price.ts`). It
uses the receipt's `resolveCurrencyPrefix()`, `formatCurrency()`, and printer capabilities, so a
symbol that prints wrong on receipts also prints wrong on the test page.

## Contributing: adding a print concept

To add a concept that a receipt or kitchen ticket can reference:

1. Add the concept id to `PRINT_CONCEPT_IDS` in `shared/print/concepts.ts`.
2. Add the matching key under the `print` namespace in
   `frontend/src/lib/i18n/messages/en.json`. `npm run i18n:check` fails on a concept id with no
   English text.
3. Run `npm run generate:print-labels` to regenerate `main/print/print-labels.generated.ts`.
4. Resolve the label through the document slot, not through a literal in a renderer.

**Order matters.** `scripts/generate-print-labels.cjs` builds its own ordered list, `ALL_CONCEPTS`,
from the print-namespace keys plus a list of borrowed keys read out of the messages file, and
asserts that the result is identical to the `PRINT_CONCEPT_IDS` array. The two must stay in the
same order, or the generator's drift check fails. Adding the id to only one of them, or adding it
in a different position, is what the check exists to catch.
