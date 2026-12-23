# 0008: Outside agents work through the store's own API, and a person decides on sensitive changes

Status: Accepted
Recorded: 2026-12-24

## Context

The local MCP server offered lookups only. Developers want an agent that can do what the app can do,
above all connect another system in both directions. An agent can misread a request, repeat it, or
follow text planted in a record, so full access to a live store needs firm limits.

## Decision

- **One catalog of every staff route.** Each route is offered with a class or listed with a reason. A
  test compares the list with the registered routes. Tools search the catalog, so the agent sees a few
  tools instead of hundreds.
- **The store's own API does the work.** An operation runs as a loopback request, so its validation,
  permission checks, limits and audit are those of the app. The alternative, separate write code for
  agents, would drift from the screens.
- **A token never exceeds its owner.** Its permissions are limited, at each call, to what its staff
  member holds. The limit applies inside the permission resolver, not only in front of the route.
- **Everyday changes run at once.** Orders, menu, prices, tables, stock and coupons do not wait when a
  token allows changes. They need a repeat key.
- **Sensitive changes wait for a person.** The app shows a preview built by the store. Staff,
  permissions, API keys and integration settings also ask for a password or PIN.
- **Money and cancellations are finished on their own screens**, as in [0006](0006-ai-tool-execution.md).
  A single Approve button would let one click move money.
- **Secrets stay in the app.** Replies are cleaned and new keys are shown only to the person who
  approves them.
- **The server stays on this computer.** A developer elsewhere uses the integration API, directly or
  through the package in `mcp/`, with a key and its scopes.

## Consequences

- A new staff route fails the build until someone decides how agents may use it.
- A route's own rate limit also applies to agents.
- A person has to be at the app for sensitive work. Requests that wait too long expire.
- The remote package has its own dependency on the MCP SDK, which the desktop app does not carry.
