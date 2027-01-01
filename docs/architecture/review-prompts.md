# Review prompts

FloCafe invites the owner of a store to review the store listing their copy came from. There are two
surfaces: a rare, non-modal card, and a "Leave a review" button that stays available in the title
bar. The button is hidden in demo mode, for users without `settings.manage`, while the cart has
items, and on the KDS, standalone Server App, and customer-display routes (`isReviewSurfaceVisible`). There is no Settings page, no analytics event, and no free-text destination.

The relevant code is [`shared/review-prompt.ts`](../../shared/review-prompt.ts),
[`main/services/review-prompt.ts`](../../main/services/review-prompt.ts),
[`main/routes/review-prompt.ts`](../../main/routes/review-prompt.ts), the `review-open-link`
handler in [`main/ipc.ts`](../../main/ipc.ts), `resolveDistributionChannel()` in
[`main/build-flavor.ts`](../../main/build-flavor.ts), and
[`frontend/src/components/review/`](../../frontend/src/components/review).

## Distribution channels

`resolveDistributionChannel()` returns `mas`, `msstore`, `snap`, `flatpak`, `appimage`, or `direct`.
It is computed on every call and never persisted. `isStoreBuild()` is unchanged and does not
consult it.

`REVIEW_CHANNEL_POLICY` decides per channel whether the card may appear (`proactive`), whether the
button is shown (`persistentButton`), and which destination applies.

| Channel                                 | Card | Button | Destination |
| --------------------------------------- | ---- | ------ | ----------- |
| `mas`                                   | no   | yes    | `mas`       |
| `msstore`                               | yes  | yes    | `msstore`   |
| `snap`, `flatpak`, `appimage`, `direct` | no   | no     | `github`    |

The Mac App Store never gets a proactive prompt. When the button is shown, the Help menu also has
a "Leave a Review" item that triggers the same action.

## Eligibility

`evaluateReviewPrompt` is a pure function shared by the main process, the renderer, and the tests.
The server evaluates it with the signals from `gatherReviewSignals`; the renderer adds vetoes from
`ReviewClientEnv` (tour, open dialog, non-empty cart, suppressed route, unhealthy server, another
surface already showing).

Hard blockers: the kill switch, a channel that is not proactive, demo mode, offline mode, onboarding
incomplete, an opt-out, a completed review, the lifetime ask cap, the cooldown and snooze windows, an ask already made for this app version, a
recent version change, and a recent problem (a `local_diagnostics` row). Threshold constants live in
`REVIEW_PROMPT_DEFAULTS`; they are not user settings.

Volume thresholds: install age, distinct business days with a completed order, completed orders,
launches (a floor only), and closed shifts. Business days use the store timezone and day-start
offset through `businessDateForInstant`, not raw UTC arithmetic.

An ask also needs a moment: a closed day (cash closure within the moment window) or a crossed
order milestone. `pickReviewVariant` chooses the copy: day close, milestone, or last ask.

Routes under `REVIEW_SUPPRESSED_PATHS` (POS, KDS, customer display, Server App, auth, setup) never
show the card.

## State

State lives in the `settings` table; there is no migration.

| Key                                                      | Content                                                                                                                                                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review_prompt_state`                                    | JSON: `asks`, `lastAskedAt`, `snoozedUntil`, `lastVersionAsked`, `lastAction`, `completed`, `declined`, `ordersAtLastAsk`, `lastMoment`. `parseReviewPromptState` never throws and falls back to the empty state. |
| `review_launch_count`                                    | Incremented once per process, only after onboarding.                                                                                                                                                              |
| `review_last_seen_version` / `review_version_changed_at` | Stamped when the app version changes.                                                                                                                                                                             |

## API and IPC

- `GET /api/review-prompt/eligibility` and `POST /api/review-prompt/events` require
  `settings.manage`. The `shown` event re-evaluates eligibility and returns `409` if the rules say
  no, so a client cannot force an ask. Invalid events return `400`.
- Actions are `shown`, `accepted`, `snoozed`, and `declined`. Escape and the close button count as a
  snooze.
- `review-open-link` takes only a destination id (`mas`, `msstore`, `github`) and an auth token. It
  refuses in demo mode, offline mode, and under the e2e no-network switches, requires
  `settings.manage`, and rejects any id that is not the current channel's destination. Main maps the
  id to an exact URL, tries `url`, then `fallbackUrl` when the first cannot launch, and checks each
  with `isAllowedReviewUrl`.

## Renderer

`ReviewFloCafeButton` sits before the support button in the title bar and the mobile bar. It plays
one nudge per session (`review-nudge.ts`, a non-moving highlight under `prefers-reduced-motion`),
and only if rendered. `ReviewPromptHost` evaluates after a short settle, rechecks at most every
15 minutes, and shows at most one card per session. It takes turns with the other unprompted
surfaces, including the [RevFlo nudge](cloud-integrations.md#floconnect). After a snooze or opt-out the host shows a toast
and requests the button nudge.

Store names are constants in `review-client.ts`, not locale keys. The "tell us" link goes to
`/support` and appears only with `support.use`.
