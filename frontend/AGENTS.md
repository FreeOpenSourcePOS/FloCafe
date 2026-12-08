<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## FloCafe frontend agent guide

Area rules for `frontend/` (Next.js 16.5, React 19, Tailwind CSS v4, shadcn/ui, Zustand).
Root invariants and repository-wide rules live in [AGENTS.md](../AGENTS.md).

### Reference docs

- **Next.js 16.5 local docs:** Read `node_modules/next/dist/docs/` (start at `index.md` or
  `llms.txt`) before using Next.js APIs.
- **Design tokens and UI conventions:** [docs/STYLEGUIDE.md](../docs/STYLEGUIDE.md).
- **Renderer architecture and permissions:** [docs/architecture/frontend.md](../docs/architecture/frontend.md).
- **Desktop static-export boundary:** [docs/architecture/desktop-build.md](../docs/architecture/desktop-build.md).

### Desktop static-export rules

When `NEXT_BUILD_MODE=desktop` (shipped via `npm run build:frontend`), `next.config.ts` sets
`output: 'export'`, `trailingSlash: true`, and `images.unoptimized: true`:

- There is no Next.js server runtime in desktop builds. Do not add route handlers (`route.ts`),
  Server Actions (`'use server'`), `middleware.ts`, `next/headers`, or server cookies under
  `frontend/src/`.
- Dynamic backend logic, database access, payment/tax calculations, and authorization belong in
  Express (`main/routes/`, default `:3001`) or Electron IPC (`main/ipc.ts`), never in the renderer.
- Normalize `usePathname()` with `normalizePathname()` from `frontend/src/lib/utils.ts` before
  comparing routes so dev (`/pos`) and desktop static export (`/pos/`) never diverge.
- Never hardcode `:3001`, `:3002`, or `:3003` in client code; use the shared `api` client
  (`frontend/src/lib/api.ts`) or derive from `window.location.origin` / `getKdsInfo`.

### Styling, touch, and RTL

Follow [docs/STYLEGUIDE.md](../docs/STYLEGUIDE.md):

- Use semantic Tailwind/shadcn tokens (`bg-background`, `bg-card`, `text-foreground`,
  `text-muted-foreground`, `bg-brand`, `border-border`) and compose classes with `cn()`.
- Avoid new hardcoded hex literals outside `globals.css`, `AccentTheme.tsx`, `theme-palette.mjs`,
  and thermal/browser print renderers (`src/lib/printer/`, `src/lib/table-qr-output.ts`).
- Meet the 44x44 px touch floor (`.touch-target` or `min-h-11 min-w-11`) on POS controls and apply
  `tabular-nums` to prices, totals, quantities, and timers.
- Use logical spacing (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`), `<Ltr>` for LTR
  islands, and `.rtl-flip` for directional icons.

### State and structural ratchets

- Select narrow Zustand slices (`useCartStore((s) => s.items)`) instead of whole-store
  subscriptions (`useCartStore()`) to prevent unnecessary re-renders on hot POS paths.
- Keep new files under 1,000 lines and do not grow grandfathered files; `npm run check:ratchets`
  enforces line, hex-color, and whole-store selector ceilings.

### Testing and verification

- **Playwright context:** `playwright.config.ts` lives in `frontend/`. Run
  `npm run test:e2e:browser` from root or execute `npx playwright test` from inside `frontend/`.
- **Background Electron launch:** Set `FLOCAFE_BACKGROUND_LAUNCH=1` when launching Electron from
  automated checks so the window never steals desktop focus.
- **Minimum checks:** `npm run lint`, `npm run build:frontend`, and `npm run check:ratchets`
  (plus `npm run i18n:check` when editing `src/lib/i18n/`).
