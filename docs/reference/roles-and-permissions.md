# Roles and permissions

FloCafe has five fixed staff identities: owner, manager, cashier, server, and chef. This page is
the in-app **permission editor and UI capability matrix**: what each role can reach in the
interface, and how an owner changes that.

It is not the full authorization reference. The backend enforces authorization by resolving an
effective permission set from SQLite for every protected action, across roughly 245
`requirePermission`/`requireAnyPermission` call sites plus a handful of reviewed context-policy
role checks that no middleware sees; that surface is described in
[the authentication and authorization page](../architecture/authentication-and-authorization.md).
Read this page to understand what a role sees today and how to change it, and that page to
understand the resolution model and what stays role-based on purpose.

Unlike the identities themselves, **access is configurable.** An owner edits role defaults and
per-user exceptions from **Staff > Role permissions**; there is no separate IAM product, but there
is no fixed, uneditable permission grant either.

## Source of truth

The runtime source of truth is
[`shared/permissions.ts`](../../shared/permissions.ts): `PERMISSION_DEFINITIONS` is the complete,
executable catalog — every permission id, its area, its shipped default roles, whether it is
owner-configurable, and its risk tier. `authorization.manage` and `staff.privileged.manage` are
marked `configurable: false`; they are protected and always resolve to the active owner (see
[Resolution model](#resolution-model)). `bills.delete`, `offline-mode.manage`,
`demo-mode.manage`, `audit.security.view`, `ai.manage`, and `ai.credits.manage` are also
`configurable: false`: no override can grant them, so they stay with the owner.

For each permission, the effective value for a request resolves in this order:

1. The protected owner rule, for the two protected permissions above. The other non-configurable
   permissions accept no override and keep their owner default.
2. An explicit user override (`allow` or `deny`), if one exists for that user and permission.
3. An explicit role override (`allow` or `deny`), if one exists for that role and permission.
4. The shipped default in `PERMISSION_DEFINITIONS`.

An override is sparse: choosing **Inherit** in the editor deletes the override row rather than
copying the current resolved value, so a permission introduced by a later upgrade receives its
reviewed shipped default rather than silently freezing at whatever it resolved to before the
upgrade. [`main/services/authorization.ts`](../../main/services/authorization.ts) implements this
resolution and is read from current database state on every protected action — nothing is cached
in the JWT, and a change takes effect on the requesting user's next request without a sign-out.

## Resolution model

`authorization.manage` (who can reach this editor) and `staff.privileged.manage` (who can modify
an owner or manager account) are protected: an active owner always has them, and no override, role
change, or upgrade can grant either to another role. This guarantees the product always has a
recoverable administration path and that account control over owner/manager users cannot be
delegated away.

The owner-only `/api/authorization` API backs this page:

| Method   | Endpoint                                     | Purpose                                                                      |
| -------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET`    | `/api/authorization/catalog`                 | The stable permission catalog and the role identities.                       |
| `GET`    | `/api/authorization/roles`                   | Every role's effective permissions, overrides, and revision.                 |
| `PUT`    | `/api/authorization/roles/:role`             | Atomically replace one role's override set.                                  |
| `GET`    | `/api/authorization/users`                   | The staff list this editor's per-user picker uses.                           |
| `GET`    | `/api/authorization/users/:userId`           | One user's effective permissions, overrides, and revision.                   |
| `PUT`    | `/api/authorization/users/:userId`           | Atomically replace one user's override set.                                  |
| `DELETE` | `/api/authorization/users/:userId/overrides` | Clear every override for a user, restoring inheritance.                      |
| `GET`    | `/api/authorization/audit`                   | Newest-first change history: actor, target, permission, before/after effect. |

Every `PUT`/`DELETE` body must carry the last-seen `revision` string; a stale revision — another
owner saved first — returns `409` with the current state, rather than silently overwriting it.
Override entries are `{ "permission_id": "...", "effect": "allow" | "deny" }`; an unknown,
duplicate, or protected permission id rejects the whole request. Writes are one SQLite
transaction and append rows to `authorization_audit_log`, which **Staff > Permission change
history** renders below the editor.

`role_permission_overrides`, `user_permission_overrides`, and `authorization_audit_log` were added
in schema migration v93.

## Allowed menu categories

**Staff > Allowed menu categories** limits what the cashier, server, and chef roles, or one staff
member, can sell. This is separate from the permissions above and from the kitchen category
assignment in `users.category_ids`, which only scopes kitchen display actions.

- A role is set to **All** (the default) or **Selected**. A staff member uses the role setting unless
  they have their own **All** or **Selected** setting. Owners and managers always sell the whole menu.
- A selected category includes its subcategories at every depth. New top-level categories are not
  added to a selected list, and products without a category are not sold under one. If every
  selected category is removed, nothing can be sold.
- The POS and the Server App load the menu with `for_sale=1`, so the grid, search, and barcode scan
  show only what the signed-in person can sell. Other product and category lists are unchanged.
- The backend refuses a restricted product with `403` and code `PRODUCT_NOT_ALLOWED` when it creates
  an order, adds or replaces an item, raises a quantity, or restores a cancelled item. Lowering a
  quantity, cancelling, and taking payment are not limited, and every order stays visible.
- Customer QR and channel orders, including those a restricted person accepts, and API-key orders
  are not limited.

[`main/services/menu-access.ts`](../../main/services/menu-access.ts) holds the rules.
`role_menu_access` and `user_menu_access` (schema migration v166) store only non-default settings,
are included in database export and import, and changes are audited as `menu_access.updated`. An
import applies them only when the importer has `authorization.manage`.

## Permission matrix

The table below is the **shipped default** — what each role can reach with zero overrides applied,
which is also exactly what every existing installation resolves to immediately after upgrading to
this feature. A check means the role reaches the capability by default. A dash means it does not.
An owner can flip any configurable cell for a role, or for one user, from the in-app editor.

| Area         | Capability                                                 | Owner | Manager | Cashier | Server | Chef |
| ------------ | ---------------------------------------------------------- | :---: | :-----: | :-----: | :----: | :--: |
| Orders       | Use the POS terminal                                       |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Reports      | View the owner dashboard                                   |   ✓   |    —    |    —    |   —    |  —   |
| Orders       | View and create orders                                     |   ✓   |    ✓    |    ✓    |   ✓    |  —   |
| Orders       | Update order status                                        |   ✓   |    ✓    |    ✓    |   ✓    |  ✓   |
| Orders       | Accept and reject online orders                            |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Orders       | Change the customer on an order                            |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Apply manual order and item discounts                      |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Orders       | Apply coupons at checkout                                  |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Orders       | Create, issue and report on coupons                        |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Cancel pending order items                                 |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Void in-progress order items (Staff Approval PIN may be required) |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Restore cancelled order items                              |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Edit quantity or replace order items                       |   ✓   |    —    |    —    |   —    |  —   |
| Orders       | Override order item prices                                 |   ✓   |    —    |    —    |   —    |  —   |
| Orders       | Create and manage held orders                              |   ✓   |    ✓    |    ✓    |   ✓    |  —   |
| Payments     | View bills, take payments, and print receipts              |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Payments     | Manage invoices (fixed owner permission)                   |   ✓   |    —    |    —    |   —    |  —   |
| Payments     | Apply bill discounts                                       |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | Mark bills printed                                         |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Payments     | View payment methods                                       |   ✓   |    ✓    |    ✓    |   ✓    |  ✓   |
| Payments     | Manage payment methods                                     |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | View expenses and balances                                 |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | Create and correct expense records                         |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | Record expense payments                                    |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | Reverse expense payments                                   |   ✓   |    ✓    |    —    |   —    |  —   |
| Payments     | Print bills and kitchen tickets (see **Server bill printing**) |   ✓   |    ✓    |    ✓    |   ✓    |  —   |
| Payments     | Open a cash shift                                          |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Payments     | Close own cash shift (owner/manager can close any)         |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Customers    | View, search, and create customers                         |   ✓   |    ✓    |    ✓    |   ✓    |  —   |
| Customers    | Edit customers                                             |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Customers    | Repair customer phone records                              |   ✓   |    ✓    |    —    |   —    |  —   |
| Customers    | Clean up customer records                                  |   ✓   |    —    |    —    |   —    |  —   |
| Menu         | Manage products, categories, and addons                    |   ✓   |    ✓    |    —    |   —    |  —   |
| Menu         | Import and export menu data                                |   ✓   |    ✓    |    —    |   —    |  —   |
| Menu         | Manage supplies and recipes                                |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Manage tables                                              |   ✓   |    ✓    |    —    |   —    |  —   |
| Orders       | Move orders between tables                                 |   ✓   |    ✓    |    ✓    |   ✓    |  —   |
| Kitchen      | Use the kitchen display system                             |   ✓   |    ✓    |    —    |   —    |  ✓   |
| Kitchen      | Pair a kitchen display                                     |   ✓   |    ✓    |    —    |   —    |  —   |
| Kitchen      | Manage kitchen stations and assignments                    |   ✓   |    ✓    |    —    |   —    |  —   |
| Reports      | View sales and operations reports                          |   ✓   |    ✓    |    —    |   —    |  —   |
| Reports      | View own collected sales and shift reports                 |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Reports      | View financial figures (revenue, refunds, payment mix)     |   ✓   |    —    |    —    |   —    |  —   |
| Staff        | View and manage staff accounts                             |   ✓   |    ✓    |    —    |   —    |  —   |
| Staff        | Reset staff passwords and PINs without their current credentials |   ✓   |    —    |    —    |   —    |  —   |
| Staff        | Manage owner and manager accounts and roles                |   ✓   |    —    |    —    |   —    |  —   |
| Staff        | Manage cashier, server, and chef accounts                  |   ✓   |    ✓    |    —    |   —    |  —   |
| Staff        | Manage role and user permissions                           |   ✓   |    —    |    —    |   —    |  —   |
| Settings     | View store and operational settings                        |   ✓   |    ✓    |    ✓    |   ✓    |  ✓   |
| Settings     | Change store and operational settings                      |   ✓   |    ✓    |    —    |   —    |  —   |
| Settings     | View and test tax packs                                    |   ✓   |    ✓    |    —    |   —    |  —   |
| Settings     | Install, activate, and manage tax packs                    |   ✓   |    —    |    —    |   —    |  —   |
| Settings     | Change tax configuration                                   |   ✓   |    ✓    |    —    |   —    |  —   |
| Settings     | View print templates                                       |   ✓   |    ✓    |    —    |   —    |  —   |
| Settings     | Manage print templates                                     |   ✓   |    —    |    —    |   —    |  —   |
| Settings     | Manage printers                                            |   ✓   |    ✓    |    —    |   —    |  —   |
| Integrations | Use WhatsApp messaging                                     |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Integrations | Configure WhatsApp                                         |   ✓   |    ✓    |    —    |   —    |  —   |
| Integrations | Manage cloud settings                                      |   ✓   |    ✓    |    —    |   —    |  —   |
| Integrations | Manage Google Drive backups                                |   ✓   |    —    |    —    |   —    |  —   |
| Integrations | Manage cloud account and data controls                     |   ✓   |    —    |    —    |   —    |  —   |
| Integrations | Manage API keys and webhooks                               |   ✓   |    —    |    —    |   —    |  —   |
| System       | Use database tools and backups                             |   ✓   |    —    |    —    |   —    |  —   |
| System       | View the audit log                                         |   ✓   |    ✓    |    —    |   —    |  —   |
| System       | View security entries in the audit log                     |   ✓   |    —    |    —    |   —    |  —   |
| System       | Export the audit log                                       |   ✓   |    —    |    —    |   —    |  —   |
| System       | Turn Offline mode on or off                                |   ✓   |    —    |    —    |   —    |  —   |
| System       | Start Demo mode and delete demo data                       |   ✓   |    —    |    —    |   —    |  —   |
| System       | Manage mobile access (FloConnect device pairing)           |   ✓   |    —    |    —    |   —    |  —   |
| System       | Use the optional AI assistant                              |   ✓   |    ✓    |    —    |   —    |  —   |
| System       | Configure AI assistant provider, credentials, budgets, and local MCP |   ✓   |    —    |    —    |   —    |  —   |
| Orders       | Use the standalone Server App                              |   ✓   |    ✓    |    —    |   ✓    |  —   |
| Orders       | Manage channel orders (inbox accept, reject, and pause)    |   ✓   |    ✓    |    ✓    |   —    |  —   |
| Support      | Contact support and view diagnostics                       |   ✓   |    ✓    |    ✓    |   ✓    |  ✓   |

AI proposals never widen what a role can do. The assistant prepares menu product and category
changes with `catalog.manage`, new customers with `customers.create` and customer edits with
`customers.edit` and `customers.view`, always on top of `ai.use`, and each is checked again when the
proposal is listed, applied and undone. Customer proposals are listed only to someone who still holds
those permissions.

Confirmed AI operations never widen a role either. `inventory.adjust` needs `inventory.manage` (and
`supplies.manage` for a supply), `inventory.propose` needs `catalog.import-export`, `orders.create` needs `orders.create`, `orders.set_status` needs
`orders.status.update`, `partners.map_item` needs `orders.read` and `orders.status.update`, `receipts.print` needs `printing.execute` and `invoices.export` needs
`reports.daily-sales.export`, always on top of `ai.use`. They
are checked when the assistant prepares the action and again when the person confirms it, and the
route they run applies its own rules (kitchen stage and station limits, shift and cash gates,
scheduled-order locks, no approval PIN). Orders are not ownership gated. Cancelling, voiding,
refunding, discounts, price changes and deletions are never executed by the assistant: it can leave
a card that opens the normal screen, and `actions.prepare` needs the permission of that screen
(`refunds.initiate`, `orders.status.update`, `orders.item.cancel`, `orders.item.void`,
`orders.discount.apply`, `catalog.manage` or the entity's removal permission) on top of `ai.use`.

Provider failures never change who may do what. A fallback model answers only for a provider the
owner consented to, receives the same tools the user's live permissions allow for that turn, and
cannot be reached by a role without `ai.use`. Provider settings and assignments, including the
fallback list, belong to `ai.manage`. So do the usage dashboard and the model price book
(`GET /api/ai/usage`, `GET`, `PUT` and `DELETE /api/ai/pricing`): they show every user's requests,
failures and tool activity and can change what the estimates assume, so `ai.use` alone is refused.
Viewing the Flo Credits balance, catalogue and recent charges needs `ai.manage`; buying credits and
redeeming a code (`POST /api/ai/credits/checkout`, `POST /api/ai/credits/redeem`) need
`ai.credits.manage`, which is owner-only like `ai.manage`.

The non-configurable owner-only permissions listed in [Source of truth](#source-of-truth) are not
editable in the table above; every other row is `configurable: true` in `shared/permissions.ts` and
can be overridden per role or per user.

## Scope notes

**Delete, archive, and restore.** Each record type uses the permission that already manages it:
menu records `catalog.manage`, supplies and recipes `supplies.manage`, tables `tables.manage`, kitchen
stations `kitchen.stations.manage`, printers `printers.manage`, payment methods
`payment-methods.manage`, expense categories `expenses.manage`, and counters `settings.manage` plus
the owner role. Deleting or anonymizing a customer needs `customers.cleanup`. Removing staff follows
the staff management rules below, and permanent deletion also needs the Master PIN. Clearing the menu
needs `catalog.manage` and the Master PIN.

**Coupons.** `coupons.manage` creates coupons, issues codes and reads their phone numbers.
`coupons.redeem` applies and removes one at checkout and never asks for a manager PIN, because the
terms were set by whoever holds `coupons.manage`. The store's manual discount mode, limits and
approval setting do not apply to coupons. The coupon report also opens with `reports.view`. See
[coupons](../architecture/order-lifecycle.md#coupons).

**Roadmap.** Every signed-in staff member, whatever their role, can read the roadmap, vote once per
feature and take the vote back. No permission gates it.

**Online orders.** `channel-orders.manage` opens the incoming order inbox, pauses ordering, rejects
orders, clears customer requests for the waiter or bill, and triggers Demo simulations; accepting an
order also needs `orders.create`. Reading inbox settings (`GET /api/channel-orders/settings`) is
allowed with `channel-orders.manage`, `settings.view`, or `settings.manage`. Changing how orders are
accepted (`PUT /api/channel-orders/settings`) needs `settings.manage`, as does managing the gateway,
customer ordering page, and table codes: `settings.view` alone can view gateway status and the table
code list without tokens or links, and printing a slip also needs `printing.execute`. See
[channel orders](../architecture/order-lifecycle.md#channel-orders) and
[the API reference](api.md#channel-orders).

**Online payments.** `online-payments.manage` is owner-only by default and controls provider
credentials, payment availability, verification and checkout settings. Confirming or declining a customer's
Manual-confirm payment needs `channel-orders.manage` and `payments.take`.

**Integration API.** `integrations.manage` manages keys, webhooks and menu write-back. Granting a key
a scope also needs the matching staff permission, and the key loses the scope if the accountable
person loses that permission. See
[the integration API](../architecture/cloud-integrations.md#integration-api).

**Dropbox backups.** `dropbox.manage` is owner-only by default and controls connection, backup,
retention, deletion and restore. A restore additionally requires the Master PIN and the exact
confirmation phrase. `database.manage` continues to control local backup and database tools, and changing the
shared cloud backup schedule.

**Demo mode.** Starting also needs the Master PIN, and every change is accepted from the POS
computer only. See [Demo mode](../architecture/demo-mode.md#entering-and-leaving).

**Audit log.** Exporting needs `audit.view` as well as `audit.export`. Pruning old entries additionally requires the
owner role and the Master PIN, even when export is granted to someone else.

**Sound alerts.** On the main API, the alert feed and the sound library need `settings.view`;
changing sounds or the alert configuration needs `settings.manage`. Each alert is heard only by staff holding one of its
permissions in `shared/sound-alerts.ts`. The kitchen display server serves the library and sound
files to any session it accepts.

**Editable, not read-only.** The in-app table lets an owner choose Inherit, Allow, or Deny for
every configurable permission, per role or for one staff member's exceptions. A role change
retains that user's exceptions; the editor shows their source (shipped default, role override, or
user override) so they can be reviewed or cleared. **Staff > Permission change history** lists
every save.

**Cash shifts.** Opening, viewing, and closing shifts are gated by `cash.shifts.open`,
`cash.shifts.view`, and `cash.shifts.close`. Non-`owner`/`manager` roles (such as `cashier`) may
only view, preview, close, attach explicit drawer movements to, read/export the shift X-report, or
print the shift Z-report (`POST /api/cash-closures/:id/print`)
for the shift they opened (`403` when targeting another user's shift), whereas an `owner` or
`manager` can inspect, export, print, and close any staff member's shift, with the closing actor recorded
on the closure row. On `POST /api/cash-sessions/:id/close` and `POST /api/cash-closures/movements`,
the own-session rule is enforced inside the write transaction, where the stored session and the
actor are read together. This is a context policy, not a permission - see
[the authentication and authorization page](../architecture/authentication-and-authorization.md),
[business time](../architecture/business-time.md#cash-closures), and per-route error codes in
[Cash sessions](api.md#cash-sessions), [Cash closures](api.md#cash-closures), and
[Reports](api.md#reports).

**Own reports.** `reports.own.view` (shipped to owner, manager, and cashier) opens **My reports** and
`/api/my-reports`: collected sales, refunds, orders taken, payment methods, discounts and
cancellations, and the person's own shifts with Z history. Money is credited to the staff member
who collected the payment (`collected_by` on the payment line; older lines fall back to the opener
of the line's shift, then to the order creator, and are marked estimated). Holders of only
`reports.own.view` get `403 staff_report_forbidden` for another `staff_id`, and the shift X-report
routes (`/x-report`, `/x-report/print`, `/x-report/export`) require an own `session_id` for them;
every other report and export stays behind `reports.view` and its siblings. With
`one_shift_per_staff` off, an opener's shift report covers the whole shared drawer; personal
totals come from My reports. Owners and managers (holders of `reports.view`) can pick any staff
member on the same page.

**Cash variance review.** `cash.variance.review` (owner and manager by default) opens **Variance
review** and the `/api/cash-variances` list, count, review and settings routes, and the
variance-review badge in the sidebar. Review is bookkeeping only: it never blocks closing a shift
and never changes the closure row. Only the owner can change the variance tolerance and the
shift-close message. `GET /api/cash-variances/policy` also answers holders of `cash.shifts.close`,
so the close dialogs can preview the flag. `GET /api/staff-reports/comparison` needs `reports.view`;
its money columns are returned only to holders of `reports.financial.view`. Holders of only
`reports.own.view` get `403` on every one of these routes.

**Item sales.** `GET /api/item-sales` and `/api/item-sales/options` need `reports.view`. Money per
staff member, here and in `topProducts` filtered by `staff_id`, is returned only to holders of
`reports.financial.view`. See [item sales](api.md#item-sales).

**Order cancellation and completion overrides.** Staff holding `orders.status.update` can cancel a
whole order without a PIN only while the order and all of its items are `pending` and no bill holds
collected funds. If the order or any item has advanced to `preparing` or later, or if any bill holds
recorded collected payment, an active owner or manager approval PIN (`override_pin`, with
`orders.status.update` and `orders.item.cancel`) is required. Completing an order blocked by
unsettled payable bills, an unbilled positive total, or undelivered kitchen items (when
`require_kitchen_delivered_before_settlement` applies) likewise requires an explicit active owner or
manager PIN (with `payments.take` when overriding unsettled payment), even when the logged-in user
is already an owner or manager. Full safeguard, restock, and audit rules are in
[the Orders API reference](api.md#orders).

**Paid bill payment method correction.** Only an active `owner` or `manager` holding `payments.take`
can correct the tender method on a recorded payment line of a `paid` bill
(`PATCH /api/bills/:id/payments/:index/method`) while its cash shift (if recorded in one) and store business day remain
open (`Yes (with Staff Approval PIN)` for Owner and Manager; `No` for Cashier, Server, and Chef).
Every correction requires an active `owner` or `manager` Staff Approval PIN (`override_pin`,
`approver_id`); a `cashier`, `server`, or `chef` caller or PIN never authorizes this action (`403`).
Full shift, refund, split-sibling, amount-immutability, and audit rules are in
[the Bills API reference](api.md#bills).

**Owner visibility.** The permission editor itself is rendered only for an authenticated user
holding `authorization.manage` — an active owner, always. The API enforces this independently;
hiding a control in the interface is not a security boundary.

**KDS scope.** Chef access is narrowed further by the user's assigned `category_ids` and by
kitchen station assignment, on top of the `kitchen.use`/`kitchen.status.update` permissions. Owner
and manager KDS access is unrestricted by category, subject to the KDS being enabled. Station and
category narrowing is re-evaluated inside the transaction that applies a status change; see
[the authentication and authorization page](../architecture/authentication-and-authorization.md).

**Orders are never ownership-gated.** Anyone with the relevant order permission — the "View and
create orders" row above — can view and act on every order, including ones other staff created.
There is no per-order `user_id` check anywhere in the authorization model. Restriction is by
permission and, for kitchen operations, by KDS stage, station, and category. Accountability comes
from audit attribution, not from hiding orders between staff. Multi-counter ordering follows this
invariant: counter roles (`ordering`, `payment`, `combined`) guide interface defaults, but staff
permissions remain authoritative and orders are never ownership-gated across counters.

**Expenses.** Expense records are store-wide: `expenses.view` reads them, and `expenses.manage`
together with view writes, voids, and replaces them. There is no per-expense ownership check, and
every mutation is attributed to the authenticated actor. `expenses.pay` and `expenses.reverse` are
separate configurable ids for payment and reversal authority, so neither is implied by the manage
grant. Cash payments and cash reversals also need `cash.movements.manage` and a real open shift,
because each writes one linked drawer movement; that session requirement is deliberate and does not
follow the configurable `require_open_shift` gate. `expenses.view` also gates the Expenses page and
its navigation entry; the page offers payment, reversal, void, and replacement only when the
matching grant is present, and it never opens a shift or grants a permission on the operator's
behalf. The [Expenses API reference](api.md#expenses) lists the expense operations exposed over
HTTP.

**Server App.** The standalone Server App is gated by `server-app.use`, shipped by default to
`server`, `manager`, and `owner`. When the feature is disabled its routes return 404 rather than
403, so the surface is not discoverable. It is separate from the dashboard navigation.

**Server bill printing.** `printing.execute` lets the `server` role print kitchen tickets. Printing a
bill from the POS or Orders also needs `bills.print` for that user or role, or the store-wide
`server_app_bill_printing_enabled` setting. The Server App prints its order slip on send only while
that setting is on, whatever permissions the user holds.

**Staff management.** Managers can create and edit operational staff details by default (`staff.operational.manage`),
but cannot modify or deactivate owner or manager accounts: that needs the protected
`staff.privileged.manage`, which only an owner holds. Resetting an existing staff member's password or PIN without their current credential (`PUT /api/staff/:id` with a non-empty `password` or defined `pin`) additionally requires `staff.credentials.reset`, which ships to `owner` by default and can be granted to managers for operational staff targets (`cashier`, `server`, `chef`). Only an owner can change the role on an
existing account. Demoting or deactivating an account is refused when no other active account
would still hold all four of `authorization.manage`, `staff.privileged.manage`,
`staff.operational.manage`, and `settings.manage`, so the last administrator is protected even
while other active owners remain who have been denied one of those capabilities.

**Staff PINs and Staff Approval PINs.** Every active user regardless of role (`owner`, `manager`, `cashier`, `server`, `chef`) can change their own password (`POST /api/auth/password/change`) and set or change their own 4-6 digit sign-in PIN (`POST /api/auth/pin/change`, verifying `current_pin` when a PIN is already set or `current_password` on first-time setup). Owners (and managers granted `staff.credentials.reset` for operational staff) can also set, reset, or clear a 4-6 digit PIN in
Staff management for quick user switching on shared terminals, while only active `owner` and
`manager` PINs qualify as a Staff Approval PIN. See
[PIN quick user switch and terminal lock](../architecture/authentication-and-authorization.md#pin-quick-user-switch-and-terminal-lock).

**Conditional surfaces.** Business type, feature settings such as KDS or WhatsApp, and account
state can hide or disable a surface independently of whether the permission is granted.

**Settings controls and navigation.** Staff holding `settings.view` (shipped to all roles) can view
the Settings page. Tabs, cards, and individual configuration controls that require administrative or
domain-specific permissions (such as `settings.manage`, `tax-configuration.manage`, `printers.manage`,
`cloud.manage`, `whatsapp.manage`, `database.manage`, or the `owner` role) are rendered strictly
read-only or disabled for users lacking the matching grant. Desktop update controls (such as
automatic check toggling and beta channel opt-in) require `settings.manage` both in the interface
and at the Electron IPC boundary. Unsaved-change navigation intercepts activate only when saveable
dirty changes exist for the current user, preventing read-only users from being trapped on `/settings`.

## Presentation

The in-app editor uses roles or one selected staff member as the subject, and permissions as rows,
grouped by area, with a semantic HTML table, an Effective column pairing check/dash icons with
explicit Allowed/Not allowed text, and an Override column offering Inherit/Allow/Deny per row. It
keeps horizontal overflow with a sticky capability column so cross-permission comparison stays fast
at narrow desktop widths. The pattern follows
[W3C table guidance](https://www.w3.org/WAI/tutorials/tables/),
[GOV.UK table guidance](https://design-system.service.gov.uk/components/table/), and
[WCAG guidance on non-color state indicators](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html).

## Verification

```sh
npm run test:authorization-permissions
npm run test:self-service-credentials
npm run test:staff-authz
npm run test:orders-authz
npm run test:settings-ipc-rbac
npm run test:kds-integration
npm run test:server-app-server-role
```

A static audit test rejects any newly introduced `requireRole(...)` runtime gate in
`main/routes/`. Direct role checks remain only as reviewed context policy - see
[Configurable permissions](../architecture/authentication-and-authorization.md#configurable-permissions) -
none of which decide whether a request may attempt the operation at all.
