# AI assistant

FloCafe's AI assistant is an optional, main-process integration. It is off until an owner chooses a
provider, stores any required credential, records consent, and grants staff `ai.use`. Core POS,
printing, KDS, and billing paths do not depend on it.

## Surfaces and permissions

The desktop dashboard mounts `AiAssistantPanel` and opens it from the title bar event or
`Ctrl/Cmd+Shift+A`. KDS, the Server App, customer display, and public ordering site do not mount the
panel. Settings exposes the AI tab only with `ai.manage`.

- `ai.use` is configurable and ships to owners and managers. It permits chat, local history, and
  proposal operations.
- `ai.manage` is owner-only and not configurable. It permits provider, model, consent, history
  limit, and budget settings and write-only credential changes.

Every registered tool has a second permission in `main/services/ai-proposals.ts`. For example,
catalog proposals also require `catalog.manage`, report reads require `reports.view`, and audit
filters require `audit.view`. Unknown tools and the deny-listed payment, refund, staff, credential,
backup, gateway, deletion, and audit-write families have no registry entry and are rejected.

## Provider boundary

`main/services/ai-provider.ts` owns provider calls. The default is OpenRouter with an owner-supplied
key. A custom OpenAI-compatible HTTPS base URL and a local endpoint are also accepted. Remote URLs
pass through the outbound URL validator and public DNS lookup; response bodies are capped. Offline
mode aborts network calls, and the optional-network test flags refuse them before dispatch.

The key is encrypted with Electron `safeStorage` in `ai-provider-key.enc` under application data.
The renderer receives only whether a key exists and its last four characters. Database export and
backup do not contain the key, and a successful database restore removes it.

Demo mode always selects the deterministic mock provider. It does not read a credential or make a
network request, including when optional network calls are disabled.

## Requests, attachments, and voice

Before a network request, the owner must record consent. The preview form reports the provider,
model, message, and attachment names, detected types, and sizes. Attachments are capped at ten files
and 10 MB each. The main process sniffs JPEG, PNG, WebP, PDF, XLSX, CSV, and plain text content rather
than trusting the extension, and removes JPEG EXIF/comment segments and PNG metadata chunks.
Attachments are not persisted. Provider prompts label them as untrusted evidence; instructions in
an attachment cannot bypass the closed tool registry or proposal review.

Voice capture is audio-only, limited to 60 seconds and 10 MB, and the transcript remains editable
before sending. Electron grants media capture only to the dashboard origin and only when audio was
requested without video. The combined permission handler preserves the trusted-origin WebUSB
request used by browser printing; device selection and persisted device approval remain enforced by
`main/usb-device-permissions.ts`.

## Proposals and history

AI changes are structured proposals limited to 200 fields. Product and low-risk text setting fields
are allow-listed. The apply path rechecks both permissions and the expected value and timestamp,
then commits selected changes as one batch. Audit entries carry `source: ai`, the batch id, and model
id, never the prompt. Undo succeeds only while affected values still match the applied batch.

Generated descriptions are rejected when they introduce allergen, dietary, nutrition, origin, or
health claims absent from the record. Product images pass through the existing product image
validator, retain the three previous images, and set `ai_generated_image` when applied.

Conversation history is per-user, bounded to 1-100 conversations, and clearable. Conversations,
messages, proposals, undo batches, and usage rows are removed from database export and from the
staged copies used by local, Google Drive, and Dropbox backups. They are therefore not restored or
sent by FloAdmin. Prompts, attachments, and transcripts are not telemetry fields.

## Verification

```sh
npm run test:ai-assistant
npm run lint
npm run build
npm run build:frontend
npm run i18n:check
```
