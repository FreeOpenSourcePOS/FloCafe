# FloCafe documentation

`docs/` describes the current supported system: how it is put together, what contracts it holds,
and how to perform a recurring task against it. It does not preserve development history. Plans,
research notes, audits, verification transcripts, and future proposals live in issues, pull
requests, and git history.

**Current code and tests define what FloCafe does.** Existing documentation is research material,
not authority. When code and documentation disagree, the code wins and the documentation is wrong.
Before writing a behavioral claim, verify it against the code, the tests, or the configuration.

**Update the page that owns the subject.** Create a new page only when no current page owns it.
Replace stale text in place; do not append corrections, date sections, or phase notes. The authoring
rules are in [`DOCUMENTATION.md`](../DOCUMENTATION.md), and `npm run docs:check` validates the
tree.

## Start here

| Page                                                               | Read it when                                                                                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [architecture/overview.md](architecture/overview.md)               | You need the map: one process, three ports, three windows, and how they connect.                     |
| [reference/product-invariants.md](reference/product-invariants.md) | You are about to change authorization, access control, defaults, refunds, or stock. Read this first. |
| [AGENTS.md](../AGENTS.md)                                          | You are an agent working in this repository.                                                         |

## Architecture

How the system is put together and why its boundaries sit where they do.

| Page                                                                                    | Subject                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [overview.md](architecture/overview.md)                                                 | Processes, ports, the window set, the KDS WebSocket, and the Server App proxy.                                                                                                                         |
| [runtime-and-lifecycle.md](architecture/runtime-and-lifecycle.md)                       | Startup and shutdown order, the relaunch gate, and the `dev-server.js` divergence.                                                                                                                     |
| [desktop-build.md](architecture/desktop-build.md)                                       | The static-export boundary, the IPC surface, and native title-bar behaviour.                                                                                                                           |
| [frontend.md](architecture/frontend.md)                                                 | The renderer: what a screen may reach, how it reads permissions, the interface contract, and its state, printing, and locales.                                                                         |
| [data-and-migrations.md](architecture/data-and-migrations.md)                           | Database path, the migration array, the two fail-closed rules, and backups.                                                                                                                            |
| [business-time.md](architecture/business-time.md)                                       | UTC storage, business-local presentation, and day and shift boundaries.                                                                                                                                |
| [authentication-and-authorization.md](architecture/authentication-and-authorization.md) | Roles, JWT lifecycle, the route-level authorization surface, and the boundaries the product does not harden.                                                                                           |
| [printing.md](architecture/printing.md)                                                 | The print kernel, document model, language domains, renderers, transports, and printer profiles.                                                                                                       |
| [internationalization.md](architecture/internationalization.md)                         | The message catalogue, the language registry, the loader, and the derived print-label table.                                                                                                           |
| [regional-settings.md](architecture/regional-settings.md)                               | How country and currency become a regional snapshot, and who consumes it.                                                                                                                              |
| [taxation.md](architecture/taxation.md)                                                 | The single tax calculation path, category resolution, rounding, and pack activation.                                                                                                                   |
| [order-lifecycle.md](architecture/order-lifecycle.md)                                   | Held carts, order pricing, discounts, bill generation, payments, settlement, and refunds.                                                                                                              |
| [cloud-integrations.md](architecture/cloud-integrations.md)                             | The optional network features, including the integration API and webhooks, what each talks to, and how each degrades offline.                                                                          |
| [online-payments.md](architecture/online-payments.md)                                   | Hosted-checkout boundaries, provider verification, credentials, money representation and settings.                                                                                                     |
| [demo-mode.md](architecture/demo-mode.md)                                               | The training environment: how it is selected, what it switches off, its data, and its marking.                                                                                                         |
| [review-prompts.md](architecture/review-prompts.md)                                     | The store-review card and title-bar button: channels, eligibility, state, and the destination allowlist.                                                                                               |
| [revflo-nudge.md](architecture/revflo-nudge.md)                                         | The RevFlo activation button and card: activation, who sees it, thresholds, and state.                                                                                                                 |
| [ai-assistant.md](architecture/ai-assistant.md)                                         | Provider isolation, permissions, semantic tools, proposals, attachments, voice, history, local MCP server, errors and fallbacks, degraded operation, and backup exclusions for the optional assistant. |

## Reference

Contracts a caller must satisfy. Looked up, not read through.

| Page                                                                     | Subject                                                                                                                                                  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [api.md](reference/api.md)                                               | Endpoint reference for the three servers, and the KDS WebSocket contract.                                                                                |
| [connect-protocol.md](reference/connect-protocol.md)                     | The FloConnect contract between a POS, a relay server and a phone: enrollment, pairing, encrypted reports and the settings API.                          |
| [credits-protocol.md](reference/credits-protocol.md)                     | The wire contract between the POS `flo-credits` provider and the AI credits gateway: signed headers, endpoints, chat stream, error codes and validators. |
| [gateway-protocol.md](reference/gateway-protocol.md)                     | The wire contract between a POS and an ordering gateway: enrollment, frames, messages and the relay allow-list.                                          |
| [payment-providers.md](reference/payment-providers.md)                   | Generated provider coverage, integration status, currencies, countries and payment methods.                                                              |
| [product-invariants.md](reference/product-invariants.md)                 | The deliberate product rules, each with where it is enforced and how to verify it.                                                                       |
| [roles-and-permissions.md](reference/roles-and-permissions.md)           | The in-app UI capability matrix. Not the authorization reference; see the architecture page.                                                             |
| [tax-packs.md](reference/tax-packs.md)                                   | The `CountryPack` schema, the trust model, and the install path.                                                                                         |
| [merchant-print-templates.md](reference/merchant-print-templates.md)     | The merchant receipt-template wire contract, validation, and trust model.                                                                                |
| [print-templates-compliance.md](reference/print-templates-compliance.md) | The `escpos-line-template-v1` authoring contract used by signed tax packs.                                                                               |
| [daily-sales-export.md](reference/daily-sales-export.md)                 | The owner-only accounting export, its reconciliation identities, and file formats.                                                                       |
| [STYLEGUIDE.md](STYLEGUIDE.md)                                           | Tailwind v4 and shadcn/ui tokens, touch-target minimums, `tabular-nums`, RTL conventions, and `FLOCAFE_BACKGROUND_LAUNCH=1`.                             |
| [translation-terminology.md](reference/translation-terminology.md)       | Script-level contracts a translation must not violate, and POS terminology.                                                                              |

## Guides

Recurring procedures with an outcome.

| Page                                                    | Subject                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [adding-a-language.md](guides/adding-a-language.md)     | Adding a locale, from scaffolding to the verification commands.                           |
| [adding-a-tax-pack.md](guides/adding-a-tax-pack.md)     | Authoring and shipping a country tax pack.                                                |
| [code-search.md](guides/code-search.md)                 | Setting up optional local indexed code search for agents and contributors.                |
| [connecting-an-agent.md](guides/connecting-an-agent.md) | Connecting Claude Code or another agent, and building a two-way integration. |
| [hosting-the-gateway.md](guides/hosting-the-gateway.md) | Running the ordering gateway as a free hosted service, with a paid plan, or for yourself. |
| [showcase-recording.md](guides/showcase-recording.md)   | Capturing and transcoding automated visual feature showcase assets.                       |
| [testing-printers.md](guides/testing-printers.md)       | Validating a physical printer against the print pipeline.                                 |

## Maintainers

Procedures for people with release credentials.

| Page                                                 | Subject                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| [releases.md](maintainers/releases.md)               | Channels, promotion, artifact naming, and the manual pre-release checks. |
| [mac-app-store.md](maintainers/mac-app-store.md)     | The Mac App Store workflow, its secrets, and its release notes.          |
| [upgrade-testing.md](maintainers/upgrade-testing.md) | What an upgrade test proves, and the platforms CI cannot cover.          |

## Architecture decisions

Choices made once, with consequences that outlive the change. Each records the alternative that
was rejected, so a future reader does not re-open a settled question.

| Decision                                                                                                                                       | Subject                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [0001-offline-first-core.md](decisions/0001-offline-first-core.md)                                                                             | Core POS operation is offline-first; network features are optional and fail gracefully.                                            |
| [0002-backend-authoritative-security-and-tax.md](decisions/0002-backend-authoritative-security-and-tax.md)                                     | The renderer never decides authorization, payment, or tax.                                                                         |
| [0003-desktop-static-export.md](decisions/0003-desktop-static-export.md)                                                                       | The desktop build is a static export served by Express, with no Next.js server runtime.                                            |
| [0004-data-only-tax-packs.md](decisions/0004-data-only-tax-packs.md)                                                                           | Country tax packs are data, never executable plugins.                                                                              |
| [0005-owner-configurable-permissions-with-fixed-context-policy.md](decisions/0005-owner-configurable-permissions-with-fixed-context-policy.md) | Permissions are owner-configurable; sensitive context-policy checks are not.                                                       |
| [0006-ai-tool-execution.md](decisions/0006-ai-tool-execution.md)                                                                               | AI tools run through one registry and executor; financial and destructive actions are prepare-only.                                |
| [0007-ai-provider-and-capability-model.md](decisions/0007-ai-provider-and-capability-model.md)                                                 | Saved providers, one assignment per capability, owner consent per provider, keys in a vault, typed errors and consented fallbacks. |
| [0008-mcp-writes.md](decisions/0008-mcp-writes.md) | Outside agents may change the store through its own API; a person decides on anything sensitive. |

## Operator guides

These sit at flat paths under `docs/` because they are referenced from outside this tree:
[`README.md`](../README.md), the localized READMEs under `docs/i18n/`, a merchant-visible string in
the translation files, and the Linux packaging metadata. Do not move them without a coordinated
change to those references.

| Page                                           | Audience                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| [printers.md](printers.md)                     | Merchants and support: connecting a printer and diagnosing the queue.        |
| [linux.md](linux.md)                           | Merchants and support: Linux packages, printing permissions, and the tray.   |
| [google-drive-setup.md](google-drive-setup.md) | Maintainers: provisioning the optional Drive backup OAuth client.            |
| [dropbox-setup.md](dropbox-setup.md)           | Maintainers: provisioning the App Folder scoped Dropbox backup OAuth client. |

## Localized READMEs

The root [`README.md`](../README.md) is English. Translated project overviews live under
`docs/i18n/` so the repository root stays uncluttered. FloCafe's desktop and web UI supports 32
languages; see [architecture/internationalization.md](architecture/internationalization.md).

| Language                        | File                                         |
| ------------------------------- | -------------------------------------------- |
| Arabic (`ar`)                   | [i18n/README.ar.md](i18n/README.ar.md)       |
| Bengali (`bn`)                  | [i18n/README.bn.md](i18n/README.bn.md)       |
| German (`de`)                   | [i18n/README.de.md](i18n/README.de.md)       |
| Spanish (`es`)                  | [i18n/README.es.md](i18n/README.es.md)       |
| Filipino (`fil`)                | [i18n/README.fil.md](i18n/README.fil.md)     |
| French (`fr`)                   | [i18n/README.fr.md](i18n/README.fr.md)       |
| Hindi (`hi`)                    | [i18n/README.hi.md](i18n/README.hi.md)       |
| Indonesian (`id`)               | [i18n/README.id.md](i18n/README.id.md)       |
| Italian (`it`)                  | [i18n/README.it.md](i18n/README.it.md)       |
| Japanese (`ja`)                 | [i18n/README.ja.md](i18n/README.ja.md)       |
| Korean (`ko`)                   | [i18n/README.ko.md](i18n/README.ko.md)       |
| Portuguese - Brazil (`pt`)      | [i18n/README.pt.md](i18n/README.pt.md)       |
| Russian (`ru`)                  | [i18n/README.ru.md](i18n/README.ru.md)       |
| Thai (`th`)                     | [i18n/README.th.md](i18n/README.th.md)       |
| Turkish (`tr`)                  | [i18n/README.tr.md](i18n/README.tr.md)       |
| Urdu (`ur`)                     | [i18n/README.ur.md](i18n/README.ur.md)       |
| Vietnamese (`vi`)               | [i18n/README.vi.md](i18n/README.vi.md)       |
| Chinese - Simplified (`zh-CN`)  | [i18n/README.zh-CN.md](i18n/README.zh-CN.md) |
| Chinese - Traditional (`zh-TW`) | [i18n/README.zh-TW.md](i18n/README.zh-TW.md) |

## Other repository assets

- [`images/flo-cafe-pos.webp`](images/flo-cafe-pos.webp): the POS screenshot used in `README.md`,
  `docs/i18n/README.<lang>.md`, and the Linux AppStream metadata. Do not move it.
- [`assets/showcase/`](assets/showcase/): automated feature showcase GIFs, MP4s, and poster frames
  used in `README.md` and `docs/i18n/README.<lang>.md`, generated via [guides/showcase-recording.md](guides/showcase-recording.md).
