# AI assistant

FloCafe's AI assistant is an optional, main-process integration. It is off until an owner chooses a
provider, stores any required credential, records consent, and grants staff `ai.use`. Core POS,
printing, KDS, and billing paths do not depend on it.

## Surfaces and permissions

The dashboard mounts `AiAssistantPanel` (keyed by active user ID so switching staff resets panel
state) and opens it from the desktop title bar button, a browser status bar button outside Electron,
`Ctrl/Cmd+Shift+A`, the [Command palette](frontend.md#command-palette), or the
[What's New card](frontend.md#whats-new-feature-tips) (registered only when `ai.use` is granted).
KDS, the Server App, customer display, and public ordering site do not mount the panel. Settings
exposes the AI tab and settings search entry only with `ai.manage`.

- `ai.use` is configurable and ships to owners and managers. It permits chat, per-user history, and
  proposal review operations.
- `ai.manage` is owner-only and not configurable. It permits provider, model, consent, history
  limit, budget, and local MCP server settings, write-only credential changes, MCP token
  rotation, and the usage dashboard and model price book (every route of
  `main/routes/ai-usage.ts`, limited to 60 requests per minute per user).

Only explicitly bound write tools have allowed `(entityType, field)` targets, declared by the
per-entity adapters under `main/services/ai/proposals/` (`product`, `setting`, `category`,
`customer`, `charge`). Create, apply, and undo operations always enforce the tool permission and the adapter's
permissions for the target (`catalog.manage` for products and categories, `settings.manage` for
settings and charges, `customers.create` for new customers and `customers.edit` plus `customers.view` for
customer edits). Read-only, draft, and unbound tools (such as `marketing.draft`, `reports.read`, and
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

### Copilot panel

The panel sends turns to `POST /api/ai/chat/stream` through `streamAiChat`
(`frontend/src/lib/ai-stream-client.ts`), a `fetch` call to `window.location.origin` with the
stored bearer token and an `AbortController`. `frontend/src/lib/ai-sse.ts` parses the event stream
and decodes each event; transport failures and a stream that ends without `done` or `error`
become a client `network` error, and a 401 becomes `unauthorized`. `POST /api/ai/chat` stays
available for non-streaming callers.

- **Streaming and Stop.** Text is appended as it arrives, batched per animation frame. Stop aborts
  the request: the partial text stays visible, marked as not saved, with **Try again**. Closing the
  panel or switching conversation also aborts the turn in flight.
- **Retry and Try again.** **Retry** on the latest saved reply sends `retryOf`; the server replaces
  the old pair. After an `error` event or a stop nothing was saved, so **Try again** resends the
  original message.
- **Errors.** `components/ai/ai-errors.ts` maps each error code to a translated message and its next
  step: the AI settings for `invalid_credentials`, `model_unavailable`, `capability_unavailable`
  (which shows the server's sentence, because it names the reason), `tool_calling_unsupported`,
  `budget_exceeded`, `request_budget_exceeded`, `insufficient_credits` and `consent_required`; a new
  conversation for `context_limit`; **Try again** when the event is `retryable`. `rate_limited` states
  the wait when the provider gave one. Validation and unknown codes show the server's message.
  The image studio uses the same table, keeps the prompt and form on failure, and turns Generate into
  **Retry** when the failure is retryable.
- **Fallback notice.** When a fallback model answered, the reply carries a line naming the provider
  that failed and the model that answered (the `fallback` stream event).
- **Tool chips** show each `tool.start` and `tool.result` as running, done or failed, labelled with
  a translated plain name (unknown tools read "Store lookup"); tool output is never sent to the
  browser.
- **Markdown.** `frontend/src/lib/ai-markdown.ts` parses a fixed subset (paragraphs, headings,
  lists, quotes, fenced code, rules, tables, bold, italic, inline code and links) into an AST that
  React renders as elements. HTML stays literal text, and links keep only `http` and `https`
  targets.
- **Conversations.** The list view loads `GET /api/ai/history`, opens one with
  `GET /api/ai/history/:id`, renames with `PATCH` and deletes with `DELETE` (after a confirm
  step). **Clear history** removes all of them. Deleting conversations also drops the caller's
  pending proposals, so the panel refreshes them. A search box above the list filters the loaded
  conversations by title (case-insensitive, client side).
- **Per-reply usage.** Each saved assistant message stores `input_tokens`, `output_tokens` and
  `cost_micros` (migration 155; NULL means unknown). `GET /api/ai/history/:id` returns them as
  `usage`. The panel shows tokens, and "Estimated cost" only when the provider reported a cost above
  zero (millionths of USD). Local and unpriced models show tokens only; the panel never computes a
  price itself.
- **Explained states.** Offline mode shows a notice when the panel opens (`GET /api/ai/status`
  `offline`). Stream errors map to a message and next step in `ai-errors.ts`: consent missing,
  monthly budget or credits used up, and the per-request cap (`request_budget_exceeded`, whose reply
  is not kept) each have their own text.
- **Sent preview.** Each reply keeps the `sentPreview` from `done` (provider, model, message,
  attachment names and the page context) in a collapsed disclosure, with the turn's token counts.
- **Topic and page context.** See the next section.

### Rich answers

A reply can carry a rich layout beside its markdown: a flat spec `{ root, elements }` whose
elements name a catalogue component, typed props, optional `children` and optional `actions`. The
renderer is in-house (`frontend/src/components/ai/rich/`), with the same shape as a catalogue plus
a type-to-component registry. The wire types and limits live in `shared/ai-ui.ts`.

- **Catalogue.** `stack` (layout, the only type with children), `text`, `heading`, `stat`, `table`,
  `barChart`, `lineChart`, `keyValue`, `badge`, `list`, `empty` and `error`. Charts are SVG; every
  point is focusable and read out below the plot, and the plot stays a left-to-right island in RTL.
- **Transport.** The model appends one fenced `flo-ui` JSON block after its markdown (the system
  prompt asks for it only when tools are offered, so providers without tool support answer
  plainly). `main/services/ai/ui-spec.ts` strips the block from the saved text, validates the spec
  and emits it as `ui` events carrying JSON-patch lines (`replace /root`, then `add /elements/<id>`
  parents first) before `done`; `done.ui` carries the final spec. The renderer renders a partly
  delivered spec without errors and hides the block while text streams.
- **Validation.** Unknown component types, props, element fields and actions are rejected, as are
  forged figures, cycles, shared elements, over-deep or oversized specs. Only structure is
  repaired: elements unreachable from `root` are dropped. A spec that fails validation is
  discarded and the plain markdown answer stands; the turn's `ai_usage.ui_status` records
  `valid`, `unverified` or `invalid`.
- **Figures are bound.** A figure is `{ "$tool": <tool name or call id>, "path": "a.b", "format":
  "money" | "number" | "percent" | "text" }`, or a table/chart `source` over a list in a successful
  tool result of the same turn. The server resolves it to `{ kind, value, bound: true }`; the model
  cannot write a bound figure itself. A literal string whose numbers (dates and clock times
  excluded) are not in this turn's tool results marks its element `unverified`, shown as a badge.
  Money is formatted in the renderer through the store's regional settings.
- **Actions carry no authority.** Only `copy` and `open` (a fixed list of existing pages, including
  the Settings tabs for tax, POS workflow and receipts and printers) exist;
  anything else is rejected by the server and ignored by the client. Confirmation and approval
  stay outside any spec.
- **Persistence.** The resolved spec is saved in `ai_messages.ui_spec` (migration 152), returned by
  `GET /api/ai/history/:id` as `ui` after re-validation (a stored spec that no longer validates is
  dropped), erased with the conversation, and excluded from export and backup with the rest of
  `ai_messages`.
- **Demo mode.** The mock provider answers prompts containing "chart", "table" or "rich" with a
  sample spec bound to built-in sample figures.

### Grounding and traceability

A turn that ran an analytical tool (`reports_*`, `sales_*` except `sales_transaction_get`,
`shifts_*`, `ops_*`, `partners_costs`, `customers_lapsed`, `customers_activity`, `supplies_list`,
`inventory_status`, `inventory_restock`, `products_margins`; see `main/services/ai/grounding.ts`) gets an `AiAnswerTrace`
(`shared/ai-trace.ts`) built by the app from the tool calls, never from the reply text.

- **Grounding check.** After the reply is final, `findUnverifiedFigures` lists the numbers in the
  prose that no tool result of the turn contains. It reuses `extractFigures` and
  `collectToolNumbers` from `ui-spec.ts`, and accepts figures that match a tool number at the
  precision written (`1.8k`, `12.5%` for a stored ratio, locale grouping and decimal marks), a list
  length, a call argument, or a number the user typed. Dates, clock times, years, ordinals, list
  and rank numbers, `#` ids, URLs, code, "top N" and "last N days" are ignored, and a negative
  stored change matches the figure written without its sign ("fell 12%"). The check only annotates: it never blocks,
  edits or retries a reply, a failure in it is logged and skipped, and each flagged turn logs
  `[AI] Unverified figures in reply`.
- **Trace.** `trace.calls` lists, per analytical call, the tool, its `params`, the
  `period` (`from`, `to`, store timezone) and `basis` (`actual` or `estimate`, with `basisNote` for
  an estimate) when the result carries them, and `asOf` (the result's own `asOf`, else the time the
  tool ran). `trace.timezone` is the store timezone and `trace.unverified` the flagged figures.
  The stored trace outlives the data, so `params` keeps only numbers, flags and id-, date- or
  enum-shaped strings: free text a person typed, personal-data keys and phone-like digit runs are
  dropped when the trace is built and again when it is read back.
- **Panel.** `AiAnswerTrace.tsx` shows the calls under the answer: tool label, parameters, dates
  and as-of time in store time, and the actual or estimate label. Flagged figures appear in a
  warning above them.
- **Persistence.** The trace is saved in `ai_messages.trace` (migration 157) and returned by
  `GET /api/ai/history/:id` as `trace` after re-validation, so the flag survives reopening the
  conversation. It is erased with the conversation.
- **Labelling.** The system prompt asks the model to quote figures exactly as returned, to say
  whether each is an actual or an estimate and how it was derived, and to label its own judgement
  as a "Recommendation:".

### Page context and conversation kinds

Screens declare what they show through `useDeclareAiPageContext`
(`frontend/src/store/ai-page-context.ts`): route, kind, an entity type and id, a few filters and a
date range. Declaring screens are the inventory list (search and stock filter), the products page
(the product being edited), the dashboard (period and date range), the orders page (the selected
order) and the customers page. A descriptor names things and never carries record data.

The panel sends `contextKind` (the topic in the selector) with every turn and `pageContext` unless
the user cleared **Share what I'm viewing with this message**. A new conversation takes the page's
kind; an opened one keeps its stored kind. Changing the selector on a saved conversation calls
`PATCH /api/ai/history/:id`, and a turn persists a changed kind itself. The kind also picks the
suggested prompts (`getKindStarterChips`).

On the server, `main/services/ai/page-context.ts` validates the descriptor strictly: unknown
fields, ids outside `[A-Za-z0-9_-]{1,64}`, unknown filters, invalid or longer-than-90-day ranges
and unknown kinds all return 400 before any provider call. The kind selects a fixed system-prompt
addendum. When a page context is present the server resolves details itself through
`executeReadOnlyAiTool` with `audit: false`, so the caller's permissions apply but the lookups are
neither written to `ai_tool_calls` nor counted against the rate limits: `reports_sales_summary` for a date
range, the `inventory_status` summary for the inventory list and `catalog_inspect` for a product.
Customer and order entities contribute their id only. Results are reduced to scalar aggregates,
redacted with `redactForAudit`, capped at 2,000 characters and added as a second system message
inside an `untrusted_page_context` wrapper. The kind and the exact context text return in
`sentPreview.context`. A kind other than `general`, or a page context, is stored on the
conversation as `context_kind`.

## Saved providers and capability assignments

`main/services/ai/` holds a registry of provider configurations (`ai_providers`) and one assignment
per capability (`chat`, `reasoning`, `vision`, `image_generation`, `embedding`). API keys and custom
headers live in the encrypted `ai-provider-vault.enc`, bound to the provider kind and web address they
were entered for, so changing either drops them. `Authorization`, `Host` and `Content-Length` cannot be
set as custom headers. `resolveAiCapability` never borrows another capability's model: an unassigned,
disabled or keyless capability fails with `capability_unavailable` and `details.reason`. A fallback
list (at most three models per capability) is read tolerantly: a damaged list means no fallbacks.
These tables are erased from backups and skipped by export and import ([Data
lifecycle](#data-lifecycle)).

Model lists are fetched only when an owner asks, through the outbound URL rules, and cached in
`ai_provider_models`. Capability support (`supported`, `unsupported`, `unverified`) comes from provider
metadata, never from a model's name; assigning a model that is not `supported` needs an explicit
acknowledgement. `GET /api/ai/providers/:id/models` returns the cached list with the time it was
saved, so the picker works offline. Demo mode and mock providers serve a small sample catalogue in
the same shape.

The chat model picker (`AiModelPicker.tsx`, filters in `ai-model-catalogue.ts`) searches and filters
that cached list by free, minimum context, image input, tool support and vendor, and sorts by name,
price or context. Its cost hint is an approximation for a short chat message, from the listed
prices. A saved model missing from a non-empty list is flagged with a suggested replacement, and a
model that does not support tools shows a warning. Typing a model id stays available as a fallback.
Adding a provider loads its models in the same step; for OpenRouter, OpenAI, Gemini and Cloudflare a
failure is shown, because it usually means a wrong key.

A `cloudflare` provider (`main/services/ai/cloudflare.ts`) stores a Workers AI address built from the
Account ID. Workers AI has no `/models`, so its list comes from the account's `ai/models/search`, page by
page, keeping text generation models; `name` is the model id, and context window, tool support, vision
and prices come from its properties. An `openai-compatible` provider saved with a Workers AI address gets
the same list. Requests to Workers AI carry `max_tokens`, because many of its models otherwise stop at
256: up to 8,192, less when the context window is nearly full, and 4,096 when the window is unknown.

`POST /api/ai/providers/:id/test` (owner only) sends one fixed short message, with no store data
and no tools, to the chosen provider and model. It needs that provider's consent and refuses in
Offline mode; demo mode answers from the mock provider.

Once a provider is saved, `POST /api/ai/chat` uses the `chat` assignment and ignores the older
single-provider settings, which then refuse edits to provider, address, model and key. Each provider
needs its own owner consent, cleared when its type or address changes; an unassigned or unconsented
provider sends nothing. OpenAI, Gemini and Cloudflare are reached through their OpenAI-compatible
endpoints.
Opening **Settings > AI assistant** turns an existing single-provider setup into the first saved
provider, keeping its consent choice and moving its key into the vault. Demo mode and installs with no
saved provider use the single-provider settings. Transcription always does.

`POST /api/ai/chat/stream` ([API reference](../reference/api.md#ai-chat-streaming)) runs the same turn
service (`main/services/ai/chat-turn.ts`) as `POST /api/ai/chat` and adds server-sent events. The
OpenAI-compatible provider streams with `stream: true` under the same URL rules, size cap, timeout,
offline abort and no-redirect behaviour; a provider that ignores streaming still works.

## Usage, pricing and cost

Every request that reaches a provider writes one `ai_usage` row, whatever the capability (`chat`,
`vision`, `image_generation`) and however many rounds, retries or fallback attempts it took. Rows
are written by `recordUsage` (`main/services/ai/usage.ts`) under the store budget lock.

| Column                                           | Meaning                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`, `model_id`                           | The provider kind and model that answered; for a fallback, the fallback's                                                                                                                                                                                                             |
| `capability`, `source`                           | What was asked (`vision` when an image was attached) and `byok` or `credits`                                                                                                                                                                                                          |
| `input_tokens`, `output_tokens`, `cached_tokens` | What the provider reported. `tokens_reported = 0` means it sent none; the token columns then hold 0 and reports leave the row out of token sums and count it in `requestsWithoutTokens`                                                                                               |
| `reported_cost_micros`                           | The cost the provider's own response carried (OpenRouter), else NULL                                                                                                                                                                                                                  |
| `estimated_cost_micros`                          | Tokens or images times a stored price, else NULL when no price covers the request                                                                                                                                                                                                     |
| `cost_micros`                                    | What the budget counts: reported, else estimated, else 0                                                                                                                                                                                                                              |
| `image_count`, `tool_call_count`, `duration_ms`  | Images made, tools run and wall time                                                                                                                                                                                                                                                  |
| `status`, `error_code`                           | `ok` or `error`, and the code from `usageErrorCode`, which is the structured error code (`rate_limited`, `provider_unreachable`, ...). A Stop is not a failure and writes no error row; a request refused before the provider path (consent, offline, budget, no model) writes no row |
| `fallback_from`                                  | The assigned model, set only when a fallback model answered                                                                                                                                                                                                                           |

Costs are millionths of a US dollar. **No figure is a bill.** A reported cost is the provider's
number for that response and an estimate is this app's arithmetic; the dashboard keeps them in
separate columns, labels the estimate "Estimated cost", and shows "Not reported" instead of zero
when a figure is unknown. A reported cost of exactly 0 is stored as not reported. Rows from before
migration 158 have no token flag: their tokens count when above zero and their `cost_micros` is
treated as reported.

**Price book.** `ai_model_pricing` holds USD per million tokens (input, output, cached input) and a
price per image, keyed by provider kind, model and `source`. No price is hardcoded. `catalogue` rows
are filled from a provider's own model list when it publishes prices (OpenRouter, Cloudflare), refreshed each
time the list is refreshed. `manual` rows are entered by the owner and win over a catalogue row for
the same model; each row carries `updated_at`. An estimate uses the answering model's price; cached
tokens use the cached price when one is set. OpenAI and Gemini lists carry no prices, so their
estimates stay empty until the owner enters one. The table is an AI table: it is not exported and
is erased on backup, restore and factory reset like the other `ai_*` tables, so manual prices are
entered again after a restore.

**Budget.** The monthly cap sums `cost_micros` of every row of the store-local month, so chat,
vision and image rows count together, and the in-flight reservation covers the whole request
including retries. Inside one request the per-round check uses the provider-reported cost only;
an estimate joins the month total when the row is written.

**Dashboard.** Settings, AI, Usage (`AiUsageCard`) shows, for the last 7, 30 or 90 days: requests,
failures, tokens, estimated and reported cost, month spend against the budget, a table grouped by
provider, model, capability, user or day (store timezone), the last 50 failed requests with their
error codes, the last 50 requests a fallback model answered (answering model next to the assigned
one), the last 100 tool executions from `ai_tool_calls`, and the price table with a manual editor.
A report reads at most 100,000 rows of the period.

A fallback answer is also stored with the reply (`ai_messages.fallback`, the same notice the panel
shows live), so a reopened conversation still says which model answered.

## Image generation

Images run on the `image_generation` assignment only, never through the chat model.
`main/services/ai/image-service.ts` resolves the assignment (`capability_unavailable`, with the
reason `unassigned`, `disabled`, `provider_missing`, `no_key`, `unsupported_model` or
`unsupported_provider`, when it cannot run), checks the provider's own consent, Offline mode and the
budgets, and calls the adapters in `image-providers.ts`. A model whose stored `image_generation`
status is `unsupported` is refused; an `unverified` one runs only because the owner acknowledged it
when assigning it.

| Provider type       | Endpoint                                                                    | Operations     | Aspects                             |
| ------------------- | --------------------------------------------------------------------------- | -------------- | ----------------------------------- |
| `openai`            | `images/generations`, `images/edits` (JSON, base64 reply)                   | generate, edit | 1:1, 3:2, 2:3 (sizes)               |
| `openai-compatible` | `images/generations` with `response_format: b64_json`                       | generate       | 1:1, 3:2, 2:3                       |
| `openrouter`        | `images` (then `images/generations` on a 404), `input_references` for edits | generate, edit | 1:1, 3:2, 2:3, 4:3, 3:4, 16:9, 9:16 |
| `gemini`            | `interactions` (one call per image), image parts for edits                  | generate, edit | 1:1, 3:2, 2:3, 4:3, 3:4, 16:9, 9:16 |
| `mock` and demo     | built-in PNG, no network                                                    | all three      | all                                 |

`local` providers are text servers and answer `capability_unavailable`. No provider documents
background removal as a feature, so `remove_background` is refused with `unsupported_operation`
(only the demo provider runs it) instead of being faked with a prompt. Every request goes through
the outbound URL rules, the Offline abort signal, a 180 s timeout and the caller's abort signal.
Replies are accepted only when the bytes sniff as PNG, JPEG or WebP and stay under 10 MB.

- **Estimate.** `POST /api/ai/images/estimate` returns `{ label: 'estimated', costMicros, basis }`.
  The price is `AiModelInfo.imagePrice` (OpenRouter's `pricing.image_output`, per image) times the
  count; with no published price `costMicros` is `null` and `basis` is `unknown`. No price is
  hardcoded. A request whose estimate exceeds the per-request budget, or what remains of the monthly
  budget, is refused before sending. When a monthly or per-request cap is set and the price is
  unknown, the job runs only with `acknowledgeUnknownCost: true` (`unknown_cost_unacknowledged`
  otherwise); the confirmation card says the cost is unknown and the budget cannot limit it, and
  confirming it is the acknowledgement. With no cap set nothing changes.
- **Confirmation.** `POST /api/ai/images/generate` refuses a body without `confirmed: true`
  (`confirmation_required`). The chat tools `images.generate`, `images.edit` and
  `images.remove_background` are tier 2 chat-only confirmed operations: the model only prepares a
  card (`images.generate` preview with prompt, count, provider, model and the estimate), and the
  job runs when the person confirms.
- **Usage and budget.** A job that produced images writes one `ai_usage` row with `capability`
  `image_generation` and `image_count` (migration 156). `cost_micros` is the provider's reported
  cost, else the estimate for the images made, else 0 (a price is never invented); each asset keeps
  both figures. A Gemini job that fails or is cancelled part way keeps the images already made,
  records them, and returns `incomplete` with the reason. The usage row is written before the
  assets, so a failure while saving assets does not lose it. The job reserves against the
  monthly and per-request budgets under the same lock as chat.
- **Claims.** The prompt is marketing text, so it passes `containsUnsupportedClaim` against the
  linked product's facts (none when no product is linked) before anything is reserved or sent
  (`claim_unsupported`).
- **Storage.** `ai_generated_assets` (migration 156) keeps the image bytes in SQLite, the same
  store product images use (a data URI in `products.image_url`, which is capped near 37 KB), with
  prompt, operation, provider, model, source and cost figures. Only the newest 60 are kept. The
  table is in `AI_ERASE_TABLES`, so export and import skip it and backups, pre-restore copies and
  database replacement erase it. Nothing is attached automatically; a person attaches a picture
  through `images.propose`, which keeps `product_image_versions` and `ai_generated_image`.
  Categories have no image field, so category artwork is download-only.
- **Panel.** The Images button (`catalog.manage`) opens `AiImageStudio`: operation, prompt, aspect,
  style, count and, for edits, an uploaded photo; operations the assigned model does not support are
  disabled with an explanation. The estimate follows the inputs (an edit is priced only once a photo is chosen, and the upload
  is not re-sent to estimate) and Generate stays off until it matches them; an unknown price ("unknown", never 0) needs a ticked acknowledgement, and only then
  does the call send `acknowledgeUnknownCost: true`. `unknown_cost_unacknowledged` clears the tick
  and asks again, and a partial result (`incomplete`) says how many images were made. Regenerate
  refills the form from an image and shows its estimate before anything is spent. Image cards (also under executed
  chat confirmations, which reload with the conversation) fetch the bytes with the bearer token and
  show them as data URIs, because the CSP blocks `blob:` images. Attach to product downscales to the
  product-picture limit with the product form's encoder and calls `POST /api/ai/images/:id/attach`,
  which files a pending `images.propose` proposal that is applied and undone like any other.

## Semantic tool-calling boundary

Tools live in a registry under `main/services/ai/tools/`: one definition file per domain in
`definitions/`, `registry.ts`, `executor.ts`, `schema.ts`, `settings.ts`, `audit.ts` and
`turn-limit.ts`. The lookup tools below read through `main/services/ai/reads/` (one module per
domain plus `privacy.ts`). `main/services/ai-tools.ts` adapts the registry for the chat loop, local
MCP and page context. The catalogue is closed and strictly typed (raw SQL generation is never used), and
`POST /api/ai/chat` exposes it to OpenAI-compatible providers through a bounded tool-calling loop.
The backing logic stays in `ai-tools-reports.ts`, `ai-tools-catalog.ts`, `ai-tools-inventory.ts` and
`ai-tools-audit.ts`.

Each `AiTool` declares a dotted `id`, a model-facing `description`, an `inputSchema`, a `tier`
(0 read, 1 proposal, 2 confirmed operation, 3 prepare-only card), the `permissions` it needs,
optional `contexts`, and `run`. The model and MCP clients see the provider-safe name, the id with `.`
replaced by `_`. Tier 3 (financial or destructive) has no executor path: the AI only leaves a card
that opens the normal screen. A tier 2 tool also declares `confirm` (`prepare` and `execute`); see
[Confirmed operations](#confirmed-operations) and [Prepared actions](#prepared-actions).

| Tool name (id)                                                            | Mode                    | Required permissions                                                 | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reports_sales_summary` (`reports.sales_summary`)                         | read                    | `ai.use`, `reports.view`                                             | Aggregated revenue, order/bill counts, average ticket, discounts, refunds, taxes, payment methods, channels, and store-timezone daily/hourly breakdowns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reports_menu_performance` (`reports.menu_performance`)                   | read                    | `ai.use`, `reports.view`                                             | Top sellers, slow movers, zero-sale active items, and category totals (excluding cancelled orders and voided/refunded items)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `shifts_summary` (`shifts.summary`)                                       | read                    | `ai.use`, `reports.view`, `cash.day-close`                           | Day-close and shift totals, expected vs counted cash variance, open session expected cash (closed and open shift details require `cash.shifts.view`; non-owner/manager callers see only their own shifts), and void/refund counts                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `catalog_inspect` (`catalog.inspect`)                                     | read                    | `ai.use`, `catalog.manage`                                           | Read-only menu search, categories, availability, prices, descriptions, image presence, dietary tags, and catalog gaps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `inventory_status` (`inventory.status`)                                   | read                    | `ai.use`, `inventory.manage`                                         | Tracked stock levels and low-stock / out-of-stock status for direct product pools, independent variants, linked items, and active-group add-ons (supplies additionally require `supplies.manage`)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `audit_filter` (`audit.filter`)                                           | read                    | `ai.use`, `audit.view`                                               | Recent store audit events filtered by bounded date range, entity, allow-listed action, category, or outcome (`entity_id` filtering is restricted to allow-listed operational entity types; security events additionally require `audit.security.view`)                                                                                                                                                                                                                                                                                                                                                                                                        |
| `catalog_describe` (`catalog.describe`)                                   | propose                 | `ai.use`, `catalog.manage`                                           | Stages pending `ai_proposals` for product `description` via `prepareProposal()` (committed atomically with the chat turn)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `catalog_propose` (`catalog.propose`)                                     | propose                 | `ai.use`, `catalog.manage`                                           | Stages pending `ai_proposals` for product `name`, `description`, or `is_available` via `prepareProposal()` (committed atomically with the chat turn)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `settings_text_propose` (`settings.text_propose`)                         | propose                 | `ai.use`, `settings.manage`                                          | Stages pending `ai_proposals` for `receipt_footer` or `qr_card_text` via `prepareProposal()` (committed atomically with the chat turn)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `catalog_product_create` (`catalog.product.create`)                       | propose, chat only      | `ai.use`, `catalog.manage`                                           | Stages up to 25 new products (`name`, required `price` the user stated, optional `description`, `category_id`, `is_available`). Never sets tax, cost, stock or discounts; tax stays on the products route default                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `catalog_product_update` (`catalog.product.update`)                       | propose, chat only      | `ai.use`, `catalog.manage`                                           | Stages edits to product `name`, `description`, `category_id` or `is_available`. Accepts no price, tax, cost, stock or discount field. Offered in place of `catalog_describe` and `catalog_propose`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `catalog_category_create` (`catalog.category.create`)                     | propose, chat only      | `ai.use`, `catalog.manage`                                           | Stages up to 25 new categories (`name`, optional `description`, `parent_id`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `catalog_category_update` (`catalog.category.update`)                     | propose, chat only      | `ai.use`, `catalog.manage`                                           | Stages edits to category `name`, `description` or `is_available`; it cannot move or delete a category                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `customers_create` (`customers.create`)                                   | propose, chat only      | `ai.use`, `customers.create`                                         | Stages up to 25 new customers (`name`, optional `phone`, `email`, `address`, `notes`). No loyalty points, balances or credit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `customers_update` (`customers.update`)                                   | propose, chat only      | `ai.use`, `customers.edit`, `customers.view`                         | Stages edits to customer `name`, `phone`, `email`, `address` or `notes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `setup_propose` (`setup.propose`)                                         | propose, chat only      | `ai.use`, `settings.manage`                                          | Stages up to 10 new charges (`name`, `type`, `value`, `order_types`; two new charges with the same name are refused when staged), up to 10 charge edits (`name`, `value`, `is_active`) and the receipt footer. Tax settings and printers are not accepted: the result's `prepareOnly` names their screens                                                                                                                                                                                                                                                                                                                                                     |
| `inventory_adjust` (`inventory.adjust`)                                   | confirm, chat only      | `ai.use`, `inventory.manage` (`supplies.manage` for a supply)        | One product, variant or supply: set, increase or decrease stock with a required reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `inventory_propose` (`inventory.propose`)                                 | confirm, chat only      | `ai.use`, `catalog.import-export`                                    | Up to 25 new supplies and 25 recipes (up to 25 lines each) for existing products, matched by exact name. Existing supplies and recipes are never changed and stock is never set. A line without a quantity is shown blank and not imported; a quantity the model estimated is marked suggested on the card. Confirming runs the supplies and recipes CSV import routes (`/api/inventory-csv/import/*`), so the same validation, review token and undoable batch apply. If the recipes import is refused after the supplies batch committed, the card reports the supplies as created and no recipes saved, and the supplies can be undone from import history |
| `orders_create` (`orders.create`)                                         | confirm, chat only      | `ai.use`, `orders.create`                                            | A dine-in or takeaway order from product ids, optional variant ids and quantities; no money field exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `orders_set_status` (`orders.set_status`)                                 | confirm, chat only      | `ai.use`, `orders.status.update`                                     | `preparing`, `ready`, `served` or `completed`; cancel and void are not accepted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `receipts_print` (`receipts.print`)                                       | confirm, chat only      | `ai.use`, `printing.execute`                                         | Prints an order's receipt on the default receipt printer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `partners_map_item` (`partners.map_item`)                                 | confirm, chat only      | `ai.use`, `orders.read`, `orders.status.update`                      | One held partner item matched to a product (and variant); the preview names the partner item, the product and whether it releases the held order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `invoices_export` (`invoices.export`)                                     | confirm, chat only      | `ai.use`, `reports.daily-sales.export`                               | The compiled daily invoices export for a business-date range of at most 366 days; the panel downloads it after confirmation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `images_generate`, `images_edit`, `images_remove_background` (`images.*`) | confirm, chat only      | `ai.use`, `catalog.manage`                                           | Prepares an image job on the `image_generation` model with its cost estimate; see [Image generation](#image-generation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `actions_prepare` (`actions.prepare`)                                     | prepare only, chat only | `ai.use` plus the permission of the screen that completes the action | A card for a refund, order or item cancel or void, discount, price change, or deleting a product, category or customer; never executes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `menu_import_propose` (`menu.import.propose`)                             | prepare only, chat only | `ai.use`, `catalog.import-export`                                    | A draft of up to 120 menu items read from an attachment, as a card that opens the products import review; writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`catalog_describe` and `catalog_propose` still run by name and keep their stored proposals, but are
not offered to the model: `catalog_product_update` does the same job. The six write tools above are
`chatOnly`, so no local MCP token can list, grant or run them. `products` and `general`
conversations offer the catalogue tools, `customers` and `general` the customer tools.

Store lookup tools are tier 0, chat only and share one shape: each requires `ai.use` plus the
permission of the screen that shows the data, reads through an existing service or report builder
where one exists (`listCustomersWithStats`, `getCustomerTopItems`, `listInventoryMovements`,
`listSupplies`, `listCatalogProducts`, `buildDailySalesExportDataset`, `executeSalesSummary`), and
returns bounded rows with a `truncated` flag. Dates are store business dates, ranges are capped at
90 days, and every total, change and percentage is computed in code.

| Tools                                                                                                                                 | Required permissions (plus `ai.use`)                                       | Conversation kinds                                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `catalog_search`, `catalog_product_get`, `catalog_categories_list`                                                                    | `catalog.view`                                                             | general, products (search and product also inventory, sales) |
| `inventory_history`                                                                                                                   | `inventory.view`                                                           | general, inventory                                           |
| `supplies_list`                                                                                                                       | `supplies.manage`                                                          | general, inventory                                           |
| `sales_records`, `sales_compare_periods`, `sales_trend`, `sales_busiest_periods`, `sales_unusual_days`, `reports_performance_summary` | `reports.view`                                                             | general, sales                                               |
| `products_margins`                                                                                                                    | `reports.financial.view`                                                   | general, sales, products                                     |
| `inventory_restock`                                                                                                                   | `inventory.view`; supplies are listed only with `supplies.manage`          | general, inventory                                           |
| `reports_daily_summary`                                                                                                               | `reports.view`                                                             | general, sales                                               |
| `sales_transaction_get`                                                                                                               | `reports.view`, `bills.read`                                               | general, sales                                               |
| `bills_get`, `payments_get`                                                                                                           | `bills.read` (refunds in `payments_get` also need `refunds.view`)          | general, sales                                               |
| `orders_list`, `orders_get`                                                                                                           | `orders.read`, never filtered by who created the order                     | general, sales, customers                                    |
| `customers_search`, `customers_get`, `customers_purchase_history`, `customers_activity`, `customers_lapsed`                           | `customers.view`                                                           | general, customers                                           |
| `business_info`, `settings_get`                                                                                                       | `settings.view`                                                            | every kind                                                   |
| `staff_directory`                                                                                                                     | `staff.view`                                                               | every kind                                                   |
| `ops_summary`                                                                                                                         | `dashboard.view`                                                           | general, sales                                               |
| `shifts_cash_status`                                                                                                                  | `cash.shifts.view`                                                         | general, sales                                               |
| `reports_anomalies`                                                                                                                   | `audit.view`                                                               | general, sales                                               |
| `ops_drive_through_speed`                                                                                                             | `orders.create` or `orders.status.update`, like `/api/drive-through/stats` | general, sales                                               |
| `partners_costs`                                                                                                                      | `reports.view`                                                             | general, sales                                               |
| `partners_mapping_candidates`                                                                                                         | `orders.read`, like the held-order list                                    | general, sales                                               |
| `marketing_draft`                                                                                                                     | `whatsapp.manage`                                                          | general, customers, products                                 |
| `setup_checklist`                                                                                                                     | `settings.view`                                                            | general                                                      |

### Business intelligence reads

- **`period`.** Every date-range read tool, and `reports_sales_summary`, `reports_menu_performance`
  and `shifts_summary`, accepts `period` in place of `start_date` and `end_date`: `today`,
  `yesterday`, `this_week` and `last_week` (Monday start), `last_7_days`, `last_30_days`,
  `this_month` (month to date), `last_month` and `last_month_to_date` (the same elapsed days of last
  month). Periods are store-local business dates and follow the business-day start time. Mixing
  `period` with explicit dates is a 400. `sales_compare_periods` takes `a_period` and `b_period`.
- **Result fields.** Dated results carry `period` (`from`, `to`, `timezone`), `asOf` (ISO UTC),
  `basis` (`actual` from records, `estimate` when derived) and, for estimates, `basisNote` saying
  how. `basisNote` is the tool's own text: it is kept at the top level of a result only, and
  nested copies fall to the sensitive-key scrub like any other note. The trace shows these fields.
  Money is in major currency units, as each tool description states.
- **`sales_unusual_days`** (`reports.view`): days in a range (default 28) whose net collected is at
  least 1.5 or at most 0.5 times the median of the same weekday (all other days when fewer than
  three share it). Today is skipped. An `estimate`.
- **`reports_performance_summary`** (`reports.view`): totals, change against the previous period of
  equal length, refunds, discounts, best day, busiest hour and top five sellers in one call
  (default last 30 days). `actual`.
- **`products_margins`** (`reports.financial.view`, as the top-products report): realised margin
  from the `ingredient_cost` stored on each sold line against revenue excluding inclusive tax, with
  the same order and line filters as the top-products report (cancelled orders and cancelled,
  voided or refunded lines excluded, open orders included). Only costed lines count; products
  without cost data are listed under `missingCost`, `costCoverage` gives the costed share, and
  `costDataMissing` is true when nothing is costed. `menuMargins` compares current price with the
  current recipe cost. An `estimate`; `products.cost` is never used.
- **`inventory_restock`** (`inventory.view`; supplies need `supplies.manage`): tracked products and
  supplies that are out, at their threshold or short of `cover_days` at the average daily use over
  `lookback_days` full business days before today, most urgent first, with a suggested quantity and,
  for supplies with a recorded unit cost, an order cost. An `estimate`; variants and add-on stock
  are not included.

The context-aware tools reuse existing code. `shifts_cash_status` lists the open shifts (a cashier
sees only their own) with `computeSessionAggregates` and `sessionExpectedCash`, the functions behind
the X report, and breaks the expected cash into opening float, cash sales, pay-ins, pay-outs, safe
drops and cash refunds; `otherAdjustments` is whatever the listed parts do not explain, normally
zero. `reports_anomalies` counts voided items, cancellations, discounts, price overrides (from
`order_audit_log`) and refunds per staff member and per day over at most 90 days, and flags a person
or day with at least 3 cases and at least twice the average of the others; the result states the
rule and that a flag is a prompt to look. It returns staff names and roles, never contact data or
free-text reasons. `ops_drive_through_speed` calls `driveThroughStats`, extracted from the
drive-through route so both share one query. `partners_costs` calls `channelMoneyBreakdown`, the
function behind the partner report, and returns only the commission, delivery cost, rider cash and
payout recorded on orders; it reads no partner API. Tool results explain themselves in
`howToRead` rather than `note`, because the privacy scrub drops keys that name notes.

`partners_mapping_candidates` lists the partner items still waiting for a product, with up to three
product names ranked by `suggestItemMappings` (`main/services/partners/mapping-suggestions.ts`, the
same function behind `GET /api/partners/mappings/pending/suggestions` on the Integrations screen).
It compares names only, returns ids and names and no order, customer or credential data, and treats
partner item names as data. `partners_map_item` prepares one match per call; confirming runs
`POST /api/partners/mappings/pending/:id/resolve` for that user, so the route's own checks apply
and matching the last item releases the held order exactly as the screen does. A match another
person made first makes the card stale.

`marketing_draft` is a checker, not a writer: the model writes the message and the tool validates it.
Only placeholders from the WhatsApp automation set that carry no contact or order data are allowed
(`{customer_name}`, `{store_name}`, loyalty and store fields), so the same text drops into the
WhatsApp templates and the birthday rule. The result flags unknown placeholders, e-mail addresses,
phone-like numbers (8 or more digits that are not a date), a customer's full name as a whole word
of 4 or more characters (checked only for callers with `customers.view`), and dietary, allergen, nutrition, origin or health claims
that `containsUnsupportedClaim` cannot find in the records of the products named in `product_ids`,
the same check proposals use. A draft with contact details or a customer name is returned without
its text and without its figures, so no personal data goes back to the provider. Figures in a good
draft are listed for the user to confirm. Nothing is saved or sent. `setup_checklist` reads four
facts (taxes on, charges configured, receipt footer present, a default printer) and returns each
step's state, the Settings screen name and an openable page; it returns no footer text.

`setup_propose` stages charges and the receipt footer for the owner to review; it is offered in
general conversations only. A charge create or edit is checked by `normalizeChargeDefinitions`, the
validation behind `PUT /api/settings/charges`, both when staged and when applied, so a percentage
above 100 or a malformed order type is refused. A new charge has the `net` basis, is on by default,
is not optional and carries no tax category; its id is derived from its name and made unique.
Editing a charge keeps its basis, order types, optional flag and tax category. Applying writes
`custom_charges` through `auditedSettings` with source `ai`, and undo removes a created charge or
restores an edited value if the setting has not changed since. There is no delete: a charge is
turned off instead. Tax and printers are guidance only: the tool schema accepts no tax or printer
field, and the result points at Settings > Tax and Settings > Receipts and printers.

Sales summaries and top sellers stay on `reports_sales_summary` and `reports_menu_performance`, and
low stock stays on `inventory_status`; they are not repeated.

- **Never returned, whatever the permissions:** customer and staff phone, e-mail and address, PINs,
  password hashes, tokens, payment references (transaction ids), cost data, and every free-text
  notes field (order, item and delivery instructions, discount and cancellation reasons, customer
  notes, ledger and stock-movement reasons). Tools select explicit fields, customer search matches
  names only, names are stripped of control characters, e-mail addresses and phone-like numbers
  (`safeText`), and `readTool` runs `scrubOutput` over every result, which drops any key that
  names contact, credential, reference or notes data. `settings_get` reads a fixed allow-list of
  non-secret keys, and `business_info` omits the store address, phone and tax number.
- **Chat only:** `chatOnly` tools are not listed by, grantable to or callable through the local MCP
  server, so an existing MCP token reads nothing it could not read before.

- **Double RBAC enforcement:** Tool definitions are filtered by the authenticated user's permissions
  for each chat turn before provider dispatch (and returned as `semanticTools` from
  `GET /api/ai/tools`), omitting `tools` completely when a caller has zero permitted tools. Before
  every tool-loop round (including round 0), after budget-lock admission on `/chat` and
  `/transcribe`, and before persisting a completed turn, `ai.use` and any permissions for previously
  executed tools are re-verified so mid-turn revocations halt upstream disclosure and persistence
  while still settling billable usage; every requested tool call is also re-verified against the
  closed allowlist and the caller's live permissions before execution. Unknown, prototype, or
  unauthorized tool names fail closed with a structured tool error, and audit tool summaries and
  unexpected tool errors pass through `sanitizeLogTail()`.
- **Zero PII projection:** Read tools project only non-PII operational metrics and catalog fields.
  Customer names, phone numbers, emails, addresses, notes, staff names/emails/PINs/password hashes,
  IP addresses (`audit_log.terminal`), session tokens, API keys, card references, free-text table
  labels, and raw audit detail/change values are omitted, and audit entity IDs/names are projected
  only for allow-listed operational entity types.
- **Bounded queries and loop limits:** Date ranges respect the store's configured timezone and
  `business_day_start_time` and are capped at 90 days; list results are capped at 50 rows (with
  fair per-bucket allocation and explicit truncation flags in `inventory_status`). Each chat turn is
  bounded to at most 8 model round-trips, 12 total tool executions, 16 KB per tool-call argument
  payload, and 32 KB per serialized tool result, with cumulative token and cost usage enforced under
  the store budget lock across concurrent turns and full `AbortSignal` cancellation propagation.
  A user may have at most three chat turns in flight; a fourth gets `429`.
  Tool arguments are validated server-side against each tool's `inputSchema` (types, enums, bounds,
  required fields) and unknown fields are rejected at every level before execution. Providers that reject `tools` with an unsupported-tools 400/422 error fall back cleanly
  to a plain chat call when no tool history is present.
- **Prompt-injection nonce framing:** Every tool result JSON payload is wrapped in a per-request
  cryptographic nonce tag (`<untrusted_tool_result_<nonce>>...</untrusted_tool_result_<nonce>>`),
  neutralizing any matching nonce string inside store data. The system prompt instructs the model
  to treat both attachments and tool results strictly as untrusted data.
- **Proposal-only writes:** Write tools never mutate catalog or settings rows directly; they read
  authoritative current values and timestamps from SQLite, validate allergen/dietary claims, and
  stage pending proposals in memory during the chat loop so they are published into `ai_proposals`
  atomically with the committed conversation turn (leaving zero visible or orphaned proposals if a
  turn aborts, fails, or exceeds budget). `POST /api/ai/chat` returns a PII-free `toolsUsed`
  summary (`{ name, ok }[]`) whenever tools run, plus `proposalId` (the latest created proposal)
  and `proposalIds` when proposals are created.

### Executor, results and audit

`executeTool` (chat loop) and `executeToolSync` (local MCP and server-side lookups) run the same
steps: resolve the tool, check live permissions, check the owner switches and the conversation
kind, validate the arguments, run, then record. A result is `{ ok, data, source: { tool, params,
asOf, businessDate }, truncated?, proposalId? }` or `{ ok: false, error: { code, message } }` with
`code` one of `unknown_tool`, `permission_denied`, `disabled`, `not_in_context`,
`invalid_arguments`, `timeout`, `execution_error`. `source.params` is redacted, `asOf` is an ISO
instant, and `businessDate` is the store's business day.

- **Caps:** each tool has a wall-clock cap (default 10 s) and a result size cap (default 32 KB).
  An oversized result sets `truncated: true`; the model-facing payload is cut at the same cap.
  The payload sent to the model also carries `truncated`, `asOf` and `businessDate`, so a capped
  list is never read as complete.
  Tools backed by synchronous SQLite cannot be pre-empted, so the synchronous path discards a
  result that arrives after the cap and returns `timeout`.
- **Conversation kind:** `contexts` on a tool narrows which tools a `general`, `inventory`,
  `sales`, `customers` or `products` conversation offers. A tool without `contexts` is offered in
  every kind. The kind only removes tools; permissions are checked the same way, so no kind can
  grant a tool the user lacks, and a hidden tool called anyway returns `not_in_context`.
- **Owner switches:** `ai_tools_enabled` turns every tool off (chat and local MCP; the model then
  gets no tools) and `ai_tools_disabled` lists the tools turned off one by one: every read tool and
  the six chat-only catalogue and customer write tools, the nine confirmed operations, `actions.prepare` and `menu.import.propose` (`switchable`). Other proposal tools follow the
  master switch only; a switched-off tool is not offered and returns `disabled` if called. They are managed in the AI settings tab and through
  `GET/PUT /api/ai/tool-settings`.
- **Rate limits:** each person may call each tool a limited number of times over a sliding minute:
  40 for read tools, 15 for proposal tools, 8 for confirmed operations, 6 for prepare-only cards, and
  3 for `invoices.export` (`rateLimitPerMinute` on the tool overrides the tier value). The count
  comes from `ai_tool_calls` rows that ran (`ok`, `error`, `timeout`), so it survives a restart and
  refusals never extend a lock-out. Past the limit the call fails with `rate_limited` and a message
  that names the limit and the seconds to wait; the model is told to say it is a rate limit. The
  refusal is audited with status `denied` and error code `rate_limited`. Server-side context lookups
  (`audit: false`) are not limited. These limits sit under the per-turn cap of 12 tool calls and the
  chat rate limiter.
- **Audit:** every call, including refused and invalid ones, appends a row to `ai_tool_calls`
  (migration 153): actor, tool id, redacted and size-bounded arguments, status (`ok`, `error`,
  `denied`, `invalid`, `disabled`, `timeout`), error code, duration, nullable `confirmation_id`
  and the model id. Prompts and results are never stored. Lookups the server makes for page
  context pass `audit: false`. A failed audit write never fails the call. `ai_tool_calls` is in
  `AI_ERASE_TABLES`, so it is skipped by export and import and erased from backups, pre-restore
  copies and database replacement together with the other AI tables.

### Confirmed operations

A tier 2 tool never changes anything when the model calls it. `run` calls `prepareConfirmation`,
which checks the user's live permissions, builds a preview from real data and stores one
`ai_confirmations` row (migration 154) bound to the actor, tool, argument hash (SHA-256 of the
canonical arguments), the preview hash and an expiry ten minutes ahead. The model receives only
`{ status: 'awaiting_confirmation', confirmationId }`; the preview, customer names and figures reach
the person alone. The chat loop emits `confirmation.required` with the card, `done` repeats the cards
of the turn, and the confirmations are bound to the saved conversation and reply once it is stored.
A retry cancels the pending cards of the reply it replaces, and the same call twice in one turn reuses
one card. Later turns tell the model only which tools were confirmed, cancelled, failed or expired.

`POST /api/ai/confirmations/:id/confirm` checks, in order: the confirmation belongs to the caller
(`404` otherwise) and is still `pending` (`409` with `executed`, `failed`, `cancelled` or `expired`
as `code`); the stored arguments still hash to the stored value; `ai.use`, the tool's permissions and
any extra permission the call needs (`supplies.manage` for a supply) are held now (`403`); the owner
has not turned the tool off (`409` `disabled`, and the card is cancelled); the conversation still
exists; and a fresh preview built from current data equals the stored one (`409` `stale`; the card
expires and a new one is needed). A single `UPDATE ... WHERE status = 'pending'` then takes the claim,
so two concurrent confirms execute once. The operation runs, the row ends `executed` or `failed`
(with the refusal), and an `ai_tool_calls` row carries the confirmation id. A failed run is never
replayed, an `executing` row left behind by a crash is shown as `failed` after two minutes, and a
removed or anonymized customer is erased from stored confirmations (arguments and preview cleared,
pending cards cancelled). Previews hold no phone, e-mail, address or payment data. Cards also close
when the owner turns the tool or all tools off, through `PUT /api/ai/tool-settings`.

Execution goes through the real route handler, not a copy: `callStaffRoute` runs the final handler
of `POST /api/products/:id/stock`, `POST /api/supplies/:id/movements`, `POST /api/orders`,
`PATCH /api/orders/:id/status` and `POST /api/printers/print-bill` through `invokeRoute` for the
confirming user, inside a change context whose audit source is `ai`. The handler therefore applies
its own role rules (kitchen stage rules for chefs and stations), shift and cash gates, scheduled
order locks, stock checks and idempotency; no order ownership check is added. A route that needs an
approval PIN refuses because none is sent, and the card reports the refusal: the PIN is only ever
typed on the normal screen. `orders.create` sends the route no prices: `quoteOrder` prices the same
lines with the menu price, the tax engine and the configured charges for the preview, the route
prices the order again when it runs, and the result reports whether the real total matched the
preview. A removed or inactive product, a table already in use or a stock refusal fails the action.
`orders.create` sends the confirmation id as the order `Idempotency-Key`.

`invoices.export` needs `reports.daily-sales.export`, the permission of the Reports screen's daily
invoices export. Its preview comes from `buildDailyInvoicesExportDataset` for a range of at most
366 business days (the invoice count and gross sales), and an empty range is refused. Confirming
records the person's go-ahead and returns the range; the panel then calls the existing
`GET /api/reports/daily-invoices/export` with the person's own session, which checks the permission
again, and saves the file through `exportReportAsPdf`. The executed card keeps a download button in
case the automatic save is blocked. The model never receives the file or any invoice content.

The panel renders `AiConfirmationCards` from `GET /api/ai/confirmations?conversationId=`, so pending
cards survive a reload. A card shows the server preview in the store's currency and number format,
disables Confirm while the reply is still streaming or when the tool or a permission is no longer
available, and shows the result, failure, `expired` and `cancelled` states.

### Daily summary

`reports_daily_summary` is a chat only read tool: one store business day (default today) with orders,
paid bills, net collected, refunds, tax, discounts, average ticket, payment methods, the top five
items and the change against the previous day. `main/services/ai/daily-summary.ts` computes every
figure from `buildDailySalesExportDataset()`, so the model only words them, and the result carries
no customer, staff or payment-reference data.

The same module can generate the summary on a schedule without any model call. Both switches live
in the `ai_daily_summary_config` setting and default to off; only `ai.manage` (owner) can change
them through `GET` and `PUT /api/ai/daily-summary`, and `POST /api/ai/daily-summary/preview` shows
today's text without storing or sending it.

- **Schedule.** `startDailySummaryScheduler()` starts after the servers listen, waits a minute for
  its first pass and then checks every five minutes. A pass generates the summary for the current
  business day once the store-local time reaches the configured time, measured from the business day
  start, and stores the text and its business date in `ai_daily_summary_state`. Passes never throw
  and are skipped during database maintenance.
- **Delivery.** A separate switch plus an owner-entered number sends the stored text through
  `whatsapp.sendMessage` with the existing `daily_sales_report` kind and the same formatter as the
  daily sales report. Report kinds bypass the customer automation checks, so the scheduler applies
  its own: offline mode and the store's WhatsApp quiet hours hold the send, a summary is sent at most
  once per business day, a held summary is still sent within 24 hours of generation, and three failed
  attempts end the retries. A WhatsApp connection that is closed is not counted as a failure.
  Passes never overlap, and the attempt is stored before each send; a send whose outcome was never
  recorded (the app stopped mid-send) is not repeated.
  Delivery failures are silent; the POS never waits on the scheduler.
- **Staff section.** `includeStaff` (default off, set through the same `PUT`) appends a plain text
  section from `main/services/staff-summary-section.ts`: collected and refunds per staff member for the
  business day and the number of flagged and unreviewed cash variances. It rides the same once per day,
  offline and quiet hours rules, and the stored in-app copy carries it too.

### Prepared actions

`actions.prepare` and `menu.import.propose` are the tier 3 tools. The `action` of `actions.prepare` is one of `refund`, `cancel_order`,
`cancel_item`, `void_item`, `discount`, `price_change`, `delete_product`, `delete_category` or
`delete_customer`. It stores an `ai_confirmations` row like a tier 2 tool, but the row can never be
claimed: `POST /api/ai/confirmations/:id/confirm` refuses it with `403` `prepare_only` before any
state changes, and the tool's `execute` always throws. The code has no import of `callStaffRoute`
or `invokeRoute` for it, so no write endpoint is reachable. Each action needs the permission of the
screen that completes it (`refunds.initiate`, `orders.status.update`, `orders.item.cancel`,
`orders.item.void`, `orders.discount.apply`, `catalog.manage`, or the entity's `REMOVAL_PERMISSIONS`),
checked when the card is prepared and again when it is listed.

The preview (`kind: 'action.prepared'`) holds the server's figures: the order number, the order or
line total to refund, the product's current price, and the value the user asked for (a discount or
a new price, shown as requested and never computed). The model receives only
`{ status: 'prepared_for_the_user' }`. The card's Open button navigates to the existing screen with a
`search` query parameter (`/orders`, `/products`, `/products?tab=categories`, `/customers`), which
those screens read into their search box; the person then uses the normal flow and its Staff
Approval PIN. The assistant never asks for, accepts or sees a PIN, and the argument schema rejects
unknown fields such as `pin`. Customer-related cards are erased with the customer like other
confirmations.

### Live vision check

`npm run live:ai-vision` sends a generated image to a real vision model and fails unless the reply
names its colour. It reads `FLO_LIVE_AI_PROVIDER`, `FLO_LIVE_AI_API_KEY`, `FLO_LIVE_AI_VISION_MODEL`
and, for `openai-compatible` or `local`, `FLO_LIVE_AI_BASE_URL` from the untracked
`.env.ai-live.local` file or the environment, and skips with a message when they are absent. It is
not part of `npm test` or CI.

### Live Cloudflare check

`npm run live:ai-cloudflare` lists the account's Workers AI models and finishes a chat that uses a tool.
It reads `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and optionally `FLO_LIVE_AI_CLOUDFLARE_MODEL`
from the same file or the environment, skips when they are absent, and is not part of `npm test` or CI.

### Menu import drafts

`menu.import.propose` turns a menu photo, PDF, spreadsheet or text the user attached into a draft of up
to 120 items (`name`, and when legible `category`, `category_parent`, `price`, `description`, `tags`).
It is a tier 3 tool: it stores an `ai_confirmations` row that can never be claimed, with a
`kind: 'menu.import'` preview (the first twelve items, the item count, the categories and how many
items have no readable price). The model receives only `{ status: 'draft_ready_for_review' }`.

The card's Review import button opens `/products?aiMenuDraft=<confirmation id>`. The products page
reads `GET /api/ai/confirmations/:id/menu-draft` (owner only, `catalog.import-export`, only while the
card is pending), which rebuilds the products CSV from the stored arguments with the store's number
format and `quote-v1` text encoding so item text cannot become a spreadsheet formula, and loads it into
the existing CSV import dialog. From there the normal preview, category review and confirm steps of
`POST /api/menu-csv/import/products` are the only way anything is written. An unreadable price stays
blank, so the review reports that row as invalid and skips it; nothing is defaulted or guessed. The
card expires with every other confirmation after ten minutes.

## Provider boundary

`main/services/ai-provider.ts` owns provider calls. The default is OpenRouter, which requires an
owner-supplied key before dispatch, pins requests to the official `https://openrouter.ai` origin,
and always uses public DNS lookup. A custom OpenAI-compatible HTTPS base URL and a local/LAN
endpoint (HTTP on loopback only, HTTPS required for private LAN hosts, rejecting link-local and
unspecified ranges at both URL validation and DNS lookup) are also accepted. Remote URLs pass
through `validateRemoteProviderUrl()` (outbound URL validation rejecting query strings, fragments,
`.lan`/`.home` suffixes, and single-label hostnames) and public DNS lookup. HTTP `3xx` redirects
are rejected (`502`) rather than followed so `Authorization` headers are never forwarded, response
bodies are capped at 2 MB, provider transport and route errors pass through `sanitizeLogTail()`
(with URLs stripped from transport errors), and in-flight calls abort cleanly on offline mode
toggle, client disconnect, or app shutdown.

API keys must be 1-500 printable visible ASCII characters (`0x21`-`0x7e`, checked on save, read, and
dispatch) and are encrypted with Electron `safeStorage` (rejecting Linux's insecure `basic_text`
fallback) in `ai-provider-key.enc` under application data, bound to the configured provider,
canonical base URL, and a database-stored `ai_credential_id` generation token. Changing the provider
or base URL without supplying a replacement key clears the stored credential (requiring confirmation
in the settings UI and rolling back the credential file if saving settings fails). The renderer
receives `keyConfigured` and `keyLastFour`, with `keyLastFour` populated only when the key is at
least 8 characters long (shorter keys display `****`). All `ai_*` settings are omitted from
`/api/settings` and rejected (`403`) on `/api/settings/:key`, `ai_base_url` is redacted in audit
logs, database export redacts `ai_*` settings (and import skips them), and neither database export
nor SQLite backup contains the key or `ai_*` settings. Database restore, downgrade recovery, JSON
import, factory initialize, and currency reset invalidate `ai_credential_id` before commit, remove
`ai-provider-key.enc` via `tryClearAiCredential()` (with startup reconciliation retrying deletion of
stale files), fail closed (`deleteCleanupPending` in-process and `ai_credential_id` mismatch across
restarts) if deletion fails, and report `cleanupPending: true` across restore, downgrade recovery,
import, initialize, and currency-reset flows.

Demo mode always selects the deterministic mock provider. It refuses API key modifications, does not
read, snapshot, or clear a credential, and makes no network requests, including when optional
network calls are disabled.

## Flo Credits

`flo-credits` is a built-in provider with no key and no editable fields (`system: true` in the provider
list; only its consent can change). Its code is `main/services/ai/credits/`: `availability.ts` decides
whether it is usable, `client.ts` signs and sends calls with the shared signer and the FloAdmin
identity (`api_key` and POS hash), `provider.ts` serves chat (streaming `/v1/ai/chat`), embeddings and
transcription, `image-providers.ts` serves images, and `state.ts` caches the last server balance,
catalogue and enabled or update-required flag in settings. The wire contract is
[AI credits protocol](../reference/credits-protocol.md).

- **Visibility.** The provider is listed and resolvable only when cloud services are registered and on,
  the POS is not in Offline mode and demo mode is off. If the server reports credits disabled, or a
  `min_protocol` newer than the app speaks, it is hidden and `GET /api/ai/credits` reports the reason
  (`disabled`, `update_required`). An existing assignment to a hidden Flo Credits fails at call time with
  `credits_unavailable`, `credits_disabled`, `credits_update_required` or `offline`. The three
  `credits_*` refusals (nothing was charged) let a consented own-key fallback take over like a
  transient failure; `offline` does not, because it stops every network provider. Demo mode keeps the mock provider and contacts nothing.
- **Capabilities.** It can be assigned to any capability, mixed with own-key providers, and used as a
  fallback. The model list is the gateway catalogue.
- **Consent.** Chat reaches it only after the owner consents to the `flo-credits` provider: the
  request passes through Flo's service to an upstream model provider. Consent is bound to the
  gateway address in effect when it was given (`ai_credits_consent_address`, the cloud server URL).
  When that address changes, the consent is cleared and has to be given again.
- **Voice.** Recordings have no assignment of their own: `POST /api/ai/transcribe` goes to the
  gateway when the saved `chat` assignment is Flo Credits, under the same consent, with the
  `ai_transcription_model` setting or the first catalogue model that can transcribe, and writes a
  `transcription` usage row in credits. Without a saved Flo Credits chat provider it uses the legacy
  provider as before.
- **Balance.** The server is the authority. The POS shows the cached balance with `asOf` and never
  blocks on it; a charge reported by the server in a final event updates the cache. An aborted stream
  settles only what the server reports. Each request owns one idempotency key, created where the operation starts (a chat round, an image
  job, a redemption, a checkout); only a retry of that same request reuses it. Redeem and checkout have
  no durable operation identity: a key does not survive a restart, so a resubmission after one is a new
  request.
- **Usage and budget.** Each call writes an `ai_usage` row with `source = 'credits'` and
  `credits_charged_micro` (the dollar columns stay empty). A turn that mixes a Flo Credits round and
  an own-key fallback round writes one row per accounting unit, so each keeps its own charge or cost;
  a charged reply that is refused (an empty answer, an unreadable image) keeps its charge. `ai_monthly_credits_budget_micro` caps a
  month's credits (0 is no cap) and is enforced before a call with `budget_exceeded`
  (`details.unit = 'credits'`), beside the dollar budget. The check counts charges of the running turn
  (including history summaries) and the reserved estimate of image jobs in flight, which are held until
  their usage rows are written. Dollar budgets apply only to rounds an own-key provider bills: a
  credits-only turn is not stopped by an exhausted dollar budget, and an own-key fallback takes its
  dollar hold before it runs. Image estimates use the catalogue price and
  return `basis: 'credits'` with `creditsMicro`.
- **Store builds.** For `mac_app_store` and `ms_store` installs `purchasesAllowed` is false: checkout is
  refused and no packages or prices are returned; balances and free grants keep working.
- **Settings and Copilot.** Settings, AI, shows the Flo Credits card (`AiCreditsCard`) under the
  provider list: cached balance with its `asOf` time, expiring credits, welcome-grant state, package
  buttons that open the hosted checkout in the system browser, code redemption and recent charges.
  Buying and redeeming need `ai.credits.manage`; the rest needs `ai.manage`. When the provider is
  hidden the card shows the reason from `GET /api/ai/credits`. The monthly credits budget is edited in
  credits beside the dollar budget. The Copilot shows a banner when the cached balance is under one
  credit and an assignment uses Flo Credits, offers a top-up or provider switch on
  `insufficient_credits`, and the image form shows the estimate in credits.
- **Boundary.** No order, billing, KDS or print path calls it; a test fails if code outside the AI
  modules imports the credits client.

## Errors, retries and fallbacks

Every AI failure leaves the server as `{ error, code, message, retryable, status, provider?, details? }`.
`classifyAiError` (`main/services/ai/errors.ts`) is the only place that maps a failure to a code, and
every AI route answers through `respondAiError`: chat, streaming, providers, assignments, the daily
summary and images. The message is a fixed plain sentence, never the provider's body, a header value or a key.
`provider` names the saved provider that failed. Transport errors, timeouts, rate limits and
`Retry-After` are raised where they happen (`ai-provider.ts`, `ai-provider-stream.ts`) as typed
errors, so classification does not parse message text for them.

| Code                                                                                      | Cause                                                                                                                    | Retryable | Next step the panel offers                              |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------- |
| `invalid_credentials`                                                                     | Provider answered 401 or 403, except a 403 for a plan limit                                                              | no        | Open the AI settings                                    |
| `insufficient_credits`                                                                    | Provider answered 402, or the Flo Credits balance cannot cover the request                                               | no        | Top up or switch provider in the AI settings            |
| `account_suspended`, `credits_disabled`, `credits_update_required`, `credits_unavailable` | Flo Credits refused: account suspended, turned off by the server, protocol too old, or not usable now (`details.reason`) | no        | Open the AI settings                                    |
| `model_unavailable`                                                                       | 404, or a 400 saying the model does not exist, or a 403 saying the plan does not include it                              | no        | Pick another model; a fallback is used first            |
| `tool_calling_unsupported`                                                                | 400 or 422 about tools, after the no-tools retry                                                                         | no        | Choose a compatible model                               |
| `rate_limited`                                                                            | 429; `details.retryAfterMs` carries `Retry-After`                                                                        | yes       | Try again, with the wait shown                          |
| `provider_unreachable`                                                                    | Refused or dropped connection, 5xx                                                                                       | yes       | Try again; a fallback is used first                     |
| `no_first_response`                                                                       | A stream sent nothing within the first-byte limit                                                                        | yes       | Open the AI settings; a fallback is used first          |
| `stalled`                                                                                 | A stream went quiet for longer than the silence limit                                                                    | yes       | Try again; a fallback is used first                     |
| `timeout`                                                                                 | The whole call passed its limit                                                                                          | yes       | Try again; a fallback is used first                     |
| `output_limit`                                                                            | No text or tool call, and the model stopped at its output limit                                                          | no        | Open the AI settings                                    |
| `empty_reply`                                                                             | No text or tool call for any other reason                                                                                | yes       | Open the AI settings                                    |
| `context_limit`                                                                           | 413, or a 400 about context length                                                                                       | no        | Start a new conversation, after one summarise-and-retry |
| `content_blocked`                                                                         | 400 naming a content or safety policy                                                                                    | no        | Rephrase the request                                    |
| `capability_unavailable`                                                                  | No usable model for the capability; `details` is `{ capability, reason }`                                                | no        | Open the AI settings                                    |
| `budget_exceeded`, `request_budget_exceeded`                                              | Monthly or per-request budget                                                                                            | no        | Open the AI settings                                    |
| `consent_required`, `offline`                                                             | No owner consent, or Offline mode                                                                                        | no, yes   | Open the AI settings, or leave Offline mode             |
| `forbidden`, `cancelled`, `invalid_request`, `internal`                                   | Role, Stop, validation, unexpected                                                                                       | no        | none                                                    |

`main/services/ai/deadline.ts` holds every chat time limit. A stream has 120 seconds to send its first
body byte, may then be silent for at most 90 seconds, and is capped at 15 minutes; any received byte,
including reasoning, restarts the silence limit. A reply that is not streamed has 180 seconds, the
connection test 90, and the summary of a long conversation 120. Flo Credits chat uses the stream limits.

`chatWithResilience` (`main/services/ai/resilient-chat.ts`) wraps every provider call of the tool loop:

1. A transient failure (429, 408, 500, 502, 503, 504, 529, a missed deadline, or a refused or dropped
   connection, with no usage billed) is retried once on the same model after about 0.6 to 0.85 seconds.
   A `Retry-After` of at most 5 seconds sets that pause; a longer one skips the retry. A missed deadline
   (`no_first_response`, `stalled`, `timeout`) is not repeated on the same model and goes straight to the
   fallbacks.
2. If the retry fails, or the model is unavailable, each fallback of the assignment is tried once, in
   order. A fallback runs only when its provider has the owner's consent and the model is not stored as
   unsupported for the capability (for chat, also not as unsupported for tool calling). Credentials,
   budget, consent, context and content errors never fall back. The reply carries the `fallback`
   notice (`{ from, to, model, code }`); later rounds of the same turn stay on the fallback model. Flo Credits `credits_disabled`,
   `credits_update_required` and `credits_unavailable` count as a reason to fall back.
3. Nothing is retried or rerouted once reply text has reached the client, or after Stop.
4. On `context_limit` with at least two earlier turns, one call summarises them
   (`context-recovery.ts`), the summary replaces them for this turn, and the turn is retried once. A
   second overflow, or a conversation with nothing to summarise, ends in `context_limit`. The summary
   call is counted in the turn's usage.

Image generation retries once only for a failure that happened before the provider could have worked
(rate limit, 5xx, refused connection), never after a timeout, and has no fallback: the cost shown to
the person belongs to the assigned model. A failed image keeps its prompt in the studio and offers
Retry. Vision turns use the chat path and its mapping.

## Degraded operation

The POS never imports the assistant: orders, billing, the KDS and printing run the same whether the
provider is unreachable, AI is disabled, Offline mode is on, or the AI data is damaged. The assistant
itself explains the state instead of failing:

- An unreachable provider answers `provider_unreachable`; withdrawn consent, a disabled assignment,
  Offline mode and a missing key answer `consent_required`, `capability_unavailable` (with the
  reason) and `offline`.
- A damaged `fallbacks_json` reads as no fallbacks, and an unreadable vault reads as no key, so the
  provider shows `no_key` instead of an error page. AI settings, providers and status endpoints keep
  loading, and the application starts with any of these rows or settings corrupted.

## Data lifecycle

`AI_ERASE_TABLES` in `main/db-extra-migrations.ts` lists every `ai_*` table, children before the
tables they reference. A new AI table must be added there; `tests/ai-data-lifecycle.test.ts` fails
when a table in a fresh database is missing from the list. The list drives:

- database export (the tables are left out and named in `redacted_fields`) and import (the tables
  are never written);
- `clearAiPrivateDataForBackup`, which deletes the rows and `ai_*` settings with `secure_delete` and
  vacuums, for backups, the automatic pre-migration copy, and the retained pre-restore copy;
- restore, which runs the same clearing on the restored database, so a file that still carries AI
  rows cannot bring them back, and factory reset, which starts from an empty database.

`ai_model_pricing` is on the list, so catalogue and manual prices are removed with the rest.

Restore, import and factory reset also delete the key vault `ai-provider-vault.enc` through
`tryClearAiCredential`. Keys never exist in the database.

## Request size

Each request carries the offered tool definitions, which are the largest part of it, the system
prompt, the history, and the tool outputs of earlier rounds. The history sent is bounded without
changing the stored conversation (`history-budget.ts`): each message is cut to 6,000 characters, the
oldest messages are dropped past 40,000 characters in total, and system notes are kept. Tool outputs
resent on later rounds are replaced by a short stub, oldest first, once they pass 120,000
characters; the figures of the answer stay bound to the full results. Listing the tools the user may
use resolves the effective permissions once per call and still reads them live on every round.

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

### Vision and documents

A turn with an image attachment runs on the `vision` assignment instead of `chat`, through
`resolveAiTurnTarget` (`main/services/ai/chat-target.ts`). The turn keeps its tools, so the same
model also drafts from what it reads. An unassigned, disabled, keyless or removed `vision`
assignment, or a model whose stored metadata says it cannot take images, fails with
`capability_unavailable` (HTTP `409`, and the `code` of the JSON error and the stream `error` event)
and a sentence naming the reason (`unassigned`, `disabled`, `provider_missing`, `no_key` or
`incompatible`); the panel links to the AI settings. No image is ever sent to the chat model instead.
Text-only turns are unaffected. An install still on the single-provider settings sends images through
that provider, using `ai_vision_model` when it is set; adopting those settings into saved providers
also assigns `vision`: to `ai_vision_model` when it was set, otherwise to the chat model unless that
model's stored metadata says vision is unsupported, so no existing owner loses chat or image input by
upgrading.

Spreadsheets (XLSX) are read in the main process with `exceljs`, only after admission, permission and
the turn-slot checks have passed, and sent as CSV text inside the same
nonce-delimited untrusted framing as other text files, within the shared 200,000-character budget
(at most eight sheets and 2,000 rows each; archives that would inflate past 60 MB are refused). PDFs
are passed to the provider as a document part: FloCafe ships no PDF text extractor and no page
renderer, so it does not extract text locally and cannot rasterise a scanned PDF. A provider that
cannot read PDFs rejects them, and the owner should photograph the pages instead.

When any attachment is present the system prompt adds extraction rules: transcribe only what is
legible, leave unreadable or absent fields blank, never infer prices, quantities, units, dates or
totals, and say which fields could not be read. Extractions only ever become drafts a person reviews:
a product label becomes a `catalog.product.create` proposal (the price is asked for when the label has
none), a supplier invoice becomes new supplies through `inventory.propose` and received quantities
through `inventory.adjust` with mode `increase`, each a confirmation card, and a menu becomes a
[menu import draft](#menu-import-drafts).

Voice capture is offered only when the active provider advertises `audioInput`, is audio-only, and
is limited to 60 seconds and 10 MB with an editable transcript kept separate from voice error
messages. Electron grants media capture only to the dashboard origin when audio was requested
without video. The combined permission handler preserves trusted-origin WebUSB,
`clipboard-sanitized-write`, and `fullscreen` permissions while denying camera/video, geolocation,
notifications, and foreign origins.

## Proposals and history

AI changes are structured proposals of at most 200 changes touching at most 25 distinct records
(`AI_PROPOSAL_MAX_RECORDS`): a longer proposal is rejected with a message asking for smaller ones,
whether it comes from a tool or from `POST /api/ai/proposals`. Each entity type has an adapter in
`main/services/ai/proposals/` that validates, reads, writes, reverses and permission-checks its
changes, and `ai-proposals.ts` only prepares, applies, undoes, discards and lists. Two kinds of
change exist:

- **Edits** are field-level `(entityType, entityId, field)` changes with `before`, `after` and
  `expectedUpdatedAt`: product `name`, `description`, `is_available` (mapped to `products.is_active`),
  `image_url` and `category_id`; category `name`, `description` and `is_available`
  (`categories.is_active`); customer `name`, `phone`, `email`, `address` and `notes`; and the text
  settings `receipt_footer` (`bill_footer_message`) and `qr_card_text` (`table_qr_design.footer`);
  and charge `name`, `value` and `is_active` (the `custom_charges` setting).
  Customer phones are stored in canonical E.164 form so the stored value equals the proposed one.
- **Creates** are one change per new record (`operation: 'create'`, `field: 'record'`, the whole
  record in `record`). A create is applied or skipped as one record: partial selection is per
  record. Applying calls the same function as the products, categories and customers routes
  (`createProductRecord`, `createCategoryRecord`, `createCustomerRecord`), so validation and defaults
  are the routes'. A product needs a price the user stated: a missing, negative or non-finite price
  is rejected by the tool schema and again by the server, and the tax fields stay on the products
  route default. A customer create never reactivates an inactive customer with the same phone.

Creates and edits accept no price, tax, cost, stock, discount, loyalty, balance or credit field, and
there is no delete tool. Everything is strictly validated for type, bounds and active rows again at
apply time, and the renderer's `POST /api/ai/proposals` body goes through the same normalisation as a
tool's changes; `operation: 'archive'` is rejected there. The apply path requires an explicit
non-empty selection when `selectedIds` is passed, keeps unselected changes pending on partial apply
(refreshing matching `expectedUpdatedAt` values on remaining entries for modified entities),
rechecks permissions, expected values, and timestamps, and commits selected changes as one atomic
batch whose created record ids are stored with the batch. Product writes emit `menu.product.updated`
(and `menu.product.availability_changed` when `is_available` changes); creates and edits emit the
routes' own events. Audit entries carry `source: ai`, `entityName`, `operation` (`apply` or `undo`),
the batch id, and model id, never the prompt. Undo of an edit checks both the current value and
post-apply timestamp. Undo of a create archives the record the way the UI delete does (products and
categories set `deleted_at`, customers set `is_active = 0`, since customers have no delete) and
answers `409` when the record no longer matches what was created, or is referenced: a product on an
order item or inventory link, a category with products or subcategories, a customer on an order,
bill, held order, loyalty entry or WhatsApp message. Undo also refreshes matching `expectedUpdatedAt`
values on the originating pending proposal when unselected entries remain, and restores prior
`ai_generated_image` provenance without archiving rejected AI images into `product_image_versions`.

Permissions are checked live at prepare, list, apply and undo. Proposals and batches that contain
customer changes are listed only to a user who still holds the matching customer permissions. The
model never receives stored customer phone, e-mail or address, nor the notes: tool results for
customer changes name only the customer id, the field and whether a value is set, error messages
repeat no contact data (a duplicate phone is reported without naming the customer), the audit row
and the echoed `source.params` keep only counts, ids and field names (`argsSummary`), and the
reviewing person alone sees the values in the proposal card. `ai_proposals` and `ai_batches` are in
`AI_ERASE_TABLES`, so export and import skip them and backups erase them. Deleting or anonymizing a
customer also removes that customer's changes from stored proposals and batches. When listed, a
change may carry display-only `labels` (category id to current name), which is never stored.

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
(`catalog.describe`, `catalog.propose`, `catalog.product.create`, `catalog.product.update`,
`catalog.category.create`, `catalog.category.update`, `menu.import.propose`, `images.propose`,
`inventory.propose`, `setup.propose`, or `settings.text.propose`) render `ProposalDiscernmentCue`
above the apply and discard controls with field-relevant checks (image accuracy for `images.propose`,
and prices, availability, tax categories, allergen/dietary claims, and generated copy for catalog
and text-setting proposals) before applying.

Conversation history is per-user (enforced on chat, history read, and history clear), bounded to
1-100 conversations (returning the latest 200 messages per conversation), and clearable.
Conversations, messages, proposals, undo batches, usage rows, and `ai_*` settings are removed from
database export and securely erased (`PRAGMA secure_delete = ON` + `VACUUM`) from local, downloaded,
and Google Drive backups, pre-restore safety copies, and pre-migration auto-backups so raw backup
files retain no plaintext AI prompts, responses, or `ai_*` settings. Prompts, attachments, and
transcripts are not telemetry fields.

## Local MCP server (opt-in)

A developer or owner can connect an outside agent, such as Claude Code, to the running store. The
server is off by default. Setup is in [Connecting an agent](../guides/connecting-an-agent.md); the
decisions are in [0008](../decisions/0008-mcp-writes.md).

### Listener

`main/ai-mcp-http-server.ts` serves JSON-RPC 2.0 over Streamable HTTP at
`POST http://127.0.0.1:<port>/mcp` (`2025-06-18`, and `2025-03-26` with batches of at most 10).

- It binds only `127.0.0.1`, on one port from `3004` to `3013` that is saved in `ai_mcp_port`. If the
  port is taken, the status and the settings card say so. It is never mounted on the LAN server.
- It checks the socket address, `Host` and any `Origin`, and buffers at most 512 KB before it takes a
  database slot.
- It closes when it is switched off, during a restore or import, and at shutdown.

### Tokens

`main/services/mcp/tokens.ts` keeps named tokens in `ai_mcp_tokens`. A token (`flo_mcp_<id>_<secret>`)
is shown once and stored as a salted hash.

- Each token has a list of permissions, an access level ("lookups only" or "changes too") and an
  optional end date. It belongs to the staff member who made it, and only they can widen it.
- Its rights are the token's list limited to what that person holds at that moment. A revoked token,
  a removed permission or a deactivated account takes effect on the next call.
- `main/services/permission-ceiling.ts` applies that limit inside the store's own permission checks,
  so a route cannot see more than the token holds.
- A token allows 60 calls a minute. Failed sign-ins are limited separately.
- Restore and import remove every token, and backups never contain them.

### Operations

`main/services/mcp/catalog/` lists every staff route in one of these classes. A test compares the list
with the registered routes, so a new route fails the build until it is classified.

| Class | What happens |
| --- | --- |
| `read` | Runs at once. |
| `write` | Everyday work: orders, menu, tables, stock, coupons. Runs at once if the token allows changes. |
| `approve` | Waits in Agent requests for the token's owner: deletions, settings, staff, permissions, restores, API keys, webhooks, customer messages and bulk customer exports. |
| `screen` | The agent prepares it and the person finishes it on its normal screen: payments, refunds, cancellations, discounts and cash. |
| Not offered | Listed in `not-offered.ts` with a reason, such as sign-in, pairing and screen plumbing. |

`main/services/mcp/rules.ts` raises the class when the content of a request needs it, for example a
status change that cancels an order.

`main/services/mcp/agent-call.ts` runs an operation as a loopback request to the store's own API with a
one-time value made in the same process. Validation, limits and audit are therefore the ones a screen
meets. A write needs a repeat key; the same key and request return the first answer.

### Agent requests

`main/services/mcp/approvals.ts` stores a prepared request in `ai_confirmations`, with a preview built
from the current record. Agent requests, in the sidebar, lists them for the person whose token asked.

- Approving checks the token, the permissions and the record again. A record that changed since makes
  the request expire.
- Requests about staff, permissions, API keys and integration settings also ask for the person's
  password or PIN.
- A request waits ten minutes and runs at most once. A token can have 20 waiting.
- An API key with `webhooks:manage` can leave a request for its own webhook in the same list.

### Secrets

`main/services/mcp/secrets.ts` hides credentials in every reply and refuses requests that carry a
password, PIN or provider key. A new API key or webhook secret appears only in the answer to the person
who approves it.

### Tools

| Tools | Use |
| --- | --- |
| `operations_*` | Find an operation, read its fields, then read with it, run it or prepare it. |
| `approvals_*` | Read or withdraw the token's own requests. |
| `integration_*` | Connect another system: guide, status, key and webhook requests, test, deliveries, links and a two-way check. |
| The read tools of `main/services/ai-tools.ts` | Ready-made lookups shared with the assistant. |

A reply is at most 32 KB and is cut at whole records, with an offset for the rest.

### Management and audit

`/api/ai/mcp/status`, `/config` and `/tokens` need `ai.manage`. `/api/ai/mcp/approvals` needs `ai.use`
and shows a person only their own requests. All `ai_mcp_*` settings are hidden from `/api/settings` and
left out of exports. `audit_log` records each token change, tool call, request and decision with the
token's id, never its secret.

### Remote package

[`mcp/`](../../mcp/README.md) is a separate stdio server for a developer on another computer. It calls
the [integration API](cloud-integrations.md#integration-api) with an API key and offers one tool for
each operation the key's scopes allow. It is private, is not part of the desktop app and does not reach
the local MCP server.

## Verification

```sh
npm run test:ai-assistant
npm run test:ai-page-context
npm run test:ai-rich-answers
npm run test:ai-grounding
npm run test:ai-semantic-tools
npm run test:ai-daily-summary
npm run test:ai-tool-registry
npm run test:ai-images
npm run test:ai-security-hardening
npm run test:ai-local-mcp
npm run test:mcp-tokens
npm run test:mcp-catalog
npm run test:mcp-operations
npm run test:mcp-approvals
npm run test:mcp-integrations
npm run test:mcp-remote        # after npm ci --prefix mcp
npm run test:ai-usage
npm run test:ai-usage-merge
npm run test:ai-resilience
npm run test:ai-degraded-mode
npm run test:ai-data-lifecycle
npm run lint
npm run build
npm run build:frontend
npm run i18n:check
```

`npm run live:ai-images` is an opt-in live check against real providers. It reads keys from the
untracked `.env.ai-live.local` (template: `tests/ai-images-live.env.example`), skips cleanly
without them, needs `FLO_LIVE_CONFIRM_COST=1` because it bills real images, and is not part of
`npm test` or CI.
