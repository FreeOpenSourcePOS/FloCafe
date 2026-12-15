# AI credits protocol

How the POS `flo-credits` provider talks to the AI credits gateway. The gateway holds Flo's
provider keys, checks a balance, forwards the request, meters real usage and charges a ledger. The
POS shows a cached balance and never decides a charge. The shared types and validators are
[`shared/credits-protocol.ts`](../../shared/credits-protocol.ts); the contract fixtures used by both
sides are [`shared/credits-fixtures.ts`](../../shared/credits-fixtures.ts). What the server must
guarantee behind this contract is in the [gateway specification](credits-gateway-spec.md).

## Identity and headers

Credits reuse the FloAdmin install identity. Every call is signed with the shared signer
(`buildSignedHeaders` in `main/services/cloud-signer.ts`), the same one `CloudSyncService` uses:

| Header | Content |
| --- | --- |
| `Authorization` | `Bearer <api_key>` |
| `X-Flo-POS-Hash` | The install fingerprint |
| `X-Flo-Timestamp` | ISO time; the server accepts a skew of 5 minutes |
| `X-Flo-Nonce` | Unique per request; a repeated nonce is rejected |
| `X-Flo-Body-SHA256` | SHA-256 of the exact body, empty for `GET` |
| `X-Flo-Signature` | `sha256=` and the HMAC-SHA256 of `METHOD`, path with query, timestamp, nonce and body hash joined by newlines, keyed by the api key |

Credits calls add two headers:

| Header | Content |
| --- | --- |
| `X-Flo-Protocol` | The protocol version the POS speaks (`CREDITS_PROTOCOL_VERSION`) |
| `Idempotency-Key` | Required on every `POST`, up to 128 characters. The same key with the same body replays the stored reply and charges nothing again; the same key with a different body is `bad_request`. |

A failed signature, a stale timestamp or a replayed nonce is HTTP 401 with code `bad_request`.

## Units

Amounts are integer micro-credits (`MicroCredits`): 1,000,000 micro-credits is one credit. Every
amount, charge and balance in the protocol is a safe integer. What a credit is worth in money is a
server setting and is not part of the protocol.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/ai/credits` | `CreditsBalance`: balance, expiring portions, welcome-grant state, packages, `enabled`, `min_protocol`, `as_of` |
| `GET /v1/ai/catalog` | `CreditsCatalog`: models enabled for credits with capabilities, free-tier eligibility, limits and the credit price table |
| `POST /v1/ai/chat` | OpenAI-compatible chat body, always streamed |
| `POST /v1/ai/images` | `ImageRequest` to `ImageResponse` |
| `POST /v1/ai/embeddings` | `EmbeddingsRequest` to `EmbeddingsResponse` |
| `POST /v1/ai/transcribe` | `TranscribeRequest` (base64 audio, at most 60 seconds) to `TranscribeResponse` |
| `GET /v1/ai/usage` | `UsageResponse`: ledger lines for the store. Query: `from`, `to` (ISO), `limit` (1 to 200, default 50), `cursor` |
| `POST /v1/ai/checkout` | `{ package_id, currency }` to `{ checkout_url, expires_at }`; the URL is HTTPS and opens in the system browser |
| `POST /v1/ai/redeem` | `{ code }` to `{ credited, balance }` |

Every non-chat success body carries `credits_charged`, `balance` and `request_id` where a charge
applies. A request body is at most 16 MB.

## Chat stream

The reply is `text/event-stream`. Each event is `event: <name>` and `data: <json>` followed by a
blank line:

| Event | Data |
| --- | --- |
| `chunk` | An OpenAI-style `chat.completion.chunk`, passed through |
| `final` | `ChatFinalEvent`: `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`), `credits_charged`, `balance`, `finish_reason`, `request_id` |
| `error` | A `CreditsErrorBody`, sent when the failure happens after the stream has started |
| `done` | The literal `[DONE]`, last |

`ChatSseParser` parses the stream incrementally and rejects malformed chunks and a `final` event
that fails validation. A stream that ends without `final` means the charge is unknown; the POS
refreshes the balance from `GET /v1/ai/credits`.

## Errors

A failure is `{ "error": { "code", "message", "request_id"? } }` with the HTTP status below.

| Code | Status | Meaning and extra fields |
| --- | --- | --- |
| `insufficient_credits` | 402 | The balance cannot cover the estimate. Carries `balance` and `required`. |
| `credits_disabled` | 403 | Credits are off for this store |
| `account_suspended` | 403 | The account is suspended |
| `model_unavailable` | 404 | Unknown model, or one without the requested capability |
| `rate_limited` | 429 | Carries `retry_after_seconds`, also sent as `Retry-After` |
| `upstream_error` | 502 | The provider failed. Nothing is charged. |
| `bad_request` | 400 | Invalid body, missing or conflicting idempotency key, bad signature (401) |
| `update_required` | 426 | The server needs a newer protocol. Carries `min_protocol`. |

`parseCreditsError(status, body)` maps a failed reply to a `CreditsProtocolError`; an unrecognised
shape becomes `upstream_error`.

## Update required

The POS stops using credits and shows "update required" when `isUpdateRequired` is true: the server
answered `update_required`, or `GET /v1/ai/credits` reports a `min_protocol` above
`CREDITS_PROTOCOL_VERSION`. Only credits stop; bring-your-own-key providers and the POS keep
working.

## Validators

`validateCreditsBalance`, `validateCreditsCatalog`, `validateChatRequest`, `validateChatFinalEvent`,
`validateImageRequest`, `validateImageResponse`, `validateEmbeddingsRequest`,
`validateEmbeddingsResponse`, `validateTranscribeRequest`, `validateTranscribeResponse`,
`validateUsageResponse`, `validateCheckoutRequest`, `validateCheckoutResponse`,
`validateRedeemRequest`, `validateRedeemResponse` and `validateCreditsErrorBody` return
`{ ok: true, value }` or `{ ok: false, error }`. A client validates every reply before using it;
a server validates every request body.

## Verification

`npm run test:credits-protocol` checks the validators against the fixtures, rejects malformed
payloads, and drives `tests/helpers/mock-credits-gateway.ts`: signatures, replayed nonces,
idempotent retries, the hold and settle arithmetic, aborts and every error code.
