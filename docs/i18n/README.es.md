<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <strong>Español</strong> ·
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
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>La interfaz de la app está disponible en <a href="../../docs/architecture/internationalization.md">32 idiomas</a> en escritorio y web.</sub></p>
  <p><strong>Punto de venta gratuito, de código abierto y diseñado para funcionar sin conexión para cafeterías, restaurantes y pequeñas cocinas.</strong></p>
  <p>
    <a href="https://flopos.com">Sitio web</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Descargar</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Informar un error</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Última versión"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Descargas totales"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Licencia MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS y Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Estado de CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Pantalla principal de FloCafe mostrando el menú, la barra lateral de navegación, el estado del turno abierto y un pedido activo en mesa" width="100%">
</p>

FloCafe se ejecuta directamente en el ordenador del negocio. Los pedidos, clientes, recibos, inventario y copias de seguridad se guardan en una base de datos SQLite local, por lo que el cobro en mostrador, las pantallas de cocina y la impresión siguen funcionando sin conexión a Internet. No se necesita una cuenta en la nube para el uso principal del TPV. Las funciones de red opcionales - como copias de seguridad en Google Drive y Dropbox, recibos y automatizaciones por WhatsApp, pedidos en línea mediante QR en mesa, informes en vivo con FloConnect, asistente de IA opcional e informes en la nube - permanecen desactivadas hasta que se habilitan explícitamente.

## Obtener FloCafe

Descarga el instalador más reciente desde [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) o instala la aplicación desde la tienda de tu plataforma:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Descargar en la Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Descargar en Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Instalar desde Snap Store">
  </a>
</p>

Las versiones incluyen instaladores para Windows, DMG para macOS y paquetes AppImage, `.deb`, `.rpm` y Snap para Linux. Consulta la [guía de instalación y soporte de Linux](../../docs/linux.md) para ver detalles de paquetes, actualizaciones, FUSE, permisos de impresión y comportamiento en la bandeja del sistema.

### Requisitos del sistema

| Requisito | Mínimo |
| --- | --- |
| Sistema operativo | Windows 10+, macOS 12+ o una distribución Linux compatible actual - solo 64 bits (x64 o arm64) |
| Memoria | 4 GB de RAM |
| Almacenamiento | 500 MB libres, además de espacio para copias de seguridad locales |

Node.js solo es necesario para desarrollar FloCafe, no para ejecutar una versión empaquetada.

FloCafe no publica instaladores de 32 bits. Un equipo que solo pueda ejecutar un sistema de 32 bits puede usarse igualmente desde un navegador ligero en la red local (LAN), sin instalar la aplicación de escritorio:

- **Terminal adicional o pantalla auxiliar:** abre la aplicación de camareros (Server App) o el TPV web servidos por LAN.
- **Estación KDS:** abre la URL de KDS que aparece en el cuadro Acerca de (macOS: menú de la aplicación; Windows y Linux: **Ayuda**). KDS se sirve en su propio puerto LAN, configurable con `KDS_PORT`.
- **Pantalla de pedidos para clientes:** vincula una segunda pantalla en `/customer-display` para mostrar en tiempo real los pedidos en preparación y listos para retirar.

<details>
<summary>Desinstalar una compilación de descarga directa</summary>

Las instalaciones de App Store y Microsoft Store deben desinstalarse desde la tienda correspondiente o desde el sistema operativo.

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

Ambos scripts preguntan si deseas conservar los datos de la aplicación. No elijas la opción de borrado de datos a menos que quieras eliminar la base de datos local y las copias de seguridad.

</details>

## Funciones principales

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>TPV de mostrador ágil</h3>
      <p>Cobro táctil y con atajos de teclado pensado para horas pico. Filtra categorías, alterna entre salón, para llevar, entrega y pedidos en línea, deja pedidos en espera, usa la vista inicial por mesas opcional y cobra en efectivo o tarjeta al instante.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Guía de inicio &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Flujo de cobro en mostrador de FloCafe con selección de productos y pago en efectivo" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Variantes, modificadores y cantidades de extras</h3>
      <p>Personaliza cada bebida o plato con variantes de tamaño, grupos de modificadores obligatorios u opcionales, cantidades por complemento (leches, shots extra, jarabes), ajuste manual de precio e instrucciones para cocina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Selector de variantes y modificadores de FloCafe eligiendo tamaño, leche de avena y shot extra" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Pantalla de cocina en tiempo real (KDS)</h3>
      <p>Coordina cocina y barra con un tablero digital independiente en la LAN. Arrastra comandas de en espera a preparación y listo en vista Kanban o por pestañas, enruta por estación o categoría, controla tiempos y reproduce alertas sonoras.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Guía de pantalla de cocina &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Tablero Kanban de la pantalla de cocina (KDS) de FloCafe siguiendo comandas por etapa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Mesas visuales y plano interactivo</h3>
      <p>Diseña varios salones y zonas arrastrando mesas sobre el plano. Controla mesas libres, ocupadas y reservadas, consulta el tiempo de estancia, traslada pedidos entre mesas y abre la cuenta con un toque.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Plano interactivo de mesas en FloCafe con ocupación en vivo" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Aplicación móvil para camareros</h3>
      <p>Toma pedidos junto a la mesa desde cualquier teléfono o tableta por LAN en el puerto <code>3003</code>. El personal selecciona productos, aplica variantes y modificadores, añade notas y envía la comanda directo a cocina.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Aplicación móvil para camareros de FloCafe tomando pedidos en mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Pagos divididos y múltiples medios de pago</h3>
      <p>Divide cuentas en partes iguales o por artículos en cuentas separadas, y combina efectivo, tarjeta, métodos personalizados y canje de puntos de fidelidad en un mismo pedido con cálculo automático de saldo y cambio.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Ventana de pago dividido en FloCafe repartiendo la cuenta entre varios comensales" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Bandeja de pedidos en línea y QR en mesa</h3>
      <p>Recibe pedidos desde códigos QR en mesa o desde tu propio dominio usando la <a href="../../gateway/README.md">pasarela de pedidos</a> de código abierto. Revisa pedidos y avisos de camarero o cuenta, edita o acepta hacia el TPV y ofrece pagos en línea opcionales o enlaces y QR de confirmación manual (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Guía de la pasarela de pedidos &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Bandeja de pedidos en línea y QR en mesa de FloCafe mostrando pedidos entrantes y avisos de mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Panel de ventas, turnos y cierres Z</h3>
      <p>Consulta ingresos diarios, mensuales o por rango, productos más vendidos y desglose por medio de pago. Gestiona cierres de caja por turno o por día con informes Z impresos o por WhatsApp y exportaciones contables en XLSX, CSV y PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Referencia de exportación diaria &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Panel de ventas de FloCafe con métricas de ingresos, gráficos y controles de cierre y exportación" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Insumos, recetas y control de inventario</h3>
      <p>Controla ingredientes y suministros con alertas de stock bajo, asocia recetas y multiplicadores por variante para descontar inventario automáticamente al vender, y registra entradas, mermas y ajustes manuales.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Gestión de inventario en FloCafe con insumos, costes unitarios y registro de movimientos" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Impresión térmica de recibos y comandas</h3>
      <p>Imprime recibos, facturas fiscales, cierres Z y comandas en impresoras térmicas o de impacto de 58 mm y 80 mm por USB, red local TCP, colas del sistema y WebUSB, con diseños bilingües, logotipos, renderizado raster y plantillas personalizables.</p>
      <p><a href="https://flopos.com/documentation/printers">Guía de impresoras &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Página de prueba de impresora térmica en FloCafe para recibos y comandas de 58 mm y 80 mm" width="100%">
      </picture>
    </td>
  </tr>
</table>

### También incluido

- **Arquitectura sin conexión y Modo sin conexión:** SQLite local con migraciones automáticas, protección fail-closed y un interruptor de Modo sin conexión que detiene cualquier conexión externa opcional sin afectar a los dispositivos de la LAN.
- **Pantalla de pedidos para clientes (`/customer-display`):** Segunda pantalla en la red local emparejada por token para mostrar pedidos En preparación y Listos para retirar.
- **Modo Demo y visita guiada:** Entorno aislado de capacitación ([Modo Demo](../../docs/architecture/demo-mode.md)) con cafetería de ejemplo o copia de tu menú e impresora virtual, junto con una visita guiada interactiva y lista de inicio rápido.
- **Asistente de IA opcional:** Desactivado por defecto; admite OpenRouter, endpoints HTTPS compatibles con OpenAI o modelos locales en LAN para proponer textos y cambios de catálogo revisables y reversibles, sin acceso a pagos, reembolsos ni permisos. Ver [Asistente de IA](../../docs/architecture/ai-assistant.md).
- **Informes móviles FloConnect:** Empareja el teléfono del propietario mediante QR o código de verificación para consultar informes en vivo cifrados de extremo a extremo (`AES-256-GCM`). Ver [Protocolo FloConnect](../../docs/reference/connect-protocol.md).
- **Copias de seguridad unificadas y menú QR en PDF:** Instantáneas automáticas previas a migraciones, copias locales de seguridad, copias programadas en Google Drive y Dropbox, y publicación de menú QR en PDF en Google Drive.
- **Recibos y automatizaciones de WhatsApp:** Envío de comprobantes, informe Z automático al cierre del día para el propietario y mensajes automatizados con horarios silenciosos, límites semanales y baja automática.
- **HTTPS seguro en LAN:** Autoridad certificadora local integrada y asistente de confianza (`/trust`) para habilitar WebUSB en navegadores de red local sin proxy externo.
- **Roles, permisos y auditoría:** Roles de Propietario, Gerente, Cajero, Camarero y Chef con permisos configurables, PIN maestro, cambio rápido por PIN e historial completo de auditoría.
- **Múltiples mostradores, pedidos programados y gastos:** Cajas y terminales de toma de pedido separados en LAN, pedidos programados, registro de gastos, CRM con fidelidad, modo oscuro con colores de acento y API local de integraciones con webhooks.
- **Soporte global y paquetes fiscales firmados:** 32 idiomas de interfaz (incluidos árabe, persa y urdu con RTL), 245 perfiles de país, 153 monedas, paquetes fiscales de datos firmados y motor manual de impuestos.

## Estado del proyecto

FloCafe se desarrolla de forma activa y ya se utiliza en negocios reales. La integridad de los datos y la seguridad de las actualizaciones se cuidan mediante migraciones explícitas, copias de seguridad previas a cada migración y herramientas de recuperación. Algunos contratos internos e interfaces de integración siguen evolucionando.

## Diseño sin conexión por principio

La operación principal del punto de venta y los datos locales funcionan sin Internet. La toma de pedidos, facturación, coordinación de KDS, inventario e impresión no dependen de servicios externos.

- **Ubicación de los datos:** La base de datos SQLite y las copias locales se guardan en el directorio de datos de usuario del sistema operativo, separados de los binarios instalados. Las actualizaciones normales no los eliminan. Crea una copia manual antes de reinstalar, cambiar de equipo o cambiar de canal de distribución.
- **Copias previas a migraciones:** FloCafe crea automáticamente una copia de seguridad con marca de tiempo antes de ejecutar migraciones de esquema.
- **Funciones de red opcionales:** Google Drive, Dropbox, WhatsApp, la pasarela de pedidos en línea, FloConnect, el asistente de IA y los informes en la nube solo se comunican por red cuando el propietario los configura y activa explícitamente.

## Idiomas y soporte regional

FloCafe incluye traducciones de interfaz para 32 idiomas (incluyendo soporte RTL para árabe, persa y urdu). El idioma de la interfaz es independiente del país, la moneda y los impuestos del negocio. Consulta la [guía de internacionalización y traducciones](../../docs/architecture/internationalization.md) para contribuir traducciones o añadir nuevos idiomas.

FloCafe incluye 245 perfiles de país que cubren 153 monedas, con formato local de teléfonos, números y zonas horarias configurables. La lista completa de perfiles se encuentra en [README.md](../../README.md#languages-and-regional-support).

## Soporte fiscal

FloCafe incluye un motor genérico de cálculo fiscal y admite paquetes fiscales regionales firmados y versionados (solo datos) para reglas, categorías y redondeos, además de reglas manuales locales.

> **Aviso:** FloCafe es software, no asesoramiento legal ni fiscal. Los paquetes fiscales y herramientas de configuración no certifican por sí solos el cumplimiento normativo local; cada negocio es responsable de verificar los requisitos que le aplican.

Consulta la [guía de paquetes fiscales](../../docs/reference/tax-packs.md) para más detalles.

## Desarrollo

Para configurar un entorno local de desarrollo se requiere Node.js 22.22.2 o posterior:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` libera puertos ocupados, compila el frontend estático y el backend TypeScript y abre Electron. Otros comandos útiles: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` y `npm run docs:check`.

### Arquitectura

```text
Proceso principal de Electron
├── API Express, interfaz POS estática y WebSocket  :3001 (+ HTTPS LAN opcional)
├── Servidor independiente de pantalla de cocina    :3002 (+ HTTPS LAN opcional)
├── Proxy de aplicación de camareros                :3003 (+ HTTPS LAN opcional)
├── Base de datos SQLite, migraciones, impresión y servicios opcionales
└── Conectores salientes (pasarela de pedidos y FloConnect, desactivados por defecto)
                 ↕ HTTP y WebSocket
Renderer Next.js 16 / React 19
└── Exportación estática (escritorio), estado cliente Zustand y 32 idiomas
```

La pasarela de pedidos independiente vive en [`gateway/`](../../gateway/README.md) y el núcleo puro de impresión compartido en [`shared/print/`](../../shared/print/README.md). Consulta [CONTRIBUTING.md](../../CONTRIBUTING.md) para el flujo de desarrollo y pruebas.

## Contribuir

Las contribuciones son bienvenidas. Revisa [CONTRIBUTING.md](../../CONTRIBUTING.md) antes de empezar:

- **Correcciones pequeñas, mejoras de documentación y pruebas enfocadas** pueden iniciarse libremente.
- **Nuevas funciones, cambios de esquema de base de datos y refactorizaciones de arquitectura** requieren discusión previa con los mantenedores.

## Ayuda y documentación

- **Índice de documentación:** [docs/README.md](../../docs/README.md)
- **Guía de impresoras y diagnóstico:** [docs/printers.md](../../docs/printers.md)
- **Instalación y soporte en Linux:** [docs/linux.md](../../docs/linux.md)
- **Internacionalización y traducciones:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Modo Demo:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Pasarela de pedidos en línea:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Pagos en línea:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Copias de seguridad en Google Drive y Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Errores y propuestas:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Preguntas e ideas:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Licencia

FloCafe es software de código abierto bajo la [Licencia MIT](../../LICENSE).
