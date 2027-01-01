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
    <strong>日本語</strong> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>アプリのUIはデスクトップ版・Web版ともに <a href="../../docs/architecture/internationalization.md">32言語</a> に対応しています。</sub></p>
  <p><strong>カフェ・レストラン・小規模キッチン向けの無料・オープンソース・オフラインファーストPOSレジ。</strong></p>
  <p>
    <a href="https://flopos.com">公式サイト</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">ダウンロード</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">バグを報告</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="最新リリース"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="総ダウンロード数"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MITライセンス"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows、macOS、Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CIステータス"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="カフェメニュー、ナビゲーションサイドバー、オープン中のシフト状況、進行中の店内注文を表示するFloCafe POS画面" width="100%">
</p>

FloCafeは店舗自身のパソコン上で直接動作します。注文・顧客・レシート・在庫・バックアップはローカルのSQLiteデータベースに保存されるため、インターネット接続がなくてもカウンター会計、キッチンディスプレイ、レシート印刷を継続できます。基本的なPOS業務にクラウドアカウントは不要です。Google DriveやDropboxへのバックアップ、WhatsAppレシート送信と自動化、テーブルQR・オンライン注文、FloConnectモバイルリアルタイムレポート、オプションのAIアシスタント、クラウドレポートなどのネットワーク機能は、明示的に有効化するまでオフのまま動作します。

## FloCafeを入手

[GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) から最新のインストーラーをダウンロードするか、各プラットフォームのアプリストアからインストールできます：

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Mac App Storeからダウンロード">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Microsoft Storeからダウンロード">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Snap Storeからインストール">
  </a>
</p>

リリースにはWindowsインストーラー、macOS DMG、Linux向けAppImage・`.deb`・`.rpm`・Snapパッケージが含まれます。Linuxのパッケージ別インストール・更新動作、FUSE設定、印刷権限、システムトレイ動作の詳細は [Linuxインストールとサポート](../../docs/linux.md) を参照してください。

### システム要件

| 要件 | 最小構成 |
| --- | --- |
| オペレーティングシステム | Windows 10+、macOS 12+、またはサポート対象の最新Linuxディストリビューション - 64ビット専用（x64またはarm64） |
| メモリ | 4 GB RAM |
| ストレージ | 500 MBの空き容量およびローカルバックアップ用スペース |

Node.jsはFloCafeの開発時にのみ必要で、パッケージ版リリースの実行には不要です。

FloCafeは32ビット版インストーラーを配布していません。32ビットOSのみ動作する端末でも、デスクトップアプリをインストールせずLAN上の軽量ブラウザから利用できます：

- **サブ端末・追加POSレジ：** LAN経由で提供されるハンディ注文アプリ（Server App）またはブラウザPOSを開きます。
- **KDSキッチン端末：** アプリの「このアプリについて」ダイアログに表示されるKDS URLを開きます（macOS：アプリケーションメニュー、Windows/Linux：**ヘルプ**）。KDSは `KDS_PORT` で設定可能な専用LANポートで配信されます。
- **お客様呼び出しモニター：** LAN上で `/customer-display` にセカンドスクリーンをペアリングし、調理中およびお渡し準備完了の注文番号を表示します。

<details>
<summary>直接ダウンロード版のアンインストール</summary>

Mac App StoreやMicrosoft Storeからインストールした版は、各ストアまたはOSの標準手順で削除してください。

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

どちらのスクリプトもアプリデータを保持するかどうか確認します。ローカルデータベースやバックアップを削除する意図がない限り、データ消去オプションは選択しないでください。

</details>

## 主な機能

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>高速カウンターPOSレジ</h3>
      <p>ピークタイムでも迷わず操作できるタッチ＆キーボード対応の会計画面。カテゴリ絞り込み、店内飲食・テイクアウト・デリバリー・オンライン注文の切り替え、注文保留、テーブル優先ホーム画面、現金・カードの素早い決済に対応します。</p>
      <p><a href="https://flopos.com/documentation/getting-started">スタートガイド &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="カートへの商品追加から現金決済までを行うFloCafeカウンターPOS会計フロー" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>サイズ・トッピング・追加オプション数量</h3>
      <p>すべてのドリンクや料理に対してサイズ展開、必須・任意オプション群、トッピングごとの数量指定（ミルク変更、ショット追加、シロップ）、単価上書き、キッチン向け調理メモを柔軟に設定できます。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="ドリンクサイズ、オーツミルク、追加エスプレッソショットを選択するFloCafeオプション選択画面" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>リアルタイムキッチンディスプレイ（KDS）</h3>
      <p>独立したLANチケットボードで厨房とバリスタの連携をスムーズにします。カンバンまたはタブ表示で「待機中」「調理中」「完成」へステータスを更新し、ステーション・カテゴリ別ルーティング、調理タイマー、音声通知に対応します。</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">キッチンディスプレイガイド &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="調理ステージ別に注文チケットを管理するFloCafe独立KDSカンバン画面" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>ビジュアルテーブル＆インタラクティブフロアマップ</h3>
      <p>ドラッグ＆ドロップで複数フロアやエリアの席配置を作成できます。空席・利用中・予約済みの状況や滞在時間を確認し、席移動やワンタップでの会計オープンが行えます。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="リアルタイムの着席状況を表示するFloCafeインタラクティブフロアマップ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>モバイルハンディ注文アプリ</h3>
      <p>LAN上のポート <code>3003</code> 経由で、スマートフォンやタブレットからテーブルサイド注文を受け付けられます。メニュー閲覧、サイズやオプション選択、キッチンメモ入力を行い、そのまま厨房へオーダー送信できます。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="テーブルサイドで注文を受け付けるFloCafeモバイルスタッフ用アプリ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>割り勘・個別会計＆複合決済</h3>
      <p>人数での均等割りや商品ごとの別伝票分割に対応。1件の注文で現金、カード、独自決済手段、ポイント利用を組み合わせ、残額とお釣りを自動計算します。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="複数人・複数決済手段で伝票を分割精算するFloCafe分割決済画面" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>オンライン＆テーブルQR注文受信トレイ</h3>
      <p>オープンソースの<a href="../../gateway/README.md">注文ゲートウェイ</a>を使い、テーブルQRコードや独自ドメインから顧客注文を受信します。新規注文やスタッフ呼び出し・お会計依頼を確認・編集してPOSへ取り込み、オンライン決済や手動確認リンク／QR（UPI、PIX、PromptPay）も提供できます。</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">注文ゲートウェイガイド &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="新規注文とテーブル呼び出し通知を表示するFloCafeオンライン・QR注文受信トレイ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>売上ダッシュボード・シフト精算・Zレポート</h3>
      <p>日次・月次・任意期間の売上、注文推移、人気商品、決済手段別内訳を把握できます。シフトごとおよび営業終了時のレジ締め、印刷またはWhatsAppでのZレポート出力、会計向けのXLSX・CSV・PDFエクスポートに対応します。</p>
      <p><a href="../../docs/reference/daily-sales-export.md">日次売上エクスポート仕様 &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="売上指標、時間帯別グラフ、シフト操作、会計エクスポートを表示するFloCafe売上ダッシュボード" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>原材料・レシピ＆在庫管理</h3>
      <p>食材や資材の在庫を低在庫アラート付きで管理。商品やサイズごとのレシピと消費倍率を紐付けて販売時に自動引き落としを行い、納品・廃棄・棚卸調整を記録できます。</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="原材料、レシピ分量、入出庫履歴を管理するFloCafe在庫管理画面" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>サーマルレシート＆キッチン伝票印刷</h3>
      <p>USB、LAN TCP、OSプリントキュー、WebUSB経由で58mm・80mmサーマルプリンターおよびインパクトプリンターへレシート、税請求書、Zレポート、キッチン伝票（KOT）を印刷。二言語レイアウト、店舗ロゴ、複雑文字のラスター印刷、カスタム印刷テンプレートに対応します。</p>
      <p><a href="https://flopos.com/documentation/printers">プリンター設定ガイド &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="58mm・80mmレシートおよびキッチン伝票用FloCafeサーマルプリンターテスト画面" width="100%">
      </picture>
    </td>
  </tr>
</table>

### その他の標準機能

- **オフラインファースト設計＆オフラインモード：** 自動マイグレーションとフェイルクローズ安全設計を備えたローカルSQLiteストレージ、およびLAN端末の動作を維持しつつ任意の外部通信をすべて遮断するオーナー管理のオフラインモードを搭載しています。
- **お客様呼び出しモニター（`/customer-display`）：** セキュアトークンでペアリングしたLAN専用セカンドディスプレイに、「調理中」「お渡し可能」の注文番号をリアルタイム表示します。
- **デモモード＆ガイドツアー：** スタッフ研修用の隔離された[デモモード](../../docs/architecture/demo-mode.md)（サンプルカフェまたは自店メニューのコピーを仮想プリンターで体験可能）に加え、インタラクティブなガイドツアーと初期設定チェックリストを備えています。
- **オプションのAIアシスタント：** 初期設定はオフ。OpenRouter、OpenAI互換HTTPSエンドポイント、またはLAN内ローカルモデルに接続し、承認・取り消し可能なメニューや文言の提案を作成します。決済・返金・スタッフ権限には一切アクセスしません。詳細は[AIアシスタント](../../docs/architecture/ai-assistant.md)を参照してください。
- **FloConnectモバイルライブレポート：** QRコードまたは認証コードでオーナーのスマートフォンをペアリングし、POSをインターネットに公開せずエンドツーエンド暗号化（`AES-256-GCM`）で売上・時間帯・商品・決済のライブレポートを確認できます。詳細は[FloConnectプロトコル](../../docs/reference/connect-protocol.md)を参照してください。
- **統合バックアップ＆Google Drive QRメニュー：** マイグレーション前の自動スナップショット、ローカル保護コピー、Google Drive・Dropboxへの定期クラウドバックアップ、ワンクリックでのGoogle Drive QR PDFメニュー公開に対応します。
- **WhatsAppレシート＆自動化：** デジタルレシート送信、オーナー向けの閉店Zレポート自動配信、おやすみ時間帯・週間上限・自動配信停止を備えた顧客フォローアップメッセージを設定できます。
- **安全なLAN HTTPS：** 内蔵ローカル認証局とガイド付き信頼設定（`/trust`）により、外部プロキシなしでLANブラウザにHTTPS環境を提供し、WebUSBによる直接サーマル印刷を可能にします。
- **きめ細かなロール・権限管理＆監査ログ：** オーナー・マネージャー・レジ担当・ホール・キッチンの各ロール、オーナーによる権限カスタマイズ、マスターPIN保護、PINクイック切り替え、検索可能な完全監査履歴を提供します。
- **マルチカウンター・予約注文・経費管理：** LAN上での注文端末と会計端末の分離、日時指定の予約注文、経費記録、顧客CRMとポイント管理、アクセントカラー付きダークモード、Webhook対応ローカルIntegration APIを備えています。
- **グローバル対応＆署名付き税務パック：** 32言語のUI（アラビア語・ペルシャ語・ウルドゥー語のRTL対応を含む）、153通貨をカバーする245か国・地域プロファイル、署名付きデータ専用税務パック、ローカル手動税率エンジンを同梱しています。

## プロジェクトの状況

FloCafeは活発に開発されており、実際の店舗運用でも利用されています。明示的な前方データベースマイグレーション、マイグレーション前バックアップ、障害復旧リストア手順によって顧客データとアップグレードの安全性を重視しています。プロジェクトの成熟に伴い、一部の内部契約や連携仕様は引き続き改善されています。

## オフラインファースト設計

中核となるPOS業務とローカルデータはオフラインファーストで設計されています。注文入力、会計、KDS連携、在庫管理、レシート印刷はインターネット接続や外部クラウドサービスに依存しません。

- **データ保存場所：** SQLiteデータベースとローカルバックアップは、アプリ本体とは別のOSユーザーデータディレクトリに保存されます。通常のアップデートで削除されることはありませんが、再インストール・端末移行・配布チャネル変更の前には手動バックアップを作成してください。
- **マイグレーション前バックアップ：** スキーママイグレーションの実行前に、タイムスタンプ付きデータベースバックアップを自動作成します。
- **オプションのネットワーク機能：** Google DriveやDropboxバックアップ、WhatsApp配信、オンライン注文ゲートウェイ、FloConnectライブレポート、AIアシスタント、クラウドレポートは、オーナーが明示的に設定・有効化した場合にのみ通信します。

## 言語と地域サポート

FloCafeは32言語のUI翻訳を標準搭載しています（アラビア語・ペルシャ語・ウルドゥー語のRTL表示を含む）。UI言語は店舗の国・通貨・税ルールとは独立して設定できます。翻訳への貢献や新言語の追加については、[国際化と翻訳ガイド](../../docs/architecture/internationalization.md)を参照してください。

FloCafeには153通貨を網羅する245か国・地域プロファイルが収録されており、設定画面でタイムゾーンを自由に変更できます。全一覧は [README.md](../../README.md#languages-and-regional-support) に掲載しています。

## 税務サポート

FloCafeは汎用税計算エンジンを内蔵し、地域ルール・税区分・端数処理ポリシーを定義する署名付きバージョン管理済みデータ専用税務パックと、ローカルでの手動税率設定の両方に対応しています。

> **ご注意：** FloCafeはソフトウェアであり、法務または税務の助言を提供するものではありません。税務パックや設定ツール自体が地域法令への適合を保証するものではなく、事業に適用される要件の確認は事業者の責任となります。

パックの作成・検証・スキーマ仕様は [税務パック開発者ガイド](../../docs/reference/tax-packs.md) を参照してください。

## 開発

ローカル開発環境にはNode.js 22.22.2以降が必要です：

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` は使用中の開発ポートを解放し、静的フロントエンドとTypeScriptバックエンドをビルドしてElectronを起動します。その他の主なコマンド：`npm run lint`、`npm test`、`npm run test:e2e:browser`、`npm run i18n:check`、`npm run docs:check`。

### アーキテクチャ

```text
Electronメインプロセス
├── Express API、静的POS UI、WebSocket             :3001（+ オプションLAN HTTPS）
├── 独立キッチンディスプレイサーバー（KDS）           :3002（+ オプションLAN HTTPS）
├── モバイルハンディアプリ用プロキシサーバー           :3003（+ オプションLAN HTTPS）
├── SQLiteデータベース、マイグレーション、印刷、オプションAI／バックアップサービス
└── アウトバウンド専用コネクタ（注文ゲートウェイ・FloConnectリレー、初期設定オフ）
                 ↕ HTTP / WebSocket
Next.js 16 / React 19 レンダラー
└── 静的エクスポート（デスクトップ）、Zustandクライアント状態、32ロケール
```

独立したリファレンス注文ゲートウェイは [`gateway/`](../../gateway/README.md) に、`main/` と `frontend/` で共有される純粋な印刷カーネルは [`shared/print/`](../../shared/print/README.md) にあります。開発ワークフロー、コーディング規約、テスト手順の詳細は [CONTRIBUTING.md](../../CONTRIBUTING.md) を参照してください。

## コントリビューション

コントリビューションを歓迎します。作業を始める前に [CONTRIBUTING.md](../../CONTRIBUTING.md) をご確認ください：

- **小規模なバグ修正、ドキュメント改善、焦点を絞ったテスト**は自由に開始できます。
- **新機能、データベーススキーマ変更、アーキテクチャのリファクタリング**は実装前にメンテナーとの相談と承認が必要です。

## ヘルプとドキュメント

- **ドキュメント一覧：** [docs/README.md](../../docs/README.md)
- **プリンターガイド・トラブルシューティング：** [docs/printers.md](../../docs/printers.md)
- **Linuxセットアップとサポート：** [docs/linux.md](../../docs/linux.md)
- **国際化と翻訳：** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **デモモード：** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **オンライン注文ゲートウェイ：** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **オンライン決済アーキテクチャ：** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive・Dropboxバックアップ設定：** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **バグ報告・機能提案：** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **一般的な質問・アイデア：** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## ライセンス

FloCafeは [MITライセンス](../../LICENSE) の下で公開されているオープンソースソフトウェアです。
