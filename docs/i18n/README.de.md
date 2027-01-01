<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <strong>Deutsch</strong> ·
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
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>Die App-Oberfläche unterstützt <a href="../../docs/architecture/internationalization.md">32 Sprachen</a> auf Desktop und im Web.</sub></p>
  <p><strong>Kostenloses, quelloffenes und offline-orientiertes Kassensystem für Cafés, Restaurants und kleine Küchen.</strong></p>
  <p>
    <a href="https://flopos.com">Website</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Herunterladen</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Fehler melden</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Neueste Version"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Downloads gesamt"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="MIT-Lizenz"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS und Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="CI-Status"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="FloCafe Kassenbildschirm mit Speisekarte, Navigationsleiste, geöffneter Schicht und aktiver Tischbestellung" width="100%">
</p>

FloCafe läuft direkt auf dem Computer des Betriebs. Bestellungen, Kunden, Belege, Bestände und Sicherungen liegen in einer lokalen SQLite-Datenbank, sodass Thekenbetrieb, Küchenanzeigen und Bondruck auch ohne Internetverbindung weiterlaufen. Für den Kernbetrieb der Kasse ist kein Cloud-Konto erforderlich. Optionale Netzwerkfunktionen - wie Google-Drive- und Dropbox-Backups, WhatsApp-Belege und Automatisierungen, Online- und Tisch-QR-Bestellungen, mobile Live-Berichte über FloConnect, ein optionaler KI-Assistent sowie Cloud-Berichte - bleiben deaktiviert, bis sie ausdrücklich eingeschaltet werden.

## FloCafe herunterladen

Laden Sie das aktuelle Installationsprogramm von [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) herunter oder installieren Sie FloCafe über den App-Store Ihrer Plattform:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Im Mac App Store laden">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Im Microsoft Store laden">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Über den Snap Store installieren">
  </a>
</p>

Die Releases umfassen Windows-Installationsprogramme, macOS-DMGs sowie AppImage-, `.deb`-, `.rpm`- und Snap-Pakete für Linux. Details zu Linux-Paketen, Updates, FUSE, Druckrechten und dem Tray-Verhalten finden Sie unter [Linux-Installation und Support](../../docs/linux.md).

### Systemanforderungen

| Anforderung | Minimum |
| --- | --- |
| Betriebssystem | Windows 10+, macOS 12+ oder eine aktuell unterstützte Linux-Distribution - nur 64-Bit (x64 oder arm64) |
| Arbeitsspeicher | 4 GB RAM |
| Speicherplatz | 500 MB freier Speicher, zuzüglich Platz für lokale Sicherungen |

Node.js wird nur zur Entwicklung benötigt, nicht zum Ausführen einer paketierten Version.

FloCafe veröffentlicht keine 32-Bit-Installationsprogramme. Ein Terminal mit 32-Bit-System kann dennoch ohne lokale Installation über einen schlanken Browser im lokalen Netzwerk (LAN) genutzt werden:

- **Zweitkasse oder Serviceterminal:** Öffnen Sie die Server App oder die Browser-Kasse im LAN.
- **KDS-Küchenstation:** Öffnen Sie die KDS-Adresse aus dem Info-Dialog der App (macOS: Anwendungsmenü; Windows und Linux: **Hilfe**). Das KDS läuft auf einem eigenen LAN-Port, konfigurierbar über `KDS_PORT`.
- **Kunden-Abholanzeige:** Koppeln Sie einen zweiten Bildschirm über `/customer-display`, um Bestellungen in Zubereitung und zur Abholung anzuzeigen.

<details>
<summary>Direkt heruntergeladene Version deinstallieren</summary>

Installationen aus dem Mac App Store oder Microsoft Store sollten über den jeweiligen Store oder das Betriebssystem entfernt werden.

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

Beide Skripte fragen nach, ob Anwendungsdaten behalten werden sollen. Wählen Sie das Löschen der Daten nur, wenn Datenbank und Sicherungen wirklich entfernt werden sollen.

</details>

## Hauptfunktionen

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Schnelle Thekenkasse</h3>
      <p>Für Touchscreens und Tastatur optimierter Kassiervorgang in Stoßzeiten. Kategorien filtern, zwischen Im Haus, Mitnehmen, Lieferung und Online wechseln, Warenkörbe parken, optionale Tisch-Startansicht nutzen und Bar- oder Kartenzahlungen zügig abschließen.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Einstiegsleitfaden &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="FloCafe Kassiervorgang mit Artikelauswahl und Barzahlungsbestätigung" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Varianten, Extras und Zusatzmengen</h3>
      <p>Passen Sie Getränke und Speisen flexibel an: Größenvarianten, verpflichtende oder optionale Optionsgruppen, Stückzahlen pro Extra (Milchsorten, Extra-Shots, Sirup), manuelle Preisüberschreibungen und Küchenhinweise.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="FloCafe Auswahlfenster für Größenvarianten, Hafermilch und Extra-Espresso-Shots" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Küchenanzeige in Echtzeit (KDS)</h3>
      <p>Halten Sie Küche und Bar mit einer eigenständigen LAN-Bestelltafel synchron. Verschieben Sie Bons per Kanban oder Tabs von Wartend über In Zubereitung auf Fertig, routen Sie nach Station oder Kategorie, überwachen Sie Zeiten und nutzen Sie akustische Hinweise.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">KDS-Leitfaden &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Eigenständiges FloCafe KDS-Kanban-Board für alle Zubereitungsstufen" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Visuelle Tische und interaktiver Tischplan</h3>
      <p>Verwalten Sie mehrere Etagen und Bereiche per Drag-and-drop. Sehen Sie freie, belegte und reservierte Tische inklusive Verweildauer, verschieben Sie Bestellungen zwischen Tischen und öffnen Sie Rechnungen mit einem Tipp.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Interaktiver FloCafe Tischplan mit Belegungsstatus in Echtzeit" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Mobile Kellner-App</h3>
      <p>Nehmen Sie Bestellungen direkt am Tisch per Smartphone oder Tablet im LAN auf Port <code>3003</code> entgegen. Servicekräfte wählen Artikel, Varianten und Extras aus, fügen Notizen hinzu und senden Bons direkt an die Küche.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Mobile FloCafe Kellner-App für die Bestellaufnahme direkt am Tisch" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Rechnung teilen und Mehrfachzahlungen</h3>
      <p>Teilen Sie Rechnungen zu gleichen Teilen oder nach Positionen auf separate Belege und kombinieren Sie Bar-, Karten-, eigene Zahlungsarten sowie Treuepunkte mit automatischer Restbetrags- und Wechselgeldberechnung.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="FloCafe Zahlungsdialog zum gleichmäßigen Teilen einer Rechnung auf mehrere Gäste" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Online- und Tisch-QR-Bestelleingang</h3>
      <p>Nehmen Sie Gästebestellungen über Tisch-QR-Codes oder Ihre eigene Domain mit dem quelloffenen <a href="../../gateway/README.md">Ordering Gateway</a> entgegen. Prüfen Sie eingehende Bestellungen sowie Kellner- und Rechnungsrufe, bearbeiten oder übernehmen Sie sie in die Kasse und bieten Sie optionale Online-Zahlungen oder Zahlungslinks und QR-Codes mit manueller Bestätigung (UPI, PIX, PromptPay) an.</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Leitfaden zum Ordering Gateway &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="FloCafe Posteingang für Online- und Tisch-QR-Bestellungen mit Service-Rufbanner" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Umsatz-Dashboard, Schichten und Z-Berichte</h3>
      <p>Analysieren Sie Tages-, Monats- und Zeitraumumsätze, Bestseller, Wareneinsatz und Zahlungsarten. Erstellen Sie Schicht- und Tagesabschlüsse mit gedrucktem oder per WhatsApp versendetem Z-Bericht sowie prüffähigen XLSX-, CSV- und PDF-Exporten.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Referenz zum Tagesexport &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="FloCafe Umsatz-Dashboard mit Kennzahlen, Tagesabschluss und Exportoptionen" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Zutaten, Rezepturen und Bestandsführung</h3>
      <p>Verwalten Sie Rohstoffe und Einkaufskosten mit Mindestbestandswarnungen, verknüpfen Sie Rezepturen und Portionsfaktoren mit Artikeln und Varianten zur automatischen Abbuchung beim Verkauf und protokollieren Sie Wareneingänge, Schwund und Korrekturen.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="FloCafe Bestandsverwaltung mit Zutaten, Einkaufskosten und Bewegungsprotokoll" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Thermobondruck für Kasse und Küche</h3>
      <p>Drucken Sie Kassenbons, Steuerrechnungen, Z-Berichte und Küchenbons auf 58-mm- oder 80-mm-Thermo- und Nadeldruckern über USB, LAN-TCP, Systemwarteschlangen und WebUSB - inklusive zweisprachiger Belege, Logos, Rasterdruck für komplexe Schriften und eigener Vorlagen.</p>
      <p><a href="https://flopos.com/documentation/printers">Drucker-Leitfaden &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="FloCafe Drucktest-Seite für 58-mm- und 80-mm-Thermobons und Küchenbons" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Ebenfalls enthalten

- **Offline-first-Architektur und Offline-Modus:** Lokale SQLite-Datenbank mit automatischen Migrationen, Fail-closed-Schutz und einem Offline-Modus-Schalter, der alle optionalen ausgehenden Verbindungen stoppt, während LAN-Geräte weiterarbeiten.
- **Kunden-Abholanzeige (`/customer-display`):** Eigener LAN-Zweitbildschirm mit Token-Kopplung zur Live-Anzeige von Bestellungen in Zubereitung und zur Abholung.
- **Demo-Modus und geführte Tour:** Isolierte Trainingsumgebung ([Demo-Modus](../../docs/architecture/demo-mode.md)) mit Beispiel-Café oder Kopie Ihrer Speisekarte samt virtuellem Drucker sowie interaktiver Einführungstour.
- **Optionaler KI-Assistent:** Standardmäßig aus; unterstützt OpenRouter, eigene OpenAI-kompatible HTTPS-Endpunkte oder lokale LAN-Modelle für überprüfbare und rückgängig machbare Text- und Katalogvorschläge - ohne Zugriff auf Zahlungen, Erstattungen oder Rollen. Siehe [KI-Assistent](../../docs/architecture/ai-assistant.md).
- **Mobile Live-Berichte mit FloConnect:** Koppeln Sie das Smartphone des Inhabers per QR-Code oder Prüfcode für Ende-zu-Ende-verschlüsselte (`AES-256-GCM`) Live-Umsatzberichte ohne offene Ports ins Internet. Siehe [FloConnect-Protokoll](../../docs/reference/connect-protocol.md).
- **Einheitliche Backups und Google-Drive-QR-Speisekarte:** Automatische Snapshots vor Migrationen, lokale Sicherheitskopien, geplante Backups in Google Drive und Dropbox sowie PDF-QR-Speisekarten auf Google Drive.
- **WhatsApp-Belege und Automatisierungen:** Digitale Belege, automatischer Tagesabschluss-Z-Bericht an den Inhaber und konfigurierbare Kunden-Nachrichten mit Ruhezeiten, Wochenlimits und automatischer Abmeldung.
- **Sicheres LAN-HTTPS:** Integrierte lokale Zertifizierungsstelle und geführter Einrichtungsdialog (`/trust`) für direkten WebUSB-Druck im LAN-Browser ohne externen Proxy.
- **Rollen, Berechtigungen und Audit-Log:** Inhaber-, Manager-, Kassen-, Service- und Küchenrollen mit anpassbarer Rechtematrix, Master-PIN, schnellem PIN-Wechsel und vollständig durchsuchbarem Audit-Protokoll.
- **Mehrere Theken, Vorbestellungen und Ausgaben:** Getrennte Bestell- und Kassenplätze im LAN, zeitgesteuerte Vorbestellungen, Ausgabenerfassung, Kunden-CRM mit Treuepunkten, Dunkelmodus mit Akzentfarben sowie lokale Integrations-API mit Webhooks.
- **International einsetzbar:** 32 Oberflächensprachen (einschließlich RTL für Arabisch, Persisch und Urdu), 245 Länderprofile, 153 Währungen, signierte datenbasierte Steuerpakete und manuelle Steuerregeln.

## Projektstatus

FloCafe wird aktiv weiterentwickelt und produktiv eingesetzt. Datensicherheit und sichere Upgrades stehen durch explizite Migrationen, automatische Vorab-Backups und Wiederherstellungswerkzeuge im Fokus. Einzelne interne Schnittstellen entwickeln sich weiter.

## Offline-first nach Prinzip

Kernbetrieb und lokale Daten arbeiten ohne Internet. Bestellerfassung, Abrechnung, KDS, Lagerführung und Bondruck funktionieren unabhängig von Cloud-Diensten.

- **Speicherort der Daten:** SQLite-Datenbank und lokale Sicherungen liegen im Benutzerdatenverzeichnis des Betriebssystems, getrennt von den Programmdateien. Reguläre Updates entfernen diese Daten nicht. Erstellen Sie vor einer Neuinstallation, einem Gerätewechsel oder einem Kanalwechsel eine manuelle Sicherung.
- **Backups vor Migrationen:** Vor jeder Schema-Migration legt FloCafe automatisch eine Sicherung mit Zeitstempel an.
- **Optionale Netzwerkdienste:** Google Drive, Dropbox, WhatsApp, Ordering Gateway, FloConnect, KI-Assistent und Cloud-Berichte kommunizieren nur nach ausdrücklicher Einrichtung durch den Betreiber.

## Sprachen und regionale Unterstützung

FloCafe bietet 32 Oberflächensprachen (inklusive RTL-Unterstützung für Arabisch, Persisch und Urdu). Die Anzeigesprache ist unabhängig von Land, Währung und Steuerregeln. Details finden Sie im [Internationalisierungs- und Übersetzungsleitfaden](../../docs/architecture/internationalization.md).

FloCafe enthält 245 Länderprofile für 153 Währungen mit lokaler Formatierung und frei anpassbarer Zeitzone. Die vollständige Übersicht steht in [README.md](../../README.md#languages-and-regional-support).

## Steuerunterstützung

FloCafe bringt eine generische Steuer-Engine mit und unterstützt signierte, versionierte Länder-Steuerpakete (rein datenbasiert) sowie lokal konfigurierte manuelle Steuerregeln.

> **Hinweis:** FloCafe ist Software und keine Rechts- oder Steuerberatung. Steuerpakete und Konfigurationswerkzeuge ersetzen keine Prüfung der lokalen Vorschriften; Betreiber bleiben selbst für die Einhaltung der jeweiligen Vorgaben verantwortlich.

Weitere Informationen enthält der [Entwicklerleitfaden für Steuerpakete](../../docs/reference/tax-packs.md).

## Entwicklung

Für die lokale Entwicklung ist Node.js 22.22.2 oder neuer erforderlich:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` gibt belegte Entwicklungsports frei, erstellt das statische Frontend sowie das TypeScript-Backend und startet Electron. Nützliche Befehle: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` und `npm run docs:check`.

### Architektur

```text
Electron-Hauptprozess
├── Express-API, statische Kassen-UI & WebSocket  :3001 (+ optionales LAN-HTTPS)
├── Eigenständiger Küchenanzeige-Server (KDS)     :3002 (+ optionales LAN-HTTPS)
├── Proxy-Server für die Kellner-App              :3003 (+ optionales LAN-HTTPS)
├── SQLite, Migrationen, Druck & optionale Dienste
└── Ausgehende Konnektoren (Ordering Gateway & FloConnect, standardmäßig aus)
                 ↕ HTTP und WebSocket
Next.js 16 / React 19 Renderer
└── Statischer Export (Desktop), Zustand-Client-State und 32 Sprachen
```

Das eigenständige Referenz-Gateway liegt in [`gateway/`](../../gateway/README.md), der gemeinsam genutzte reine Druckkern in [`shared/print/`](../../shared/print/README.md). Hinweise zu Arbeitsabläufen und Tests finden Sie in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Mitwirken

Beiträge sind willkommen. Bitte lesen Sie vorab [CONTRIBUTING.md](../../CONTRIBUTING.md):

- **Kleinere Fehlerbehebungen, Dokumentationsverbesserungen und gezielte Tests** können direkt gestartet werden.
- **Neue Funktionen, Datenbankschema-Änderungen und größere Umbauten** erfordern vorab eine Abstimmung mit den Maintainern.

## Hilfe und Dokumentation

- **Dokumentationsübersicht:** [docs/README.md](../../docs/README.md)
- **Druckerleitfaden & Fehlerbehebung:** [docs/printers.md](../../docs/printers.md)
- **Linux-Einrichtung & Support:** [docs/linux.md](../../docs/linux.md)
- **Internationalisierung & Übersetzungen:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Demo-Modus:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Online-Ordering-Gateway:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Online-Zahlungen:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Google-Drive- & Dropbox-Backups:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Fehlerberichte & Vorschläge:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Allgemeine Fragen & Ideen:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Lizenz

FloCafe ist quelloffene Software unter der [MIT-Lizenz](../../LICENSE).
