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
    <strong>简体中文</strong> ·
    <a href="README.zh-TW.md">繁體中文</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>桌面端与网页端应用界面支持 <a href="../../docs/architecture/internationalization.md">32 种语言</a>。</sub></p>
  <p><strong>面向咖啡馆、餐厅和小型厨房的免费、开源、离线优先销售点系统。</strong></p>
  <p>
    <a href="https://flopos.com">官方网站</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">下载</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">反馈问题</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="最新版本"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="总下载量"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT 许可证"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows、macOS 和 Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI 状态"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="FloCafe POS 主界面，展示咖啡馆菜单、完整侧边导航栏、当班状态和进行中的堂食订单" width="100%">
</p>

FloCafe 直接运行在商家自己的电脑上。订单、客户、收据、库存和备份都保存在本地 SQLite 数据库中，即使没有互联网连接，吧台收银、厨房显示和小票打印也能照常运行。核心 POS 功能无需云端账号。可选网络功能 - 包括 Google Drive 与 Dropbox 云备份、WhatsApp 小票与自动化消息、桌面二维码与在线点餐、FloConnect 手机实时报表、可选 AI 助手以及云端报表 - 在明确启用前均保持关闭状态。

## 获取 FloCafe

从 [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) 下载最新安装程序，或通过各平台应用商店安装：

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="从 Mac App Store 下载">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="从 Microsoft Store 下载">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="从 Snap Store 安装">
  </a>
</p>

发行版提供 Windows 安装程序、macOS DMG 以及 Linux AppImage、`.deb`、`.rpm` 和 Snap 软件包。关于 Linux 软件包更新、FUSE、打印权限和系统托盘行为，请参阅 [Linux 安装与支持指南](../../docs/linux.md)。

### 系统要求

| 要求 | 最低配置 |
| --- | --- |
| 操作系统 | Windows 10+、macOS 12+ 或当前受支持的 Linux 发行版 - 仅限 64 位（x64 或 arm64） |
| 内存 | 4 GB RAM |
| 存储空间 | 500 MB 可用空间，另需为本地备份预留空间 |

Node.js 仅用于开发 FloCafe，运行打包后的桌面应用无需 Node.js。

FloCafe 不提供 32 位安装包。仅支持 32 位系统的旧设备仍可通过局域网（LAN）中的轻量浏览器使用，无需本地安装桌面程序：

- **辅助屏幕或收银终端：** 通过局域网访问服务员端（Server App）或浏览器版 POS。
- **KDS 厨房屏：** 打开应用“关于”对话框中列出的 KDS 地址（macOS：应用菜单；Windows 和 Linux：**帮助**）。KDS 运行在独立局域网端口，可通过 `KDS_PORT` 配置。
- **顾客取餐看板：** 在 `/customer-display` 配对第二块屏幕，实时展示制作中和待取餐订单。

<details>
<summary>卸载直接下载的版本</summary>

通过 Mac App Store 和 Microsoft Store 安装的版本应通过对应商店或系统自带方式卸载。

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

两个脚本都会询问是否保留应用数据。除非确实要删除本地数据库和备份，否则不要选择清除数据选项。

</details>

## 核心功能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>高速吧台收银 POS</h3>
      <p>面向高峰期打造的触控与键盘快捷收银界面。一键筛选菜单分类，快速切换堂食、外带、配送和线上订单，支持挂单、可选的桌台优先首页以及即时现金或银行卡结算。</p>
      <p><a href="https://flopos.com/documentation/getting-started">快速上手指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="FloCafe 吧台收银流程，包含加购商品与现金结算确认" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>商品规格、口味选项与加料数量</h3>
      <p>灵活定制每杯饮品与餐点：支持杯型/规格变体、必选或可选加料组、每项加料独立数量（牛奶选择、浓缩加份、糖浆）、单品改价以及厨房制作备注。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="FloCafe 规格与加料弹窗，选择杯型、燕麦奶与额外浓缩" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>实时厨房显示系统（KDS）</h3>
      <p>通过局域网独立 KDS 看板让后厨与咖啡师实时同步。支持看板与标签页视图，拖拽切换待制作、制作中与已完成状态，按工位或分类路由出单，追踪制作计时并播放提示音。</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">厨房显示指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="FloCafe 独立厨房显示系统看板视图，追踪各阶段订单" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>可视化桌台与交互式平面图</h3>
      <p>通过拖拽布局管理多个楼层与区域。实时查看空闲、就餐中和已预订桌台，掌握入座时长，支持转台并一键打开账单。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="FloCafe 交互式餐厅平面图与实时桌台状态" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>手持服务员点餐端</h3>
      <p>在局域网 <code>3003</code> 端口使用任意手机或平板在桌边点餐。服务员可浏览菜单、选择规格与加料、填写备注并直接发单至厨房。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="FloCafe 手机服务员端在桌边下单" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>拆单与多种支付方式组合</h3>
      <p>支持按人数均分账单或按菜品拆分多张账单，并可在同一订单中组合现金、刷卡、自定义支付方式和会员积分抵扣，自动计算余额与找零。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="FloCafe 均分拆单与多支付方式结算窗口" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>线上订单与桌面二维码收件箱</h3>
      <p>借助开源的<a href="../../gateway/README.md">点餐网关</a>，通过桌面二维码或自有域名接收顾客下单。审核新订单及呼叫服务员/买单请求，编辑或接单入库，并支持可选在线支付或手动确认支付链接与二维码（UPI、PIX、PromptPay）。</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">点餐网关部署指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="FloCafe 线上与桌面二维码订单收件箱及呼叫服务员提醒" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>销售看板、班次与 Z 报表</h3>
      <p>查看按日、按月和自定义区间的营业额、热销商品、原料成本与毛利以及支付占比。支持按班次或日结清点钱箱、打印或通过 WhatsApp 发送 Z 报表，并导出可审计的 XLSX、CSV 和 PDF 财务报表。</p>
      <p><a href="../../docs/reference/daily-sales-export.md">每日销售导出参考 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="FloCafe 销售看板，展示营业指标、毛利、日结与导出功能" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>原料、配方与库存流水</h3>
      <p>管理咖啡与厨房原料的库存量、单位成本和低库存阈值，将配方及规格倍率关联到商品实现售出自动扣减，并完整记录进货、报损和盘点调整。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="FloCafe 库存管理界面，展示原料库存、单价与变动流水" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>热敏小票与厨房出单打印</h3>
      <p>通过 USB、局域网 TCP、操作系统打印队列和 WebUSB 驱动 58 mm / 80 mm 热敏及针式打印机，支持双语收据、门店 Logo、复杂文字光栅打印以及自定义商户打印模板。</p>
      <p><a href="https://flopos.com/documentation/printers">打印机配置指南 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="FloCafe 58 mm 与 80 mm 热敏收据及厨房单测试界面" width="100%">
      </picture>
    </td>
  </tr>
</table>

### 更多内置能力

- **离线优先架构与离线模式：** 本地 SQLite 存储与自动迁移、fail-closed 安全机制，以及一键关闭所有可选外网连接同时保持局域网设备运行的离线模式开关。
- **顾客取餐看板（`/customer-display`）：** 通过安全令牌配对的局域网副屏，实时展示制作中与待取餐单号。
- **演示模式与交互式引导：** 内置隔离的[演示模式](../../docs/architecture/demo-mode.md)用于员工培训（可复制本店菜单或载入示例咖啡馆，所有打印均发往虚拟打印机），并提供交互式新手引导。
- **可选 AI 助手：** 默认关闭；支持 OpenRouter、自定义 OpenAI 兼容 HTTPS 接口或局域网本地模型，用于生成可审核、可撤销的菜品与文案修改建议，严格禁止触碰支付、退款和权限。详见[AI 助手架构](../../docs/architecture/ai-assistant.md)。
- **FloConnect 手机实时报表：** 通过二维码或验证码配对店主手机，无需向公网暴露 POS 即可端到端加密（`AES-256-GCM`）查看实时销售与支付报表。详见[FloConnect 协议](../../docs/reference/connect-protocol.md)。
- **统一云备份与 Google Drive 二维码菜单：** 迁移前自动快照、本地安全副本、Google Drive 与 Dropbox 定时云备份，以及一键发布 Google Drive PDF 二维码菜单。
- **WhatsApp 小票与自动化：** 发送电子账单、日结后自动向店主发送 Z 报表，以及带免打扰时段、每周上限和自动退订保护的顾客回访消息。
- **局域网安全 HTTPS：** 内置本地 CA 与引导信任页面（`/trust`），无需额外反向代理即可让局域网浏览器使用 WebUSB 热敏打印。
- **细粒度角色、权限与审计日志：** 店主、经理、收银员、服务员和厨师角色，支持店主自定义权限矩阵、主 PIN 保护、PIN 快速切换和可检索审计日志。
- **多柜台协作、预约订单与费用记录：** 支持局域网分离点单台与收银台、预约单、日常费用记账、客户 CRM 与积分、深色模式与主题色以及本地集成 API 与 Webhook。
- **全球化与签名税包：** 32 种界面语言（含阿拉伯语、波斯语和乌尔都语 RTL 支持）、245 个国家/地区配置、153 种货币、纯数据签名税包及本地手动税率引擎。

## 项目状态

FloCafe 持续积极开发中，并已应用于真实门店。项目通过显式数据库迁移、迁移前自动备份和灾难恢复工具保障客户数据与升级安全。部分内部和集成接口仍在演进中。

## 离线优先设计

核心 POS 运营和本地数据均采用离线优先设计。下单、收款、KDS 协同、库存扣减和小票打印不依赖互联网或外部云服务。

- **数据位置：** SQLite 数据库和本地备份位于操作系统的用户数据目录，与应用安装包分离。常规升级不会删除这些数据；重装、换机或切换分发渠道前请先手动备份。
- **迁移前自动备份：** 执行数据库架构迁移前，FloCafe 会自动生成带时间戳的备份文件。
- **可选网络功能：** Google Drive、Dropbox、WhatsApp、在线点餐网关、FloConnect、AI 助手和云端报表仅在店主明确配置并启用后才会连接网络。

## 语言与区域支持

FloCafe 内置 32 种界面语言（包含阿拉伯语、波斯语和乌尔都语 RTL 布局）。界面语言与门店国家/地区、货币和税务规则相互独立。详情请参阅[国际化与翻译指南](../../docs/architecture/internationalization.md)。

FloCafe 提供 245 个国家/地区配置，覆盖 153 种货币，并支持自由调整时区。完整列表见 [README.md](../../README.md#languages-and-regional-support)。

## 税务支持

FloCafe 内置通用税务计算引擎，支持签名且版本化的纯数据区域税包，也支持在本地配置手动税率规则。

> **声明：** FloCafe 是软件工具，不构成法律或税务建议。税包与配置工具本身不代表符合当地法规，商家仍需自行核实适用的合规要求。

请参阅[税包开发指南](../../docs/reference/tax-packs.md)。

## 开发

本地开发需要 Node.js 22.22.2 或更高版本：

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` 会清理占用端口、构建静态前端与 TypeScript 后端并启动 Electron。常用命令：`npm run lint`、`npm test`、`npm run test:e2e:browser`、`npm run i18n:check`、`npm run docs:check`。

### 架构

```text
Electron 主进程
├── Express API、静态 POS 界面与 WebSocket  :3001（+ 可选局域网 HTTPS）
├── 独立厨房显示服务器（KDS）               :3002（+ 可选局域网 HTTPS）
├── 服务员端代理服务器                      :3003（+ 可选局域网 HTTPS）
├── SQLite 数据库、迁移、打印及可选后台服务
└── 仅出站连接器（点餐网关与 FloConnect，默认关闭）
                 ↕ HTTP 与 WebSocket
Next.js 16 / React 19 渲染进程
└── 静态导出（桌面端）、Zustand 客户端状态与 32 种语言
```

独立点餐网关位于 [`gateway/`](../../gateway/README.md)，主进程与前端共享的无依赖打印内核位于 [`shared/print/`](../../shared/print/README.md)。开发规范和测试流程见 [CONTRIBUTING.md](../../CONTRIBUTING.md)。

## 参与贡献

欢迎贡献代码和文档。开始前请阅读 [CONTRIBUTING.md](../../CONTRIBUTING.md)：

- **小型缺陷修复、文档改进和针对性测试**可直接提交。
- **新功能、数据库结构变更和架构重构**需先与维护者讨论确认。

## 帮助与文档

- **文档索引：** [docs/README.md](../../docs/README.md)
- **打印机指南与排错：** [docs/printers.md](../../docs/printers.md)
- **Linux 安装与支持：** [docs/linux.md](../../docs/linux.md)
- **国际化与翻译：** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **演示模式：** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **在线点餐网关：** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **在线支付架构：** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive 与 Dropbox 备份设置：** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **问题反馈与功能建议：** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **交流与讨论：** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## 许可证

FloCafe 是基于 [MIT 许可证](../../LICENSE)发布的开源软件。
