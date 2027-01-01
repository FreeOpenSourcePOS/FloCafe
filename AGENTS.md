# FloCafe agent guide

FloCafe is an open-source, offline-first Electron desktop POS.

## Orientation & layout

- **Main process (`main/`):** Electron lifecycle and IPC (`main/index.ts`), Express API on `:3001` (`main/server.ts`), standalone KDS server on `:3002` (`main/kds-server.ts`), Server App on `:3003` (`main/server-app.ts`), SQLite database access via `better-sqlite3`, ESC/POS printing ([`main/printers/AGENTS.md`](main/printers/AGENTS.md)), and background services.
- **Frontend (`frontend/src/`):** Next.js 16.5 and React 19 application ([`frontend/AGENTS.md`](frontend/AGENTS.md), [`docs/STYLEGUIDE.md`](docs/STYLEGUIDE.md)), Zustand state, UI components, and translations.
- **Tests (`tests/`):** Backend unit, integration, and release test suites.
- **Documentation (`docs/`):** Current-system architecture, contracts, and developer/maintainer procedures (see [docs/README.md](docs/README.md)).
- **Contribution rubric & workflows:** Review [Contribution & test quality rubric](CONTRIBUTING.md#contribution--test-quality-rubric) before non-trivial changes; `.github/` holds issue/PR templates, CODEOWNERS, and CI workflows.

## Documentation

`docs/` describes the current supported system: architecture, contracts, invariants, developer
workflows, and maintainer workflows. It does not preserve development history. Plans, research
notes, audits, PR handoffs, verification transcripts, and future proposals belong in issues, specs,
or PRs.

- Update the existing canonical page. Create a new page only when no current page owns the subject.
- Replace stale text; do not append corrections, date sections, or phase notes. Remove superseded
  material in the same change.
- Verify every behavioral claim against current code, tests, or configuration before writing it.
  When code and documentation disagree, investigate and fix the documentation.
- Keep the detailed documentation-authoring rules in [DOCUMENTATION.md](DOCUMENTATION.md). They
  apply to agents and human contributors alike.

Source-of-truth order: current runtime code; current tests and executable contracts; explicit
product decisions ([`docs/reference/product-invariants.md`](docs/reference/product-invariants.md));
repository configuration and workflows; existing documentation, as research material only.

**Conflict precedence:** the approved task defines the intended change; current code and tests
define existing behavior; the core invariants below and
[`docs/reference/product-invariants.md`](docs/reference/product-invariants.md) define boundaries the
implementation must not violate.

## Core invariants

1. **Offline-first operation:** Core POS operation (orders, billing, KDS, printing) must function without internet connectivity. Optional network features (Google Drive, WhatsApp, cloud reporting) run only when explicitly configured and must fail gracefully when offline.
2. **Data safety:** Existing customer data must survive upgrades. Never reset, truncate, or drop user databases as a shortcut for migration design.
3. **Architecture boundaries:** UI language, tenant regional settings, and tax/compliance behavior are separate, decoupled domains.
4. **Business timestamps:** Persisted timestamps follow FloCafe's canonical storage conventions; configured store timezone applies to business-local presentation, day/shift boundaries, and reporting intervals.
5. **Backend authority:** Security-critical, payment, and tax calculations remain backend-authoritative.
6. **Orders are never ownership-gated:** FloCafe is an open system for order visibility - any staff role with order access can see and act on any order, regardless of who created it. Authorization is restricted by role (page/feature access) and by specific action (e.g. KDS stage transitions are chef/manager/owner-only, narrowed further by station/category assignment), never by comparing `order.user_id`/item creator against the current user. Accountability comes from audit attribution (every write is recorded against the authenticated actor), not from hiding orders between staff. Do not add or reintroduce a `role === 'server' && order.user_id !== user.userId`-style check anywhere in the backend; see `docs/reference/product-invariants.md` and [`docs/reference/roles-and-permissions.md`](docs/reference/roles-and-permissions.md).
7. **Reuse before adding:** Reuse existing helpers, utilities, and dependencies before introducing new packages.
8. **Scope discipline:** Implement only the approved task. Do not make opportunistic refactors across unrelated files.
9. **Recovery must stay usable:** Backup restore is a deliberate disaster-recovery action. Prefer restoring the selected backup as the authoritative store state over merging it with the failed installation. Do not add speculative compatibility or security-preservation layers that can reject an otherwise valid backup without a demonstrated, material risk and explicit product approval. Keep the essential safeguards: authorization and confirmation before restore, integrity and schema validation, an automatic pre-restore recovery copy, forward migrations, and invalidation of transient sessions and pairing tokens. Recovery success takes priority over preserving easily reconfigurable local state such as staff activation, kitchen-station assignments, or device settings.

## Sharp edges & operational rules

- **Frontend & static export:** See [`frontend/AGENTS.md`](frontend/AGENTS.md) and [`docs/STYLEGUIDE.md`](docs/STYLEGUIDE.md).
- **Printing & receipt oracle:** See [`main/printers/AGENTS.md`](main/printers/AGENTS.md).
- **Port contention on dev/test:** Daemons hold `:3001` (API), `:3002` (KDS), and `:3003` (Server App). On `EADDRINUSE`, run `npm run clean` (`node kill-ports.js 3001 3002 3003`).
- **Tests must be able to fail and actually run:** New suites use throwing `assert*OrThrow` helpers from `tests/helpers/test-setup.ts` (or `node:assert/strict`) and must be wired into `package.json` so `npm run test:script-coverage` passes.
- **Source-budget ratchets:** Do not grow >1,000-line files, add raw hex colors outside allowlists, or add whole-store Zustand selectors (`npm run check:ratchets`).
- **Match compatibility effort to demonstrated migration risk:** Prefer simple, reconfigurable defaults over multi-layer compatibility state unless users depend on legacy behavior; stop and confirm substantial compatibility tradeoffs first.
- **Review quota & push batching:** Batch all automated-review fixes (CodeRabbit/Greptile) into one verified push. After a second finding on code you just patched, reconsider the design before patching again.
- **No unapproved mutations:** Never create, edit, close, label, assign, commit, tag, push, merge, or enable auto-merge on GitHub issues/PRs or git without explicit instruction. Ambiguous future-state wording (e.g. "once green it will merge") is not authorization.
- **Secrets, specs & security:** Never commit credentials, keys, `.env` files, customer data, backups, internal URLs, or private tokens; never add the private `specs` repo as a submodule or wire it into build/CI/runtime; never bypass OS/platform security checks to run a local binary.
- **Legacy code & scope discipline:** Verify legacy-looking files are in the active build/import path before editing; note adjacent bugs separately rather than expanding scope; evaluate built-in APIs and installed packages before adding dependencies.
- **Indexed search:** Optional XERJ (`docs/guides/code-search.md`, `flocafe` prefix) supplements `rg` for unfamiliar code; verify retrieved passages against source before editing and never invoke external-write tools unapproved.
- **Community knowledge:** Every `feat:`/`fix:` PR updates `community/knowledge.json` (`npm run knowledge:check`); claim only what you confirmed in code.
- **Changelog & comments:** Use Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `ci:`); `CHANGELOG.md` is generated by `git-cliff` - do not manually draft changelogs. Keep comments concise (1-2 lines max) for non-obvious intent only, without historical PR/phase tags.

## Commands

FloCafe requires **Node.js 22.22.2 or later in the 22 line, 24.15 or later in the 24 line, or 26 and later**.

```sh
npm run clean            # Kill processes holding ports 3001, 3002, 3003
npm run dev              # Full Electron app (cleans ports, builds frontend & backend)
node dev-server.js       # Backend only (Express API on :3001, KDS on :3002, Server App on :3003)
npm run dev:frontend     # Frontend browser development server
npm run lint             # Lint backend (main/) and frontend (frontend/)
npm run check:changed    # Fast preflight for changed files (format, lint, tsc, docs/i18n, focused tests)
npm run check:ratchets   # Source-budget ratchets (file lines, hex colors, whole-store Zustand selectors)
npm run build            # Compile TypeScript backend to dist/
npm run build:frontend   # Build and export static Next.js frontend
npm test                 # Run standard test suite
npm run test:url-allowlist
npm run audit:db
npm run i18n:check
npm run docs:check      # Markdown lint, relative links, index completeness, doc policy
npm run search:doctor   # Check optional local XERJ and Codex MCP setup
npm run search:serve    # Run the optional loopback-only XERJ server
npm run search:index    # Refresh the local flocafe code/documentation index
npm run search:query -- "query" # Search the local flocafe index
npm run test:e2e:browser # E2E tests (runs Playwright from frontend/)
npm run i18n:add -- de   # scaffold an approved new language locally
```

## Verification

Before reporting completion, run every applicable minimum check below for implementation work and executable code reviews. Do not substitute manual inspection, transpilation, or a narrower check for a listed command; if a check cannot run, report it as not run and disclose why.

| Change type | Minimum verification |
| --- | --- |
| Documentation / templates | `npm run docs:check` and `git diff --check` |
| Frontend | `npm run lint` and `npm run build:frontend` |
| Translations / i18n | `npm run i18n:check` |
| Backend / API | `npm run lint`, `npm run build`, and focused test suites |
| Database migrations | Fresh database test and upgrade-path migration test |
| E2E / Browser flows | Affected specs locally, full suite in PR CI (see below) |
| Tax / Auth / Security | Relevant focused test suite plus broader integration tests |
| Packaging / Releases | Target platform build commands and release checks |

Run `npm test` when a full validation pass is requested, before releases, or when changes touch multiple core subsystems.

**Keep local runs fast:**

- The full browser suite runs one test at a time. Locally, run only the affected specs
  (`cd frontend && npx playwright test <spec>`, with `--config=playwright.demo.config.ts` for
  `*.demo.spec.ts`; build backend and frontend first). CI runs the suite in shards on the PR, and
  that run must pass before merge. Report the full suite as not run locally.
- Do not run the full browser suite as a "before" baseline; rerun only failing specs against the
  base commit.
- On a multi-core machine, run `npm test` as `npm run pretest` followed by four parallel shards.
  Rerun a failing suite on its own before treating it as a regression:
  `d=$(mktemp -d); for i in 0 1 2 3; do (SHARD_TOTAL=4 SHARD_INDEX=$i node scripts/ci/run-test-shard.cjs > "$d/shard$i.log" 2>&1 || (echo "shard $i failed ($d/shard$i.log)"; touch "$d/failed")) & done; wait; ! test -e "$d/failed"`
- Run long checks as one background shell script that logs each command to a file, and read only
  exit codes and failures, not the full output.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session (budget: <= 12 KB root,
<= 6 KB per area `AGENTS.md`, enforced by `npm run docs:check`). Put area-specific rules in the
nearest area `AGENTS.md`, point to authoritative files/commands instead of repeating code, and
rewrite or prune stale entries rather than appending.
