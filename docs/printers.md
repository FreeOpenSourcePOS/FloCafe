# Printer setup

FloCafe prints receipts and kitchen order tickets from the desktop app. Configure printers in
**Settings > Printers**, then use **Test Print** before service.

> For how the print pipeline is put together, see
> [the printing architecture](architecture/printing.md). For validating a physical printer before
> you rely on it, see [testing printers](guides/testing-printers.md). For authoring compliance
> receipt templates that ship inside a signed tax pack, see
> [the compliance template contract](reference/print-templates-compliance.md).

## Connection types

| Type           | Use it for                                       | What you need                                                                                                                                |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Network        | Receipt or kitchen printers on the local network | Printer IP address and port; most ESC/POS printers use port `9100`                                                                           |
| USB / OS Queue | Direct USB printers and OS-managed print queues  | A configured OS print queue (Windows Spooler, or CUPS via **System Settings > Printers & Scanners** on macOS including Mac App Store builds) |
| WebUSB         | A browser-connected printer                      | A compatible browser and a user-selected device; the browser sends the print bytes                                                           |

Set the paper size and printer type to match the hardware (see
[printer type and paper size](#printer-type-and-paper-size)). The first configured printer
becomes the default; choose a different default in Settings when another printer should receive
ordinary receipts. Keep **Print Method** set to **ESCPOS (USB / Network Thermal Printer)** for
USB, Network, and WebUSB receipt printers; **Browser Print (any printer)** opens the browser print
dialog instead. If no hardware printer is configured, FloCafe falls back to system print when
printing bills.

Set **Text size** per printer to Normal, Large, or Extra large when printed text is hard to read.
It applies to the kitchen tickets, delivery slips, and bills sent to that printer across ESC/POS
(USB, Network, and WebUSB) and Browser Print. On ESC/POS, Large doubles the character height and
keeps the same number of characters per line, while Extra large doubles height and width so lines
hold half as many characters and wrap sooner; on Browser Print, Large and Extra large scale the
thermal receipt, kitchen-ticket, and delivery-slip font sizes and weights. Existing printers stay on
Normal, which prints as before.

Enable **Open cash drawer on checkout** on a receipt printer only when a till is connected to that
printer's drawer-kick port. When enabled, FloCafe appends the standard ESC/POS drawer pulse to
printed receipt jobs for that printer, and only for payment methods on the drawer's allowlist.

## Receipt logos

Upload a browser-supported image (PNG, JPEG, WebP, BMP, GIF, SVG, AVIF, or ICO, up to 5 MB) under
**Settings > General > Store Logo**. FloCafe trims surrounding margins, normalizes contrast, builds
a monochrome thermal preview alongside the uploaded logo, and enables **Store Logo** automatically
when you save. You can toggle **Store Logo** independently in **Settings > Printers > Bill Content**.
Browser bills center the logo above the business header. See the
[printing architecture](architecture/printing.md#receipt-logos) for the renderer details.

## Order number banners

In **Settings > Printers > Bill Content**, the **Large Bold Order Number** toggle controls whether
customer receipts and kitchen order tickets (KOT) print a prominent, bold order number banner
(`#<number>` on both customer receipts and KOTs) for order pickup and handover
verification. The toggle is enabled by default. Signed compliance-pack receipts omit the callout
banner even when the toggle is enabled. On KDS order cards (both Kanban and Tabs views), order
numbers are always displayed in prominent bold text to assist kitchen staff and expediters. See the
[printing architecture](architecture/printing.md#order-number-banners) for renderer layout and wrapping
details.

## Kitchen ticket layout

**Settings > Printers > Kitchen ticket layout** chooses between two built-in tickets, and saves as
soon as you pick one:

- **Classic** (default) prints the ticket title, the order number, and a labelled line each for the
  station, order, table, type, customer, and time.
- **Compact** uses less paper. It prints the station name, the date and time, the table and order
  type on one line, the items, and a short order number at the bottom.

Add-ons, item notes, order notes, the customer name, the order label, and the reprint banner print
on both. The order label (a car plate, buzzer number or caller name typed with the order) sits near
the top of the ticket and is printed once on the receipt. Kitchen
tickets never show prices or totals. The short number is the counter part of a FloCafe order number,
so `ORD-20261213-0115` prints as `Order #115`; any other number prints whole. With **Large Bold
Order Number** off, Compact prints that line at normal size. Some blank paper at the top of a ticket
is the gap between the printer's head and its cutter, which no layout can remove.

## Menu printing

From **Products** or **POS**, open **Print Menu** and choose a destination before printing:

- **Receipt printer** sends the menu to a configured printer. Choose the printer and its 58 mm or
  80 mm roll width.
- **Paper** opens the system print dialog for A4 or Letter paper.
- **PDF** saves a structured PDF through the desktop save dialog. In a browser, use **Save as PDF**
  in the system print dialog instead.
- **Publish to QR Menu** generates a customer-facing PDF and replaces the store's existing public
  Google Drive menu without changing its QR link.

Paper, PDF, and QR output support Mobile-First Cafe, Classic Bistro, and Standard templates plus an
optional product-photo toggle. The dialog also lets you filter which products and details appear.
The QR Menu tab in Settings can instead upload a custom PDF, pause or resume public sharing,
download a 1024 px QR PNG, and print an A5 tabletop card. See the
[printing architecture](architecture/printing.md#menu-catalog-printing) for how each destination is
rendered.

## Table QR codes

Settings → Online ordering → Table QR codes lists a code for each table and one for the counter.
Choose the codes, change the design and preview it, then print a slip on a receipt printer (58 mm or
80 mm), print an A6 card or A4 or Letter sheets, or save PDF, PNG or SVG files. A connected domain is
needed before codes can be printed. Replacing a code makes the one already printed stop working.
[Printing architecture](architecture/printing.md#table-qr-slips) explains how the slip is made.

## Printer type and paper size

When adding or editing a printer in **Settings > Printers**, select the **Paper Size**, **58mm**
(narrow roll) or **80mm** (wide roll), then the **Printer type**: **Auto-detect from printer name**,
**Epson TM Series**, **Xprinter**, **Generic thermal (ESC/POS)**, or **76mm impact / dot-matrix**.

The form shows the resulting characters per line. A 58mm roll uses 32. An 80mm roll uses 48 for
Epson and Xprinter and 42 otherwise. If text is cut off or wraps wrongly, open **Advanced** and set
**Characters per line** to `32`, `36`, `40`, `42`, `44`, or `48`.

On a new printer, changing the type updates the characters per line unless you set them by hand. On a
saved printer, changing the type keeps them; only selecting the other paper size or setting them by
hand changes them.

The **76mm impact / dot-matrix** type (`escpos-impact-76`, such as Epson TM-U220 or Bixolon SRP-275)
has no paper size choice, starts at 32 characters per line on a new printer, and omits bitmap logos,
QR graphics, and raster bands. If a saved printer changed to this type has more than 32 characters per
line, **Advanced** opens so you can set 32.

When **Settings > Printers** detects OS queues that do not accept raw ESC/POS commands (such as Star
`TSP100` / `TSP143` / `SP700` / `mC-Print`, Epson `EcoTank` / `WorkForce` / `Stylus` inkjets, label
printers, and PDF queues), it marks them **Driver / Browser print only** and offers a **Use Browser
Print** button instead of adding them as raw thermal printers.

For the shipped profile table, profile resolution order, native code-page vs.
[raster printing](architecture/printing.md#raster-printing) capabilities, and
[financial-row refusal](architecture/printing.md#capabilities-and-refusal), see
[printer profiles](architecture/printing.md#printer-profiles).

## Arabic-script text

In **Settings > Printers**, enable **Printer supports Arabic/Persian shaping** only for a thermal
printer whose firmware performs Arabic-script contextual shaping and bidirectional ordering for
Arabic, Persian, or Urdu text. With this setting enabled, receipt, tax-bill, and kitchen-ticket
lines containing those scripts are sent to the printer for it to shape. The setting is off by
default, which is correct for generic ESC/POS hardware.

A validated printer profile may also enable the capability-gated raster path, which uses an
isolated Chromium renderer and bundled local fonts for content the printer cannot shape itself.
Profile capability is what enables it; a locale never does.

When neither firmware shaping nor raster rendering is available, unsupported non-financial text is
skipped with a warning and an unsupported financial row refuses the receipt before transport; see
[capabilities and refusal](architecture/printing.md#capabilities-and-refusal).

## Receipt and kitchen-ticket languages

Receipt labels (invoice title, bill number, date, totals, payment methods) and kitchen-ticket labels
are resolved from the tenant's language configuration. During authenticated POS and KDS bootstrap,
FloCafe loads the receipt and kitchen-ticket policies and their selected locale bundles before any
first print resolves labels, so the first print does not depend on visiting Settings or racing
session startup. If a bundle cannot load, the app surfaces an actionable error and the print
warning reports any English fallback explicitly.

- **Receipts** on the document-driven thermal and browser paths follow the tenant **language**
  setting combined with the stored `bill_language_policy`.
- **Kitchen tickets** resolve their label language independently through the stored
  `kot_language_policy`, across the backend, browser, and WebUSB paths.
- **Tax bills** on the legacy WebUSB print-test path use the resolved print language for labels.
- On policy-aware paths, an invalid or missing policy value falls back to the store language.
  Printing never fails because of a malformed policy.

The language and fallback contracts are in [the printing architecture](architecture/printing.md).
Language-specific script and print constraints are in the
[translation terminology reference](reference/translation-terminology.md).

## Kitchen printing

FloCafe can print kitchen order tickets to the default printer or send items to configured kitchen
stations. Configure stations under **Settings > Operations > Kitchen Stations**, whether or not KDS
is enabled. In the station editor, **What prints here?** offers three choices:

- **Every item** (`routing_mode: all`) prints the full order at the station, even when another
  station prints it too.
- **Only what I pick** (`selected`) prints the categories and single menu items chosen in the
  picker. The same category or item can be picked at several stations, and saving one station never
  changes another. A ticked category includes its items, including new ones.
- **Everything else** (`rest`) prints anything no **Only what I pick** station picked. Only one
  active station can use it: adding, changing or restoring a station into a second one is refused.
  Stores that already have two keep both, and only the first with a printer receives tickets.

A station without a saved mode derives it from its categories: none means **Everything else**,
any means **Only what I pick**. The picker shows a muted "Also at" note for rows another station
picks, and **Check an item** under the station list shows where one menu item prints, using the same
router as printing (`GET /api/kitchen-stations/route-preview`).

`routeItemsToStations` in `main/services/station-routing.ts` resolves each item to the union of
these destinations, one ticket per station and never the same item twice at one station:

1. Every **Every item** station.
2. Every **Only what I pick** station that lists the item's product.
3. Every **Only what I pick** station that lists the item's exact category; only when there is
   none, every one that lists its parent category (a subcategory picked on its own beats its
   parent).
4. When no **Only what I pick** station matched in step 2 or 3, the first **Everything else**
   station with a usable printer.
5. When there is still no destination, the default group (`Kitchen`, printed on the default
   printer).

A station needs a printer that is not WebUSB. A matched **Only what I pick** station without one
sends its copy to the **Everything else** station, or the default group when there is none; an
**Every item** station without one sends its copy to the default group under its own name. Items
with `requires_kitchen = 0` are never printed. Two stations on one physical printer print one ticket
each with their own names.

| Setup                  | Station settings                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| Two kitchens           | Kitchen 1: **Every item**. Kitchen 2: **Only what I pick** with its categories and single items. |
| Bar plus kitchen       | Bar: **Only what I pick** with drinks. Kitchen: **Everything else**.                             |
| Expo or pass printer   | Expo: **Every item**, next to the stations that cook.                                            |
| One item to two places | Pick the item (or its category) at both stations.                                                |

`POST /api/printers/print-kot` keeps printing at the other stations when one fails. A `502` lists
every failed station in `failed_stations` and names them in `error`.

When KDS is enabled, a station can be assigned to multiple active chef accounts for shift coverage.
**Every item** shows every item on KDS, **Only what I pick** shows its categories and single items,
and **Everything else** leaves out items that an active **Only what I pick** station picked. When
that station has no usable printer, its items also show at the station that prints them instead. An order on a table assigned to a
station shows only there, wherever it prints. A station without a saved mode or categories shows every item, and
a table assigned to an **Everything else** station shows its whole order there. An item at two stations is one order item, so its status
is shared between them. See
[KDS category and station scoping](reference/api.md#kds-category-and-station-scoping). A Chef
account can be linked to one or more stations from the Staff form, and a chef created without a
station remains unrestricted by station.

Items that no station receives use the read-only **DEFAULT > Printer Name** route shown with the
station list and print on the default kitchen printer. The row says when nothing prints there
because an **Every item** or **Everything else** station covers it.

To replace a lost ticket, open the order in **Orders** and choose **Reprint kitchen ticket**. Pick
the station and the items; items sent at different times are grouped by the time they were sent. The
ticket is marked as a reprint, and ready or served items start unselected. Cancelled orders and
items cannot be reprinted. Anyone who can print kitchen tickets can reprint them. The same action is
on the open table in the Server App and on an item in the kitchen display. Both print on the main
app's printers, not on a printer paired with a browser. A Chef sees it on the kitchen display only
after an owner gives the role permission to print.

### When a kitchen ticket does not print

A red bar names the order and station on every main screen, the Server App, and the kitchen display
(for staff who may print) until the ticket prints or someone dismisses it. It also covers online and
scheduled orders, which no till sent.

| The bar says                        | What happened                                                         | What to do                                          |
| ----------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------- |
| Trying again automatically          | FloCafe never reached the printer. It tries again for ten minutes.    | Turn the printer on or fix its connection.          |
| Check the printer, then print again | Ten minutes passed.                                                   | Fix the printer, then select **Reprint**.           |
| Part of it may have printed         | The connection dropped mid-ticket, or the printer reported a problem. | Ask the kitchen, then select **Reprint** if needed. |

FloCafe never repeats a ticket by itself when part of it may be on paper, because the kitchen could
cook the order twice. A network printer that has no paper, has its cover open, or is offline counts
as not printed when it reports that. A printer that reports nothing, a USB printer that fails after
accepting the job, and a ticket printed from a browser are not detected.

KOT printing can be disabled for the business. When it is disabled, neither automatic nor manual KOT
print requests are sent.

## Troubleshooting

### Quick checks

1. Use **Settings > Printers > Test Print** to verify printer connectivity before live service.
   It also prints a sample price in your currency. If the symbol looks wrong, choose another printer
   type.
2. Keep FloCafe's local API and network printers confined to your private business network. The
   plain-HTTP local API is unencrypted; see
   [authentication and authorization](architecture/authentication-and-authorization.md).

### Adding a printer manually by name

FloCafe dispatches USB and OS-queue print jobs by sending the printer's exact queue name to the OS
(CUPS on macOS and Linux, or the Windows Print Spooler; see
[Transports](architecture/printing.md#transports)). There is no fuzzy matching. If a
printer is not found by **Settings > Printers > Detect**, use **Add Manually**, but the name must
match the OS print queue identifier exactly, not just the printer's name on your desktop.

- Prefer picking the name from the autocomplete list under the name field, which is sourced from the
  same detection FloCafe uses, over typing it by hand.
- On macOS and Linux, the CUPS queue name can differ from the display name shown in system
  settings, because spaces are sometimes replaced with underscores. Check the exact queue name with
  `lpstat -p`.
- On Windows, check **Settings > Printers & scanners** for the exact printer name, including a
  suffix like `(Copy 1)`.
- If you rename or reinstall the printer at the OS level, its queue identifier can change. Re-add or
  edit the printer in FloCafe with the new name.

### Network printers

- Confirm the FloCafe machine can reach the printer on the trusted local business network.
- Verify the printer's IP address has not changed. Check your router's DHCP lease table, or configure
  a static IP or DHCP reservation.
- Verify the configured port. The default for ESC/POS printers is `9100`.

### Windows USB and spooler printers

FloCafe sends raw ESC/POS byte streams directly to the Windows print queue, bypassing the printer
driver. This requires the queue's print processor to be set to `winprint` with datatype `RAW`.

Manufacturer driver packages often install GDI graphics drivers that register proprietary print
processors or reject raw byte streams. If prints fail or come out garbled:

1. Right-click the printer in Windows, open **Printer Properties > Advanced**, and confirm the
   print processor is `winprint` with datatype `RAW`.
2. If issues persist, reinstall the printer using the Windows built-in **Generic / Text Only**
   driver, or the manufacturer's dedicated raw ESC/POS mode.
3. Re-select the printer in FloCafe's printer settings, because renaming or reinstalling changes
   the stored queue identifier.

### macOS and Linux CUPS printers

- On macOS (including the Mac App Store build), USB receipt printers must first be added in
  **System Settings > Printers & Scanners** before FloCafe can detect or print to them. Connect the
  USB printer, click **Add Printer, Scanner, or Fax...**, and select the manufacturer's driver or a
  generic queue (**Generic PostScript Printer** or **Generic PCL Printer**); FloCafe sends raw
  ESC/POS bytes through CUPS and bypasses macOS page filters (see
  [Transports](architecture/printing.md#transports)). Once the queue is added in macOS, click
  **Detect** in **Settings > Printers** and select the detected queue so the printer name in FloCafe
  matches the CUPS queue name.
- When no matching CUPS queue exists (for example, before the USB printer is added in **System
  Settings > Printers & Scanners** or when a manual name does not match the CUPS queue identifier),
  CUPS returns `client-error-not-found` (`0x0406`) and FloCafe reports `Printer queue "<name>" was
  not found in macOS Printers & Scanners` (`failureClass: not_configured`).
- If a printer was unplugged, the CUPS print queue may be in a disabled or paused state. Re-enable
  the queue in your operating system printer settings; FloCafe resumes sending print jobs once the
  queue is active.
- For Linux USB permissions, ensure your user account is in the `lp` group. See
  [Linux installation and support](linux.md#printing).

### Bluetooth and OS-paired printers

FloCafe does not manage standalone Bluetooth RFCOMM transport or discovery. To use a Bluetooth
receipt printer, pair the device in your operating system so it registers as an active printer queue
through CUPS on macOS and Linux, or the Windows Print Spooler. FloCafe detects and dispatches print
jobs through that OS-managed queue.

### WebUSB printers

WebUSB printers are paired through the POS toolbar's **Connect** button, in the desktop app or in a
supported browser. The saved printer entry retains formatting preferences, but browser permissions,
or Electron permissions in the desktop app, control physical device access. If more than one matching
USB device is connected at once, the desktop app connects to the first one it finds, so a single USB
thermal printer per terminal is the supported configuration. In a browser, the last connected
printer is re-attached on reload and when it is plugged back in; with no remembered printer it
reconnects only if exactly one granted device exists. In a browser terminal, a WebUSB printer connected
in that browser takes priority over the host's configured printer for receipts and delivery slips.
These local prints do not send the cash drawer pulse. Kitchen tickets keep using the host's printers
and kitchen stations, and the desktop app always uses the host's printers.
If the printer is not detected after a fresh install or a permissions reset, click **Connect** again
to re-grant access.

Browsers expose WebUSB only on secure origins (HTTPS or `localhost`). A terminal reaches the host
over HTTPS through **Settings > Server App > Secure Network**, which shows the HTTPS address (for
example `https://flo.local`, with the numeric address as a fallback). Each terminal must trust the
FloCafe certificate once, by following the setup guide at `/trust`; no browser flag is needed and you
should not click through a certificate warning. Sessions, print settings, and USB permissions are
stored per origin, so `localhost`, the host's IP address, its `.local` name, and the HTTP and HTTPS
forms of each are separate sessions: grant the printer again after you move a terminal to the HTTPS
address, and again if the host's IP address changes and the terminal uses the numeric address.
Network thermal printers on port `9100` are unrelated to the HTTPS ports.

On Windows, a printer whose vendor driver owns the USB interface cannot be claimed by the browser;
switch it to the WinUSB driver.

### Browser Print

Browser Print shows the browser's print dialog for each job. Start Chrome with `--kiosk-printing`
to print silently to the default printer. If the popup is blocked, bills fall back to a hidden
in-page frame, and popup windows close after printing.

### Diagnostic logs

If printing still fails:

1. Open **Help > Open Logs Folder**, or check `main.log`.
2. Search for lines starting with `[Printer]` around the time of the failure to find the exact error
   code or stage (for example, `[Printer] IPP print queued for "<name>" (job <id>)` or
   `[Printer] IPP print failed for "<name>"`). On macOS and Linux, also check `/var/log/cups/error_log`
   and `/var/log/cups/access_log` for CUPS daemon diagnostics.
3. If you are opening an issue, include the `[Printer]` log snippet, your OS, printer make and model,
   connection type, and paper width.

## API

The printer endpoints are in the [API reference](reference/api.md). They cover configured printers,
detection, supported profiles, test printing, receipt printing, and kitchen tickets.
