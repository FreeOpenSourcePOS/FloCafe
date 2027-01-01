<div align="center">
  <h1>FloCafe</h1>
  <p>
    <strong>English</strong> ·
    <a href="docs/i18n/README.es.md">Español</a> ·
    <a href="docs/i18n/README.pt.md">Português</a> ·
    <a href="docs/i18n/README.fr.md">Français</a> ·
    <a href="docs/i18n/README.de.md">Deutsch</a> ·
    <a href="docs/i18n/README.it.md">Italiano</a> ·
    <a href="docs/i18n/README.tr.md">Türkçe</a> ·
    <a href="docs/i18n/README.ru.md">Русский</a> ·
    <a href="docs/i18n/README.hi.md">हिन्दी</a> ·
    <a href="docs/i18n/README.bn.md">বাংলা</a> ·
    <a href="docs/i18n/README.zh-CN.md">简体中文</a> ·
    <a href="docs/i18n/README.zh-TW.md">繁體中文</a> ·
    <a href="docs/i18n/README.ja.md">日本語</a> ·
    <a href="docs/i18n/README.ko.md">한국어</a> ·
    <a href="docs/i18n/README.id.md">Bahasa Indonesia</a> ·
    <a href="docs/i18n/README.vi.md">Tiếng Việt</a> ·
    <a href="docs/i18n/README.th.md">ไทย</a> ·
    <a href="docs/i18n/README.fil.md">Filipino</a> ·
    <a href="docs/i18n/README.ar.md">العربية</a> ·
    <a href="docs/i18n/README.ur.md">اردو</a>
  </p>
  <p><sub>App UI supports <a href="docs/architecture/internationalization.md">32 languages</a> on desktop and web.</sub></p>
  <p><strong>Free, open-source, offline-first point of sale for cafés, restaurants, and small kitchens.</strong></p>
  <p>
    <a href="https://flopos.com">Website</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Download</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Report a bug</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Latest release"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Total release downloads"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT License"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS, and Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  </p>
</div>

<p align="center">
  <img src="docs/images/flo-cafe-pos.webp" alt="FloCafe POS screen showing an 8-item café menu, full navigation sidebar, open shift status, and an active customized dine-in order" width="100%">
</p>

FloCafe runs directly on the business's own computer. Orders, customers, receipts, inventory, and backups live in a local SQLite database, so counter checkout, kitchen displays, and printing keep running without an internet connection. No hosted or cloud account is required for core POS operation. Optional network features - including Google Drive and Dropbox backups, WhatsApp receipts and automations, online table QR ordering, FloConnect mobile live reports, an optional AI assistant, and cloud reporting - stay off until explicitly enabled.

## Get FloCafe

Download the latest installer from [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases), or install through your platform's app store:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Download on the Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Download from Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Install from the Snap Store">
  </a>
</p>

Releases include Windows installers, macOS DMGs, and Linux AppImage, `.deb`,
`.rpm`, and Snap packages. For Linux package-specific installation and update
behavior, FUSE setup, printing permissions, and tray behavior, see [Linux
installation and support](docs/linux.md).

### System requirements

| Requirement      | Minimum                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------- |
| Operating system | Windows 10+, macOS 12+, or a current supported Linux distribution - 64-bit only (x64 or arm64) |
| Memory           | 4 GB RAM                                                                                      |
| Storage          | 500 MB free space, plus room for local backups                                                |

Node.js is only required to develop FloCafe, not to run a packaged release.

FloCafe does not build or publish 32-bit installers. A terminal that can only
run a 32-bit OS can still be used from a lightweight browser, without
installing the desktop app locally:

- **Companion screen or POS terminal:** open the Server App or the browser POS,
  both served over LAN.
- **KDS station:** open the KDS URL listed in the app's About dialog (macOS:
  the application menu; Windows and Linux: **Help**). The KDS is a separate
  LAN-served display on its own port, configurable through `KDS_PORT`; it is
  not served from the Server App or the browser POS.
- **Customer order board:** pair a second screen over LAN at `/customer-display`
  to show orders currently preparing and ready for pickup.

<details>
<summary>Uninstall a direct-download build</summary>

App Store and Microsoft Store installs should be removed through the relevant store or operating system.

```sh
# macOS
curl -fsSL https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-macos.sh -o uninstall-macos.sh
chmod +x uninstall-macos.sh
./uninstall-macos.sh
```

```powershell
# Windows PowerShell
irm https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-windows.ps1 -OutFile uninstall-windows.ps1
powershell -ExecutionPolicy Bypass -File .\uninstall-windows.ps1
```

Both scripts ask whether to keep application data. Do not choose their data-purge options unless you intend to remove the local database and backups.

</details>

## Key features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>High-Speed Counter POS</h3>
      <p>Touch- and keyboard-friendly checkout built for rush hours. Filter categories, switch between dine-in, takeaway, delivery, and online orders, hold carts, use the optional table-first home view, and settle cash or card tenders fast.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Getting started guide &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="docs/assets/showcase/pos-checkout.poster.jpg" alt="FloCafe counter POS checkout flow with cart item selection and cash payment confirmation" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Variants, Modifiers &amp; Add-on Quantities</h3>
      <p>Customize every drink and dish with product size variants, required or optional modifier groups, per-add-on quantities (milk choices, extra shots, syrups), item price overrides, and kitchen prep instructions.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="docs/assets/showcase/addon-modifiers.poster.jpg" alt="FloCafe variant and modifier selector choosing drink size, oat milk, and extra espresso shots" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Real-Time Kitchen Display (KDS)</h3>
      <p>Keep kitchen staff and baristas coordinated on a standalone LAN ticket board. Move tickets from waiting to preparing to ready in Kanban or tabbed views, route items by station or category, track prep timers, and play sound alerts.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Kitchen display guide &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="docs/assets/showcase/kds-kanban.poster.jpg" alt="FloCafe standalone Kitchen Display System Kanban board tracking tickets across prep stages" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Visual Tables &amp; Interactive Floor Plan</h3>
      <p>Map multiple floors and sections with drag-and-drop table positioning. Monitor open, occupied, and reserved tables, check seated duration, move orders between tables, and open checks in one tap.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="docs/assets/showcase/floorplan-tables.poster.jpg" alt="FloCafe interactive floor plan canvas showing dining room tables and live occupancy status" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Handheld Waiter App</h3>
      <p>Take orders tableside from any phone or tablet over LAN on port <code>3003</code>. Servers browse the menu, apply variants and modifiers, add kitchen notes, and send tickets straight to the kitchen.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="docs/assets/showcase/server-app.poster.jpg" alt="FloCafe handheld mobile waiter app taking orders tableside" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Split Payments &amp; Multi-Tender Checkout</h3>
      <p>Split bills equally across diners or by items into separate checks, and combine cash, card, custom payment methods, and loyalty point redemptions on a single order with automatic balance and change tracking.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="docs/assets/showcase/split-payments.poster.jpg" alt="FloCafe split payment modal dividing a dining check across payers with multi-tender allocation" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Online &amp; Table QR Ordering Inbox</h3>
      <p>Accept customer orders from table QR codes or your own domain through the open-source <a href="gateway/README.md">ordering gateway</a>. Review incoming orders and waiter/bill requests, edit or accept into the POS, and offer optional online payments or manual-confirm payment links and QR codes (UPI, PIX, PromptPay).</p>
      <p><a href="docs/guides/hosting-the-gateway.md">Ordering gateway guide &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="docs/assets/showcase/channel-orders.poster.jpg" alt="FloCafe online and table QR orders inbox showing incoming customer orders and table assist alerts" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Sales Dashboard, Shifts &amp; Z-Reports</h3>
      <p>Track daily, monthly, and custom-range revenue, order trends, top products, and payment-method splits. Run per-shift and end-of-day cash drawer closes with printed or WhatsApp Z-reports and audit-ready XLSX, CSV, and PDF exports.</p>
      <p><a href="docs/reference/daily-sales-export.md">Daily sales export reference &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="docs/assets/showcase/sales-dashboard.poster.jpg" alt="FloCafe sales dashboard displaying revenue metrics, hourly charts, shift controls, and accounting exports" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Supplies, Recipes &amp; Stock Tracking</h3>
      <p>Track raw ingredients and cafe supplies with low-stock alerts, link recipes and portion multipliers to products and variants for automatic depletion on sale, and log deliveries, waste, and manual stock adjustments.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="docs/assets/showcase/recipe-inventory.poster.jpg" alt="FloCafe inventory management with supplies, recipe portions, and stock movement logs" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Thermal Receipt &amp; Kitchen Printing</h3>
      <p>Print bills, tax invoices, Z-reports, and kitchen tickets on 58mm or 80mm thermal and impact printers over USB, LAN TCP, OS queues, and WebUSB - with bilingual layouts, receipt logos, raster rendering for complex scripts, and customizable merchant print templates.</p>
      <p><a href="https://flopos.com/documentation/printers">Printer configuration guide &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="docs/assets/showcase/thermal-printing.poster.jpg" alt="FloCafe thermal printer test interface for 58mm and 80mm receipts and KOT tickets" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Also in the box

- **Offline-first architecture & Offline Mode:** Local SQLite storage with auto-migrating schema, fail-closed safety, and an owner-controlled Offline Mode switch that halts all optional outbound traffic while keeping LAN devices running.
- **Customer Order Board (`/customer-display`):** Dedicated LAN second screen paired with a secure token, displaying Preparing and Ready for Pickup order numbers in real time.
- **Demo Mode & Guided Tour:** Built-in isolated [Demo Mode](docs/architecture/demo-mode.md) for staff training (load a sample cafe or copy your store menu with all prints routed to a virtual printer), plus an interactive Guided Tour and Getting Started checklist.
- **Optional AI Assistant:** Disabled by default; connects to OpenRouter, custom OpenAI-compatible HTTPS endpoints, or local LAN models to answer store sales, menu, inventory, shift, and audit questions through permission-enforced, PII-free tools and draft reviewable, undoable menu and text proposals while keeping payments, refunds, and staff roles strictly off-limits. See [AI assistant](docs/architecture/ai-assistant.md).
- **FloConnect mobile live reports:** Pair owner phones by QR code or verification code for end-to-end encrypted (`AES-256-GCM`) live sales, hourly, item, and payment reports without exposing the POS to the internet. See [FloConnect protocol](docs/reference/connect-protocol.md).
- **Unified backups & Google Drive QR menu:** Automatic pre-migration snapshots, local safety copies, scheduled Google Drive and Dropbox cloud backups, and one-click Google Drive QR PDF menu publishing.
- **WhatsApp receipts & automations:** Send digital bills, scheduled day-close Z-reports to the owner, and configurable customer follow-ups with quiet hours, weekly caps, and automatic opt-out handling.
- **Secure LAN HTTPS:** In-process local CA and guided trust setup (`/trust`) so LAN browsers get HTTPS origins for direct WebUSB thermal printing without an external proxy.
- **Granular roles, permissions & audit log:** Owner, Manager, Cashier, Server, and Chef roles with owner-configurable permissions, Master PIN protection, PIN quick-switch, and a full searchable audit history.
- **Multi-counter, scheduled orders & expenses:** Separate order-capture and cashier terminals over LAN, scheduled future orders, expense tracking, customer CRM and loyalty points, dark mode with accent themes, and a local Integration API with webhooks.
- **Global localization & signed tax packs:** 32 localized UI languages (including RTL Arabic, Persian, and Urdu), 245 country profiles across 153 currencies, signed data-only country tax packs, and a local manual tax rule engine.

## Project status

FloCafe is actively developed and used in real deployments. Customer data and upgrade safety are treated carefully, with explicit forward database migrations, pre-migration backups, and disaster-recovery restore flows. Some internal and integration-facing contracts continue to evolve as the project matures.

## Offline-first by design

Core POS operation and local data are offline-first. Order entry, billing, KDS coordination, inventory tracking, and receipt printing do not depend on internet access or external cloud services.

- **Data location:** The SQLite database and local backups reside in the operating system user-data directory, separate from installed application binaries. Standard in-place application updates do not remove them. Create a manual backup before reinstalling, moving to a new machine, or changing distribution channels.
- **Pre-migration backups:** FloCafe automatically creates a timestamped database backup before running schema migrations.
- **Optional network features:** Services such as Google Drive and Dropbox backups, WhatsApp delivery, online ordering gateway, FloConnect live reports, the optional AI assistant, and cloud reporting communicate over the network only when explicitly configured and enabled by the store owner. Owners can also enable **Offline Mode** in Settings to cut off all optional outbound connections at once while keeping local LAN devices working.

## Languages and regional support

FloCafe includes UI translations for:

- English
- Spanish
- French
- Brazilian Portuguese
- Russian
- Filipino
- Turkish
- Persian (Farsi), including RTL support
- Arabic, including RTL support
- Urdu, including RTL support
- German
- Italian
- Japanese
- Simplified Chinese
- Traditional Chinese (Taiwan)
- Korean
- Bahasa Indonesia
- Dutch
- Hindi
- Bengali/Bangla
- Albanian
- Vietnamese
- Thai
- Nepali
- Hausa
- Javanese
- Marathi
- Swahili
- Punjabi
- Telugu
- Tamil
- Ukrainian

UI language is independent of store country and regional settings, and tax calculation rules remain a separate concern. For details on contributing translations or adding languages, see the [Internationalization and translation guide](docs/architecture/internationalization.md).

FloCafe ships with 245 country profiles covering 153 currencies. Each profile sets a default currency, locale, and setup timezone; store owners can override the timezone during setup or later in Settings.

<details>
<summary>Supported country profiles, currencies, and default timezones</summary>

| Country                             | Currency | Default timezone               |
| ----------------------------------- | -------- | ------------------------------ |
| India (IN)                          | INR      | Asia/Kolkata                   |
| Argentina (AR)                      | ARS      | America/Argentina/Buenos_Aires |
| United States (US)                  | USD      | America/New_York               |
| Canada (CA)                         | CAD      | America/Toronto                |
| United Kingdom (GB)                 | GBP      | Europe/London                  |
| Thailand (TH)                       | THB      | Asia/Bangkok                   |
| Singapore (SG)                      | SGD      | Asia/Singapore                 |
| Malaysia (MY)                       | MYR      | Asia/Kuala_Lumpur              |
| Indonesia (ID)                      | IDR      | Asia/Jakarta                   |
| Philippines (PH)                    | PHP      | Asia/Manila                    |
| Vietnam (VN)                        | VND      | Asia/Ho_Chi_Minh               |
| Australia (AU)                      | AUD      | Australia/Sydney               |
| New Zealand (NZ)                    | NZD      | Pacific/Auckland               |
| United Arab Emirates (AE)           | AED      | Asia/Dubai                     |
| Saudi Arabia (SA)                   | SAR      | Asia/Riyadh                    |
| South Africa (ZA)                   | ZAR      | Africa/Johannesburg            |
| Morocco (MA)                        | MAD      | Africa/Casablanca              |
| Kenya (KE)                          | KES      | Africa/Nairobi                 |
| Nigeria (NG)                        | NGN      | Africa/Lagos                   |
| Brazil (BR)                         | BRL      | America/Sao_Paulo              |
| Mexico (MX)                         | MXN      | America/Mexico_City            |
| Chile (CL)                          | CLP      | America/Santiago               |
| Uruguay (UY)                        | UYU      | America/Montevideo             |
| Paraguay (PY)                       | PYG      | America/Asuncion               |
| Japan (JP)                          | JPY      | Asia/Tokyo                     |
| South Korea (KR)                    | KRW      | Asia/Seoul                     |
| China (CN)                          | CNY      | Asia/Shanghai                  |
| Hong Kong SAR China (HK)            | HKD      | Asia/Hong_Kong                 |
| Taiwan (TW)                         | TWD      | Asia/Taipei                    |
| Pakistan (PK)                       | PKR      | Asia/Karachi                   |
| Bangladesh (BD)                     | BDT      | Asia/Dhaka                     |
| Sri Lanka (LK)                      | LKR      | Asia/Colombo                   |
| Nepal (NP)                          | NPR      | Asia/Kathmandu                 |
| Egypt (EG)                          | EGP      | Africa/Cairo                   |
| Israel (IL)                         | ILS      | Asia/Jerusalem                 |
| Türkiye (TR)                        | TRY      | Europe/Istanbul                |
| Iran (IR)                           | IRR      | Asia/Tehran                    |
| Germany (DE)                        | EUR      | Europe/Berlin                  |
| France (FR)                         | EUR      | Europe/Paris                   |
| Italy (IT)                          | EUR      | Europe/Rome                    |
| Spain (ES)                          | EUR      | Europe/Madrid                  |
| Portugal (PT)                       | EUR      | Europe/Lisbon                  |
| Netherlands (NL)                    | EUR      | Europe/Amsterdam               |
| Belgium (BE)                        | EUR      | Europe/Brussels                |
| Ireland (IE)                        | EUR      | Europe/Dublin                  |
| Austria (AT)                        | EUR      | Europe/Vienna                  |
| Greece (GR)                         | EUR      | Europe/Athens                  |
| Finland (FI)                        | EUR      | Europe/Helsinki                |
| Luxembourg (LU)                     | EUR      | Europe/Luxembourg              |
| Malta (MT)                          | EUR      | Europe/Malta                   |
| Cyprus (CY)                         | EUR      | Asia/Nicosia                   |
| Slovakia (SK)                       | EUR      | Europe/Bratislava              |
| Slovenia (SI)                       | EUR      | Europe/Ljubljana               |
| Estonia (EE)                        | EUR      | Europe/Tallinn                 |
| Latvia (LV)                         | EUR      | Europe/Riga                    |
| Lithuania (LT)                      | EUR      | Europe/Vilnius                 |
| Croatia (HR)                        | EUR      | Europe/Zagreb                  |
| Andorra (AD)                        | EUR      | Europe/Andorra                 |
| Åland Islands (AX)                  | EUR      | Europe/Mariehamn               |
| Monaco (MC)                         | EUR      | Europe/Monaco                  |
| Montenegro (ME)                     | EUR      | Europe/Podgorica               |
| San Marino (SM)                     | EUR      | Europe/San_Marino              |
| Vatican City (VA)                   | EUR      | Europe/Vatican                 |
| Kosovo (XK)                         | EUR      | Europe/Belgrade                |
| Switzerland (CH)                    | CHF      | Europe/Zurich                  |
| Sweden (SE)                         | SEK      | Europe/Stockholm               |
| Norway (NO)                         | NOK      | Europe/Oslo                    |
| Denmark (DK)                        | DKK      | Europe/Copenhagen              |
| Poland (PL)                         | PLN      | Europe/Warsaw                  |
| Czechia (CZ)                        | CZK      | Europe/Prague                  |
| Hungary (HU)                        | HUF      | Europe/Budapest                |
| Romania (RO)                        | RON      | Europe/Bucharest               |
| Bulgaria (BG)                       | BGN      | Europe/Sofia                   |
| Iceland (IS)                        | ISK      | Atlantic/Reykjavik             |
| Serbia (RS)                         | RSD      | Europe/Belgrade                |
| Ukraine (UA)                        | UAH      | Europe/Kyiv                    |
| Albania (AL)                        | ALL      | Europe/Tirane                  |
| North Macedonia (MK)                | MKD      | Europe/Skopje                  |
| Bosnia & Herzegovina (BA)           | BAM      | Europe/Sarajevo                |
| Moldova (MD)                        | MDL      | Europe/Chisinau                |
| Georgia (GE)                        | GEL      | Asia/Tbilisi                   |
| Armenia (AM)                        | AMD      | Asia/Yerevan                   |
| Azerbaijan (AZ)                     | AZN      | Asia/Baku                      |
| Belarus (BY)                        | BYN      | Europe/Minsk                   |
| Faroe Islands (FO)                  | DKK      | Atlantic/Faroe                 |
| Guernsey (GG)                       | GBP      | Europe/Guernsey                |
| Gibraltar (GI)                      | GIP      | Europe/Gibraltar               |
| Isle of Man (IM)                    | GBP      | Europe/Isle_of_Man             |
| Jersey (JE)                         | GBP      | Europe/Jersey                  |
| Liechtenstein (LI)                  | CHF      | Europe/Vaduz                   |
| Russia (RU)                         | RUB      | Europe/Moscow                  |
| Svalbard & Jan Mayen (SJ)           | NOK      | Arctic/Longyearbyen            |
| Qatar (QA)                          | QAR      | Asia/Qatar                     |
| Kuwait (KW)                         | KWD      | Asia/Kuwait                    |
| Bahrain (BH)                        | BHD      | Asia/Bahrain                   |
| Oman (OM)                           | OMR      | Asia/Muscat                    |
| Jordan (JO)                         | JOD      | Asia/Amman                     |
| Lebanon (LB)                        | LBP      | Asia/Beirut                    |
| Syria (SY)                          | SYP      | Asia/Damascus                  |
| Iraq (IQ)                           | IQD      | Asia/Baghdad                   |
| Yemen (YE)                          | YER      | Asia/Aden                      |
| Palestinian Territories (PS)        | ILS      | Asia/Hebron                    |
| Ghana (GH)                          | GHS      | Africa/Accra                   |
| Tanzania (TZ)                       | TZS      | Africa/Dar_es_Salaam           |
| Uganda (UG)                         | UGX      | Africa/Kampala                 |
| Ethiopia (ET)                       | ETB      | Africa/Addis_Ababa             |
| Rwanda (RW)                         | RWF      | Africa/Kigali                  |
| Côte d’Ivoire (CI)                  | XOF      | Africa/Abidjan                 |
| Senegal (SN)                        | XOF      | Africa/Dakar                   |
| Cameroon (CM)                       | XAF      | Africa/Douala                  |
| Zambia (ZM)                         | ZMW      | Africa/Lusaka                  |
| Mauritius (MU)                      | MUR      | Indian/Mauritius               |
| Tunisia (TN)                        | TND      | Africa/Tunis                   |
| Algeria (DZ)                        | DZD      | Africa/Algiers                 |
| Botswana (BW)                       | BWP      | Africa/Gaborone                |
| Namibia (NA)                        | NAD      | Africa/Windhoek                |
| Mozambique (MZ)                     | MZN      | Africa/Maputo                  |
| Angola (AO)                         | AOA      | Africa/Luanda                  |
| Ascension Island (AC)               | SHP      | Atlantic/St_Helena             |
| Burkina Faso (BF)                   | XOF      | Africa/Ouagadougou             |
| Burundi (BI)                        | BIF      | Africa/Bujumbura               |
| Benin (BJ)                          | XOF      | Africa/Porto-Novo              |
| Congo - Kinshasa (CD)               | CDF      | Africa/Kinshasa                |
| Central African Republic (CF)       | XAF      | Africa/Bangui                  |
| Congo - Brazzaville (CG)            | XAF      | Africa/Brazzaville             |
| Cape Verde (CV)                     | CVE      | Atlantic/Cape_Verde            |
| Djibouti (DJ)                       | DJF      | Africa/Djibouti                |
| Western Sahara (EH)                 | MAD      | Africa/El_Aaiun                |
| Eritrea (ER)                        | ERN      | Africa/Asmara                  |
| Gabon (GA)                          | XAF      | Africa/Libreville              |
| Gambia (GM)                         | GMD      | Africa/Banjul                  |
| Guinea (GN)                         | GNF      | Africa/Conakry                 |
| Equatorial Guinea (GQ)              | XAF      | Africa/Malabo                  |
| Guinea-Bissau (GW)                  | XOF      | Africa/Bissau                  |
| Comoros (KM)                        | KMF      | Indian/Comoro                  |
| Liberia (LR)                        | LRD      | Africa/Monrovia                |
| Lesotho (LS)                        | LSL      | Africa/Maseru                  |
| Libya (LY)                          | LYD      | Africa/Tripoli                 |
| Madagascar (MG)                     | MGA      | Indian/Antananarivo            |
| Mali (ML)                           | XOF      | Africa/Bamako                  |
| Mauritania (MR)                     | MRU      | Africa/Nouakchott              |
| Malawi (MW)                         | MWK      | Africa/Blantyre                |
| Niger (NE)                          | XOF      | Africa/Niamey                  |
| Réunion (RE)                        | EUR      | Indian/Reunion                 |
| Seychelles (SC)                     | SCR      | Indian/Mahe                    |
| Sudan (SD)                          | SDG      | Africa/Khartoum                |
| St. Helena (SH)                     | SHP      | Atlantic/St_Helena             |
| Sierra Leone (SL)                   | SLE      | Africa/Freetown                |
| Somalia (SO)                        | SOS      | Africa/Mogadishu               |
| South Sudan (SS)                    | SSP      | Africa/Juba                    |
| São Tomé & Príncipe (ST)            | STN      | Africa/Sao_Tome                |
| Eswatini (SZ)                       | SZL      | Africa/Mbabane                 |
| Tristan da Cunha (TA)               | GBP      | Atlantic/St_Helena             |
| Chad (TD)                           | XAF      | Africa/Ndjamena                |
| Togo (TG)                           | XOF      | Africa/Lome                    |
| Mayotte (YT)                        | EUR      | Indian/Mayotte                 |
| Zimbabwe (ZW)                       | USD      | Africa/Harare                  |
| Kazakhstan (KZ)                     | KZT      | Asia/Almaty                    |
| Uzbekistan (UZ)                     | UZS      | Asia/Tashkent                  |
| Mongolia (MN)                       | MNT      | Asia/Ulaanbaatar               |
| Myanmar (Burma) (MM)                | MMK      | Asia/Yangon                    |
| Cambodia (KH)                       | KHR      | Asia/Phnom_Penh                |
| Laos (LA)                           | LAK      | Asia/Vientiane                 |
| Brunei (BN)                         | BND      | Asia/Brunei                    |
| Macao SAR China (MO)                | MOP      | Asia/Macau                     |
| Maldives (MV)                       | MVR      | Indian/Maldives                |
| Bhutan (BT)                         | BTN      | Asia/Thimphu                   |
| Afghanistan (AF)                    | AFN      | Asia/Kabul                     |
| Cocos (Keeling) Islands (CC)        | AUD      | Indian/Cocos                   |
| Christmas Island (CX)               | AUD      | Indian/Christmas               |
| British Indian Ocean Territory (IO) | USD      | Indian/Chagos                  |
| Kyrgyzstan (KG)                     | KGS      | Asia/Bishkek                   |
| North Korea (KP)                    | KPW      | Asia/Pyongyang                 |
| Tajikistan (TJ)                     | TJS      | Asia/Dushanbe                  |
| Timor-Leste (TL)                    | USD      | Asia/Dili                      |
| Turkmenistan (TM)                   | TMT      | Asia/Ashgabat                  |
| Guatemala (GT)                      | GTQ      | America/Guatemala              |
| Costa Rica (CR)                     | CRC      | America/Costa_Rica             |
| Panama (PA)                         | PAB      | America/Panama                 |
| Dominican Republic (DO)             | DOP      | America/Santo_Domingo          |
| Honduras (HN)                       | HNL      | America/Tegucigalpa            |
| El Salvador (SV)                    | USD      | America/El_Salvador            |
| Nicaragua (NI)                      | NIO      | America/Managua                |
| Belize (BZ)                         | BZD      | America/Belize                 |
| Jamaica (JM)                        | JMD      | America/Jamaica                |
| Trinidad & Tobago (TT)              | TTD      | America/Port_of_Spain          |
| Bahamas (BS)                        | BSD      | America/Nassau                 |
| Barbados (BB)                       | BBD      | America/Barbados               |
| Haiti (HT)                          | HTG      | America/Port-au-Prince         |
| Bolivia (BO)                        | BOB      | America/La_Paz                 |
| Ecuador (EC)                        | USD      | America/Guayaquil              |
| Colombia (CO)                       | COP      | America/Bogota                 |
| Peru (PE)                           | PEN      | America/Lima                   |
| Venezuela (VE)                      | VES      | America/Caracas                |
| Antigua & Barbuda (AG)              | XCD      | America/Antigua                |
| Anguilla (AI)                       | XCD      | America/Anguilla               |
| Aruba (AW)                          | AWG      | America/Aruba                  |
| St. Barthélemy (BL)                 | EUR      | America/St_Barthelemy          |
| Bermuda (BM)                        | BMD      | Atlantic/Bermuda               |
| Caribbean Netherlands (BQ)          | USD      | America/Kralendijk             |
| Cuba (CU)                           | CUP      | America/Havana                 |
| Curaçao (CW)                        | XCG      | America/Curacao                |
| Dominica (DM)                       | XCD      | America/Dominica               |
| Falkland Islands (FK)               | FKP      | Atlantic/Stanley               |
| Grenada (GD)                        | XCD      | America/Grenada                |
| French Guiana (GF)                  | EUR      | America/Cayenne                |
| Greenland (GL)                      | DKK      | America/Nuuk                   |
| Guadeloupe (GP)                     | EUR      | America/Guadeloupe             |
| Guyana (GY)                         | GYD      | America/Guyana                 |
| St. Kitts & Nevis (KN)              | XCD      | America/St_Kitts               |
| Cayman Islands (KY)                 | KYD      | America/Cayman                 |
| St. Lucia (LC)                      | XCD      | America/St_Lucia               |
| St. Martin (MF)                     | EUR      | America/Marigot                |
| Martinique (MQ)                     | EUR      | America/Martinique             |
| Montserrat (MS)                     | XCD      | America/Montserrat             |
| St. Pierre & Miquelon (PM)          | EUR      | America/Miquelon               |
| Puerto Rico (PR)                    | USD      | America/Puerto_Rico            |
| Suriname (SR)                       | SRD      | America/Paramaribo             |
| Sint Maarten (SX)                   | XCG      | America/Lower_Princes          |
| Turks & Caicos Islands (TC)         | USD      | America/Grand_Turk             |
| St. Vincent & Grenadines (VC)       | XCD      | America/St_Vincent             |
| British Virgin Islands (VG)         | USD      | America/Tortola                |
| U.S. Virgin Islands (VI)            | USD      | America/St_Thomas              |
| Fiji (FJ)                           | FJD      | Pacific/Fiji                   |
| Papua New Guinea (PG)               | PGK      | Pacific/Port_Moresby           |
| American Samoa (AS)                 | USD      | Pacific/Pago_Pago              |
| Cook Islands (CK)                   | NZD      | Pacific/Rarotonga              |
| Micronesia (FM)                     | USD      | Pacific/Pohnpei                |
| Guam (GU)                           | USD      | Pacific/Guam                   |
| Kiribati (KI)                       | AUD      | Pacific/Tarawa                 |
| Marshall Islands (MH)               | USD      | Pacific/Majuro                 |
| Northern Mariana Islands (MP)       | USD      | Pacific/Saipan                 |
| New Caledonia (NC)                  | XPF      | Pacific/Noumea                 |
| Norfolk Island (NF)                 | AUD      | Pacific/Norfolk                |
| Nauru (NR)                          | AUD      | Pacific/Nauru                  |
| Niue (NU)                           | NZD      | Pacific/Niue                   |
| French Polynesia (PF)               | XPF      | Pacific/Tahiti                 |
| Palau (PW)                          | USD      | Pacific/Palau                  |
| Solomon Islands (SB)                | SBD      | Pacific/Guadalcanal            |
| Tokelau (TK)                        | NZD      | Pacific/Fakaofo                |
| Tonga (TO)                          | TOP      | Pacific/Tongatapu              |
| Tuvalu (TV)                         | AUD      | Pacific/Funafuti               |
| Vanuatu (VU)                        | VUV      | Pacific/Efate                  |
| Wallis & Futuna (WF)                | XPF      | Pacific/Wallis                 |
| Samoa (WS)                          | WST      | Pacific/Apia                   |

</details>

## Tax support

FloCafe includes a generic calculation engine and supports signed, versioned country tax packs for regional rules, tax categories, and rounding policies. Country coverage is expanding through the catalog, and availability varies. Operators can also configure manual tax rules and rates locally.

> **Notice:** FloCafe is software, not legal or tax advice. Tax packs and configuration tools do not by themselves certify compliance with local regulations. Operators remain responsible for verifying the requirements that apply to their business.

For pack authoring, validation, and schema details, see the [Tax packs developer guide](docs/reference/tax-packs.md).

## Development

Setting up a local development environment requires Node.js 22.22.2 or later in the 22 line, 24.15 or later in the 24 line, or 26 and later:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` cleans stale dev ports, builds the static frontend and TypeScript backend, and launches Electron. Useful scripts:

- `npm run lint` - Lint backend (`main/`, `shared/`) and frontend (`frontend/`).
- `npm test` - Run the full backend and contract test suite.
- `npm run test:e2e:browser` - Run browser Playwright E2E tests (including Demo Mode tests).
- `npm run i18n:check` - Validate translation parity across all 32 locales.
- `npm run docs:check` - Validate Markdown linting, relative links, index completeness, and documentation policy.

Contributors and coding agents can optionally use the repository's
[local indexed code-search workflow](docs/guides/code-search.md) to retrieve focused passages from
unfamiliar subsystems without loading large files into an agent context.

### Architecture

```text
Electron main process
├── Express API, static POS UI & WebSocket  :3001 (+ optional LAN HTTPS)
├── Standalone kitchen-display server       :3002 (+ optional LAN HTTPS)
├── Server / waiter app proxy server        :3003 (+ optional LAN HTTPS)
├── SQLite database, migrations, printing & optional AI / backup services
└── Outbound-only connectors (ordering gateway & FloConnect relay, off by default)
                 ↕ HTTP and WebSocket
Next.js 16 / React 19 renderer
└── Static export (desktop) or server runtime, Zustand client state, 32 locales
```

The standalone reference ordering gateway lives in [`gateway/`](gateway/README.md), and the pure,
dependency-free print kernel shared between `main/` and `frontend/` lives in
[`shared/print/`](shared/print/README.md).

For detailed developer workflows, coding standards, branch conventions, and testing procedures, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Contributing

Contributions are welcome. Please check [CONTRIBUTING.md](CONTRIBUTING.md) before starting work:

- **Small bug fixes, documentation improvements, and focused tests** can be started freely.
- **New features, database schema changes, and architectural refactors** require maintainer discussion and approval before implementation.

If FloCafe is useful to you, consider starring the repository.

## Help and documentation

- **Documentation index:** [docs/README.md](docs/README.md)
- **Printer guide & troubleshooting:** [docs/printers.md](docs/printers.md)
- **Linux setup & support:** [docs/linux.md](docs/linux.md)
- **Internationalization & translations:** [docs/architecture/internationalization.md](docs/architecture/internationalization.md)
- **Demo Mode & training sandbox:** [docs/architecture/demo-mode.md](docs/architecture/demo-mode.md)
- **Online ordering gateway:** [docs/guides/hosting-the-gateway.md](docs/guides/hosting-the-gateway.md)
- **Online payments architecture:** [docs/architecture/online-payments.md](docs/architecture/online-payments.md)
- **Google Drive & Dropbox backup setup:** [docs/google-drive-setup.md](docs/google-drive-setup.md) · [docs/dropbox-setup.md](docs/dropbox-setup.md)
- **Bug reports & feature proposals:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **General questions & ideas:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## License

FloCafe is open-source software licensed under the [MIT License](LICENSE).
