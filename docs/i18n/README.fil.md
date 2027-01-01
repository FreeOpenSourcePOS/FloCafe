<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.de.md">Deutsch</a> ·
    <a href="README.it.md">Italiano</a> ·
    <a href="README.tr.md">Türkçe</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.hi.md">हिन्दी</a> ·
    <a href="README.bn.md">বাংলা</a> ·
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="README.zh-TW.md">繁體中文</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <strong>Filipino</strong> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>Sinusuportahan ng UI ng app ang <a href="../../docs/architecture/internationalization.md">32 wika</a> sa desktop at web.</sub></p>
  <p><strong>Libre, open-source, at offline-first na point of sale para sa mga café, restaurant, at maliliit na kusina.</strong></p>
  <p>
    <a href="https://flopos.com">Website</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">I-download</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Mag-ulat ng bug</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Pinakabagong release"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Kabuuang download"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Lisensyang MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS, at Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Katayuan ng CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Screen ng FloCafe POS na nagpapakita ng menu ng café, sidebar ng nabigasyon, bukas na shift, at aktibong dine-in order" width="100%">
</p>

Direktang tumatakbo ang FloCafe sa computer ng iyong negosyo. Nakaimbak sa lokal na SQLite database ang mga order, customer, resibo, imbentaryo, at backup kaya tuloy-tuloy ang counter checkout, kitchen display, at pag-print kahit walang internet. Hindi kailangan ng cloud account para sa pangunahing POS. Nananatiling naka-off ang mga opsyonal na network feature - tulad ng Google Drive at Dropbox backup, WhatsApp receipts at automations, online at table QR ordering, FloConnect mobile live reports, opsyonal na AI assistant, at cloud reporting - hangga't hindi mo ito sadyang pinapagana.

## Kunin ang FloCafe

I-download ang pinakabagong installer mula sa [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases), o i-install mula sa app store ng iyong platform:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="I-download sa Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="I-download sa Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="I-install mula sa Snap Store">
  </a>
</p>

Kasama sa mga release ang Windows installer, macOS DMG, at Linux AppImage, `.deb`, `.rpm`, at Snap package. Para sa mga detalye sa Linux installation, FUSE, printing permissions, at system tray, tingnan ang [gabay sa pag-install at suporta sa Linux](../../docs/linux.md).

### Mga kinakailangan ng system

| Kinakailangan | Minimum |
| --- | --- |
| Operating system | Windows 10+, macOS 12+, o suportadong Linux distribution - 64-bit lamang (x64 o arm64) |
| Memory | 4 GB RAM |
| Storage | 500 MB libreng espasyo, dagdag para sa mga lokal na backup |

Kailangan lang ang Node.js sa pag-develop ng FloCafe, hindi sa pagpapatakbo ng naka-package na app.

Hindi naglalabas ng 32-bit installer ang FloCafe. Magagamit pa rin ang 32-bit terminal sa pamamagitan ng magaan na browser sa local network (LAN), nang hindi nag-i-install ng desktop app:

- **Karagdagang screen o POS terminal:** buksan ang Server App o browser POS na naka-serve sa LAN.
- **KDS station:** buksan ang KDS URL na makikita sa About dialog ng app (macOS: application menu; Windows at Linux: **Help**). Naka-serve ang KDS sa sarili nitong LAN port na maisasaayos gamit ang `KDS_PORT`.
- **Customer order board:** mag-pair ng pangalawang screen sa `/customer-display` para ipakita ang mga order na inihahanda at handa nang kunin.

<details>
<summary>I-uninstall ang direct-download build</summary>

Ang mga app mula sa Mac App Store at Microsoft Store ay dapat alisin gamit ang kani-kanilang store o operating system.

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

Magtatanong ang parehong script kung pananatilihin ang data ng app. Huwag piliin ang pagbura ng data kung nais mong itabi ang lokal na database at mga backup.

</details>

## Mga pangunahing feature

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Mabilis na Counter POS</h3>
      <p>Touch- at keyboard-friendly na checkout para sa abalang rush hour. Mag-filter ng kategorya, lumipat sa dine-in, takeaway, delivery, at online orders, mag-hold ng cart, gamitin ang opsyonal na table-first home view, at mabilis na tumanggap ng cash o card.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Gabay sa pagsisimula &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Daloy ng counter POS checkout sa FloCafe na may pagpili ng item at bayad na cash" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Mga Variant, Modifier at Bilang ng Add-on</h3>
      <p>I-customize ang bawat inumin at pagkain gamit ang size variants, required o optional na modifier groups, dami kada add-on (gatas, extra shots, syrup), price override, at mga tala para sa kusina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Modal ng variant at modifier sa FloCafe na pumipili ng sukat, oat milk, at extra espresso shot" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Real-Time Kitchen Display (KDS)</h3>
      <p>Panatilihing naka-sync ang kusina at mga barista sa standalone LAN ticket board. I-drag ang ticket mula waiting patungong preparing hanggang ready sa Kanban o tabbed view, i-route ayon sa station o category, subaybayan ang prep timer, at gumamit ng sound alerts.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Gabay sa Kitchen Display &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Standalone Kitchen Display System Kanban board ng FloCafe" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Visual Tables at Interactive Floor Plan</h3>
      <p>Iayos ang maraming palapag at seksyon gamit ang drag-and-drop na floor plan. Tingnan ang bakante, okupado, at reserbadong mesa, tagal ng pag-upo ng bisita, paglipat ng mesa, at mabilis na pagtingin ng bill.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Interactive floor plan ng FloCafe na nagpapakita ng live na lagay ng mga mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Handheld Waiter App</h3>
      <p>Kumuha ng order mismo sa mesa gamit ang anumang smartphone o tablet sa LAN sa port <code>3003</code>. Pumipili ang mga server sa menu, naglalagay ng variants, modifiers, at notes, at direktang nagpapadala ng ticket sa kusina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Mobile waiter app ng FloCafe na kumukuha ng order sa mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Split Payments at Multi-Tender Checkout</h3>
      <p>Hatiin nang pantay ang bill o ayon sa item sa magkakahiwalay na check, at pagsamahin ang cash, card, custom payment methods, at loyalty points sa isang order na may awtomatikong pagtutuos ng balanse at sukli.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Split payment modal ng FloCafe na naghahati ng bayarin sa mga kumakain" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Online at Table QR Ordering Inbox</h3>
      <p>Tumanggap ng order mula sa table QR codes o sarili mong domain gamit ang open-source na <a href="../../gateway/README.md">ordering gateway</a>. Suriin ang paparating na order at tawag sa waiter o bill, i-edit o tanggapin papuntang POS, at mag-alok ng opsyonal na online payments o manual-confirm payment links at QR codes (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Gabay sa ordering gateway &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Inbox ng online at table QR orders sa FloCafe na may alerto ng pagtawag sa waiter" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Sales Dashboard, Shifts at Z-Reports</h3>
      <p>Subaybayan ang arawan, buwanan, at custom-range na kita, pinakamabentang produkto, gastos sa sangkap, at hati ng bayad. Magpatakbo ng shift at day-close cash drawer reconciliation na may naka-print o WhatsApp Z-report at XLSX, CSV, at PDF accounting exports.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Gabay sa daily sales export &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Sales dashboard ng FloCafe na may mga sukatan ng benta, day close, at export" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Supplies, Recipes at Stock Tracking</h3>
      <p>Pamahalaan ang mga sangkap at halaga bawat yunit na may low-stock alerts, ikonekta ang mga recipe sa produkto at variant para sa awtomatikong bawas sa benta, at itala ang delivery, waste, at manual adjustments.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Pamamahala ng imbentaryo sa FloCafe na may supplies, unit costs, at stock movements" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Thermal Receipt at Kitchen Printing</h3>
      <p>Mag-print ng resibo, tax invoice, Z-report, at kitchen ticket sa 58 mm o 80 mm thermal at impact printer sa pamamagitan ng USB, LAN TCP, OS print queues, at WebUSB - may bilingual receipts, logo, raster printing, at nako-customize na print templates.</p>
      <p><a href="https://flopos.com/documentation/printers">Gabay sa pag-setup ng printer &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Thermal printer test page ng FloCafe para sa 58 mm at 80 mm resibo at KOT" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Kasama rin sa app

- **Offline-first architecture at Offline Mode:** Lokal na SQLite storage na may auto-migration, fail-closed safety, at switch ng Offline Mode na pumipigil sa lahat ng opsyonal na palabas na koneksyon habang gumagana ang LAN.
- **Customer Order Board (`/customer-display`):** Pangalawang LAN screen na naka-pair sa token para ipakita nang live ang mga order na Inihahanda at Handa nang Kunin.
- **Demo Mode at Guided Tour:** Nakahiwalay na training environment ([Demo Mode](../../docs/architecture/demo-mode.md)) na may sample café o kopya ng menu mo at virtual printer, kasama ang interactive Guided Tour.
- **Opsyonal na AI Assistant:** Naka-off by default; sumusuporta sa OpenRouter, custom OpenAI-compatible HTTPS endpoints, o lokal na LAN models para gumawa ng masusuri at maibabalik na mungkahi sa menu at teksto, nang walang access sa bayad, refund, o staff roles. Tingnan ang [AI assistant](../../docs/architecture/ai-assistant.md).
- **FloConnect mobile live reports:** I-pair ang telepono ng may-ari gamit ang QR o verification code para makita ang end-to-end encrypted (`AES-256-GCM`) na live sales at payment reports. Tingnan ang [FloConnect protocol](../../docs/reference/connect-protocol.md).
- **Unified backups at Google Drive QR menu:** Awtomatikong snapshot bago mag-migrate, lokal na safety copy, naka-iskedyul na backup sa Google Drive at Dropbox, at pag-publish ng QR PDF menu sa Google Drive.
- **WhatsApp receipts at automations:** Digital na resibo, awtomatikong day-close Z-report para sa may-ari, at mga mensahe sa customer na may quiet hours, weekly limits, at awtomatikong opt-out.
- **Secure LAN HTTPS:** Built-in na local CA at guided trust page (`/trust`) para sa direktang WebUSB thermal printing sa mga LAN browser nang walang panlabas na proxy.
- **Mga role, permission at audit log:** Owner, Manager, Cashier, Server, at Chef roles na may naisasaayos na permissions, Master PIN, mabilis na PIN switch, at kumpletong audit log.
- **Multi-counter, scheduled orders at expenses:** Magkahiwalay na order at cashier terminal sa LAN, naka-iskedyul na order, pagsubaybay ng gastos, customer CRM at loyalty points, dark mode na may accent themes, at lokal na Integration API na may webhooks.
- **Handa sa buong mundo:** 32 wika ng UI (kasama ang RTL na Arabic, Persian, at Urdu), 245 country profiles, 153 currency, signed data-only country tax packs, at manual tax rule engine.

## Katayuan ng proyekto

Aktibong dine-develop at ginagamit sa totoong negosyo ang FloCafe. Pinapahalagahan ang kaligtasan ng data at upgrade sa pamamagitan ng malinaw na migrations, pre-migration backups, at recovery tools. Patuloy pang umuunlad ang ilang panloob na kontrata.

## Offline-first sa disenyo

Gumagana nang walang internet ang pangunahing POS at lokal na data. Hindi nakadepende sa cloud ang pagkuha ng order, pagsingil, KDS, imbentaryo, at pag-print ng resibo.

- **Lokasyon ng data:** Nakalagay ang SQLite database at lokal na backup sa user-data directory ng operating system, hiwalay sa mga file ng application. Hindi ito nabubura sa karaniwang update; gumawa ng manual backup bago mag-reinstall o lumipat ng computer.
- **Pre-migration backups:** Awtomatikong gumagawa ng may timestamp na backup ang FloCafe bago magpatakbo ng schema migrations.
- **Mga opsyonal na network feature:** Nakikipag-ugnayan lang sa internet ang Google Drive, Dropbox, WhatsApp, ordering gateway, FloConnect, AI assistant, at cloud reporting kapag sadyang in-enable ng may-ari.

## Mga wika at suportang pangrehiyon

May salin sa 32 wika ang UI ng FloCafe (kasama ang RTL para sa Arabic, Persian, at Urdu). Hiwalay ang wika ng UI sa bansa, currency, at buwis ng tindahan. Basahin ang [gabay sa internationalization at pagsasalin](../../docs/architecture/internationalization.md).

May 245 country profiles at 153 currency ang FloCafe na may default na timezone na maaaring palitan sa Settings. Nasa [README.md](../../README.md#languages-and-regional-support) ang kumpletong talaan.

## Suporta sa buwis

May generic tax engine ang FloCafe at sumusuporta sa signed, versioned data-only country tax packs pati na rin sa lokal na manual tax rules.

> **Paalala:** Software ang FloCafe at hindi payong legal o buwis. Hindi kusang nagpapatunay ng pagsunod sa batas ang mga tax pack; responsibilidad ng may-ari na tiyakin ang mga lokal na regulasyon para sa kanyang negosyo.

Tingnan ang [gabay sa tax packs](../../docs/reference/tax-packs.md) para sa mga detalye.

## Pag-develop

Kinakailangan ang Node.js 22.22.2 o mas bago para sa lokal na pag-develop:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

Nililinis ng `npm run dev` ang mga lumang port, binubuo ang static frontend at TypeScript backend, at binubuksan ang Electron. Iba pang kapaki-pakinabang na utos: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check`, at `npm run docs:check`.

### Arkitektura

```text
Electron main process
├── Express API, static POS UI at WebSocket   :3001 (+ opsyonal na LAN HTTPS)
├── Standalone kitchen-display server (KDS)   :3002 (+ opsyonal na LAN HTTPS)
├── Server / waiter app proxy server          :3003 (+ opsyonal na LAN HTTPS)
├── SQLite database, migrations, printing at mga opsyonal na serbisyo
└── Outbound-only connectors (ordering gateway at FloConnect, naka-off by default)
                 ↕ HTTP at WebSocket
Next.js 16 / React 19 renderer
└── Static export (desktop), Zustand client state at 32 wika
```

Nasa [`gateway/`](../../gateway/README.md) ang standalone ordering gateway at nasa [`shared/print/`](../../shared/print/README.md) ang shared print kernel. Tingnan ang [CONTRIBUTING.md](../../CONTRIBUTING.md) para sa mga pamantayan sa code at pagsubok.

## Pag-ambag

Malugod naming tinatanggap ang mga kontribusyon. Basahin muna ang [CONTRIBUTING.md](../../CONTRIBUTING.md):

- **Maliliit na bug fix, pagpapabuti ng dokumentasyon, at nakatutok na test** ay maaaring simulan agad.
- **Mga bagong feature, pagbabago sa database schema, at malalaking pagbabago sa arkitektura** ay nangangailangan muna ng talakayan at pag-apruba ng mga maintainer.

## Tulong at dokumentasyon

- **Index ng dokumentasyon:** [docs/README.md](../../docs/README.md)
- **Gabay sa printer:** [docs/printers.md](../../docs/printers.md)
- **Pag-install at suporta sa Linux:** [docs/linux.md](../../docs/linux.md)
- **Internationalization at pagsasalin:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Demo Mode:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Online ordering gateway:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Online payments:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive at Dropbox backup:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Mga bug report at mungkahi:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Mga tanong at ideya:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Lisensya

Ang FloCafe ay open-source software na may [MIT License](../../LICENSE).
