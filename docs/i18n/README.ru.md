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
    <strong>Русский</strong> ·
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
  <p><sub>Интерфейс приложения поддерживает <a href="../../docs/architecture/internationalization.md">32 языка</a> на компьютере и в браузере.</sub></p>
  <p><strong>Бесплатная POS-система с открытым исходным кодом и офлайн-архитектурой для кафе, ресторанов и небольших кухонь.</strong></p>
  <p>
    <a href="https://flopos.com">Сайт</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Скачать</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Сообщить об ошибке</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Последний релиз"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Всего загрузок"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Лицензия MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS и Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Статус CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Экран POS FloCafe с меню кафе, боковой навигацией, статусом открытой смены и активным заказом в зале" width="100%">
</p>

FloCafe работает непосредственно на компьютере заведения. Заказы, клиенты, чеки, склад и резервные копии хранятся в локальной базе данных SQLite, поэтому касса, экраны кухни и печать продолжают работать без подключения к интернету. Для основной работы POS облачная учетная запись не требуется. Дополнительные сетевые функции - резервное копирование в Google Drive и Dropbox, чеки и автоматизация в WhatsApp, онлайн-заказы и заказы по QR-коду за столиком, мобильные онлайн-отчеты FloConnect, дополнительный ИИ-ассистент и облачная отчетность - остаются выключенными до явного включения.

## Установка FloCafe

Скачайте последний установщик на странице [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) или установите приложение из магазина вашей платформы:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Скачать в Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Скачать в Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Установить из Snap Store">
  </a>
</p>

В релизах доступны установщики для Windows, образы DMG для macOS и пакеты Linux: AppImage, `.deb`, `.rpm` и Snap. Подробности об установке и обновлении в Linux, настройке FUSE, правах печати и работе в системном трее см. в руководстве [Установка и поддержка Linux](../../docs/linux.md).

### Системные требования

| Требование | Минимум |
| --- | --- |
| Операционная система | Windows 10+, macOS 12+ или актуальный поддерживаемый дистрибутив Linux - только 64-бит (x64 или arm64) |
| Оперативная память | 4 ГБ ОЗУ |
| Хранилище | 500 МБ свободного места плюс место для локальных резервных копий |

Node.js требуется только для разработки FloCafe, а не для запуска готовой сборки.

FloCafe не выпускает 32-битные установщики. Терминал с 32-битной ОС все равно можно использовать через легкий браузер в локальной сети (LAN) без установки настольного приложения:

- **Дополнительный терминал или касса:** откройте приложение официанта (Server App) или веб-версию POS по LAN.
- **Станция KDS:** откройте URL кухонного экрана из окна «О программе» (macOS: меню приложения; Windows и Linux: **Справка**). KDS работает на отдельном порту LAN (настраивается через `KDS_PORT`) и не обслуживается через Server App или веб-POS.
- **Табло заказов для гостей:** подключите второй экран по LAN по адресу `/customer-display`, чтобы показывать заказы в приготовлении и готовые к выдаче.

<details>
<summary>Удаление напрямую скачанной сборки</summary>

Установки из Mac App Store и Microsoft Store следует удалять через соответствующий магазин или средства операционной системы.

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

Оба скрипта спрашивают, нужно ли сохранить данные приложения. Не выбирайте опцию очистки данных, если вы не хотите удалить локальную базу данных и резервные копии.

</details>

## Основные возможности

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Быстрая касса на стойке (POS)</h3>
      <p>Интерфейс оплаты с поддержкой сенсорного экрана и клавиатуры для часов пик. Фильтруйте категории, переключайтесь между заказами в зале, с собой, доставкой и онлайн-заказами, откладывайте чеки, используйте стартовый экран со столами и быстро принимайте оплату наличными или картой.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Руководство по началу работы &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Процесс оформления заказа на кассе FloCafe с выбором позиций и подтверждением оплаты наличными" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Варианты, модификаторы и количество добавок</h3>
      <p>Настраивайте каждый напиток и блюдо с помощью размеров, обязательных и необязательных групп модификаторов, количества для каждой добавки (виды молока, дополнительные порции эспрессо, сиропы), ручной корректировки цены и комментариев для кухни.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Выбор вариантов и модификаторов в FloCafe: размер напитка, овсяное молоко и дополнительные шоты эспрессо" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Экран кухни в реальном времени (KDS)</h3>
      <p>Координируйте работу поваров и бариста на отдельном табло заказов в LAN. Переводите заказы по этапам «Ожидает», «Готовится» и «Готово» в режиме Kanban или вкладок, распределяйте позиции по станциям и категориям, отслеживайте таймеры и звуковые уведомления.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Руководство по экрану кухни &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Kanban-доска автономного кухонного экрана (KDS) FloCafe с отслеживанием этапов приготовления" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Визуальные столы и интерактивный план зала</h3>
      <p>Создавайте несколько залов и зон с перетаскиванием столов. Отслеживайте свободные, занятые и забронированные столы, время обслуживания, переносите заказы между столами и открывайте счета одним нажатием.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Интерактивный план зала FloCafe со статусом занятости столов в реальном времени" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Мобильное приложение официанта</h3>
      <p>Принимайте заказы у столика с любого телефона или планшета по LAN через порт <code>3003</code>. Официанты просматривают меню, выбирают варианты и модификаторы, добавляют примечания и сразу отправляют встречки на кухню.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Мобильное приложение официанта FloCafe для приема заказов у столика" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Разделение счета и комбинированная оплата</h3>
      <p>Делите счет поровну между гостями или по позициям на отдельные чеки и комбинируйте наличные, карту, пользовательские способы оплаты и списание бонусных баллов в одном заказе с автоматическим расчетом остатка и сдачи.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Окно разделения оплаты в FloCafe с распределением счета между плательщиками и способами оплаты" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Входящие онлайн-заказы и QR-меню за столом</h3>
      <p>Принимайте заказы гостей по QR-кодам за столиками или с собственного домена через открытый <a href="../../gateway/README.md">шлюз заказов</a>. Проверяйте входящие заказы и вызовы официанта или счета, редактируйте или принимайте их в POS и предлагайте онлайн-оплату либо ссылки и QR с ручным подтверждением (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Руководство по шлюзу заказов &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Лента онлайн-заказов и QR-заказов FloCafe со входящими заказами и вызовами со столиков" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Панель продаж, смены и Z-отчеты</h3>
      <p>Отслеживайте выручку за день, месяц или выбранный период, динамику заказов, популярные позиции и разбивку по способам оплаты. Выполняйте закрытие кассовой смены и рабочего дня с печатными или WhatsApp Z-отчетами, учетом движения наличных (фактические и ожидаемые наличные) и выгрузками XLSX, CSV и PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Справочник экспорта дневных продаж &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Панель продаж FloCafe с показателями выручки, почасовыми графиками, управлением сменами и экспортом" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Склад, рецептуры и учет остатков</h3>
      <p>Ведите учет ингредиентов и расходников с уведомлениями о низком остатке, привязывайте рецептуры и множители порций к товарам и вариантам для автоматического списания при продаже, а также фиксируйте поставки, списания и ручные корректировки.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Складской учет FloCafe с ингредиентами, порциями рецептур и журналом движений" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Термопечать чеков и кухонных встречек</h3>
      <p>Печатайте чеки, налоговые счета, Z-отчеты и кухонные билеты на термопринтерах и матричных принтерах 58 мм и 80 мм через USB, сетевой TCP, системные очереди и WebUSB - с двуязычными макетами, логотипами, растровым рендерингом сложных письменностей и настраиваемыми шаблонами.</p>
      <p><a href="https://flopos.com/documentation/printers">Руководство по настройке принтеров &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Интерфейс тестирования термопринтера FloCafe для чеков 58 мм и 80 мм и кухонных билетов" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Также в комплекте

- **Офлайн-архитектура и Автономный режим:** Локальное хранилище SQLite с автоматическими миграциями, отказоустойчивой защитой и переключателем «Автономный режим», которым владелец отключает любой необязательный исходящий трафик без влияния на устройства в LAN.
- **Табло заказов для гостей (`/customer-display`):** Отдельный экран в локальной сети с привязкой по безопасному токену, отображающий номера заказов «Готовится» и «Готово к выдаче» в реальном времени.
- **Демо-режим и интерактивный тур:** Изолированный [Демо-режим](../../docs/architecture/demo-mode.md) для обучения персонала (с примером кафе или копией вашего меню и виртуальным принтером), а также интерактивный тур и чек-лист запуска.
- **Дополнительный ИИ-ассистент:** Отключен по умолчанию; подключается к OpenRouter, совместимым с OpenAI HTTPS-эндпоинтам или локальным моделям в LAN для подготовки проверяемых и обратимых правок меню и текстов, без доступа к оплатам, возвратам и правам персонала. См. [ИИ-ассистент](../../docs/architecture/ai-assistant.md).
- **Мобильные онлайн-отчеты FloConnect:** Привяжите телефон владельца по QR-коду или коду подтверждения для просмотра живых отчетов о продажах, часах, товарах и оплатах со сквозным шифрованием (`AES-256-GCM`) без публикации POS в интернет. См. [Протокол FloConnect](../../docs/reference/connect-protocol.md).
- **Единое резервное копирование и QR-меню на Google Drive:** Автоматические снимки перед миграциями, локальные страховочные копии, резервное копирование по расписанию в Google Drive и Dropbox и публикация PDF-меню с QR-кодом в Google Drive в один клик.
- **Чеки и автоматизация в WhatsApp:** Отправка цифровых чеков, Z-отчета владельцу при закрытии дня и настраиваемых сообщений клиентам с тихими часами, недельными лимитами и автоматической отпиской.
- **Безопасный HTTPS в LAN:** Встроенный локальный центр сертификации и мастер доверия (`/trust`), обеспечивающие браузерам в LAN доступ по HTTPS для прямой печати WebUSB без внешнего прокси.
- **Гибкие роли, права и журнал аудита:** Роли Владелец, Менеджер, Кассир, Официант и Повар с настраиваемыми правами, защитой Master PIN, быстрым переключением по PIN и полной историей действий с поиском.
- **Мультикасса, отложенные заказы и учет расходов:** Раздельные терминалы приема заказов и кассы в LAN, заказы на будущее время, учет расходов, CRM и бонусная программа, темная тема с цветовыми акцентами и локальный Integration API с вебхуками.
- **Глобальная локализация и подписанные налоговые пакеты:** 32 языка интерфейса (включая RTL для арабского, персидского и урду), 245 профилей стран и 153 валюты, подписанные пакеты налоговых данных и локальный механизм ручной настройки налогов.

## Статус проекта

FloCafe активно развивается и используется в реальных заведениях. Сохранность данных и безопасность обновлений обеспечиваются явными миграциями базы данных, автоматическим резервным копированием перед миграциями и инструментами аварийного восстановления. Некоторые внутренние и интеграционные контракты продолжают развиваться.

## Офлайн-архитектура по умолчанию

Основные операции POS и локальные данные работают без доступа к интернету. Оформление заказов, расчет, работа KDS, складской учет и печать чеков не зависят от внешних облачных сервисов.

- **Расположение данных:** База данных SQLite и локальные резервные копии хранятся в пользовательском каталоге данных операционной системы отдельно от файлов приложения. Обычные обновления их не удаляют. Создавайте ручную резервную копию перед переустановкой, переносом на другой компьютер или сменой канала распространения.
- **Копии перед миграциями:** Перед применением миграций схемы FloCafe автоматически создает резервную копию с отметкой времени.
- **Дополнительные сетевые функции:** Резервное копирование Google Drive и Dropbox, WhatsApp, шлюз онлайн-заказов, FloConnect, ИИ-ассистент и облачная отчетность используют сеть только после явной настройки и включения владельцем.

## Языки и региональная поддержка

FloCafe включает переводы интерфейса на 32 языка (включая полную поддержку RTL для арабского, персидского и урду). Язык интерфейса независим от страны, валюты и налоговых правил заведения. Подробнее о переводе и добавлении языков см. в [руководстве по интернационализации](../../docs/architecture/internationalization.md).

FloCafe поставляется с 245 профилями стран, охватывающими 153 валюты, с региональным форматированием и настраиваемыми часовыми поясами. Полный список приведен в [README.md](../../README.md#languages-and-regional-support).

## Налоговая поддержка

FloCafe включает универсальный механизм расчета налогов и поддерживает подписанные версионированные налоговые пакеты стран (только данные) для региональных правил, категорий и округления, а также ручную настройку ставок локально.

> **Предупреждение:** FloCafe - это программное обеспечение, а не юридическая или налоговая консультация. Налоговые пакеты и инструменты настройки сами по себе не гарантируют соответствие местному законодательству; ответственность за проверку применимых требований лежит на владельце бизнеса.

Подробности о разработке, проверке и схеме пакетов см. в [руководстве разработчика по налоговым пакетам](../../docs/reference/tax-packs.md).

## Разработка

Для локальной разработки требуется Node.js 22.22.2 или новее:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` освобождает занятые порты, собирает статический фронтенд и TypeScript-бэкенд и запускает Electron. Полезные команды: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` и `npm run docs:check`.

### Архитектура

```text
Основной процесс Electron
├── Express API, статический POS UI и WebSocket     :3001 (+ опциональный LAN HTTPS)
├── Автономный сервер экрана кухни (KDS)            :3002 (+ опциональный LAN HTTPS)
├── Прокси-сервер приложения официанта              :3003 (+ опциональный LAN HTTPS)
├── База данных SQLite, миграции, печать и опциональные сервисы ИИ / резервного копирования
└── Исходящие коннекторы (шлюз заказов и ретранслятор FloConnect, отключены по умолчанию)
                 ↕ HTTP и WebSocket
Рендерер Next.js 16 / React 19
└── Статический экспорт (десктоп), состояние клиента Zustand и 32 языка
```

Автономный эталонный шлюз заказов находится в [`gateway/`](../../gateway/README.md), а чистое ядро печати без зависимостей, общее для `main/` и `frontend/`, - в [`shared/print/`](../../shared/print/README.md). Подробности о процессах разработки, стандартах кода и тестировании см. в [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Участие в разработке

Мы приветствуем вклад сообщества. Перед началом работы ознакомьтесь с [CONTRIBUTING.md](../../CONTRIBUTING.md):

- **Небольшие исправления ошибок, улучшения документации и целевые тесты** можно начинать без предварительного согласования.
- **Новые функции, изменения схемы базы данных и архитектурный рефакторинг** требуют предварительного обсуждения и одобрения мейнтейнеров.

## Помощь и документация

- **Оглавление документации:** [docs/README.md](../../docs/README.md)
- **Руководство по принтерам и диагностике:** [docs/printers.md](../../docs/printers.md)
- **Установка и поддержка Linux:** [docs/linux.md](../../docs/linux.md)
- **Интернационализация и переводы:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Демо-режим:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Шлюз онлайн-заказов:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Архитектура онлайн-оплат:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Настройка резервного копирования Google Drive и Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Сообщения об ошибках и предложения:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Общие вопросы и обсуждения:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Лицензия

FloCafe - программное обеспечение с открытым исходным кодом, распространяемое под [лицензией MIT](../../LICENSE).
