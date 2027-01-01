<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <strong>Português</strong> ·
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
  <p><sub>A interface do app oferece suporte a <a href="../../docs/architecture/internationalization.md">32 idiomas</a> no desktop e na web.</sub></p>
  <p><strong>Ponto de venda gratuito, de código aberto e offline-first para cafés, restaurantes e pequenas cozinhas.</strong></p>
  <p>
    <a href="https://flopos.com">Site</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Baixar</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Relatar um erro</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Última versão"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Downloads totais"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Licença MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS e Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Status do CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Tela do FloCafe PDV mostrando cardápio, barra lateral de navegação, turno aberto e um pedido ativo no salão" width="100%">
</p>

O FloCafe roda diretamente no computador do estabelecimento. Pedidos, clientes, recibos, estoque e backups ficam em um banco de dados SQLite local, permitindo que o atendimento no balcão, as telas de cozinha e a impressão continuem operando sem acesso à internet. Nenhuma conta na nuvem é necessária para o uso principal do PDV. Recursos opcionais de rede - como backups no Google Drive e Dropbox, envio de recibos e automações via WhatsApp, pedidos online e por QR na mesa, relatórios ao vivo com FloConnect, assistente de IA opcional e relatórios em nuvem - ficam desativados até serem habilitados explicitamente.

## Obter o FloCafe

Baixe o instalador mais recente em [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) ou instale pela loja de aplicativos da sua plataforma:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Baixar na Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Baixar na Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Instalar pela Snap Store">
  </a>
</p>

Os lançamentos incluem instaladores para Windows, DMGs para macOS e pacotes AppImage, `.deb`, `.rpm` e Snap para Linux. Consulte o [guia de instalação e suporte no Linux](../../docs/linux.md) para detalhes sobre pacotes, atualizações, FUSE, permissões de impressão e ícone na bandeja.

### Requisitos do sistema

| Requisito | Mínimo |
| --- | --- |
| Sistema operacional | Windows 10+, macOS 12+ ou distribuição Linux atual com suporte - somente 64 bits (x64 ou arm64) |
| Memória | 4 GB de RAM |
| Armazenamento | 500 MB livres, além de espaço para backups locais |

Node.js é necessário apenas para desenvolver o FloCafe, não para executar uma versão empacotada.

O FloCafe não publica instaladores de 32 bits. Um terminal limitado a 32 bits ainda pode ser usado por um navegador leve na rede local (LAN), sem instalar o aplicativo desktop:

- **Terminal adicional ou tela auxiliar:** abra o app de garçons (Server App) ou o PDV no navegador pela LAN.
- **Estação KDS:** abra o endereço de KDS exibido na janela Sobre (macOS: menu do aplicativo; Windows e Linux: **Ajuda**). O KDS funciona em sua própria porta LAN, configurável por `KDS_PORT`.
- **Painel de pedidos para clientes:** pareie uma segunda tela em `/customer-display` para exibir pedidos em preparo e prontos para retirada.

<details>
<summary>Desinstalar uma versão de download direto</summary>

Instalações da App Store e da Microsoft Store devem ser removidas pela respectiva loja ou pelo sistema operacional.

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

Ambos os scripts perguntam se você deseja manter os dados do aplicativo. Não selecione a remoção de dados se quiser preservar o banco local e os backups.

</details>

## Principais recursos

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>PDV de balcão rápido</h3>
      <p>Checkout otimizado para toque e teclado nos horários de pico. Filtre categorias, alterne entre salão, retirada, entrega e online, pause carrinhos, use a visualização inicial por mesas opcional e feche pagamentos em dinheiro ou cartão rapidamente.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Guia de início rápido &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Fluxo de checkout do FloCafe com seleção de itens e confirmação de pagamento em dinheiro" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Variantes, modificadores e quantidades de adicionais</h3>
      <p>Personalize cada bebida e prato com variantes de tamanho, grupos obrigatórios ou opcionais, quantidades por adicional (tipos de leite, doses extras, xaropes), ajuste de preço por item e observações para a cozinha.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Seletor de variantes e modificadores no FloCafe escolhendo tamanho, leite de aveia e dose extra" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tela de cozinha em tempo real (KDS)</h3>
      <p>Mantenha cozinha e baristas sincronizados em um painel digital na rede local. Mova pedidos entre aguardando, em preparo e pronto no modo Kanban ou abas, roteie por estação ou categoria, acompanhe tempos e ative alertas sonoros.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Guia do KDS &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Quadro Kanban do KDS do FloCafe acompanhando pedidos em cada etapa de preparo" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Mesas visuais e planta interativa</h3>
      <p>Organize múltiplos andares e ambientes arrastando mesas no mapa. Acompanhe mesas livres, ocupadas e reservadas, monitore o tempo de permanência, transfira pedidos entre mesas e abra contas com um toque.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Planta interativa de mesas do FloCafe mostrando ocupação em tempo real" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>App móvel para garçons</h3>
      <p>Anote pedidos direto na mesa em qualquer smartphone ou tablet pela LAN na porta <code>3003</code>. Garçons navegam pelo cardápio, aplicam variantes e adicionais, inserem observações e enviam comandas para a cozinha.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Aplicativo móvel de garçons do FloCafe registrando pedidos na mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Divisão de contas e múltiplos pagamentos</h3>
      <p>Divida a conta igualmente entre clientes ou por itens em comandas separadas, combinando dinheiro, cartão, métodos personalizados e resgate de pontos de fidelidade com cálculo automático de saldo e troco.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Tela de pagamento dividido do FloCafe calculando parcelas iguais entre clientes" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Pedidos online e QR code na mesa</h3>
      <p>Receba pedidos por QR code na mesa ou no seu próprio domínio usando o <a href="../../gateway/README.md">gateway de pedidos</a> de código aberto. Revise pedidos e chamados de garçom ou conta, edite ou aceite no PDV e ofereça pagamento online opcional ou links e QR de confirmação manual (PIX, UPI, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Guia do gateway de pedidos &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Caixa de entrada de pedidos online e QR na mesa do FloCafe com chamados de mesa" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Painel de vendas, turnos e relatórios Z</h3>
      <p>Acompanhe faturamento diário, mensal ou por período, itens mais vendidos e distribuição por meio de pagamento. Faça fechamento de caixa por turno ou do dia com relatório Z impresso ou no WhatsApp e exportação contábil em XLSX, CSV e PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Referência de exportação diária &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Painel de vendas do FloCafe com indicadores de faturamento, fechamento de caixa e exportação" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Insumos, fichas técnicas e estoque</h3>
      <p>Gerencie ingredientes com alertas de estoque baixo, vincule receitas e multiplicadores de porção a produtos e variantes para baixa automática nas vendas, e registre entregas, perdas e ajustes manuais.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Controle de estoque e insumos do FloCafe com custos unitários e histórico de movimentações" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Impressão térmica de recibos e comandas</h3>
      <p>Imprima recibos, notas fiscais, relatórios Z e comandas em impressoras térmicas ou matriciais de 58 mm e 80 mm via USB, rede local TCP, fila do sistema e WebUSB, com recibos bilíngues, logotipos, modo raster e modelos personalizáveis.</p>
      <p><a href="https://flopos.com/documentation/printers">Guia de impressoras &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Tela de teste de impressão térmica do FloCafe para recibos e comandas de 58 mm e 80 mm" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Também incluso

- **Arquitetura offline-first e Modo Offline:** SQLite local com migrações automáticas, proteção fail-closed e chave de Modo Offline que interrompe todas as conexões externas opcionais mantendo os dispositivos LAN operando.
- **Painel de pedidos para clientes (`/customer-display`):** Segunda tela na LAN pareada por token, exibindo em tempo real os pedidos em preparo e prontos para retirada.
- **Modo Demo e tour guiado:** Ambiente isolado de treinamento ([Modo Demo](../../docs/architecture/demo-mode.md)) com cafeteria de exemplo ou cópia do cardápio e impressora virtual, além de tour interativo e checklist inicial.
- **Assistente de IA opcional:** Desativado por padrão; suporta OpenRouter, endpoints HTTPS compatíveis com OpenAI ou modelos locais na LAN para gerar propostas revisáveis e reversíveis de cardápio e textos, sem acesso a pagamentos, estornos ou perfis de equipe. Veja [Assistente de IA](../../docs/architecture/ai-assistant.md).
- **Relatórios móveis FloConnect:** Pareie o celular do proprietário por QR code ou código de verificação para acompanhar relatórios ao vivo com criptografia ponta a ponta (`AES-256-GCM`). Veja [Protocolo FloConnect](../../docs/reference/connect-protocol.md).
- **Backups unificados e cardápio QR em PDF:** Snapshots automáticos antes de migrações, cópias locais de segurança, backups agendados no Google Drive e Dropbox e publicação de cardápio QR em PDF no Google Drive.
- **Recibos e automações no WhatsApp:** Envio de recibos digitais, relatório Z diário automático para o proprietário e campanhas configuráveis com horário silencioso, limite semanal e descadastro automático.
- **HTTPS local seguro:** CA local integrada e assistente de confiança (`/trust`) para permitir WebUSB em navegadores na rede local sem proxy externo.
- **Perfis, permissões e auditoria:** Perfis de Proprietário, Gerente, Caixa, Garçom e Cozinheiro com permissões ajustáveis, PIN mestre, troca rápida por PIN e log completo de auditoria.
- **Múltiplos balcões, pedidos agendados e despesas:** Terminais separados de pedido e caixa na LAN, pedidos agendados, controle de despesas, CRM e pontos de fidelidade, modo escuro com temas de cor e API local de integrações com webhooks.
- **Pronto para o mundo todo:** 32 idiomas de interface (incluindo RTL para árabe, persa e urdu), 245 perfis de países, 153 moedas, pacotes fiscais assinados somente de dados e motor manual de impostos.

## Status do projeto

O FloCafe está em desenvolvimento ativo e em uso em operações reais. A segurança dos dados e das atualizações é tratada com rigor, incluindo migrações explícitas, backups automáticos pré-migração e recuperação segura. Parte da arquitetura interna e de integração segue em evolução.

## Offline-first por definição

O núcleo do PDV e os dados locais operam sem internet. Lançamento de pedidos, pagamentos, KDS, controle de insumos e impressão de recibos não dependem de serviços externos.

- **Localização dos dados:** O banco SQLite e os backups locais ficam na pasta de dados do usuário do sistema operacional, separados dos binários do app. Atualizações padrão não os removem. Faça um backup manual antes de reinstalar, migrar de máquina ou trocar o canal de instalação.
- **Backups pré-migração:** O FloCafe cria automaticamente uma cópia com data e hora antes de aplicar migrações de esquema.
- **Recursos de rede opcionais:** Google Drive, Dropbox, WhatsApp, gateway de pedidos online, FloConnect, assistente de IA e relatórios em nuvem só acessam a rede quando configurados e ativados pelo proprietário.

## Idiomas e suporte regional

O FloCafe conta com traduções de interface para 32 idiomas (incluindo RTL para árabe, persa e urdu). O idioma da interface é independente do país, moeda e regras fiscais da loja. Veja o [guia de internacionalização e traduções](../../docs/architecture/internationalization.md).

O FloCafe inclui 245 perfis de países cobrindo 153 moedas, com formatação regional e fusos horários personalizáveis. A tabela completa está disponível em [README.md](../../README.md#languages-and-regional-support).

## Suporte fiscal

O FloCafe oferece um motor genérico de cálculo tributário e suporta pacotes fiscais regionais assinados e versionados (somente dados), além de regras fiscais manuais configuradas localmente.

> **Aviso:** O FloCafe é um software, não consultoria jurídica ou contábil. Pacotes fiscais e ferramentas de configuração não certificam conformidade legal por si só; o operador continua responsável por verificar as exigências aplicáveis ao seu negócio.

Consulte o [guia de pacotes fiscais](../../docs/reference/tax-packs.md) para detalhes.

## Desenvolvimento

O ambiente local de desenvolvimento requer Node.js 22.22.2 ou superior:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` libera portas em uso, compila o frontend estático e o backend TypeScript e inicia o Electron. Outros comandos úteis: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` e `npm run docs:check`.

### Arquitetura

```text
Processo principal do Electron
├── API Express, interface PDV estática e WebSocket  :3001 (+ HTTPS LAN opcional)
├── Servidor independente de tela de cozinha (KDS)   :3002 (+ HTTPS LAN opcional)
├── Servidor proxy do app de garçons                 :3003 (+ HTTPS LAN opcional)
├── SQLite, migrações, impressão e serviços opcionais
└── Conectores de saída (gateway de pedidos e FloConnect, desativados por padrão)
                 ↕ HTTP e WebSocket
Renderer Next.js 16 / React 19
└── Exportação estática (desktop), estado Zustand e 32 idiomas
```

O gateway de pedidos independente fica em [`gateway/`](../../gateway/README.md) e o núcleo puro de impressão compartilhado fica em [`shared/print/`](../../shared/print/README.md). Consulte [CONTRIBUTING.md](../../CONTRIBUTING.md) para padrões de código e testes.

## Contribuir

Contribuições são bem-vindas. Leia [CONTRIBUTING.md](../../CONTRIBUTING.md) antes de começar:

- **Correções pontuais, melhorias na documentação e testes focados** podem ser iniciados livremente.
- **Novos recursos, mudanças no esquema do banco e refatorações arquiteturais** precisam de discussão prévia com os mantenedores.

## Ajuda e documentação

- **Índice de documentação:** [docs/README.md](../../docs/README.md)
- **Guia de impressoras:** [docs/printers.md](../../docs/printers.md)
- **Instalação e suporte no Linux:** [docs/linux.md](../../docs/linux.md)
- **Internacionalização e traduções:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Modo Demo:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Gateway de pedidos online:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Pagamentos online:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Backups Google Drive e Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Relatos de bugs e sugestões:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Perguntas e ideias:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Licença

O FloCafe é software livre distribuído sob a [Licença MIT](../../LICENSE).
