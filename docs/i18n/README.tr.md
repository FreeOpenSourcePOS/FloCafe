<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.de.md">Deutsch</a> ·
    <a href="README.it.md">Italiano</a> ·
    <strong>Türkçe</strong> ·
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
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>Uygulama arayüzü masaüstü ve web'de <a href="../../docs/architecture/internationalization.md">32 dili</a> destekler.</sub></p>
  <p><strong>Kafeler, restoranlar ve küçük mutfaklar için ücretsiz, açık kaynaklı ve çevrimdışı öncelikli satış noktası (POS) sistemi.</strong></p>
  <p>
    <a href="https://flopos.com">Web sitesi</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">İndir</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Hata bildir</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Son sürüm"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Toplam indirme"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT Lisansı"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS ve Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI durumu"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Menü, yan gezinme çubuğu, açık vardiya durumu ve aktif masa siparişini gösteren FloCafe POS ekranı" width="100%">
</p>

FloCafe doğrudan işletmenin kendi bilgisayarında çalışır. Siparişler, müşteriler, fişler, stoklar ve yedekler yerel bir SQLite veritabanında tutulur; böylece kasa, mutfak ekranı ve fiş yazıcıları internet bağlantısı olmadan çalışmaya devam eder. Temel POS kullanımı için bulut hesabı gerekmez. Google Drive ve Dropbox yedeklemeleri, WhatsApp fiş ve otomasyonları, masa QR ve çevrimiçi sipariş, FloConnect mobil canlı raporlar, isteğe bağlı yapay zeka asistanı ve bulut raporlaması gibi ağ özellikleri açıkça etkinleştirilmedikçe kapalı kalır.

## FloCafe'yi edinin

En güncel yükleyiciyi [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) sayfasından indirin veya platformunuzun uygulama mağazasından kurun:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Mac App Store'dan indir">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Microsoft Store'dan indir">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Snap Store'dan kur">
  </a>
</p>

Sürümler Windows yükleyicilerini, macOS DMG paketlerini ve Linux için AppImage, `.deb`, `.rpm` ve Snap paketlerini içerir. Linux paketleri, güncellemeler, FUSE, yazdırma izinleri ve sistem tepsisi davranışı için [Linux kurulum ve destek kılavuzuna](../../docs/linux.md) bakın.

### Sistem gereksinimleri

| Gereksinim | Minimum |
| --- | --- |
| İşletim sistemi | Windows 10+, macOS 12+ veya güncel bir Linux dağıtımı - yalnızca 64-bit (x64 veya arm64) |
| Bellek | 4 GB RAM |
| Depolama | 500 MB boş alan ve yerel yedekler için ek alan |

Node.js yalnızca FloCafe geliştirme sürecinde gerekir; paketlenmiş sürümü çalıştırmak için gerekmez.

FloCafe 32-bit yükleyici yayınlamaz. Yalnızca 32-bit işletim sistemi çalıştırabilen bir terminal, masaüstü uygulamasını kurmadan yerel ağ (LAN) üzerinden hafif bir tarayıcıyla yine de kullanılabilir:

- **Yardımcı ekran veya POS terminali:** LAN üzerinden sunulan Garson Uygulamasını (Server App) veya tarayıcı POS'unu açın.
- **KDS mutfak ekranı:** Uygulamanın Hakkında penceresinde listelenen KDS adresini açın (macOS: uygulama menüsü; Windows ve Linux: **Yardım**). KDS, `KDS_PORT` ile yapılandırılabilen ayrı bir LAN portunda çalışır.
- **Müşteri sipariş panosu:** Hazırlanan ve teslime hazır siparişleri göstermek için `/customer-display` üzerinden ikinci bir ekran eşleştirin.

<details>
<summary>Doğrudan indirilen sürümü kaldırma</summary>

Mac App Store ve Microsoft Store kurulumları ilgili mağaza veya işletim sistemi üzerinden kaldırılmalıdır.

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

Her iki betik de uygulama verilerinin korunup korunmayacağını sorar. Yerel veritabanını ve yedekleri silmek istemiyorsanız veri silme seçeneğini seçmeyin.

</details>

## Öne çıkan özellikler

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Hızlı Kasa POS</h3>
      <p>Yoğun saatler için dokunmatik ve klavye kısayollarıyla optimize edilmiş satış ekranı. Kategorileri filtreleyin, masa, paket, teslimat ve çevrimiçi sipariş türleri arasında geçiş yapın, sepet bekletin, isteğe bağlı masa öncelikli ana ekranı kullanın ve nakit ya da kart ödemelerini hızla tamamlayın.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Başlangıç kılavuzu &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Ürün seçimi ve nakit ödeme onayı ile FloCafe kasa akışı" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Varyantlar, Seçenekler ve Ekstra Adetleri</h3>
      <p>Her içecek ve yemeği boy varyantları, zorunlu veya isteğe bağlı seçenek grupları, ekstra başına adet seçimi (süt tercihi, ekstra shot, şurup), satır bazlı fiyat düzenleme ve mutfak notlarıyla özelleştirin.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Boy, yulaf sütü ve ekstra espresso shot seçen FloCafe seçenek penceresi" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Gerçek Zamanlı Mutfak Ekranı (KDS)</h3>
      <p>Mutfak ve baristaları yerel ağdaki bağımsız dijital sipariş panosuyla eşzamanlı tutun. Kanban veya sekme görünümünde siparişleri beklemeden hazırlığa ve hazıra taşıyın, istasyon ya da kategoriye göre yönlendirin, hazırlık sürelerini izleyin ve sesli uyarılar çalın.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Mutfak ekranı kılavuzu &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Siparişleri hazırlık aşamaları boyunca takip eden FloCafe KDS Kanban panosu" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Görsel Masalar ve Etkileşimli Kat Planı</h3>
      <p>Sürükle-bırak yerleşimle birden fazla kat ve bölüm oluşturun. Boş, dolu ve rezerve masaları, oturma sürelerini izleyin, siparişleri masalar arasında taşıyın ve adisyonu tek dokunuşla açın.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Canlı masa doluluk durumunu gösteren FloCafe etkileşimli kat planı" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Mobil Garson Uygulaması</h3>
      <p>Yerel ağda <code>3003</code> portu üzerinden herhangi bir telefon veya tabletle doğrudan masa başında sipariş alın. Garsonlar menüyü gezebilir, varyant ve ekstraları ekleyip notlarla birlikte mutfağa iletebilir.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Masa başında sipariş alan FloCafe mobil garson uygulaması" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Hesap Bölme ve Çoklu Ödeme</h3>
      <p>Hesapları eşit paylara ya da ürün bazında ayrı adisyonlara bölün; nakit, kart, özel ödeme yöntemleri ve sadakat puanlarını otomatik bakiye ve para üstü hesabıyla tek siparişte birleştirin.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Hesabı misafirler arasında eşit paylara bölen FloCafe ödeme ekranı" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Çevrimiçi ve Masa QR Sipariş Gelen Kutusu</h3>
      <p>Açık kaynaklı <a href="../../gateway/README.md">sipariş ağ geçidi</a> ile masa QR kodlarından veya kendi alan adınızdan sipariş alın. Gelen siparişleri ve garson/hesap çağrılarını inceleyin, düzenleyip POS'a kabul edin ve isteğe bağlı çevrimiçi ödeme ya da manuel onaylı ödeme bağlantıları ve QR kodları (UPI, PIX, PromptPay) sunun.</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Sipariş ağ geçidi kılavuzu &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Gelen QR siparişlerini ve masa çağrı bildirimlerini gösteren FloCafe çevrimiçi sipariş gelen kutusu" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Satış Panosu, Vardiyalar ve Z-Raporları</h3>
      <p>Günlük, aylık ve tarih aralığına göre ciro, en çok satan ürünler, malzeme maliyeti ve ödeme dağılımını izleyin. Vardiya ve gün sonu kasa kapanışlarıyla yazdırılan veya WhatsApp'tan gönderilen Z-raporları ile XLSX, CSV ve PDF muhasebe dışa aktarımları alın.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Günlük satış dışa aktarım referansı &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Ciro göstergeleri, gün sonu kapanışı ve dışa aktarım menüsünü gösteren FloCafe satış panosu" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Malzemeler, Reçeteler ve Stok Takibi</h3>
      <p>Düşük stok uyarıları ve birim maliyetlerle ham maddeleri takip edin, satış anında otomatik düşüm için ürün ve varyantlara reçete bağlayın, mal kabul, fire ve manuel stok hareketlerini kaydedin.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Malzemeler, birim maliyetler ve stok hareket kayıtlarıyla FloCafe envanter yönetimi" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Termal Fiş ve Mutfak Yazdırma</h3>
      <p>USB, LAN TCP, işletim sistemi yazdırma kuyrukları ve WebUSB üzerinden 58 mm ve 80 mm termal veya nokta vuruşlu yazıcılardan müşteri fişi, vergi faturası, Z-raporu ve mutfak fişi basın - çift dilli şablonlar, logo, karmaşık alfabeler için raster yazdırma ve özelleştirilebilir fiş tasarımlarıyla.</p>
      <p><a href="https://flopos.com/documentation/printers">Yazıcı yapılandırma kılavuzu &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="58 mm ve 80 mm fiş ve mutfak bileti test arayüzü" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Ayrıca pakete dahil

- **Çevrimdışı öncelikli mimari ve Çevrimdışı Mod:** Otomatik göç destekli yerel SQLite veritabanı, fail-closed güvenlik ve yerel ağ cihazlarını kesmeden tüm isteğe bağlı dış bağlantıları durduran Çevrimdışı Mod anahtarı.
- **Müşteri Sipariş Panosu (`/customer-display`):** Hazırlanan ve teslim alınmaya hazır sipariş numaralarını gerçek zamanlı gösteren, belirteçle eşleştirilen ikinci LAN ekranı.
- **Demo Modu ve etkileşimli tur:** Personel eğitimi için sanal yazıcılı yalıtılmış [Demo Modu](../../docs/architecture/demo-mode.md) (örnek kafe veya kendi menünüzün kopyası) ile etkileşimli Başlangıç Turu.
- **İsteğe bağlı Yapay Zeka Asistanı:** Varsayılan olarak kapalıdır; OpenRouter, OpenAI uyumlu HTTPS uç noktaları veya yerel LAN modelleriyle incelenebilir ve geri alınabilir menü ve metin önerileri hazırlar; ödeme, iade ve rol işlemlerine erişemez. Bkz. [Yapay zeka asistanı](../../docs/architecture/ai-assistant.md).
- **FloConnect mobil canlı raporlar:** İşletme sahibinin telefonunu QR veya doğrulama koduyla eşleştirerek uçtan uca şifreli (`AES-256-GCM`) canlı satış, saatlik, ürün ve ödeme raporlarını görüntüleyin. Bkz. [FloConnect protokolü](../../docs/reference/connect-protocol.md).
- **Birleşik yedeklemeler ve Google Drive QR menü:** Göç öncesi otomatik yedekler, yerel kurtarma kopyaları, zamanlanmış Google Drive ve Dropbox yedeklemeleri ile tek tıkla Google Drive PDF QR menü yayını.
- **WhatsApp fişleri ve otomasyonları:** Dijital fiş gönderimi, işletme sahibine otomatik gün sonu Z-raporu ve sessiz saatler, haftalık üst sınır ve otomatik abonelik iptali korumalı müşteri mesajları.
- **Güvenli LAN HTTPS:** Harici vekil sunucu olmadan LAN tarayıcılarında WebUSB termal yazdırmayı sağlayan yerleşik yerel CA ve güven kurulum ekranı (`/trust`).
- **Roller, izinler ve denetim günlüğü:** Sahip, Yönetici, Kasiyer, Garson ve Şef rolleri, özelleştirilebilir izin matrisi, Ana PIN koruması, hızlı PIN geçişi ve aranabilir denetim geçmişi.
- **Çoklu kasa, zamanlı siparişler ve giderler:** LAN üzerinde ayrı sipariş ve ödeme noktaları, ileri tarihli siparişler, gider takibi, müşteri CRM ve sadakat puanları, vurgu renkli karanlık tema ile yerel Entegrasyon API'si ve webhook desteği.
- **Küresel uyumluluk ve imzalı vergi paketleri:** 32 arayüz dili (Arapça, Farsça ve Urduca için RTL dahil), 245 ülke profili, 153 para birimi, imzalı veri tabanlı vergi paketleri ve yerel manuel vergi kural motoru.

## Proje durumu

FloCafe aktif olarak geliştirilmektedir ve gerçek işletmelerde kullanılmaktadır. Açık veritabanı göçleri, göç öncesi otomatik yedekler ve güvenli geri yükleme mekanizmalarıyla müşteri verileri korunur. Bazı iç sözleşmeler ve entegrasyon yüzeyleri gelişmeye devam etmektedir.

## Tasarım gereği çevrimdışı öncelikli

Temel POS işleyişi ve yerel veriler internetsiz çalışır. Sipariş alma, faturalama, KDS koordinasyonu, stok takibi ve fiş yazdırma harici bulut hizmetlerine bağlı değildir.

- **Veri konumu:** SQLite veritabanı ve yerel yedekler işletim sisteminin kullanıcı verileri dizininde, uygulama dosyalarından ayrı tutulur. Normal güncellemeler bu verileri silmez; yeniden kurulum veya makine değişikliği öncesinde manuel yedek alınması önerilir.
- **Göç öncesi yedekler:** FloCafe şema güncellemelerinden önce zaman damgalı otomatik yedek oluşturur.
- **İsteğe bağlı ağ özellikleri:** Google Drive, Dropbox, WhatsApp, çevrimiçi sipariş ağ geçidi, FloConnect, yapay zeka asistanı ve bulut raporlaması yalnızca işletme sahibi tarafından yapılandırılıp etkinleştirildiğinde ağa bağlanır.

## Diller ve bölgesel destek

FloCafe 32 dilde arayüz çevirisi sunar (Arapça, Farsça ve Urduca için RTL desteği dahil). Arayüz dili mağazanın ülkesi, para birimi ve vergi kurallarından bağımsızdır. Detaylar için [uluslararasılaştırma ve çeviri kılavuzuna](../../docs/architecture/internationalization.md) bakın.

FloCafe, 153 para birimini kapsayan 245 ülke profili ve özelleştirilebilir saat dilimleriyle gelir. Tam liste [README.md](../../README.md#languages-and-regional-support) dosyasında yer alır.

## Vergi desteği

FloCafe genel bir vergi hesaplama motoru içerir; bölgesel kurallar için imzalı, sürümlendirilmiş veri tabanlı ülke vergi paketlerini ve yerel manuel vergi kurallarını destekler.

> **Uyarı:** FloCafe bir yazılımdır, hukuki veya mali müşavirlik hizmeti değildir. Vergi paketleri ve yapılandırma araçları tek başına yerel mevzuata uyumu garanti etmez; işletmeler kendi yasal yükümlülüklerini doğrulamakla sorumludur.

Ayrıntılar için [vergi paketleri geliştirici kılavuzuna](../../docs/reference/tax-packs.md) bakın.

## Geliştirme

Yerel geliştirme ortamı için Node.js 22.22.2 veya üzeri gerekir:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` eski geliştirme portlarını temizler, statik ön yüzü ve TypeScript arka ucunu derler ve Electron'u başlatır. Diğer yararlı komutlar: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` ve `npm run docs:check`.

### Mimari

```text
Electron ana süreci
├── Express API, statik POS arayüzü ve WebSocket  :3001 (+ isteğe bağlı LAN HTTPS)
├── Bağımsız mutfak ekranı sunucusu (KDS)         :3002 (+ isteğe bağlı LAN HTTPS)
├── Garson uygulaması vekil sunucusu              :3003 (+ isteğe bağlı LAN HTTPS)
├── SQLite veritabanı, göçler, yazdırma ve isteğe bağlı servisler
└── Dışa giden bağlayıcılar (sipariş ağ geçidi ve FloConnect, varsayılan kapalı)
                 ↕ HTTP ve WebSocket
Next.js 16 / React 19 arayüzü
└── Statik çıktı (masaüstü), Zustand istemci durumu ve 32 dil
```

Bağımsız sipariş ağ geçidi [`gateway/`](../../gateway/README.md) altında, paylaşılan saf yazdırma çekirdeği ise [`shared/print/`](../../shared/print/README.md) altındadır. Geliştirme ve test süreçleri için [CONTRIBUTING.md](../../CONTRIBUTING.md) dosyasına bakın.

## Katkıda bulunma

Katkılarınız memnuniyetle karşılanır. Başlamadan önce [CONTRIBUTING.md](../../CONTRIBUTING.md) dosyasını inceleyin:

- **Küçük hata düzeltmeleri, dokümantasyon iyileştirmeleri ve odaklı testler** doğrudan başlatılabilir.
- **Yeni özellikler, veritabanı şema değişiklikleri ve mimari düzenlemeler** öncesinde geliştirici ekiple tartışma ve onay gerektirir.

## Yardım ve dokümantasyon

- **Dokümantasyon dizini:** [docs/README.md](../../docs/README.md)
- **Yazıcı kılavuzu ve sorun giderme:** [docs/printers.md](../../docs/printers.md)
- **Linux kurulum ve destek:** [docs/linux.md](../../docs/linux.md)
- **Uluslararasılaştırma ve çeviriler:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Demo Modu:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Çevrimiçi sipariş ağ geçidi:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Çevrimiçi ödemeler:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive ve Dropbox yedek kurulumu:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Hata bildirimleri ve öneriler:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Genel sorular ve fikirler:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Lisans

FloCafe, [MIT Lisansı](../../LICENSE) ile lisanslanmış açık kaynaklı bir yazılımdır.
