# 0006: AI tools run through one registry and executor, and financial actions are prepare-only

Status: Accepted; the limits on local MCP clients are replaced by [0008](0008-mcp-writes.md)
Recorded: 2026-12-12

## Context

The assistant needs tools to read store data and stage changes. Tools were first a single array
inside `ai-tools.ts`, executed synchronously, and the same logic had to serve chat, local MCP
clients and page context. Later tiers (confirmed operations, financial actions) need a place to
declare risk, permissions and previews without each tool re-implementing validation, authorisation
and audit.

## Decision

- Every tool is an `AiTool` in `main/services/ai/tools/`: dotted id, description, `inputSchema`,
  tier, permissions from `shared/permissions.ts`, optional conversation kinds, and `run`. One
  executor validates, authorises against live permissions, applies the owner switches, runs under a
  time cap, caps the result size and records an `ai_tool_calls` row.
- Provider-facing names are the dotted ids with `.` replaced by `_`, so existing local MCP clients
  keep working.
- Arguments are checked by a small in-repo validator for the JSON Schema subset the tools use. The
  repository has no schema library and the subset is a few dozen lines, so no dependency is added.
  Unknown fields are rejected at every level.
- A conversation kind only removes tools from the offer; it never grants one.
- Tiers: 0 read, 1 proposal, 2 confirmed operation. Tier 3 (refunds, voids, cancellations, discounts, price overrides, deletions, cash) is
  prepare-only: `actions.prepare` leaves a card with a server-built summary and a button that opens
  the normal screen, where a person enters the Staff Approval PIN. A tier 3 confirmation can never
  be claimed (`prepare_only`) and its tool has no route access, so the executor has no path that
  runs a tier 3 action.
- A tool can be `chatOnly`: it is offered to the chat loop but never listed, granted or run for local
  MCP clients, so adding lookups cannot widen what an existing MCP token reads. Store lookups that
  return customer, order, payment or staff data are chat only and never return contact data,
  credentials, payment references or free-text notes.
- Tier 1 proposals are applied through per-entity adapters (product, setting, category, customer, charge).
  A create is one record, applied or skipped as a whole, written by the same function the
  products, categories and customers routes use, and reversed by the soft delete the UI uses, which
  refuses with `409` when the record changed or is referenced. A proposal touches at most 25
  records; larger changes need a confirmed tier 2 path. Money, tax, cost, stock, discount and
  loyalty fields are never proposable, and there is no delete tool.
  The one exception is the owner's charge definitions (`setup.propose`: service, packaging and
  other charges), because they are owner-configured settings with a reviewable before and after
  and the Settings > Charges validation. Charge proposals set no tax category, and tax settings,
  tax packs and printers are not proposable at all: the tool only points at their screens.
- A tier 2 tool only prepares: it stores a single-use `ai_confirmations` row holding a server-built
  preview, bound to actor, conversation, tool, argument hash and a ten-minute expiry. Confirming
  rechecks the owner, expiry, state, live permissions, the owner's tool switch and that the data still
  matches the preview, takes the claim in one conditional update, and runs the existing route handler
  for that user with audit source `ai`. Handlers are reused through `invokeRoute` because the order,
  status and stock logic lives inline in route handlers that are at their line ceilings; a copy
  would drift, and extracting them would rewrite handlers of several hundred lines. A refusal, including a missing approval PIN, is
  recorded as a failed confirmation and never retried. Confirmed operations are chat only, offered
  only in the conversation kinds that fit them, never run by local MCP, and the model only learns that
  a confirmation is pending. The tier 2 tools are `inventory.adjust`, `inventory.propose` (new supplies and recipes, written by the existing inventory CSV import routes and so undoable as an import batch), `orders.create`,
  `orders.set_status`, `receipts.print`, `partners.map_item` (one held partner item matched to a
  product through the existing mapping route, so a person accepts or edits suggestions one by one)
  and `invoices.export` (whose confirmation releases a download the panel fetches from the existing
  export route); cancellation and voids are tier 3 (`actions.prepare`).
- The daily summary is a chat only read tool over the daily sales dataset, and its schedule and WhatsApp
  delivery are separate owner opt-ins, both off by default. Delivery goes to one owner-entered number
  through the report message kind, never to customers, and does not need a model.
- Customer contact data is shown to the person reviewing a proposal and never to the model: results,
  errors and audit rows carry ids, field names and counts only.
- The owner can turn every tool off and can turn read tools and the chat-only write tools off one
  by one. The audit table holds
  arguments in redacted form and never prompts, and is erased with the other AI tables.

## Consequences

- Adding a tool is one definition in the domain file; validation, permissions, caps and audit come
  with it.
- Synchronous SQLite work cannot be interrupted, so the time cap on that path discards a late
  result rather than stopping the work.
- Per-person, per-tool rate limits are counted from `ai_tool_calls`, so they need no new table and
  survive a restart.
- A route handler that changes its request or response shape must keep the tier 2 operations working;
  `tests/ai-confirmations.test.ts` runs each through the real handler.
