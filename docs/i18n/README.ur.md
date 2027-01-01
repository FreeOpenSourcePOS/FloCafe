<div align="center" dir="rtl">
  <h1>FloCafe</h1>
  <p dir="ltr">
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
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <strong>اردو</strong>
  </p>
  <p><sub>ایپ کا UI ڈیسک ٹاپ اور ویب پر <a href="../../docs/architecture/internationalization.md">32 زبانوں</a> کو سپورٹ کرتا ہے۔</sub></p>
  <p><strong>کیفے، ریستوران اور چھوٹے کچن کے لیے مفت، اوپن سورس اور آف لائن فرسٹ پوائنٹ آف سیل (POS)۔</strong></p>
  <p>
    <a href="https://flopos.com">ویب سائٹ</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">ڈاؤن لوڈ</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">خرابی کی اطلاع دیں</a>
  </p>
  <p dir="ltr">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="تازہ ترین ریلیز"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="کل ڈاؤن لوڈز"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT لائسنس"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows، macOS اور Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI حالت"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="FloCafe POS اسکرین جس میں کیفے مینو، نیویگیشن سائیڈ بار، کھلی شفٹ اور فعال ڈائن اِن آرڈر دکھایا گیا ہے" width="100%">
</p>

<div dir="rtl">

FloCafe براہ راست کاروبار کے اپنے کمپیوٹر پر چلتا ہے۔ آرڈرز، گاہک، رسیدیں، انوینٹری اور بیک اپ مقامی SQLite ڈیٹابیس میں محفوظ رہتے ہیں، اس لیے کاؤنٹر سروس، کچن ڈسپلے اور پرنٹنگ بغیر انٹرنیٹ بھی جاری رہتی ہیں۔ بنیادی POS کے لیے کسی کلاؤڈ اکاؤنٹ کی ضرورت نہیں۔ اختیاری نیٹ ورک فیچرز - جیسے Google Drive اور Dropbox بیک اپ، WhatsApp رسیدیں اور آٹومیشن، آن لائن اور ٹیبل QR آرڈرنگ، FloConnect موبائل لائیو رپورٹس، اختیاری AI اسسٹنٹ اور کلاؤڈ رپورٹنگ - اس وقت تک بند رہتے ہیں جب تک مالک انہیں خود فعال نہ کرے۔

## FloCafe حاصل کریں

[GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) سے تازہ ترین انسٹالر ڈاؤن لوڈ کریں یا اپنے سسٹم کے ایپ اسٹور سے انسٹال کریں:

<p dir="ltr">
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Mac App Store سے ڈاؤن لوڈ کریں">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Microsoft Store سے ڈاؤن لوڈ کریں">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Snap Store سے انسٹال کریں">
  </a>
</p>

ریلیز میں Windows انسٹالرز، macOS DMG اور Linux کے AppImage، `.deb`، `.rpm` اور Snap پیکیجز شامل ہیں۔ Linux کی تنصیب، FUSE، پرنٹنگ کی اجازتوں اور سسٹم ٹرے کی تفصیلات [Linux تنصیب اور معاونت](../../docs/linux.md) میں دیکھیں۔

### سسٹم کی ضروریات

| تقاضا | کم از کم |
| --- | --- |
| آپریٹنگ سسٹم | Windows 10+، macOS 12+ یا موجودہ معاونت یافتہ Linux ڈسٹری بیوشن - صرف 64-بٹ (`x64` یا `arm64`) |
| میموری | 4 GB RAM |
| اسٹوریج | 500 MB خالی جگہ اور مقامی بیک اپ کے لیے اضافی جگہ |

Node.js صرف FloCafe کی ڈیولپمنٹ کے لیے درکار ہے، پیکج شدہ ایپ چلانے کے لیے نہیں۔

FloCafe 32-بٹ انسٹالر جاری نہیں کرتا۔ تاہم صرف 32-بٹ سسٹم چلانے والا کمپیوٹر مقامی نیٹ ورک (LAN) پر ہلکے براؤزر کے ذریعے بغیر ڈیسک ٹاپ انسٹالیشن استعمال کیا جا سکتا ہے:

- **اضافی اسکرین یا POS ٹرمینل:** LAN پر چلنے والی Server App یا براؤزر POS کھولیں۔
- **KDS کچن اسٹیشن:** ایپ کے About ڈائیلاگ میں دیا گیا KDS لنک کھولیں (macOS: ایپ مینو؛ Windows اور Linux: **Help**)۔ KDS اپنے علیحدہ LAN پورٹ پر چلتا ہے جسے `KDS_PORT` سے بدلا جا سکتا ہے۔
- **کسٹمر آرڈر بورڈ:** تیاری اور پک اپ کے لیے تیار آرڈرز دکھانے کے لیے `/customer-display` پر دوسری اسکرین جوڑیں۔

<details>
<summary>براہ راست ڈاؤن لوڈ کردہ ورژن ان انسٹال کریں</summary>

Mac App Store اور Microsoft Store سے انسٹال شدہ ایپس متعلقہ اسٹور یا آپریٹنگ سسٹم کے ذریعے ہٹائیں۔

<div dir="ltr">

```sh
# macOS
curl -fsSL https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-macos.sh -o uninstall-macos.sh
chmod +x uninstall-macos.sh
./uninstall-macos.sh
```

</div>

<div dir="ltr">

```powershell
# Windows PowerShell
irm https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-windows.ps1 -OutFile uninstall-windows.ps1
powershell -ExecutionPolicy Bypass -File .\uninstall-windows.ps1
```

</div>

دونوں اسکرپٹس پوچھتے ہیں کہ آیا ایپ کا ڈیٹا محفوظ رکھنا ہے۔ جب تک آپ مقامی ڈیٹابیس اور بیک اپ حذف نہ کرنا چاہیں، ڈیٹا مٹانے کا اختیار منتخب نہ کریں۔

</details>

## اہم خصوصیات

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>تیز رفتار کاؤنٹر POS</h3>
      <p>رش کے اوقات کے لیے ٹچ اور کی بورڈ شارٹ کٹس کے ساتھ تیز چیک آؤٹ۔ کیٹیگری فلٹر کریں، ڈائن اِن، ٹیک اوے، ڈیلیوری اور آن لائن آرڈرز میں سوئچ کریں، کارٹ ہولڈ کریں، اختیاری ٹیبل فرسٹ ہوم ویو استعمال کریں اور نقد یا کارڈ کی ادائیگی فوراً مکمل کریں۔</p>
      <p><a href="https://flopos.com/documentation/getting-started">ابتدائی رہنمائی &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="FloCafe کاؤنٹر POS چیک آؤٹ اور نقد ادائیگی کی تصدیق" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>ویریئنٹس، موڈیفائرز اور ایڈ آن مقدار</h3>
      <p>ہر مشروب اور ڈش کو سائز ویریئنٹس، لازمی یا اختیاری موڈیفائر گروپس، فی ایڈ آن مقدار (دودھ کی قسم، ایکسٹرا شاٹس، سیرپ)، آئٹم قیمت میں ترمیم اور کچن نوٹس کے ساتھ حسب منشا بنائیں۔</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="FloCafe ویریئنٹ اور ایڈ آن منتخب کنندہ جس میں سائز، اوٹ ملک اور ایکسٹرا شاٹ چنا جا رہا ہے" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>ریئل ٹائم کچن ڈسپلے (KDS)</h3>
      <p>LAN پر چلنے والے آزاد ڈیجیٹل ٹکٹ بورڈ سے کچن اور باریستا کو ہم آہنگ رکھیں۔ Kanban یا ٹیب ویو میں آرڈرز کو انتظار، تیاری اور تیار مراحل میں منتقل کریں، اسٹیشن یا کیٹیگری کے مطابق روٹنگ کریں اور ساؤنڈ الرٹس چلائیں۔</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">کچن ڈسپلے گائیڈ &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="FloCafe کا آزاد KDS Kanban بورڈ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>بصری میزیں اور انٹرایکٹو فلور پلان</h3>
      <p>ڈریگ اینڈ ڈراپ کے ذریعے متعدد فلورز اور سیکشنز کا نقشہ بنائیں۔ خالی، مصروف اور بک شدہ میزوں، بیٹھنے کے وقت، میز کی تبدیلی اور بل تک فوری رسائی حاصل کریں۔</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="FloCafe انٹرایکٹو فلور پلان اور میزوں کی لائیو حالت" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>موبائل ویٹر ایپ</h3>
      <p>LAN پر پورٹ <code>3003</code> کے ذریعے کسی بھی اسمارٹ فون یا ٹیبلٹ سے براہ راست میز پر آرڈر لیں۔ ویٹر مینو دیکھ کر ویریئنٹس، ایڈ آنز اور نوٹس شامل کر کے ٹکٹ سیدھا کچن بھیج سکتے ہیں۔</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="میز پر آرڈر لینے والی FloCafe موبائل ویٹر ایپ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>بل تقسیم اور کثیر ادائیگی</h3>
      <p>بل کو مہمانوں میں برابر تقسیم کریں یا آئٹمز کے مطابق الگ بل بنائیں، اور ایک ہی آرڈر پر نقد، کارڈ، کسٹم ادائیگی اور لائلٹی پوائنٹس خودکار بقایا اور بقیہ رقم کے حساب کے ساتھ وصول کریں۔</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="FloCafe میں برابر حصوں میں بل تقسیم کرنے کی اسکرین" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>آن لائن اور ٹیبل QR آرڈر ان باکس</h3>
      <p>اوپن سورس <a href="../../gateway/README.md">آرڈرنگ گیٹ وے</a> کے ذریعے ٹیبل QR کوڈز یا اپنے ڈومین سے گاہکوں کے آرڈرز وصول کریں۔ نئے آرڈرز اور ویٹر یا بل کی درخواستیں دیکھیں، ترمیم یا قبول کریں، اور اختیاری آن لائن ادائیگی یا دستی تصدیق والے پیمنٹ لنکس اور QR (UPI، PIX، PromptPay) فراہم کریں۔</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">آرڈرنگ گیٹ وے گائیڈ &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="FloCafe آن لائن اور ٹیبل QR آرڈر ان باکس مع ویٹر کال الرٹ" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>سیلز ڈیش بورڈ، شفٹس اور Z-رپورٹس</h3>
      <p>روزانہ، ماہانہ اور مخصوص مدت کی آمدنی، زیادہ بکنے والے آئٹمز، اجزاء کی لاگت اور منافع کا مارجن دیکھیں۔ شفٹ اور دن کے اختتام پر کیش ڈراور کلوز، پرنٹ یا WhatsApp پر Z-رپورٹ اور XLSX، CSV اور PDF اکاؤنٹنگ ایکسپورٹ حاصل کریں۔</p>
      <p><a href="../../docs/reference/daily-sales-export.md">ڈیلی سیلز ایکسپورٹ حوالہ &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="FloCafe سیلز ڈیش بورڈ جس میں آمدنی، لاگت، منافع اور ایکسپورٹ کے اختیارات شامل ہیں" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>خام مال، ریسیپیز اور اسٹاک ٹریکنگ</h3>
      <p>کم اسٹاک الرٹس اور فی یونٹ لاگت کے ساتھ خام مال منظم کریں، فروخت پر خودکار کٹوتی کے لیے مصنوعات اور ویریئنٹس کے ساتھ ریسیپیز جوڑیں، اور سپلائی، ضیاع اور دستی ایڈجسٹمنٹ ریکارڈ کریں۔</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="FloCafe انوینٹری مینجمنٹ میں خام مال، فی یونٹ لاگت اور اسٹاک موومنٹ لاگز" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>تھرمل رسید اور کچن پرنٹنگ</h3>
      <p>USB، LAN TCP، سسٹم پرنٹ کیو اور WebUSB کے ذریعے 58 mm یا 80 mm تھرمل اور امپیکٹ پرنٹرز پر بل، ٹیکس انوائس، Z-رپورٹ اور کچن ٹکٹ پرنٹ کریں - دو لسانی رسیدوں، لوگو، اردو اور عربی رسم الخط کے لیے راسٹر پرنٹنگ اور کسٹم ٹیمپلیٹس کے ساتھ۔</p>
      <p><a href="https://flopos.com/documentation/printers">پرنٹر سیٹ اپ گائیڈ &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="58 mm اور 80 mm رسید اور KOT پرنٹنگ ٹیسٹ پیج" width="100%">
      </picture>
    </td>
  </tr>
</table>

### مزید شامل خصوصیات

- **آف لائن فرسٹ آرکیٹیکچر اور آف لائن موڈ:** خودکار مائیگریشن والی مقامی SQLite اسٹوریج، fail-closed تحفظ، اور آف لائن موڈ سوئچ جو مقامی LAN آلات کو متاثر کیے بغیر تمام اختیاری بیرونی رابطے روک دیتا ہے۔
- **کسٹمر آرڈر بورڈ (`/customer-display`):** ٹوکن سے جڑی ہوئی دوسری LAN اسکرین جو تیاری اور پک اپ کے لیے تیار آرڈر نمبرز براہ راست دکھاتی ہے۔
- **ڈیمو موڈ اور گائیڈڈ ٹور:** عملے کی تربیت کے لیے الگ تھلگ [ڈیمو موڈ](../../docs/architecture/demo-mode.md) (نمونہ کیفے یا آپ کے اسٹور کے مینو کی نقل اور ورچوئل پرنٹر کے ساتھ) اور انٹرایکٹو گائیڈڈ ٹور۔
- **اختیاری AI اسسٹنٹ:** بطورِ ڈیفالٹ بند؛ OpenRouter، OpenAI-ہم آہنگ HTTPS اینڈ پوائنٹس یا مقامی LAN ماڈلز کے ذریعے مینو اور متن کے لیے قابلِ جائزہ اور قابلِ واپسی تجاویز تیار کرتا ہے، اور ادائیگیوں، ریفنڈز یا کرداروں تک رسائی نہیں رکھتا۔ دیکھیں [AI اسسٹنٹ](../../docs/architecture/ai-assistant.md)۔
- **FloConnect موبائل لائیو رپورٹس:** QR یا تصدیقی کوڈ سے مالک کا فون جوڑ کر اینڈ ٹو اینڈ انکرپٹڈ (`AES-256-GCM`) لائیو سیلز اور ادائیگی رپورٹس دیکھیں۔ دیکھیں [FloConnect پروٹوکول](../../docs/reference/connect-protocol.md)۔
- **متحدہ بیک اپ اور Google Drive QR مینو:** مائیگریشن سے پہلے خودکار اسنیپ شاٹس، مقامی حفاظتی نقول، Google Drive اور Dropbox پر شیڈول بیک اپ، اور Google Drive پر QR PDF مینو کی اشاعت۔
- **WhatsApp رسیدیں اور آٹومیشن:** ڈیجیٹل رسیدیں، دن کے اختتام پر مالک کو خودکار Z-رپورٹ، اور خاموش اوقات، ہفتہ وار حد اور خودکار آپٹ آؤٹ کے ساتھ گاہک پیغامات۔
- **محفوظ LAN HTTPS:** بلٹ اِن مقامی CA اور رہنمائی شدہ ٹرسٹ پیج (`/trust`) تاکہ LAN براؤزرز بغیر بیرونی پراکسی کے WebUSB تھرمل پرنٹنگ استعمال کر سکیں۔
- **کردار، اجازتیں اور آڈٹ لاگ:** Owner، Manager، Cashier، Server اور Chef کردار، حسب ضرورت اجازت نامہ، ماسٹر PIN، فوری PIN سوئچ اور قابلِ تلاش آڈٹ ہسٹری۔
- **ملٹی کاؤنٹر، شیڈول آرڈرز اور اخراجات:** LAN پر علیحدہ آرڈر اور کیشیئر کاؤنٹر، شیڈول آرڈرز، اخراجات کا اندراج، کسٹمر CRM اور لائلٹی پوائنٹس، ڈارک موڈ مع ایکسنٹ تھیمز، اور مقامی Integration API مع Webhooks۔
- **عالمی معاونت اور دستخط شدہ ٹیکس پیک:** 32 UI زبانیں (عربی، فارسی اور اردو کے لیے مکمل RTL سمیت)، 245 ملکی پروفائلز، 153 کرنسیاں، ڈیٹا-اونلی دستخط شدہ ٹیکس پیک اور دستی ٹیکس رول انجن۔

## پروجیکٹ کی حالت

FloCafe فعال طور پر تیار کیا جا رہا ہے اور حقیقی کاروباروں میں زیر استعمال ہے۔ صارف کے ڈیٹا اور اپ گریڈ کی حفاظت کے لیے واضح ڈیٹابیس مائیگریشنز، پری-مائیگریشن بیک اپ اور بحالی کے محفوظ ذرائع موجود ہیں۔

## بنیاد طور پر آف لائن فرسٹ

بنیادی POS اور مقامی ڈیٹا انٹرنیٹ کے بغیر کام کرتے ہیں۔ آرڈر اندراج، بلنگ، KDS، انوینٹری اور رسید پرنٹنگ کلاؤڈ سروسز پر منحصر نہیں۔

- **ڈیٹا کا مقام:** SQLite ڈیٹابیس اور مقامی بیک اپس آپریٹنگ سسٹم کے یوزر ڈیٹا فولڈر میں ایپ فائلوں سے الگ محفوظ رہتے ہیں۔ معمول کے اپ ڈیٹس انہیں حذف نہیں کرتے؛ دوبارہ انسٹالیشن یا کمپیوٹر بدلنے سے پہلے دستی بیک اپ ضرور لیں۔
- **مائیگریشن سے پہلے بیک اپ:** اسکیما مائیگریشن چلانے سے پہلے FloCafe خودکار طور پر ٹائم اسٹیمپ والا بیک اپ بناتا ہے۔
- **اختیاری نیٹ ورک سروسز:** Google Drive، Dropbox، WhatsApp، آن لائن آرڈرنگ گیٹ وے، FloConnect، AI اسسٹنٹ اور کلاؤڈ رپورٹنگ صرف مالک کی واضح ترتیب اور اجازت سے نیٹ ورک استعمال کرتی ہیں۔

## زبانیں، اردو پرنٹنگ اور علاقائی معاونت

FloCafe میں 32 زبانوں کے UI ترجمے شامل ہیں (جن میں اردو، عربی اور فارسی کے لیے مکمل RTL ترتیب شامل ہے)۔ فون نمبر، URL، آرڈر نمبر اور رقوم قدرتی LTR شکل میں محفوظ رہتی ہیں۔ UI زبان اسٹور کے ملک، کرنسی اور ٹیکس قوانین سے الگ ہے۔ تفصیلات [بین الاقوامیت اور ترجمہ گائیڈ](../../docs/architecture/internationalization.md) میں دیکھیں۔

اردو رسیدیں اور KOT ٹکٹس اسٹور یا منتخب کردہ پرنٹ زبان سے بنتے ہیں۔ جن پرنٹرز میں اردو حروف کی درست شکل بندی دستیاب نہ ہو، وہاں FloCafe متن خاموشی سے ضائع نہیں کرتا بلکہ واضح انتباہ، براؤزر پرنٹ یا تصدیق شدہ راسٹر پرنٹنگ استعمال کرتا ہے۔

FloCafe میں 245 ملکی پروفائلز اور 153 کرنسیاں شامل ہیں جن کے ٹائم زون Settings میں بدلے جا سکتے ہیں۔ مکمل فہرست [README.md](../../README.md#languages-and-regional-support) میں موجود ہے۔

## ٹیکس سپورٹ

FloCafe میں ایک عمومی ٹیکس انجن شامل ہے جو دستخط شدہ، ورژن شدہ ڈیٹا-اونلی ملکی ٹیکس پیکس کے ساتھ ساتھ مقامی دستی ٹیکس قوانین کی بھی حمایت کرتا ہے۔

> **اطلاع:** FloCafe محض سافٹ ویئر ہے، قانونی یا ٹیکس مشورہ نہیں۔ ٹیکس پیک اور کنفیگریشن ٹولز بذاتِ خود مقامی قوانین کی تعمیل کی تصدیق نہیں کرتے؛ کاروبار کے لیے لاگو قوانین کی تصدیق آپریٹر کی ذمہ داری ہے۔

مزید معلومات کے لیے [ٹیکس پیکس ڈیولپر گائیڈ](../../docs/reference/tax-packs.md) دیکھیں۔

## ڈیولپمنٹ

مقامی ڈیولپمنٹ کے لیے Node.js 22.22.2 یا اس سے نیا ورژن درکار ہے:

<div dir="ltr">

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

</div>

`npm run dev` پرانے پورٹس صاف کر کے فرنٹ اینڈ اور بیک اینڈ بلڈ کرتا ہے اور Electron چلاتا ہے۔ دیگر مفید کمانڈز: `npm run lint`، `npm test`، `npm run test:e2e:browser`، `npm run i18n:check` اور `npm run docs:check`۔

### آرکیٹیکچر

<div dir="ltr">

```text
Electron main process
├── Express API, static POS UI & WebSocket  :3001 (+ optional LAN HTTPS)
├── Standalone kitchen-display server       :3002 (+ optional LAN HTTPS)
├── Server / waiter app proxy server        :3003 (+ optional LAN HTTPS)
├── SQLite database, migrations, printing & optional AI / backup services
└── Outbound-only connectors (ordering gateway & FloConnect, off by default)
                 ↕ HTTP and WebSocket
Next.js 16 / React 19 renderer
└── Static export (desktop), Zustand client state, 32 locales
```

</div>

آزاد آرڈرنگ گیٹ وے [`gateway/`](../../gateway/README.md) میں اور مشترکہ پرنٹ کرنل [`shared/print/`](../../shared/print/README.md) میں موجود ہے۔ تفصیلی طریقہ کار کے لیے [CONTRIBUTING.md](../../CONTRIBUTING.md) پڑھیں۔

## شراکت

ہم شراکت کا خیرمقدم کرتے ہیں۔ شروع کرنے سے پہلے [CONTRIBUTING.md](../../CONTRIBUTING.md) دیکھیں:

- **چھوٹی خرابیوں کی اصلاح، دستاویزات میں بہتری اور مرکوز ٹیسٹس** براہ راست شروع کیے جا سکتے ہیں۔
- **نئے فیچرز، ڈیٹابیس اسکیما تبدیلیاں اور آرکیٹیکچرل تبدیلیاں** مینٹینرز سے پیشگی مشورے اور منظوری کی متقاضی ہیں۔

## مدد اور دستاویزات

- **دستاویزات کا اشاریہ:** [docs/README.md](../../docs/README.md)
- **پرنٹر گائیڈ اور مسائل کا حل:** [docs/printers.md](../../docs/printers.md)
- **Linux سیٹ اپ اور معاونت:** [docs/linux.md](../../docs/linux.md)
- **بین الاقوامیت اور تراجم:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **ڈیمو موڈ:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **آن لائن آرڈرنگ گیٹ وے:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **آن لائن ادائیگیاں:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google Drive اور Dropbox بیک اپ سیٹ اپ:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **خرابی کی رپورٹس اور تجاویز:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **عمومی سوالات اور خیالات:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## لائسنس

FloCafe اوپن سورس سافٹ ویئر ہے جو [MIT لائسنس](../../LICENSE) کے تحت جاری کیا گیا ہے۔

</div>
