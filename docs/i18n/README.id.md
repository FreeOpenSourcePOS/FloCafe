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
    <strong>Bahasa Indonesia</strong> ·
    <a href="README.vi.md">Tiếng Việt</a> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>Antarmuka aplikasi mendukung <a href="../../docs/architecture/internationalization.md">32 bahasa</a> di desktop dan web.</sub></p>
  <p><strong>Aplikasi kasir (POS) gratis, sumber terbuka, dan offline-first untuk kafe, restoran, dan dapur skala kecil.</strong></p>
  <p>
    <a href="https://flopos.com">Situs web</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Unduh</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Laporkan bug</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Rilis terbaru"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Total unduhan"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Lisensi MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS, dan Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Status CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Tampilan POS FloCafe menampilkan menu kafe, bilah navigasi samping, status shift terbuka, dan pesanan makan di tempat yang aktif" width="100%">
</p>

FloCafe berjalan langsung di komputer milik usaha Anda. Pesanan, pelanggan, struk, persediaan, dan cadangan tersimpan di database SQLite lokal sehingga transaksi kasir, layar dapur, dan pencetakan tetap berjalan lancar tanpa koneksi internet. Tidak diperlukan akun cloud untuk operasional POS inti. Fitur jaringan opsional - termasuk cadangan Google Drive dan Dropbox, struk dan otomatisasi WhatsApp, pemesanan online serta QR meja, laporan langsung seluler FloConnect, asisten AI opsional, dan laporan cloud - tetap nonaktif hingga Anda mengaktifkannya secara eksplisit.

## Dapatkan FloCafe

Unduh pemasang terbaru dari [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases), atau pasang melalui toko aplikasi platform Anda:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Unduh di Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Unduh dari Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Pasang dari Snap Store">
  </a>
</p>

Rilis mencakup pemasang Windows, DMG macOS, serta paket Linux AppImage, `.deb`, `.rpm`, dan Snap. Untuk detail pemasangan dan pembaruan paket Linux, pengaturan FUSE, izin pencetakan, dan ikon baki sistem, lihat [Pemasangan dan dukungan Linux](../../docs/linux.md).

### Persyaratan sistem

| Persyaratan | Minimum |
| --- | --- |
| Sistem operasi | Windows 10+, macOS 12+, atau distribusi Linux modern yang didukung - khusus 64-bit (x64 atau arm64) |
| Memori | 4 GB RAM |
| Penyimpanan | 500 MB ruang kosong, ditambah ruang untuk cadangan lokal |

Node.js hanya diperlukan untuk pengembangan FloCafe, bukan untuk menjalankan rilis siap pakai.

FloCafe tidak menerbitkan pemasang 32-bit. Perangkat yang hanya menjalankan OS 32-bit tetap dapat digunakan melalui browser ringan di jaringan lokal (LAN) tanpa memasang aplikasi desktop:

- **Layar pendamping atau terminal POS tambahan:** buka aplikasi pelayan (Server App) atau POS browser yang dilayani lewat LAN.
- **Stasiun KDS:** buka URL KDS yang tercantum di dialog Tentang aplikasi (macOS: menu aplikasi; Windows dan Linux: **Bantuan**). KDS dilayani di port LAN tersendiri yang dapat dikonfigurasi melalui `KDS_PORT`.
- **Papan pesanan pelanggan:** pasangkan layar kedua melalui LAN di `/customer-display` untuk menampilkan pesanan yang sedang disiapkan dan siap diambil.

<details>
<summary>Menghapus pemasangan versi unduhan langsung</summary>

Pemasangan dari Mac App Store dan Microsoft Store harus dihapus melalui toko terkait atau sistem operasi.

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

Kedua skrip menanyakan apakah data aplikasi ingin dipertahankan. Jangan pilih opsi penghapusan data kecuali Anda memang ingin menghapus database lokal dan cadangan.

</details>

## Fitur utama

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Kasir POS Konter Berkecepatan Tinggi</h3>
      <p>Antarmuka kasir ramah sentuhan dan papan ketik untuk jam sibuk. Saring kategori, berpindah antara makan di tempat, bawa pulang, antar, dan pesanan online, tahan keranjang, gunakan tampilan beranda berbasis meja opsional, dan selesaikan pembayaran tunai atau kartu dengan cepat.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Panduan memulai &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Alur kasir konter FloCafe dengan pemilihan item keranjang dan konfirmasi pembayaran tunai" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Varian, Modifier, dan Jumlah Add-on</h3>
      <p>Sesuaikan setiap minuman dan hidangan dengan varian ukuran, grup modifier wajib atau opsional, jumlah per add-on (pilihan susu, ekstra shot, sirup), penyesuaian harga item, dan catatan persiapan dapur.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Pemilih varian dan modifier FloCafe untuk ukuran minuman, susu oat, dan tambahan shot espresso" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Layar Dapur Real-Time (KDS)</h3>
      <p>Jaga koordinasi tim dapur dan barista lewat papan tiket LAN mandiri. Pindahkan tiket dari menunggu ke disiapkan hingga siap dalam tampilan Kanban atau tab, arahkan item berdasarkan stasiun atau kategori, pantau timer, dan aktifkan notifikasi suara.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Panduan layar dapur &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Papan Kanban Kitchen Display System mandiri FloCafe yang melacak tahap persiapan tiket" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Meja Visual dan Denah Lantai Interaktif</h3>
      <p>Petakan beberapa lantai dan area dengan penempatan meja drag-and-drop. Pantau meja kosong, terisi, dan dipesan, lihat durasi duduk, pindahkan pesanan antar meja, dan buka tagihan dalam satu ketukan.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Kanvas denah lantai interaktif FloCafe menampilkan meja ruang makan dan status okupansi langsung" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Aplikasi Pelayan Genggam</h3>
      <p>Catat pesanan di tepi meja dari ponsel atau tablet mana pun melalui LAN pada port <code>3003</code>. Pelayan dapat menelusuri menu, memilih varian dan modifier, menambahkan catatan dapur, lalu mengirim tiket langsung ke dapur.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Aplikasi pelayan seluler FloCafe saat mencatat pesanan langsung di meja" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Pisah Tagihan dan Pembayaran Multi-Metode</h3>
      <p>Bagi tagihan sama rata antar tamu atau berdasarkan item ke bon terpisah, serta gabungkan tunai, kartu, metode pembayaran kustom, dan penukaran poin loyalitas dalam satu pesanan dengan perhitungan sisa dan kembalian otomatis.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Jendela pisah pembayaran FloCafe yang membagi tagihan ke beberapa pembayar dan metode" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Kotak Masuk Pesanan Online dan QR Meja</h3>
      <p>Terima pesanan pelanggan dari kode QR meja atau domain Anda sendiri melalui <a href="../../gateway/README.md">gateway pemesanan</a> sumber terbuka. Tinjau pesanan masuk dan panggilan pelayan/tagihan, edit atau terima ke POS, dan tawarkan pembayaran online opsional atau tautan dan QR konfirmasi manual (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Panduan gateway pemesanan &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Kotak masuk pesanan online dan QR meja FloCafe menampilkan pesanan masuk dan panggilan meja" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Dasbor Penjualan, Shift, dan Laporan Z</h3>
      <p>Pantau omzet harian, bulanan, dan rentang khusus, tren pesanan, produk terlaris, serta rincian metode pembayaran. Lakukan tutup kasir per shift dan akhir hari dengan laporan Z cetak atau WhatsApp serta ekspor akuntansi XLSX, CSV, dan PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Referensi ekspor penjualan harian &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Dasbor penjualan FloCafe menampilkan metrik pendapatan, grafik per jam, kontrol shift, dan ekspor akuntansi" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Bahan Baku, Resep, dan Pelacakan Stok</h3>
      <p>Kelola bahan baku dan perlengkapan kafe dengan peringatan stok menipis, tautkan resep dan pengali porsi ke produk serta varian untuk pengurangan otomatis saat terjual, dan catat pasokan masuk, limbah, serta penyesuaian manual.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Manajemen persediaan FloCafe dengan bahan baku, takaran resep, dan catatan pergerakan stok" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Cetak Struk Termal dan Tiket Dapur</h3>
      <p>Cetak struk, faktur pajak, laporan Z, dan tiket dapur di printer termal atau dot-matrix 58mm dan 80mm melalui USB, LAN TCP, antrean OS, dan WebUSB - dilengkapi tata letak dwibahasa, logo struk, rendering raster untuk aksara kompleks, dan templat cetak yang dapat disesuaikan.</p>
      <p><a href="https://flopos.com/documentation/printers">Panduan konfigurasi printer &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Antarmuka uji printer termal FloCafe untuk struk 58mm dan 80mm serta tiket dapur KOT" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Sudah termasuk juga

- **Arsitektur offline-first dan Mode Offline:** Penyimpanan SQLite lokal dengan migrasi otomatis, perlindungan fail-closed, dan sakelar Mode Offline milik pemilik yang menghentikan semua koneksi keluar opsional sembari menjaga perangkat LAN tetap berjalan.
- **Papan Pesanan Pelanggan (`/customer-display`):** Layar kedua LAN khusus yang dipasangkan dengan token aman untuk menampilkan nomor pesanan Sedang Disiapkan dan Siap Diambil secara real-time.
- **Mode Demo dan Tur Terpandu:** Lingkungan terisolasi [Mode Demo](../../docs/architecture/demo-mode.md) untuk pelatihan staf (muat kafe contoh atau salin menu toko Anda dengan printer virtual), plus Tur Terpandu interaktif dan daftar periksa awal.
- **Asisten AI Opsional:** Nonaktif secara default; terhubung ke OpenRouter, endpoint HTTPS kompatibel OpenAI, atau model lokal di LAN untuk menyusun usulan menu dan teks yang dapat ditinjau dan dibatalkan, sementara pembayaran, pengembalian dana, dan peran staf tetap sepenuhnya dibatasi. Lihat [Asisten AI](../../docs/architecture/ai-assistant.md).
- **Laporan langsung seluler FloConnect:** Pasangkan ponsel pemilik dengan kode QR atau kode verifikasi untuk melihat laporan penjualan, per jam, item, dan pembayaran terenkripsi ujung-ke-ujung (`AES-256-GCM`) tanpa mengekspos POS ke internet. Lihat [Protokol FloConnect](../../docs/reference/connect-protocol.md).
- **Cadangan terpadu dan menu QR Google Drive:** Snapshot otomatis sebelum migrasi, salinan pengaman lokal, cadangan cloud terjadwal ke Google Drive dan Dropbox, serta publikasi menu PDF QR Google Drive dalam satu klik.
- **Struk dan otomatisasi WhatsApp:** Kirim struk digital, laporan Z tutup hari terjadwal ke pemilik, serta pesan tindak lanjut pelanggan dengan jam tenang, batas mingguan, dan penanganan berhenti berlangganan otomatis.
- **HTTPS LAN yang aman:** Otoritas sertifikat lokal bawaan dan panduan kepercayaan (`/trust`) agar browser LAN memperoleh asal HTTPS untuk cetak termal WebUSB langsung tanpa proxy eksternal.
- **Peran granular, izin, dan log audit:** Peran Pemilik, Manajer, Kasir, Pelayan, dan Koki dengan izin yang dapat diatur pemilik, perlindungan Master PIN, pergantian cepat lewat PIN, dan riwayat audit lengkap yang dapat dicari.
- **Multi-konter, pesanan terjadwal, dan pengeluaran:** Terminal pencatat pesanan dan kasir terpisah di LAN, pesanan terjadwal di masa depan, pencatatan pengeluaran, CRM pelanggan dan poin loyalitas, mode gelap dengan tema aksen, serta Integration API lokal dengan webhook.
- **Lokalisasi global dan paket pajak bertanda tangan:** 32 bahasa antarmuka (termasuk RTL untuk bahasa Arab, Persia, dan Urdu), 245 profil negara untuk 153 mata uang, paket pajak negara berbasis data bertanda tangan, serta mesin aturan pajak manual lokal.

## Status proyek

FloCafe dikembangkan secara aktif dan digunakan di operasional usaha nyata. Keamanan data pelanggan dan pembaruan dijaga melalui migrasi database maju yang eksplisit, cadangan otomatis sebelum migrasi, dan alur pemulihan bencana. Sebagian kontrak internal dan integrasi terus disempurnakan seiring kematangan proyek.

## Offline-first sejak awal

Operasional inti POS dan data lokal dirancang offline-first. Pencatatan pesanan, penagihan, koordinasi KDS, pelacakan stok, dan pencetakan struk tidak bergantung pada koneksi internet maupun layanan cloud eksternal.

- **Lokasi data:** Database SQLite dan cadangan lokal disimpan di direktori data pengguna sistem operasi, terpisah dari berkas aplikasi terpasang. Pembaruan biasa tidak menghapusnya. Buat cadangan manual sebelum memasang ulang, berpindah komputer, atau mengganti jalur distribusi.
- **Cadangan pra-migrasi:** FloCafe secara otomatis membuat cadangan database bertanda waktu sebelum menjalankan migrasi skema.
- **Fitur jaringan opsional:** Layanan seperti cadangan Google Drive dan Dropbox, pengiriman WhatsApp, gateway pemesanan online, laporan langsung FloConnect, asisten AI opsional, dan laporan cloud hanya berkomunikasi melalui jaringan setelah dikonfigurasi dan diaktifkan pemilik toko.

## Bahasa dan dukungan regional

FloCafe menyediakan terjemahan antarmuka untuk 32 bahasa (termasuk dukungan RTL untuk Arab, Persia, dan Urdu). Bahasa antarmuka terpisah dari negara, mata uang, dan aturan pajak toko. Untuk berkontribusi terjemahan atau menambah bahasa, lihat [panduan internasionalisasi dan terjemahan](../../docs/architecture/internationalization.md).

FloCafe hadir dengan 245 profil negara yang mencakup 153 mata uang, lengkap dengan format regional dan zona waktu yang dapat diubah di Pengaturan. Daftar lengkap tersedia di [README.md](../../README.md#languages-and-regional-support).

## Dukungan pajak

FloCafe dilengkapi mesin perhitungan pajak generik dan mendukung paket pajak negara berbasis data yang bertanda tangan serta berversi untuk aturan regional, kategori pajak, dan pembulatan, di samping konfigurasi aturan pajak manual secara lokal.

> **Pemberitahuan:** FloCafe adalah perangkat lunak, bukan nasihat hukum atau perpajakan. Paket pajak dan alat konfigurasi tidak serta-merta menyatakan kepatuhan terhadap peraturan setempat; pelaku usaha tetap bertanggung jawab memverifikasi kewajiban yang berlaku.

Untuk detail pembuatan, validasi, dan skema paket, lihat [panduan pengembang paket pajak](../../docs/reference/tax-packs.md).

## Pengembangan

Lingkungan pengembangan lokal memerlukan Node.js 22.22.2 atau versi lebih baru:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` membersihkan port pengembangan yang tertinggal, membangun frontend statis dan backend TypeScript, lalu menjalankan Electron. Skrip bermanfaat lainnya: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check`, dan `npm run docs:check`.

### Arsitektur

```text
Proses utama Electron
├── API Express, UI POS statis, dan WebSocket       :3001 (+ HTTPS LAN opsional)
├── Server layar dapur mandiri (KDS)                :3002 (+ HTTPS LAN opsional)
├── Server proxy aplikasi pelayan (Server App)      :3003 (+ HTTPS LAN opsional)
├── Database SQLite, migrasi, pencetakan, dan layanan AI / cadangan opsional
└── Konektor keluar saja (gateway pemesanan dan relay FloConnect, nonaktif secara default)
                 ↕ HTTP dan WebSocket
Renderer Next.js 16 / React 19
└── Ekspor statis (desktop), state klien Zustand, dan 32 bahasa
```

Gateway pemesanan referensi mandiri berada di [`gateway/`](../../gateway/README.md), dan kernel cetak murni tanpa dependensi yang digunakan bersama oleh `main/` dan `frontend/` berada di [`shared/print/`](../../shared/print/README.md). Lihat [CONTRIBUTING.md](../../CONTRIBUTING.md) untuk alur kerja pengembang, standar kode, dan prosedur pengujian.

## Berkontribusi

Kontribusi sangat disambut. Harap baca [CONTRIBUTING.md](../../CONTRIBUTING.md) sebelum memulai:

- **Perbaikan bug kecil, peningkatan dokumentasi, dan pengujian terfokus** dapat langsung dikerjakan.
- **Fitur baru, perubahan skema database, dan refaktor arsitektur** memerlukan diskusi serta persetujuan maintainer sebelum implementasi.

## Bantuan dan dokumentasi

- **Indeks dokumentasi:** [docs/README.md](../../docs/README.md)
- **Panduan printer dan pemecahan masalah:** [docs/printers.md](../../docs/printers.md)
- **Pemasangan dan dukungan Linux:** [docs/linux.md](../../docs/linux.md)
- **Internasionalisasi dan terjemahan:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Mode Demo:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Gateway pemesanan online:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Arsitektur pembayaran online:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Pengaturan cadangan Google Drive dan Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Laporan bug dan usulan fitur:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Pertanyaan umum dan diskusi:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Lisensi

FloCafe adalah perangkat lunak sumber terbuka berlisensi [MIT License](../../LICENSE).
