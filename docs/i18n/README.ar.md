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
    <strong>العربية</strong> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>تدعم واجهة التطبيق <a href="../../docs/architecture/internationalization.md">32 لغة</a> على سطح المكتب والويب.</sub></p>
  <p><strong>نظام نقاط بيع مجاني ومفتوح المصدر، يعمل دون اتصال بالإنترنت أولاً، للمقاهي والمطاعم والمطابخ الصغيرة.</strong></p>
  <p>
    <a href="https://flopos.com">الموقع</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">التنزيل</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">الإبلاغ عن خطأ</a>
  </p>
  <p dir="ltr">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="أحدث إصدار"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="إجمالي التنزيلات"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="رخصة MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows وmacOS وLinux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="حالة CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="شاشة نقطة البيع في FloCafe تعرض قائمة المقهى والشريط الجانبي وحالة الوردية المفتوحة وطلبًا نشطًا" width="100%">
</p>

<div dir="rtl">

يعمل FloCafe مباشرة على جهاز المتجر. تُحفظ الطلبات والعملاء والإيصالات والمخزون والنسخ الاحتياطية في قاعدة بيانات SQLite محلية، مما يضمن استمرار البيع في الكاشير وشاشات المطبخ والطباعة دون الحاجة إلى إنترنت. لا يلزم أي حساب سحابي للتشغيل الأساسي. وتبقى الميزات الشبكية الاختيارية - مثل النسخ الاحتياطي عبر Google Drive وDropbox، وإيصالات وأتمتة WhatsApp، والطلب عبر الإنترنت ورموز QR للطاولات، وتقارير FloConnect الفورية على الهاتف، والمساعد الذكي الاختياري، والتقارير السحابية - متوقفة حتى يقوم المالك بتفعيلها صراحة.

## الحصول على FloCafe

حمّل أحدث مثبّت من [إصدارات GitHub](https://github.com/FreeOpenSourcePOS/FloCafe/releases)، أو ثبّت التطبيق من متجر نظامك:

<p dir="ltr">
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="التنزيل من Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="التنزيل من Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="التثبيت من Snap Store">
  </a>
</p>

تشمل الإصدارات مثبّتات Windows وملفات DMG لنظام macOS وحزم Linux بصيغ AppImage و`.deb` و`.rpm` وSnap. لمزيد من التفاصيل حول التثبيت والتحديث وصلاحيات الطباعة على Linux، راجع [دليل تثبيت ودعم Linux](../../docs/linux.md).

### متطلبات النظام

| المتطلب | الحد الأدنى |
| --- | --- |
| نظام التشغيل | Windows 10+ أو macOS 12+ أو توزيعة Linux مدعومة حاليا - 64-بت فقط (`x64` أو `arm64`) |
| الذاكرة | 4 جيجابايت RAM |
| التخزين | 500 ميجابايت مساحة فارغة، بالإضافة إلى مساحة للنسخ الاحتياطية المحلية |

يلزم Node.js لتطوير FloCafe فقط، وليس لتشغيل النسخة المثبّتة.

لا ينشر FloCafe حزم 32-بت. ويمكن الاستمرار في استخدام أي جهاز 32-بت عبر متصفح خفيف على الشبكة المحلية (LAN) دون تثبيت تطبيق سطح المكتب:

- **شاشة مساعدة أو نقطة بيع إضافية:** افتح تطبيق النادل (Server App) أو نقطة البيع عبر المتصفح على الشبكة المحلية.
- **شاشة المطبخ (KDS):** افتح رابط KDS الظاهر في نافذة حول التطبيق (macOS: قائمة التطبيق؛ Windows وLinux: **مساعدة**). يعمل KDS على منفذ LAN مستقل قابل للتخصيص عبر `KDS_PORT`.
- **لوحة طلبات العملاء:** اربط شاشة ثانية على `/customer-display` لعرض الطلبات قيد التحضير والجاهزة للاستلام مباشرة.

<details>
<summary>إزالة تثبيت نسخة التنزيل المباشر</summary>

يجب إزالة نسخ Mac App Store وMicrosoft Store من خلال المتجر المعني أو نظام التشغيل.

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

يسأل كلا السكربتين عمّا إذا كنت تريد الاحتفاظ ببيانات التطبيق. لا تختر خيار حذف البيانات ما لم ترغب في إزالة قاعدة البيانات المحلية والنسخ الاحتياطية.

</details>

## الميزات الرئيسية

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>نقطة بيع سريعة للكاشير</h3>
      <p>واجهة دفع سريعة تعمل باللمس ولوحة المفاتيح لأوقات الذروة. تصفية الفئات، التبديل بين الصالة والسفري والتوصيل والطلبات عبر الإنترنت، تعليق السلال، خيار الشاشة الرئيسية للطاولات، وإتمام الدفع نقدًا أو بالبطاقة بسرعة.</p>
      <p><a href="https://flopos.com/documentation/getting-started">دليل البدء السريع &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="سير عملية الدفع في FloCafe مع اختيار الأصناف وتأكيد الدفع النقدي" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>الأحجام والتعديلات وكميات الإضافات</h3>
      <p>خصص كل مشروب وطبق عبر خيارات الأحجام ومجموعات الإضافات الإلزامية أو الاختيارية مع تحديد الكمية لكل إضافة (أنواع الحليب، جرعات إسبريسو إضافية، النكهات)، وتعديل السعر وملاحظات المطبخ.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="نافذة اختيار الأحجام والإضافات في FloCafe مع حليب الشوفان وجرعة إسبريسو إضافية" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>شاشة المطبخ الفورية (KDS)</h3>
      <p>حافظ على تناغم المطبخ والبار عبر لوحة طلبات رقمية مستقلة على الشبكة المحلية. اسحب الطلبات بين قيد الانتظار والتحضير والجاهز بنمط Kanban أو التبويبات، وجّه حسب المحطة أو الفئة، وتابع مؤقتات التحضير والتنبيهات الصوتية.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">دليل شاشة المطبخ &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="لوحة Kanban في شاشة المطبخ KDS لمتابعة مراحل تجهيز الطلبات" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>إدارة الطاولات ومخطط الصالة التفاعلي</h3>
      <p>نظّم عدة طوابق وأقسام بالسحب والإفلات. راقب الطاولات المتاحة والمشغولة والمحجوزة ومدة الجلوس، وانقل الطلبات بين الطاولات وافتح الفاتورة بلمسة واحدة.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="مخطط الصالة التفاعلي في FloCafe يعرض حالة إشغال الطاولات مباشرة" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>تطبيق النادل المحمول</h3>
      <p>استلم الطلبات بجانب الطاولة من أي هاتف أو جهاز لوحي عبر الشبكة المحلية على المنفذ <code>3003</code>. يتصفح النادل القائمة ويختار الأحجام والإضافات ويرسل الطلب مباشرة إلى المطبخ.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="تطبيق النادل المحمول في FloCafe لتسجيل الطلبات على الطاولة" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>تقسيم الفاتورة والدفع المتعدد</h3>
      <p>قسّم الفاتورة بالتساوي بين الضيوف أو حسب الأصناف إلى فواتير منفصلة، واجمع بين النقد والبطاقة ووسائل الدفع المخصصة ونقاط الولاء في طلب واحد مع حساب تلقائي للمتبقي والباقي.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="نافذة تقسيم الدفع في FloCafe لحساب الحصص المتساوية" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>صندوق الطلبات عبر الإنترنت ورموز QR للطاولات</h3>
      <p>استقبل طلبات العملاء من رمز QR على الطاولة أو عبر نطاقك الخاص باستخدام <a href="../../gateway/README.md">بوابة الطلبات</a> مفتوحة المصدر. راجع الطلبات وطلبات استدعاء النادل أو الفاتورة، عدّلها أو اقبلها، وقدّم دفعًا إلكترونيًا اختياريًا أو روابط ورموز QR بالتأكيد اليدوي (UPI وPIX وPromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">دليل استضافة بوابة الطلبات &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="صندوق الطلبات الواردة عبر الإنترنت ورموز QR مع تنبيه استدعاء النادل" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>لوحة المبيعات والورديات وتقارير Z</h3>
      <p>تابع المبيعات اليومية والشهرية والمخصصة والأصناف الأكثر مبيعًا وتكلفة المكونات وهامش الربح. نفّذ إغلاق الوردية ونهاية اليوم مع تقارير Z مطبوعة أو عبر WhatsApp وتصدير محاسبي بصيغ XLSX وCSV وPDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">مرجع تصدير المبيعات اليومية &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="لوحة المبيعات في FloCafe تعرض الإيرادات وهامش الربح وإغلاق اليوم والتصدير" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>المكونات والوصفات وتتبع المخزون</h3>
      <p>أدِر المواد الخام وتكلفة الوحدة مع تنبيهات انخفاض المخزون، واربط الوصفات بالمنتجات والأحجام للخصم التلقائي عند البيع، وسجّل التوريدات والهدر والتسويات اليدوية.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="إدارة المخزون والمكونات في FloCafe مع التكاليف وحركات المخزون" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>طباعة الإيصالات الحرارية وتذاكر المطبخ</h3>
      <p>اطبع الإيصالات والفواتير الضريبية وتقارير Z وتذاكر المطبخ على طابعات حرارية أو نقطية بقياس 58 مم و80 مم عبر USB والشبكة المحلية TCP وطوابير النظام وWebUSB - مع إيصالات ثنائية اللغة والشعار والطباعة النقطية (Raster) لدعم الخط العربي وقوالب قابلة للتخصيص.</p>
      <p><a href="https://flopos.com/documentation/printers">دليل إعداد الطابعات &larr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="واجهة اختبار الطابعة الحرارية في FloCafe لمقاسات 58 مم و80 مم" width="100%">
      </picture>
    </td>
  </tr>
</table>

### مزايا إضافية مدمجة

- **تصميم دون اتصال ووضع عدم الاتصال:** قاعدة بيانات SQLite محلية بترحيلات تلقائية وحماية fail-closed ومفتاح وضع عدم الاتصال لإيقاف جميع الاتصالات الخارجية الاختيارية مع استمرار عمل الشبكة المحلية.
- **لوحة طلبات العملاء (`/customer-display`):** شاشة ثانية على الشبكة المحلية مقترنة برمز آمن لعرض أرقام الطلبات قيد التحضير والجاهزة للاستلام.
- **الوضع التجريبي والجولة الإرشادية:** بيئة تدريب معزولة ([الوضع التجريبي](../../docs/architecture/demo-mode.md)) بمقهى نموذجي أو نسخة من قائمتك مع طابعة افتراضية وجولة إرشادية تفاعلية.
- **المساعد الذكي الاختياري:** معطّل افتراضيًا؛ يدعم OpenRouter أو واجهات HTTPS متوافقة مع OpenAI أو نماذج LAN محلية لصياغة مقترحات قابلة للمراجعة والتراجع للقائمة والنصوص، دون أي وصول للمدفوعات أو المبالغ المستردة أو الصلاحيات. راجع [المساعد الذكي](../../docs/architecture/ai-assistant.md).
- **تقارير الهاتف الفورية FloConnect:** اقترن بهاتف المالك عبر رمز QR أو رمز تحقق لعرض التقارير المباشرة المشفرة من طرف إلى طرف (`AES-256-GCM`). راجع [بروتوكول FloConnect](../../docs/reference/connect-protocol.md).
- **النسخ الاحتياطي الموحد وقائمة QR PDF:** نسخ تلقائية قبل الترحيل، نسخ أمان محلية، نسخ سحابية مجدولة إلى Google Drive وDropbox، ونشر قائمة طعام PDF عبر QR على Google Drive.
- **إيصالات وأتمتة WhatsApp:** إرسال الفواتير الرقمية، وتقرير Z التلقائي بنهاية اليوم للمالك، ومتابعات العملاء مع ساعات الهدوء والحد الأسبوعي وإلغاء الاشتراك التلقائي.
- **HTTPS آمن على الشبكة المحلية:** هيئة شهادات محلية مدمجة وصفحة ثقة موجهة (`/trust`) لتشغيل طباعة WebUSB من متصفحات الشبكة المحلية دون خادم وكيل خارجي.
- **الأدوار والصلاحيات وسجل التدقيق:** أدوار المالك والمدير والكاشير والنادل والطاهي مع مصفوفة صلاحيات مرنة، ورمز PIN رئيسي، وتبديل سريع بالرمز، وسجل تدقيق كامل قابل للبحث.
- **نقاط متعددة والطلبات المجدولة والمصروفات:** نقاط أخذ طلبات منفصلة عن الكاشير عبر LAN، طلبات مجدولة، تتبع المصروفات، ولاء العملاء، الوضع الداكن مع ألوان مخصصة، وواجهة برمجة تكامل محلية مع Webhooks.
- **دعم عالمي وحزم ضرائب موقّعة:** 32 لغة واجهة (منها العربية والفارسية والأردية بدعم RTL كامل)، 245 ملف دولة، 153 عملة، حزم ضرائب بيانات موقّعة ومحرك ضرائب يدوي.

## حالة المشروع

يُطوّر FloCafe بنشاط ويُستخدم في متاجر حقيقية. تُعامل سلامة البيانات والترقيات بعناية عبر ترحيلات واضحة ونسخ احتياطية قبل الترحيل وأدوات استعادة موثوقة. ولا تزال بعض العقود الداخلية قيد التطور.

## العمل دون اتصال كأساس

تعمل وظائف نقطة البيع الأساسية والبيانات المحلية بالكامل دون إنترنت. لا تعتمد إدارة الطلبات والفوترة وKDS والمخزون والطباعة على الخدمات السحابية.

- **موقع البيانات:** تُخزّن قاعدة بيانات SQLite والنسخ المحلية في مجلد بيانات المستخدم بالنظام، منفصلة عن ملفات التطبيق. لا تحذفها التحديثات الاعتيادية؛ يُنصح بأخذ نسخة يدوية قبل إعادة التثبيت أو الانتقال لجهاز جديد.
- **النسخ قبل الترحيل:** ينشئ FloCafe تلقائيًا نسخة احتياطية مؤرخة قبل أي ترحيل للمخطط.
- **الخدمات الشبكية الاختيارية:** لا تتصل خدمات Google Drive وDropbox وWhatsApp وبوابة الطلبات وFloConnect والمساعد الذكي والتقارير السحابية بالإنترنت إلا عند إعدادها وتفعيلها صراحة.

## اللغات والدعم الإقليمي

يتوفر FloCafe بـ 32 لغة واجهة (مع دعم RTL كامل للعربية والفارسية والأردية). وتبقى لغة الواجهة مستقلة عن بلد المتجر والعملة والقواعد الضريبية. راجع [دليل التدويل والترجمة](../../docs/architecture/internationalization.md).

يضم FloCafe عدد 245 ملف دولة تغطي 153 عملة مع مناطق زمنية قابلة للتخصيص. الجدول الكامل متاح في [README.md](../../README.md#languages-and-regional-support).

## الدعم الضريبي

يتضمن FloCafe محركًا عامًا لحساب الضرائب ويدعم حزم ضرائب إقليمية موقّعة ومؤرخة (بيانات فقط) إضافةً إلى القواعد اليدوية المحلية.

> **تنبيه:** FloCafe برنامج حاسوبي وليس استشارة قانونية أو ضريبية. لا تضمن حزم الضرائب وحدها الامتثال التنظيمي المحلي؛ ويبقى صاحب النشاط مسؤولًا عن التحقق من المتطلبات النظامية المطبّقة على عمله.

راجع [دليل مطوّري حزم الضرائب](../../docs/reference/tax-packs.md).

## التطوير

يتطلب التطوير المحلي Node.js 22.22.2 أو أحدث:

<div dir="ltr">

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

</div>

يقوم `npm run dev` بتحرير المنافذ وبناء الواجهة الأمامية والخلفية ثم تشغيل Electron. أوامر مفيدة: `npm run lint` و`npm test` و`npm run test:e2e:browser` و`npm run i18n:check` و`npm run docs:check`.

### البنية المعمارية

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

توجد بوابة الطلبات المرجعية في [`gateway/`](../../gateway/README.md)، ونواة الطباعة المشتركة في [`shared/print/`](../../shared/print/README.md). راجع [CONTRIBUTING.md](../../CONTRIBUTING.md) لمعايير المساهمة والاختبارات.

## المساهمة

نرحب بالمساهمات. يُرجى قراءة [CONTRIBUTING.md](../../CONTRIBUTING.md) قبل البدء:

- **الإصلاحات الصغيرة وتحسينات التوثيق والاختبارات المركزة** يمكن البدء بها مباشرة.
- **الميزات الجديدة وتغييرات مخطط قاعدة البيانات وإعادة الهيكلة** تتطلب نقاشًا وموافقة مسبقة مع المشرفين.

## المساعدة والتوثيق

- **فهرس التوثيق:** [docs/README.md](../../docs/README.md)
- **دليل الطابعات وحل المشكلات:** [docs/printers.md](../../docs/printers.md)
- **التثبيت والدعم على Linux:** [docs/linux.md](../../docs/linux.md)
- **التدويل والترجمات:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **الوضع التجريبي:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **بوابة الطلبات عبر الإنترنت:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **بنية المدفوعات الإلكترونية:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **إعداد نسخ Google Drive وDropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **تقارير الأخطاء والمقترحات:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **الأسئلة والنقاشات:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## الرخصة

FloCafe برنامج مفتوح المصدر مرخّص بموجب [رخصة MIT](../../LICENSE).

</div>
