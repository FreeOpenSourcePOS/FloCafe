# RevFlo activation nudge

FloCafe reminds a store that has never paired a phone with the RevFlo app. There are two surfaces: a
"RevFlo" button in the title bar and mobile bar, and a rare non-modal card. Both lead to the RevFlo
card under Settings, Mobile access (`/settings?tab=mobile-access&section=revflo-mobile`). There is no
external link and no analytics event.

The code is [`shared/revflo-nudge.ts`](../../shared/revflo-nudge.ts),
[`main/services/revflo-nudge.ts`](../../main/services/revflo-nudge.ts),
[`main/services/connect/activation.ts`](../../main/services/connect/activation.ts),
[`main/routes/revflo-nudge.ts`](../../main/routes/revflo-nudge.ts) and
[`frontend/src/components/revflo/`](../../frontend/src/components/revflo).

## Activation

A store is activated once a phone has been paired, by manual approval or by QR. Turning RevFlo on
without pairing is not activation. Both pairing routes write the `revflo_activated` setting. A store
without that setting is recognised from a `connect.device_paired` audit entry, and the setting is
then written, because the owner can prune the audit log. Activation removes both surfaces for good;
revoking phones does not bring them back. No network call is involved.

## Who sees it

Neither surface appears in demo mode, offline mode, before onboarding completes, after activation,
or on a computer without secure storage. The person needs `mobile-access.manage`. While RevFlo is
off they must also be the owner with `cloud.manage`, because only they can turn it on. The button is
also hidden while the cart has items and on the KDS, standalone Server App and customer-display
routes. It does not depend on the card's thresholds or answers.

## Card rules

`REVFLO_NUDGE_DEFAULTS` holds the thresholds and the maintainer kill switch: install age of 3 days,
20 completed orders, 14 days between asks and after a snooze, 4 lifetime asks, and 7 quiet days after
a `local_diagnostics` problem. Every distribution channel is allowed.

The card appears only in the desktop app, at most once per session, and yields to the same screen
checks as the [review card](review-prompts.md), plus the Mobile access tab itself.

Only one unprompted surface shows at a time. The review card, this card, the sponsor thank-you
dialog, the diagnostics card and What's New each take the lock in
[`proactive-surface.ts`](../../frontend/src/lib/proactive-surface.ts) and wait while another holds it.

## State and API

State is the `revflo_nudge_state` setting (`asks`, `lastAskedAt`, `snoozedUntil`, `declined`). There
is no migration.

`GET /api/revflo-nudge/eligibility` returns `activated`, `show`, `buttonVisible` and `reason`.
`POST /api/revflo-nudge/events` accepts `shown`, `accepted`, `snoozed` and `declined`. Both require
`mobile-access.manage`. `shown` is re-evaluated by the server and returns `409` when refused; an
unknown event returns `400`. `accepted` only snoozes, since pairing may not be finished. `declined`
stops the card but keeps the button.
