# 0007: AI providers are saved records, each capability has its own assignment, and failures are typed

Status: Accepted
Recorded: 2026-12-15

## Context

The assistant began with one provider, one key and one model in settings. Chat, photo reading and
image generation need different models, owners use more than one provider (a cloud service and a
local server), and a failing provider must not leave the assistant guessing, silently using a model
that cannot do the job, or sending store text to a provider the owner never approved.

## Decision

- A provider is a saved record in `ai_providers` (kind, address, consent time, status). Keys and
  custom headers are never in the database: they live in an encrypted vault file, bound to the
  provider kind and address they were entered for, so changing either drops them.
- Each capability (`chat`, `reasoning`, `vision`, `image_generation`, `embedding`) has one assignment
  in `ai_capability_assignments`: a provider, a model, up to three fallbacks and an enabled flag.
  Assigning a model to one capability never assigns it to another, and a model that is not stored as
  `supported` needs an explicit acknowledgement.
- Resolution never borrows another capability's model. A capability that is unassigned, disabled, keyless or
  pointing at a removed provider fails with `capability_unavailable` and a reason, and the panel links to the
  settings. Support for a capability comes from provider metadata or a probe, never from a model's name.
- Consent is per provider and is cleared when its kind or address changes. A request, a test and a
  fallback only reach a provider that has consent.
- Every failure is classified once, in `main/services/ai/errors.ts`, into
  `{ code, message, retryable, provider?, details? }`. Messages are fixed plain sentences and never
  contain a key, a header value or the provider's body.
- Resilience is bounded and explicit. A transient failure is retried once, then each fallback runs
  once and the reply says a fallback answered. A model that fails the capability check, a provider
  without consent, and credential, budget, context and content errors are never used as a fallback.
  A context overflow is summarised and retried once. Nothing is retried after reply text has started
  streaming.
- The assistant is optional. The POS never imports it, so an unreachable provider, AI disabled,
  Offline mode, or corrupted AI rows and vault leave orders, billing, the KDS and printing unchanged.
- Every `ai_*` table is listed in `AI_ERASE_TABLES` and so is excluded from export and import,
  scrubbed from backups and pre-restore copies, and cleared on restore and factory reset. A test
  fails when a new AI table is missing from the list.

## Alternatives rejected

- **One provider with a model per capability inside it.** It cannot express a local server for
  chat plus a cloud service for images, and it ties a key to a model list.
- **Falling back to any model that answers.** A model that cannot call tools or read images fails in
  ways that look like answers, and a provider without consent would receive store data.
- **Automatic retries without a limit, or retrying after text streamed.** It multiplies cost and
  shows the person duplicated text.
- **Showing the provider's own error text.** It can echo request content or secrets, and it differs
  per vendor, so no plain next step can be offered.

## Consequences

- Adding a provider kind means a URL policy, a key format and a compatibility entry, not a new
  settings page.
- A fallback that has a different price makes the cost of a turn differ from the assigned model's;
  usage records the model that answered.
- A new AI table must be added to `AI_ERASE_TABLES`, and `tests/ai-data-lifecycle.test.ts` checks it.

## Verification

```sh
npm run test:ai-provider-registry
npm run test:ai-resilience
npm run test:ai-degraded-mode
npm run test:ai-data-lifecycle
```
