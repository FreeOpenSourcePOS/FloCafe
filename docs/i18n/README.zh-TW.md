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
    <strong>繁體中文</strong> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>桌面版與網頁版應用程式介面支援 <a href="../../docs/architecture/internationalization.md">32 種語言</a>。</sub></p>
  <p><strong>專為咖啡館、餐廳與小型廚房打造的免費、開源、離線優先 POS 系統。</strong></p>
  <p>
    <a href="https://flopos.com">官方網站</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">下載</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">回報問題</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="最新版本"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="總下載量"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT 授權條款"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows、macOS 與 Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI 狀態"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="FloCafe POS 主畫面，顯示咖啡館菜單、完整側邊導覽列、開班狀態與進行中的內用訂單" width="100%">
</p>

FloCafe 直接在店家自己的電腦上執行。訂單、顧客、收據、庫存與備份皆儲存在本機 SQLite 資料庫中，即使沒有網際網路連線，櫃台結帳、廚房顯示系統與出單列印依然能穩定運作。核心 POS 操作不需要任何雲端帳號。選用網路功能 - 包括 Google Drive 與 Dropbox 雲端備份、WhatsApp 電子收據與自動化訊息、桌邊 QR Code 與線上點餐、FloConnect 手機即時報表、選用 AI 助理以及雲端報表 - 在明確啟用前均預設關閉。

## 取得 FloCafe

請至 [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) 下載最新安裝檔，或透過各平台應用程式商店安裝：

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="於 Mac App Store 下載">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="於 Microsoft Store 下載">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="從 Snap Store 安裝">
  </a>
</p>

發行版本包含 Windows 安裝檔、macOS DMG 以及 Linux AppImage、`.deb`、`.rpm` 與 Snap 套件。如需了解 Linux 各套件的安裝與更新行為、FUSE 設定、列印權限與系統匣行為，請參閱 [Linux 安裝與支援](../../docs/linux.md)。

### 系統需求

| 項目 | 最低需求 |
| --- | --- |
| 作業系統 | Windows 10+、macOS 12+ 或受支援的現行 Linux 發行版 - 僅支援 64 位元（x64 或 arm64） |
| 記憶體 | 4 GB RAM |
| 儲存空間 | 500 MB 可用空間，另需預留本機備份空間 |

僅開發 FloCafe 時需要 Node.js，執行打包發行版則不需要。

FloCafe 不提供 32 位元安裝檔。僅支援 32 位元作業系統的終端機仍可透過區域網路（LAN）使用輕量級瀏覽器操作，無須在本機安裝桌面應用程式：

- **副螢幕或額外 POS 終端機：** 開啟區域網路提供的外場點餐 App（Server App）或瀏覽器 POS。
- **KDS 廚房顯示站：** 開啟應用程式「關於」視窗中的 KDS 網址（macOS：應用程式選單；Windows 與 Linux：**說明**）。KDS 透過獨立 LAN 連接埠提供服務，可由 `KDS_PORT` 設定。
- **顧客取餐叫號螢幕：** 於區域網路配對第二螢幕並開啟 `/customer-display`，即時顯示製作中與可取餐的訂單編號。

<details>
<summary>解除安裝直接下載的版本</summary>

透過 Mac App Store 與 Microsoft Store 安裝的版本，請從對應商店或作業系統移除。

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

兩個腳本都會詢問是否保留應用程式資料。除非確認要刪除本機資料庫與備份，否則請勿選擇資料清除選項。

</details>

## 主要功能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>高速櫃台 POS 結帳</h3>
      <p>專為尖峰時段打造的觸控與鍵盤快速結帳介面。支援分類篩選、內用／外帶／外送／線上訂單切換、暫存訂單、選用桌台優先首頁視圖，以及快速現金與刷卡結帳。</p>
      <p><a href="https://flopos.com/documentation/getting-started">快速入門指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="FloCafe 櫃台 POS 結帳流程，展示購物車點選品項與現金付款確認" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>規格、客製化選項與加購數量</h3>
      <p>為每款飲品與餐點設定容量／規格、必選或選配客製化群組、個別加料數量（鮮奶／燕麥奶、加濃濃縮、糖漿）、單品價格覆寫與廚房備註。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="FloCafe 規格與客製化選擇器，選擇飲品容量、燕麥奶與額外濃縮份數" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>即時廚房顯示系統（KDS）</h3>
      <p>透過獨立的區域網路工單看板協調廚房與吧台作業。可在看板或分頁視圖中將工單由「等待中」移至「製作中」與「已完成」，依工作站或分類分流出單、追蹤備餐計時並播放提示音。</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">廚房顯示指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="FloCafe 獨立廚房顯示系統看板，即時追蹤各備餐階段工單" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>視覺化桌台與互動平面圖</h3>
      <p>以拖曳方式規劃多樓層與分區座位圖。即時掌握空桌、用餐中與已訂位狀態、入座時間，並支援併桌／換桌與一鍵開啟帳單。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="FloCafe 互動平面圖畫布，顯示餐廳桌台配置與即時入座狀態" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>手持外場點餐 App</h3>
      <p>透過區域網路 <code>3003</code> 連接埠，使用任何手機或平板在桌邊點餐。外場人員可瀏覽菜單、選擇規格與加料、填寫廚房備註，並將工單直接送往廚房。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="FloCafe 手持行動點餐 App 於桌邊點餐畫面" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>拆單結帳與多元混合付款</h3>
      <p>支援按人數均分或依品項拆分為多張帳單，並可在單筆訂單中混合現金、刷卡、自訂付款方式與會員點數折抵，自動計算應付餘額與找零。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="FloCafe 拆單付款視窗，將帳單分配給多位顧客與不同付款方式" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>線上與桌邊 QR 點餐收件匣</h3>
      <p>透過開源的<a href="../../gateway/README.md">點餐閘道器</a>接收來自桌邊 QR Code 或自有網域的顧客訂單。檢視新進訂單與呼叫服務員／結帳請求，編輯或接單匯入 POS，並支援選用線上付款或手動確認付款連結與 QR（UPI、PIX、PromptPay）。</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">點餐閘道器指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="FloCafe 線上與桌邊 QR 訂單收件匣，顯示新進訂單與桌邊服務通知" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>銷售儀表板、班次與日結 Z 報表</h3>
      <p>追蹤每日、每月與自訂區間的營收、訂單趨勢、熱銷商品與付款方式佔比。支援單班與日終現金抽屜結帳、列印或透過 WhatsApp 傳送 Z 報表，以及符合會計對帳需求的 XLSX、CSV 與 PDF 匯出。</p>
      <p><a href="../../docs/reference/daily-sales-export.md">每日銷售匯出參考 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="FloCafe 銷售儀表板，顯示營收指標、時段圖表、班次控制與會計報表匯出" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>原物料、配方與庫存追蹤</h3>
      <p>管理咖啡館原料與耗材並設定低庫存警示，將配方與份量倍率綁定至商品及規格以於售出時自動扣減庫存，並記錄進貨、報廢與手動盤點調整。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="FloCafe 庫存管理畫面，顯示原物料、配方用量與庫存異動記錄" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>熱感式收據與廚房出單列印</h3>
      <p>透過 USB、區域網路 TCP、作業系統列印佇列與 WebUSB，在 58mm 或 80mm 熱感式與撞針式出單機列印帳單、稅務收據、Z 報表與廚房單 - 支援雙語版面、店家 Logo、複雜文字點陣列印與可自訂商家範本。</p>
      <p><a href="https://flopos.com/documentation/printers">出單機設定指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="FloCafe 熱感式出單機測試介面，支援 58mm 與 80mm 收據及廚房工單" width="100%">
      </picture>
    </td>
  </tr>
</table>

### 更多內建功能

- **離線優先架構與離線模式：** 本機 SQLite 儲存搭配自動資料庫遷移與失效關閉保護，並提供店主專屬的「離線模式」開關，可一鍵切斷所有選用對外連線，同時保持區域網路裝置正常運作。
- **顧客取餐叫號螢幕（`/customer-display`）：** 透過安全權杖配對的專用區域網路副螢幕，即時顯示「製作中」與「可取餐」訂單編號。
- **示範模式與互動導覽：** 內建隔離的[示範模式](../../docs/architecture/demo-mode.md)供人員培訓使用（可載入範例咖啡館或複製店家菜單，且所有列印導向虛擬印表機），並附帶互動導覽與新手檢查清單。
- **選用 AI 助理：** 預設關閉；可連接 OpenRouter、相容 OpenAI 的 HTTPS 端點或區域網路本機模型，協助起草可審核且可復原的菜單與文案建議，並嚴格禁止存取付款、退款與員工權限。詳見 [AI 助理](../../docs/architecture/ai-assistant.md)。
- **FloConnect 手機即時報表：** 透過 QR Code 或驗證碼配對店主手機，在無須將 POS 暴露至公網的前提下，以端對端加密（`AES-256-GCM`）查看即時銷售、時段、品項與付款報表。詳見 [FloConnect 協定](../../docs/reference/connect-protocol.md)。
- **整合備份與 Google Drive QR 菜單：** 資料庫遷移前自動快照、本機安全副本、排程 Google Drive 與 Dropbox 雲端備份，以及一鍵發布 Google Drive QR PDF 菜單。
- **WhatsApp 收據與自動化：** 傳送電子帳單、排程每日閉店 Z 報表給店主，並可設定含勿擾時段、每週上限與自動退訂機制的顧客回訪訊息。
- **安全 LAN HTTPS：** 內建本機憑證授權中心與引導式信任設定（`/trust`），讓區域網路瀏覽器無須外部代理即可使用 HTTPS 並直接進行 WebUSB 熱感列印。
- **細緻角色權限與稽核紀錄：** 內建店主、經理、收銀員、服務員與主廚角色，支援自訂權限、主 PIN 保護、PIN 快速切換以及完整可搜尋的操作稽核紀錄。
- **多櫃台、預約訂單與支出管理：** 區域網路內分離點餐與收銀終端、未來時間預約訂單、日常支出紀錄、顧客 CRM 與會員點數、含主題色系的深色模式，以及支援 Webhook 的本機 Integration API。
- **全球在地化與簽章稅務套件：** 支援 32 種介面語言（含阿拉伯文、波斯文與烏爾都文 RTL 排版）、245 個國家／地區設定檔、153 種貨幣、簽章的純資料國家稅務套件與本機手動稅率引擎。

## 專案狀態

FloCafe 正持續積極開發並已投入實際營業環境使用。我們高度重視店家資料與版本升級安全，提供明確的向前資料庫遷移、遷移前自動備份與災難還原流程。部分內部與整合介面契約仍會隨專案演進調整。

## 離線優先設計

核心 POS 操作與本機資料皆以離線優先為原則。點餐、結帳、KDS 廚房協作、庫存追蹤與收據列印均不依賴網際網路或外部雲端服務。

- **資料位置：** SQLite 資料庫與本機備份存放於作業系統的使用者資料目錄中，與應用程式執行檔分離，一般版本更新不會移除資料。重新安裝、更換電腦或切換發行管道前，請先手動建立備份。
- **遷移前備份：** 執行資料庫結構遷移前，FloCafe 會自動建立含時間戳記的資料庫備份。
- **選用網路功能：** Google Drive 與 Dropbox 備份、WhatsApp 傳送、線上點餐閘道器、FloConnect 即時報表、選用 AI 助理與雲端報表，僅在店主明確設定並啟用後才會對外連線。

## 語言與區域支援

FloCafe 內建 32 種使用者介面語言翻譯（含阿拉伯文、波斯文與烏爾都文的 RTL 排版）。介面語言與店家的國家、貨幣及稅務設定各自獨立。若想貢獻翻譯或新增語言，請參閱[國際化與翻譯指南](../../docs/architecture/internationalization.md)。

FloCafe 內含 245 個國家／地區設定檔，涵蓋 153 種貨幣，並可於「設定」中調整時區。完整清單請見 [README.md](../../README.md#languages-and-regional-support)。

## 稅務支援

FloCafe 內建通用稅務計算引擎，支援經過簽章與版本控管的純資料國家稅務套件，亦允許商家於本機手動設定稅率與規則。

> **聲明：** FloCafe 僅為軟體工具，不構成法律或稅務建議。稅務套件與設定功能本身不代表符合當地法規認證；商家仍有責任確認並遵守適用的地方法令。

關於套件開發、驗證與結構規格，請參閱[稅務套件開發者指南](../../docs/reference/tax-packs.md)。

## 開發環境

建立本機開發環境需要 Node.js 22.22.2 或以上版本：

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` 會清理佔用的開發連接埠、建置靜態前端與 TypeScript 後端，並啟動 Electron。其他常用指令：`npm run lint`、`npm test`、`npm run test:e2e:browser`、`npm run i18n:check` 與 `npm run docs:check`。

### 系統架構

```text
Electron 主行程
├── Express API、靜態 POS UI 與 WebSocket           :3001（+ 選用 LAN HTTPS）
├── 獨立廚房顯示伺服器（KDS）                        :3002（+ 選用 LAN HTTPS）
├── 外場點餐 App 代理伺服器                          :3003（+ 選用 LAN HTTPS）
├── SQLite 資料庫、遷移、列印與選用 AI／備份服務
└── 僅對外連線器（點餐閘道器與 FloConnect 中繼，預設關閉）
                 ↕ HTTP 與 WebSocket
Next.js 16 / React 19 渲染層
└── 靜態匯出（桌面版）、Zustand 前端狀態與 32 種語系
```

獨立參考點餐閘道器位於 [`gateway/`](../../gateway/README.md)，由 `main/` 與 `frontend/` 共用的無相依純列印核心位於 [`shared/print/`](../../shared/print/README.md)。詳細的開發流程、程式碼規範與測試方式請參閱 [CONTRIBUTING.md](../../CONTRIBUTING.md)。

## 參與貢獻

歡迎各界參與貢獻。開始前請先閱讀 [CONTRIBUTING.md](../../CONTRIBUTING.md)：

- **小型錯誤修正、文件改善與針對性測試**可直接開始實作。
- **新功能、資料庫結構變更與架構重構**需先與維護團隊討論並獲得同意。

## 協助與文件

- **文件總覽：** [docs/README.md](../../docs/README.md)
- **出單機指南與疑難排解：** [docs/printers.md](../../docs/printers.md)
- **Linux 安裝與支援：** [docs/linux.md](../../docs/linux.md)
- **國際化與翻譯：** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **示範模式：** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **線上點餐閘道器：** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **線上付款架構：** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive 與 Dropbox 備份設定：** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **問題回報與功能建議：** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **一般提問與交流：** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## 授權條款

FloCafe 為開源軟體，採用 [MIT 授權條款](../../LICENSE)。
