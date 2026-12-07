# AI assistant

FloCafe's AI assistant is an optional, main-process integration. It is off until an owner chooses a
provider, stores any required credential, records consent, and grants staff `ai.use`. Core POS,
printing, KDS, and billing paths do not depend on it.

## Surfaces and permissions

The dashboard mounts `AiAssistantPanel` (keyed by active user ID so switching staff resets panel
state) and opens it from the desktop title bar button, a browser status bar button outside Electron,
or `Ctrl/Cmd+Shift+A` (registered only when `ai.use` is granted). KDS, the Server App, customer
display, and public ordering site do not mount the panel. Settings exposes the AI tab and settings
search entry only with `ai.manage`.

- `ai.use` is configurable and ships to owners and managers. It permits chat, per-user history, and
  proposal review operations.
- `ai.manage` is owner-only and not configurable. It permits provider, model, consent, history
  limit, and budget settings and write-only credential changes.

Only explicitly bound write tools in `main/services/ai-proposals.ts` (`catalog.describe`,
`catalog.propose`, `images.propose`, and `settings.text.propose`) have allowed
`(entityType, field)` targets, and create, apply, and undo operations always enforce both the tool
permission and the target entity permission (`catalog.manage` for products, `settings.manage` for
settings). Read-only, draft, and unbound tools (such as `marketing.draft`, `reports.read`, and
`audit.filter`) have no write targets and cannot create or apply mutations. Unknown tools and the
deny-listed payment, refund, staff, credential, backup, gateway, deletion, and audit-write families
have no registry entry and are rejected.

`AiAssistantPanel` provides permission-filtered `/` slash-command recipes
(`frontend/src/components/ai/recipes.ts`, `SlashRecipePopover.tsx`) and route-aware empty-state
starter chips (`RouteStarterChips.tsx`). The built-in recipes (`/describe-items`,
`/check-menu-gaps`, `/draft-receipt-footer`, `/summarize-sales`, and `/audit-allergens`) and up to
three starter chips inferred from `usePathname()` (`/products`, `/orders`, `/dashboard`,
`/settings`, `/pos`, `/customers`, or a default fallback when no messages, proposals, or undo
batches are shown) are filtered with `tenantCan` against `ai.use` plus each item's domain
permission (`catalog.manage`, `settings.manage`, `reports.view`, `catalog.view`, `orders.read`,
`pos.use`, or `customers.view`). Selecting a recipe or chip populates the composer without auto-sending (preserving any custom
draft text as additional context when selecting a starter chip), and sending a permitted
`/<command>` expands its instructions into the user turn (`expandSlashCommandInput`, incorporating
resolved receipt language policy for `/draft-receipt-footer` and validating the 20,000-character
message limit before dispatch) instead of mutating the backend system prompt mid-thread; unknown or
unpermitted slash commands are sent unexpanded. Pressing `Escape` dismisses an open slash popover
before closing the panel, `Shift+Tab` preserves backward focus movement, and keyboard shortcuts
ignore active IME composition.

## Provider boundary

`main/services/ai-provider.ts` owns provider calls. The default is OpenRouter, which requires an
owner-supplied key before dispatch. A custom OpenAI-compatible HTTPS base URL and a local/LAN
endpoint (HTTP on loopback only, HTTPS required for private LAN hosts, rejecting link-local and
unspecified ranges at both URL validation and DNS lookup) are also accepted. Remote URLs pass
through the outbound URL validator and public DNS lookup; response bodies are capped at 2 MB and
aborted cleanly on offline mode toggle, client disconnect, or app shutdown.

The key is encrypted with Electron `safeStorage` (rejecting Linux's insecure `basic_text` fallback)
in `ai-provider-key.enc` under application data and bound to its configured provider and canonical
base URL. Changing the provider or base URL without supplying a replacement key clears the stored
credential (requiring confirmation in the settings UI and rolling back the credential file if
saving settings fails). The renderer receives only whether a matching key exists and its last four characters.
Database export and backup do not contain the key, and database restore, JSON import, factory
initialize, and currency reset remove it.

Demo mode always selects the deterministic mock provider. It does not read or clear a credential
and makes no network requests, including when optional network calls are disabled.

## Requests, attachments, and voice

Before a network request (chat or transcription), the owner must record consent. The preview form
works offline and before budget checks and reports the provider, model, message, and attachment
names, detected types, and sizes. Non-owner callers cannot override the owner-configured model.
Monthly budgets are evaluated from the start of the current store-local month (using the configured
store timezone); concurrent chat and transcription requests reserve against the remaining monthly
budget during synchronous admission (released after usage is recorded or on error), completed
provider usage is recorded even if a response exceeds the per-request cap, and clearing
conversation history preserves `ai_usage` and `ai_batches`.

Attachments are capped at ten files, 10 MB per file, 25 MB combined raw size, and 200,000 text
characters. The main process sniffs JPEG, PNG, WebP, PDF, valid XLSX ZIP packages
(`[Content_Types].xml` + `xl/workbook.xml`), CSV, and plain text content rather than trusting the
extension, strips JPEG EXIF/IPTC/comment segments (handling `0xFF` fill bytes and failing closed on
malformed segments), PNG metadata chunks, and WebP EXIF/XMP chunks. Attachments are not persisted.
Provider prompts wrap text attachments in per-request cryptographic nonce delimiters
(`<untrusted_attachment_<nonce>>`) so file content cannot break out of the untrusted framing.

Voice capture is offered only when the active provider advertises `audioInput`, is audio-only, and
is limited to 60 seconds and 10 MB with an editable transcript kept separate from voice error
messages. Electron grants media capture only to the dashboard origin when audio was requested
without video. The combined permission handler preserves trusted-origin WebUSB,
`clipboard-sanitized-write`, and `fullscreen` permissions while denying camera/video, geolocation,
notifications, and foreign origins.

## Proposals and history

AI changes are structured proposals limited to 200 unique `(entityType, entityId, field)` entries.
Allow-listed product fields (`name`, `description`, `is_available` mapped to `products.is_active`,
`image_url`) and text settings (`receipt_footer` mapped to `bill_footer_message`, `qr_card_text`
mapped to `table_qr_design.footer`) are strictly validated for type, bounds, and active (non-deleted)
product rows. The apply path requires an explicit non-empty selection when `selectedIds` is passed, keeps
unselected changes pending on partial apply (refreshing matching `expectedUpdatedAt` values on
remaining entries for modified entities), rechecks permissions, expected values, and timestamps, and
commits selected changes as one batch. Product writes emit `menu.product.updated` (and
`menu.product.availability_changed` when `is_available` changes). Audit entries carry `source: ai`,
`entityName`, `operation` (`apply` or `undo`), the batch id, and model id, never the prompt. Undo
checks both the current value and post-apply timestamp, refreshes matching `expectedUpdatedAt`
values on the originating pending proposal when unselected entries remain, and restores prior
`ai_generated_image` provenance without archiving rejected AI images into `product_image_versions`.

Generated text is verified against the stored authoritative record (product name, description,
`dietary_tags`, and `tags`, or the stored setting value, normalizing underscore, hyphen, and space
separators; never caller-supplied `before` text) and rejected when it introduces affirmative
allergen, dietary, nutrition, origin, or health claims absent from that record (for dietary,
nutrition, origin, and health claims, any negated, retracted, or disqualifying/warning sentence or
field such as `not vegan`, `no longer vegan`, `vegan: false`, `unverified`, or `may contain`
contests the claim across the record), or negated/absence claims for `allergen`, `allergy`, or
`calorie` (such as `no allergens`, `allergen-free`, or `0 calories`) without uncontested negation in
the stored record (contested across the record by any affirmative mention, retracted absence such as
`not allergen-free` or `allergen-free: no`, or warning sentence). Manual product image uploads reset
`ai_generated_image` to `0`. Pending proposal cards containing consequential write tools
(`catalog.describe`, `catalog.propose`, `menu.import.propose`, `images.propose`,
`inventory.propose`, `setup.propose`, or `settings.text.propose`) render `ProposalDiscernmentCue`
above the apply and discard controls with field-relevant checks (image accuracy for `images.propose`,
and prices, availability, tax categories, allergen/dietary claims, and generated copy for catalog
and text-setting proposals) before applying.

Conversation history is per-user (enforced on chat, history read, and history clear), bounded to
1-100 conversations (returning the latest 200 messages per conversation), and clearable.
Conversations, messages, proposals, undo batches, and usage rows are removed from database export
and securely erased (`PRAGMA secure_delete = ON` + `VACUUM`) from local, downloaded, and Google
Drive backups, pre-restore safety copies, and pre-migration auto-backups so raw backup files retain
no plaintext AI prompts or responses. Prompts, attachments, and transcripts are not telemetry
fields.

## Verification

```sh
npm run test:ai-assistant
npm run lint
npm run build
npm run build:frontend
npm run i18n:check
```
