<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.de.md">Deutsch</a> ·
    <strong>Italiano</strong> ·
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
  <p><sub>L'interfaccia dell'app supporta <a href="../../docs/architecture/internationalization.md">32 lingue</a> su desktop e web.</sub></p>
  <p><strong>Sistema POS gratuito, open source e offline-first per caffetterie, ristoranti e piccole cucine.</strong></p>
  <p>
    <a href="https://flopos.com">Sito web</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Scarica</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Segnala un bug</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Ultima versione"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Download totali"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Licenza MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS e Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Stato CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Schermata POS di FloCafe con menu del bar, barra di navigazione laterale, stato del turno aperto e ordine al tavolo attivo" width="100%">
</p>

FloCafe viene eseguito direttamente sul computer del locale. Ordini, clienti, ricevute, scorte e backup risiedono in un database SQLite locale, così la cassa al banco, gli schermi di cucina e la stampa continuano a funzionare senza connessione a Internet. Non è richiesto alcun account cloud per le operazioni POS principali. Le funzionalità di rete opzionali - come i backup su Google Drive e Dropbox, le ricevute e le automazioni WhatsApp, gli ordini online tramite QR al tavolo, i report live su mobile con FloConnect, l'assistente AI opzionale e la reportistica cloud - restano disattivate finché non vengono abilitate esplicitamente.

## Ottieni FloCafe

Scarica l'ultimo programma di installazione da [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) oppure installalo dallo store della tua piattaforma:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Scarica dal Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Scarica da Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Installa dallo Snap Store">
  </a>
</p>

Le versioni includono installer per Windows, file DMG per macOS e pacchetti Linux AppImage, `.deb`, `.rpm` e Snap. Per i dettagli specifici su installazione e aggiornamenti Linux, configurazione FUSE, permessi di stampa e comportamento nella barra di sistema, consulta [Installazione e supporto Linux](../../docs/linux.md).

### Requisiti di sistema

| Requisito | Minimo |
| --- | --- |
| Sistema operativo | Windows 10+, macOS 12+ o una distribuzione Linux attualmente supportata - solo 64 bit (x64 o arm64) |
| Memoria | 4 GB di RAM |
| Archiviazione | 500 MB di spazio libero, più spazio per i backup locali |

Node.js è necessario solo per sviluppare FloCafe, non per eseguire una versione pacchettizzata.

FloCafe non pubblica installer a 32 bit. Un terminale con sistema operativo a 32 bit può comunque essere utilizzato tramite un browser leggero in rete locale (LAN), senza installare l'app desktop:

- **Terminale POS o schermo ausiliario:** apri l'app per camerieri (Server App) o il POS web, entrambi serviti sulla LAN.
- **Postazione KDS:** apri l'URL KDS indicato nella finestra Informazioni dell'app (macOS: menu dell'applicazione; Windows e Linux: **Aiuto**). Il KDS viene servito su una porta LAN dedicata, configurabile tramite `KDS_PORT`, separata dalla Server App e dal POS browser.
- **Display ordini clienti:** associa un secondo schermo sulla LAN all'indirizzo `/customer-display` per mostrare gli ordini in preparazione e pronti per il ritiro.

<details>
<summary>Disinstallare una build scaricata direttamente</summary>

Le installazioni da Mac App Store e Microsoft Store vanno rimosse tramite il rispettivo store o il sistema operativo.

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

Entrambi gli script chiedono se conservare i dati dell'applicazione. Non selezionare le opzioni di eliminazione dei dati a meno che tu non voglia rimuovere il database locale e i backup.

</details>

## Funzionalità principali

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Cassa al banco ad alta velocità</h3>
      <p>Checkout touch e da tastiera pensato per le ore di punta. Filtra le categorie, passa tra al tavolo, da asporto, consegna e ordini online, metti gli ordini in attesa, usa la vista iniziale per tavoli opzionale e incassa rapidamente in contanti o con carta.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Guida introduttiva &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Flusso di cassa al banco di FloCafe con selezione articoli e conferma del pagamento in contanti" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Varianti, modificatori e quantità degli extra</h3>
      <p>Personalizza ogni bevanda e piatto con varianti di formato, gruppi di modificatori obbligatori o opzionali, quantità per singolo extra (tipi di latte, shot aggiuntivi, sciroppi), sovrascrittura del prezzo e note di preparazione per la cucina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Selettore varianti e modificatori di FloCafe per formato bevanda, latte d'avena e shot di espresso extra" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Kitchen Display in tempo reale (KDS)</h3>
      <p>Coordina cucina e banco bar su una bacheca comande LAN indipendente. Sposta le comande da in attesa a in preparazione fino a pronte in vista Kanban o a schede, instrada gli articoli per postazione o categoria, monitora i timer e attiva avvisi sonori.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Guida al Kitchen Display &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Bacheca Kanban del Kitchen Display System di FloCafe con stato di avanzamento delle comande" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tavoli visivi e planimetria interattiva</h3>
      <p>Configura più sale e aree con posizionamento drag-and-drop dei tavoli. Monitora tavoli liberi, occupati e prenotati, controlla il tempo di permanenza, trasferisci gli ordini tra tavoli e apri il conto con un tocco.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Planimetria interattiva della sala in FloCafe con stato di occupazione dei tavoli in tempo reale" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>App palmare per camerieri</h3>
      <p>Prendi le comande al tavolo da qualsiasi smartphone o tablet sulla LAN tramite la porta <code>3003</code>. I camerieri consultano il menu, applicano varianti e modificatori, aggiungono note e inviano le comande direttamente in cucina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="App mobile per camerieri di FloCafe per prendere ordini al tavolo" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Conti separati e pagamenti misti</h3>
      <p>Dividi il conto alla romana o per singoli articoli in conti separati e combina contanti, carta, metodi di pagamento personalizzati e riscatto di punti fedeltà su un unico ordine, con calcolo automatico di saldo e resto.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Finestra di pagamento diviso in FloCafe con ripartizione del conto tra più clienti e metodi" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Ordini online e da QR al tavolo</h3>
      <p>Ricevi ordini dai clienti tramite codici QR al tavolo o dal tuo dominio con il <a href="../../gateway/README.md">gateway ordini</a> open source. Verifica gli ordini in arrivo e le chiamate al cameriere o del conto, modificali o accettali nel POS e offri pagamenti online opzionali oppure link e QR con conferma manuale (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Guida al gateway ordini &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Posta in arrivo di FloCafe per ordini online e da QR al tavolo con richieste di assistenza" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Dashboard vendite, turni e report Z</h3>
      <p>Analizza incassi giornalieri, mensili o su intervallo personalizzato, andamento degli ordini, prodotti più venduti e ripartizione per metodo di pagamento. Esegui chiusure cassa per turno o di fine giornata con report Z stampati o su WhatsApp ed esportazioni contabili XLSX, CSV e PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Riferimento esportazione vendite giornaliere &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Dashboard vendite di FloCafe con ricavi, grafici orari, gestione turni ed esportazioni contabili" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Scorte, ricette e controllo magazzino</h3>
      <p>Monitora materie prime e forniture con avvisi di scorta minima, associa ricette e moltiplicatori di porzione a prodotti e varianti per lo scarico automatico alla vendita e registra consegne, scarti e rettifiche manuali.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Gestione scorte in FloCafe con materie prime, porzioni di ricetta e registro movimenti" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Stampa termica di ricevute e comande</h3>
      <p>Stampa ricevute, fatture fiscali, report Z e comande di cucina su stampanti termiche o ad aghi da 58 mm e 80 mm via USB, TCP su LAN, code del sistema operativo e WebUSB - con layout bilingue, loghi, rendering raster per scritture complesse e modelli personalizzabili.</p>
      <p><a href="https://flopos.com/documentation/printers">Guida alla configurazione stampanti &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Interfaccia di test per stampanti termiche FloCafe per ricevute e comande da 58 mm e 80 mm" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Incluso inoltre

- **Architettura offline-first e Modalità Offline:** Archiviazione locale SQLite con migrazioni automatiche, sicurezza fail-closed e un selettore Modalità Offline controllato dal proprietario che blocca tutto il traffico esterno opzionale mantenendo operativi i dispositivi LAN.
- **Display ordini clienti (`/customer-display`):** Secondo schermo LAN dedicato associato con token sicuro, per mostrare in tempo reale i numeri d'ordine In preparazione e Pronti per il ritiro.
- **Modalità Demo e visita guidata:** Ambiente isolato [Modalità Demo](../../docs/architecture/demo-mode.md) per la formazione del personale (con caffetteria di esempio o copia del tuo menu e stampante virtuale), oltre a una visita guidata interattiva e checklist di avvio rapido.
- **Assistente AI opzionale:** Disattivato per impostazione predefinita; si collega a OpenRouter, endpoint HTTPS compatibili con OpenAI o modelli locali su LAN per proporre testi e modifiche al menu verificabili e annullabili, senza mai accedere a pagamenti, rimborsi o ruoli del personale. Vedi [Assistente AI](../../docs/architecture/ai-assistant.md).
- **Report mobile live con FloConnect:** Associa il telefono del proprietario tramite QR o codice di verifica per ricevere report in tempo reale crittografati end-to-end (`AES-256-GCM`) su vendite, fasce orarie, articoli e pagamenti senza esporre il POS su Internet. Vedi [Protocollo FloConnect](../../docs/reference/connect-protocol.md).
- **Backup unificati e menu QR su Google Drive:** Snapshot automatici pre-migrazione, copie di sicurezza locali, backup cloud programmati su Google Drive e Dropbox e pubblicazione in un clic del menu PDF con QR su Google Drive.
- **Ricevute e automazioni WhatsApp:** Invio di ricevute digitali, report Z programmato di fine giornata al proprietario e messaggi di follow-up ai clienti configurabili con fasce silenziose, limiti settimanali e gestione automatica della disiscrizione.
- **HTTPS sicuro su LAN:** Autorità di certificazione locale integrata e procedura guidata di attendibilità (`/trust`) per abilitare origini HTTPS nei browser LAN e usare WebUSB diretto senza proxy esterni.
- **Ruoli granulari, permessi e registro di audit:** Ruoli Proprietario, Manager, Cassiere, Cameriere e Chef con permessi configurabili dal proprietario, protezione con PIN Master, cambio rapido tramite PIN e storico completo ricercabile.
- **Multi-cassa, ordini programmati e spese:** Postazioni di raccolta ordini e cassa separate sulla LAN, ordini futuri programmati, registro spese, CRM clienti e punti fedeltà, modalità scura con temi colore e API locale di integrazione con webhook.
- **Localizzazione globale e pacchetti fiscali firmati:** 32 lingue dell'interfaccia (incluso il supporto RTL per arabo, persiano e urdu), 245 profili paese su 153 valute, pacchetti fiscali di soli dati firmati e motore locale per regole fiscali manuali.

## Stato del progetto

FloCafe è sviluppato attivamente e utilizzato in ambienti reali. L'integrità dei dati e la sicurezza degli aggiornamenti sono gestite tramite migrazioni esplicite del database, backup automatici pre-migrazione e flussi di ripristino per emergenze. Alcuni contratti interni e di integrazione continuano a evolversi man mano che il progetto matura.

## Offline-first per progettazione

Le operazioni POS principali e i dati locali funzionano senza Internet. Presa ordini, emissione conti, coordinamento KDS, gestione scorte e stampa ricevute non dipendono da connettività o servizi cloud esterni.

- **Posizione dei dati:** Il database SQLite e i backup locali si trovano nella directory dei dati utente del sistema operativo, separati dai binari dell'app. Gli aggiornamenti normali non li eliminano. Crea sempre un backup manuale prima di reinstallare, cambiare macchina o cambiare canale di distribuzione.
- **Backup pre-migrazione:** FloCafe crea automaticamente una copia di sicurezza con timestamp prima di eseguire migrazioni dello schema.
- **Funzionalità di rete opzionali:** Servizi come backup Google Drive e Dropbox, invio WhatsApp, gateway ordini online, report live FloConnect, assistente AI opzionale e reportistica cloud comunicano in rete solo quando configurati e abilitati esplicitamente dal proprietario.

## Lingue e supporto regionale

FloCafe include traduzioni dell'interfaccia per 32 lingue (con supporto RTL per arabo, persiano e urdu). La lingua dell'interfaccia è indipendente dal paese, dalla valuta e dalle regole fiscali del negozio. Per contribuire alle traduzioni o aggiungere nuove lingue, consulta la [guida all'internazionalizzazione e traduzione](../../docs/architecture/internationalization.md).

FloCafe include 245 profili paese che coprono 153 valute, con formattazione regionale e fusi orari personalizzabili nelle Impostazioni. L'elenco completo è disponibile in [README.md](../../README.md#languages-and-regional-support).

## Supporto fiscale

FloCafe integra un motore generico di calcolo fiscale e supporta pacchetti fiscali regionali firmati e versionati (solo dati) per aliquote, categorie e arrotondamenti, oltre alla configurazione manuale locale.

> **Avviso:** FloCafe è un software, non una consulenza legale o fiscale. I pacchetti fiscali e gli strumenti di configurazione non certificano di per sé la conformità alle normative locali; resta responsabilità dell'operatore verificare gli obblighi applicabili alla propria attività.

Per dettagli su creazione, validazione e schema dei pacchetti, consulta la [guida per sviluppatori ai pacchetti fiscali](../../docs/reference/tax-packs.md).

## Sviluppo

L'ambiente di sviluppo locale richiede Node.js 22.22.2 o versione successiva:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` libera le porte occupate, compila il frontend statico e il backend TypeScript e avvia Electron. Altri script utili: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` e `npm run docs:check`.

### Architettura

```text
Processo principale Electron
├── API Express, UI POS statica e WebSocket         :3001 (+ HTTPS LAN opzionale)
├── Server autonomo Kitchen Display (KDS)           :3002 (+ HTTPS LAN opzionale)
├── Server proxy app camerieri (Server App)         :3003 (+ HTTPS LAN opzionale)
├── Database SQLite, migrazioni, stampa e servizi AI / backup opzionali
└── Connettori solo in uscita (gateway ordini e relay FloConnect, disattivati di default)
                 ↕ HTTP e WebSocket
Renderer Next.js 16 / React 19
└── Esportazione statica (desktop), stato client Zustand e 32 lingue
```

Il gateway ordini di riferimento autonomo si trova in [`gateway/`](../../gateway/README.md), mentre il kernel puro di stampa condiviso tra `main/` e `frontend/` si trova in [`shared/print/`](../../shared/print/README.md). Per i flussi di lavoro, gli standard di codice e le procedure di test, consulta [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Contribuire

I contributi sono benvenuti. Leggi [CONTRIBUTING.md](../../CONTRIBUTING.md) prima di iniziare:

- **Piccole correzioni di bug, miglioramenti alla documentazione e test mirati** possono essere avviati liberamente.
- **Nuove funzionalità, modifiche allo schema del database e refactoring architetturali** richiedono discussione e approvazione preventiva dei maintainer.

## Aiuto e documentazione

- **Indice della documentazione:** [docs/README.md](../../docs/README.md)
- **Guida stampanti e risoluzione problemi:** [docs/printers.md](../../docs/printers.md)
- **Installazione e supporto Linux:** [docs/linux.md](../../docs/linux.md)
- **Internazionalizzazione e traduzioni:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Modalità Demo:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Gateway ordini online:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Architettura pagamenti online:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Configurazione backup Google Drive e Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Segnalazioni bug e proposte:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Domande e idee generali:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Licenza

FloCafe è un software open source rilasciato con [Licenza MIT](../../LICENSE).
