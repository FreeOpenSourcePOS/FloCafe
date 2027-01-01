<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <strong>Français</strong> ·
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
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>L'interface de l'application prend en charge <a href="../../docs/architecture/internationalization.md">32 langues</a> sur ordinateur et sur le web.</sub></p>
  <p><strong>Logiciel de caisse gratuit, open source et conçu hors ligne pour les cafés, restaurants et petites cuisines.</strong></p>
  <p>
    <a href="https://flopos.com">Site web</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Télécharger</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Signaler un bug</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Dernière version"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Téléchargements totaux"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Licence MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS et Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Statut CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Écran principal de FloCafe affichant le menu, la barre latérale complète, le statut du service ouvert et une commande sur place en cours" width="100%">
</p>

FloCafe fonctionne directement sur l'ordinateur de l'établissement. Les commandes, clients, reçus, stocks et sauvegardes sont enregistrés dans une base SQLite locale, ce qui permet au comptoir, aux écrans cuisine et aux imprimantes de fonctionner sans connexion Internet. Aucun compte hébergé ou cloud n'est requis pour l'exploitation quotidienne. Les fonctions réseau optionnelles - sauvegardes Google Drive et Dropbox, reçus et automatisations WhatsApp, commande en ligne par QR à table, rapports mobiles FloConnect, assistant IA optionnel et rapports cloud - restent désactivées tant qu'elles ne sont pas activées explicitement.

## Obtenir FloCafe

Téléchargez le dernier installateur depuis [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) ou installez FloCafe via la boutique de votre système :

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Télécharger sur le Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Télécharger sur le Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Installer depuis le Snap Store">
  </a>
</p>

Les versions comprennent des installateurs Windows, des DMG macOS ainsi que des paquets Linux AppImage, `.deb`, `.rpm` et Snap. Consultez le [guide d'installation et de support Linux](../../docs/linux.md) pour les détails propres à chaque paquet, FUSE, les permissions d'impression et la barre d'état système.

### Configuration requise

| Exigence | Minimum |
| --- | --- |
| Système d'exploitation | Windows 10+, macOS 12+ ou distribution Linux prise en charge - 64 bits uniquement (x64 ou arm64) |
| Mémoire | 4 Go de RAM |
| Stockage | 500 Mo disponibles, plus l'espace pour les sauvegardes locales |

Node.js est uniquement nécessaire pour le développement, pas pour exécuter une version empaquetée.

FloCafe ne publie pas d'installateurs 32 bits. Un poste limité à un système 32 bits reste utilisable depuis un navigateur léger sur le réseau local (LAN), sans installer l'application de bureau :

- **Poste complémentaire ou caisse secondaire :** ouvrez l'application serveur (Server App) ou la caisse web servies sur le réseau local.
- **Écran cuisine (KDS) :** ouvrez l'URL KDS indiquée dans la fenêtre À propos (macOS : menu de l'application ; Windows et Linux : **Aide**). Le KDS dispose de son propre port LAN configurable via `KDS_PORT`.
- **Tableau de suivi client :** associez un second écran sur `/customer-display` pour afficher en direct les commandes en préparation et prêtes à être retirées.

<details>
<summary>Désinstaller une version téléchargée directement</summary>

Les installations issues de l'App Store ou du Microsoft Store doivent être supprimées via la boutique correspondante ou le système d'exploitation.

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

Les deux scripts demandent s'il faut conserver les données. Ne choisissez pas l'option de suppression des données si vous souhaitez garder la base locale et les sauvegardes.

</details>

## Fonctionnalités clés

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Caisse de comptoir rapide</h3>
      <p>Encaissement pensé pour le tactile et le clavier pendant les coups de feu. Filtrez les catégories, basculez entre sur place, à emporter, livraison et en ligne, mettez des paniers en attente, activez la vue d'accueil centrée sur les tables et encaissez en espèces ou carte sans délai.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Guide de démarrage &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Parcours d'encaissement au comptoir dans FloCafe avec sélection d'articles et règlement en espèces" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Variantes, options et quantités de suppléments</h3>
      <p>Personnalisez chaque boisson et plat avec des variantes de taille, des groupes d'options obligatoires ou facultatifs, des quantités par supplément (laits, doses d'espresso, sirops), l'ajustement de prix et des notes cuisine.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Sélecteur de variantes et suppléments FloCafe choisissant la taille, le lait d'avoine et une dose supplémentaire" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Écran cuisine temps réel (KDS)</h3>
      <p>Synchronisez cuisine et baristas sur un tableau de bons dédié sur le réseau local. Déplacez les commandes d'en attente à en préparation puis prêt en vue Kanban ou onglets, routez par poste ou catégorie, suivez les chronomètres et déclenchez des alertes sonores.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Guide écran cuisine &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Tableau Kanban KDS de FloCafe suivant les bons de commande à chaque étape" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Plan de salle interactif et tables</h3>
      <p>Organisez plusieurs salles et zones en plaçant les tables par glisser-déposer. Suivez les tables libres, occupées et réservées, consultez la durée d'occupation, déplacez les commandes d'une table à l'autre et ouvrez l'addition en un geste.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Plan de salle interactif de FloCafe montrant les tables et leur occupation en direct" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Application mobile de prise de commande</h3>
      <p>Prenez les commandes à table depuis n'importe quel smartphone ou tablette sur le réseau local via le port <code>3003</code>. Les serveurs parcourent la carte, choisissent variantes et suppléments, ajoutent des notes et envoient les bons directement en cuisine.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Application mobile serveur FloCafe pour la prise de commande à table" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Partage d'addition et multi-paiements</h3>
      <p>Partagez l'addition à parts égales ou par articles en notes distinctes, et combinez espèces, carte, moyens de paiement personnalisés et points de fidélité sur une même commande avec calcul automatique du solde et du rendu.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Fenêtre de partage d'addition dans FloCafe répartissant une note entre plusieurs convives" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Boîte de réception des commandes en ligne et QR</h3>
      <p>Recevez les commandes par QR code à table ou sur votre propre domaine via la <a href="../../gateway/README.md">passerelle de commande</a> open source. Vérifiez les commandes et demandes d'assistance ou d'addition, modifiez ou acceptez dans la caisse et proposez le paiement en ligne optionnel ou des liens et QR à confirmation manuelle (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Guide de la passerelle de commande &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Boîte de réception des commandes en ligne et QR de FloCafe avec alertes d'appel serveur" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tableau de bord, services et rapports Z</h3>
      <p>Suivez le chiffre d'affaires quotidien, mensuel ou sur période, les meilleures ventes et la répartition des paiements. Clôturez caisse par service ou en fin de journée avec rapports Z imprimés ou sur WhatsApp et exports comptables XLSX, CSV et PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Référence d'export des ventes &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Tableau de bord des ventes FloCafe avec indicateurs, clôture de journée et exports comptables" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Ingrédients, recettes et suivi des stocks</h3>
      <p>Suivez vos matières premières avec seuils d'alerte, liez recettes et portions aux produits et variantes pour la déduction automatique à la vente, et consignez livraisons, pertes et ajustements manuels.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Gestion de stock FloCafe avec ingrédients, coûts unitaires et historique des mouvements" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Impression thermique de tickets et bons cuisine</h3>
      <p>Imprimez tickets clients, factures fiscales, rapports Z et bons cuisine sur imprimantes thermiques ou matricielles 58 mm et 80 mm en USB, réseau local TCP, file système et WebUSB, avec tickets bilingues, logos, rendu raster et modèles personnalisables.</p>
      <p><a href="https://flopos.com/documentation/printers">Guide des imprimantes &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Interface de test d'impression thermique FloCafe pour tickets 58 mm et 80 mm et bons cuisine" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Également inclus

- **Architecture hors ligne et Mode Hors ligne :** Base SQLite locale avec migrations automatiques, sécurité fail-closed et interrupteur Mode Hors ligne coupant toute connexion externe optionnelle tout en maintenant le réseau local actif.
- **Tableau de suivi client (`/customer-display`) :** Second écran LAN appairé par jeton affichant en direct les commandes en préparation et prêtes.
- **Mode Démo et visite guidée :** Environnement de formation isolé ([Mode Démo](../../docs/architecture/demo-mode.md)) avec café d'exemple ou copie de votre carte et imprimante virtuelle, complété par une visite guidée interactive.
- **Assistant IA optionnel :** Désactivé par défaut ; compatible avec OpenRouter, endpoints HTTPS compatibles OpenAI ou modèles LAN locaux pour rédiger des propositions révisables et annulables sur le catalogue et les textes, sans aucun accès aux paiements, remboursements ou rôles. Voir [Assistant IA](../../docs/architecture/ai-assistant.md).
- **Rapports mobiles FloConnect :** Appairage du téléphone du gérant par QR code ou code de vérification pour consulter les rapports en direct chiffrés de bout en bout (`AES-256-GCM`). Voir [Protocole FloConnect](../../docs/reference/connect-protocol.md).
- **Sauvegardes unifiées et menu PDF par QR :** Instantanés automatiques avant migration, copies locales de sécurité, sauvegardes planifiées Google Drive et Dropbox et publication de menu PDF QR sur Google Drive.
- **Reçus et automatisations WhatsApp :** Envoi de tickets numériques, rapport Z quotidien automatique au propriétaire et relances clients encadrées par plages silencieuses, plafonds hebdomadaires et désinscription automatique.
- **HTTPS sécurisé sur le réseau local :** Autorité de certification locale intégrée et page de confiance guidée (`/trust`) pour activer WebUSB depuis un navigateur sur le LAN sans proxy externe.
- **Rôles, permissions et journal d'audit :** Rôles Propriétaire, Gérant, Caissier, Serveur et Chef avec matrice de permissions personnalisable, code PIN maître, changement rapide par PIN et journal d'audit complet.
- **Multi-comptoirs, commandes programmées et dépenses :** Postes de prise de commande et d'encaissement distincts sur LAN, commandes planifiées, suivi des dépenses, CRM fidélité, thème sombre avec couleurs d'accentuation et API d'intégration locale avec webhooks.
- **Prêt pour l'international :** 32 langues d'interface (dont arabe, persan et ourdou en RTL), 245 profils pays, 153 devises, packs fiscaux signés purement déclaratifs et moteur fiscal manuel.

## État du projet

FloCafe est activement développé et utilisé dans de véritables établissements. La fiabilité des données et des mises à jour est prioritaire grâce aux migrations explicites, aux sauvegardes automatiques avant migration et aux outils de restauration. Certains contrats internes continuent d'évoluer.

## Hors ligne par conception

Le fonctionnement principal de la caisse et les données locales restent hors ligne. La prise de commande, l'encaissement, le KDS, les stocks et l'impression ne dépendent ni d'Internet ni de services cloud.

- **Emplacement des données :** La base SQLite et les sauvegardes locales résident dans le répertoire de données utilisateur du système, séparé des binaires installés. Les mises à jour courantes ne les effacent pas. Créez une sauvegarde manuelle avant toute réinstallation, migration de poste ou changement de canal.
- **Sauvegardes avant migration :** FloCafe crée automatiquement une sauvegarde horodatée avant toute migration de schéma.
- **Services réseau optionnels :** Google Drive, Dropbox, WhatsApp, la passerelle de commande en ligne, FloConnect, l'assistant IA et les rapports cloud ne communiquent sur le réseau que lorsqu'ils sont configurés et activés par le propriétaire.

## Langues et prise en charge régionale

FloCafe inclut 32 langues d'interface (avec prise en charge RTL pour l'arabe, le persan et l'ourdou). La langue d'affichage est indépendante du pays, de la devise et des règles fiscales. Consultez le [guide d'internationalisation et de traduction](../../docs/architecture/internationalization.md).

FloCafe embarque 245 profils pays couvrant 153 devises avec formats locaux et fuseaux horaires configurables. Le tableau complet figure dans [README.md](../../README.md#languages-and-regional-support).

## Fiscalité

FloCafe dispose d'un moteur de calcul fiscal générique et prend en charge des packs fiscaux régionaux signés et versionnés (données uniquement), ainsi que des règles fiscales manuelles locales.

> **Avertissement :** FloCafe est un logiciel, pas un conseil juridique ou fiscal. Les packs fiscaux et outils de configuration ne certifient pas à eux seuls la conformité réglementaire locale ; chaque exploitant reste responsable de vérifier les obligations applicables à son activité.

Voir le [guide développeur des packs fiscaux](../../docs/reference/tax-packs.md).

## Développement

Le développement local requiert Node.js 22.22.2 ou ultérieur :

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` libère les ports de développement, compile le frontend statique et le backend TypeScript puis lance Electron. Autres commandes utiles : `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` et `npm run docs:check`.

### Architecture

```text
Processus principal Electron
├── API Express, interface caisse statique et WebSocket  :3001 (+ HTTPS LAN optionnel)
├── Serveur autonome d'écran cuisine (KDS)               :3002 (+ HTTPS LAN optionnel)
├── Serveur proxy de l'application serveur               :3003 (+ HTTPS LAN optionnel)
├── SQLite, migrations, impression et services optionnels
└── Connecteurs sortants (passerelle de commande et FloConnect, désactivés par défaut)
                 ↕ HTTP et WebSocket
Renderer Next.js 16 / React 19
└── Export statique (bureau), état client Zustand et 32 langues
```

La passerelle de commande autonome se trouve dans [`gateway/`](../../gateway/README.md) et le noyau d'impression pur partagé dans [`shared/print/`](../../shared/print/README.md). Consultez [CONTRIBUTING.md](../../CONTRIBUTING.md) pour les conventions de développement et de test.

## Contribuer

Les contributions sont les bienvenues. Consultez [CONTRIBUTING.md](../../CONTRIBUTING.md) avant de commencer :

- **Corrections ciblées, améliorations de documentation et tests** peuvent être engagés librement.
- **Nouvelles fonctionnalités, évolutions de schéma de base et refontes d'architecture** nécessitent un échange préalable avec les mainteneurs.

## Aide et documentation

- **Index de la documentation :** [docs/README.md](../../docs/README.md)
- **Guide des imprimantes :** [docs/printers.md](../../docs/printers.md)
- **Installation et support Linux :** [docs/linux.md](../../docs/linux.md)
- **Internationalisation et traductions :** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Mode Démo :** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Passerelle de commande en ligne :** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Paiements en ligne :** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Sauvegardes Google Drive et Dropbox :** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Signalement de bugs et suggestions :** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Questions générales et idées :** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Licence

FloCafe est un logiciel open source publié sous [licence MIT](../../LICENSE).
