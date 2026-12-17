# Frontend style guide

This guide records FloCafe's design tokens, touch ergonomics, numeric typography, RTL conventions,
and non-intrusive Electron launch behavior. All tokens are defined in
[`frontend/src/app/globals.css`](../frontend/src/app/globals.css) and paired with shadcn/ui
primitives in [`frontend/src/components/ui/`](../frontend/src/components/ui).

## Tailwind v4 and shadcn/ui tokens

FloCafe uses Tailwind CSS v4 (`@import "tailwindcss";`) with `@theme inline` mappings in
`frontend/src/app/globals.css` and `@custom-variant dark (&:is(.dark *));`.

Use semantic token utilities instead of raw hex literals or ad-hoc palette classes when adding or
updating UI:

| Role                  | CSS variable                                                                        | Tailwind utilities                                                                    | Notes                                                       |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Page surface          | `--background`, `--foreground`                                                      | `bg-background`, `text-foreground`                                                    | Switches automatically under `.dark`                        |
| Elevated surface      | `--card`, `--card-foreground`, `--panel`                                            | `bg-card`, `text-card-foreground`, `bg-panel`                                         | Use for cards, sheets, drawers, and panel shells            |
| Popovers & overlays   | `--popover`, `--popover-foreground`                                                 | `bg-popover`, `text-popover-foreground`                                               | Dialogs, dropdowns, tooltips, toasts, and floating overlays |
| Primary action        | `--primary`, `--primary-foreground`                                                 | `bg-primary`, `text-primary-foreground`                                               | Neutral high-contrast button fill                           |
| Secondary & muted     | `--secondary`, `--muted`, `--muted-foreground`                                      | `bg-secondary`, `bg-muted`, `text-muted-foreground`                                   | Subtle fills and secondary labels                           |
| Hover & selection     | `--accent`, `--selected-row`                                                        | `bg-accent`, `bg-selected-row`                                                        | Interactive hover and active list rows                      |
| Brand accent          | `--color-brand`, `--color-brand-light`, `--color-brand-hover`, `--color-brand-ring` | `bg-brand`, `text-brand`, `bg-brand-light`, `hover:bg-brand-hover`, `ring-brand-ring` | Backed by `--flo-accent-*` custom properties                |
| Destructive & success | `--destructive`, `--color-success`, `--color-success-light`                         | `bg-destructive`, `text-destructive`, `bg-success`, `bg-success-light`                | Validation errors, cancellations, and confirmations         |
| Borders & focus rings | `--border`, `--input`, `--ring`                                                     | `border-border`, `border-input`, `ring-ring`                                          | Consistent light/dark hairlines (`oklch`)                   |
| Sidebar chrome        | `--sidebar*`                                                                        | `bg-sidebar`, `text-sidebar-foreground`, `bg-sidebar-accent`                          | Dedicated sidebar surface tokens                            |
| Charts                | `--chart-1` .. `--chart-5`                                                          | `var(--chart-1)` .. `var(--chart-5)`                                                  | Light and dark chart series palette                         |

### User-selected accent colors

[`AccentTheme`](../frontend/src/components/layout/AccentTheme.tsx) injects `:root:root` overrides
for `--flo-accent-source`, `--flo-accent-solid`, `--flo-accent-hover`, `--flo-accent-tint`,
`--flo-accent-ring`, `--flo-accent-dark-tint`, and `--flo-accent-dark-text` from
[`frontend/src/lib/theme-palette.mjs`](../frontend/src/lib/theme-palette.mjs).

- Do not hardcode `#3248FF` or raw hex colors in product components; use `bg-brand`, `text-brand`,
  `bg-brand-light`, or semantic surface tokens so user accent choices and dark mode stay consistent.
- Under `.dark`, `text-brand` and (under `@media (hover: hover)`) `hover:text-brand` resolve to
  `--flo-accent-dark-text` (fallback `oklch(0.75 0.14 268)`), and `hover:text-brand-hover` brightens
  that value via `color-mix(in oklab, ..., white)` inside `:where(.dark)` in `globals.css`, keeping
  contrast on dark and `bg-brand-light` surfaces while avoiding sticky touch hover and letting
  explicit `dark:text-*` / `dark:hover:text-*` overrides take precedence.
- Thermal and browser print renderers under `frontend/src/lib/printer/` and canvas print exports
  (`frontend/src/lib/table-qr-output.ts`) are intentionally exempt because 203 DPI thermal drivers
  require solid `#000` / `#fff`.
- `npm run check:ratchets` enforces the hardcoded-hex ratchet across `frontend/src/`.

### Class merging with `cn()`

Compose conditional Tailwind classes with `cn()` from
[`frontend/src/lib/utils.ts`](../frontend/src/lib/utils.ts) (`clsx` + `tailwind-merge`). Avoid
manual string concatenation when merging component `className` overrides so conflicting utilities
resolve predictably.

## Touch-target minimums

POS terminals, kitchen displays, and waiter devices are operated by touch during service.

- Use the `.touch-target` component utility (`frontend/src/app/globals.css`) on icon buttons,
  quantity steppers, close buttons, and compact interactive controls. It enforces `min-height: 44px`,
  `min-width: 44px`, centered inline-flex alignment, and `touch-action: manipulation` (disabling
  double-tap zoom delay).
- Primary POS actions, keypad keys, and checkout controls should meet or exceed the 44x44 px floor
  (`min-h-11` / `min-w-11` or `.touch-target`).
- Native `<input type="number">` spinners are hidden globally in `globals.css`; pair numeric fields
  with explicit `-` / `+` buttons sized for touch.

## Dialogs and Escape

Use the Radix primitives in `components/ui` (`dialog`, `sheet`, `drawer`) for new dialogs; they close
on Escape. A hand-rolled `fixed inset-0` backdrop uses `Overlay` from `components/ui/overlay.tsx`,
which closes the top-most layer on Escape. Pass `onEscape={undefined}` while a payment, save or
other in-flight work must not be interrupted. `npm run test:dialog-escape` enforces this.

## Numeric typography (`tabular-nums`)

Apply `tabular-nums` to every dynamic numeric display that updates in place or aligns vertically:

- Prices, line totals, tax breakdowns, subtotals, discounts, tendered amounts, and change due
- Order numbers, item counts, stock quantities, and pagination counters
- Elapsed timers on KDS tickets, table floor cards, and cash session summaries

Use `font-mono` (mapped to `--font-mono: "Geist Mono", monospace`) for technical codes, SKU/barcode
values, pairing codes, and hex values.

## RTL and bidi conventions

FloCafe ships RTL locales (`ar`, `fa`, `ur`) by setting `dir="rtl"` on `<html>`. Follow these rules
in all UI code:

1. **Logical spacing and alignment:** Use logical Tailwind utilities (`ms-*`, `me-*`, `ps-*`,
   `pe-*`, `start-*`, `end-*`, `text-start`, `text-end`, `rounded-s-*`, `rounded-e-*`, `border-s`,
   `border-e`) instead of physical `ml-*`, `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*`, `text-left`,
   or `text-right`.
2. **LTR islands with `<Ltr>`:** Wrap naturally left-to-right values (emails, URLs, IP addresses,
   host:port strings, phone numbers, SKUs, pairing codes, order/invoice numbers, file paths, and
   version strings) in [`<Ltr>`](../frontend/src/components/layout/Ltr.tsx), which applies
   `dir="ltr"` and `.ltr-island` (`direction: ltr; unicode-bidi: isolate;`).
3. **Directional icons:** Add `.rtl-flip` (`[dir="rtl"] .rtl-flip { transform: scaleX(-1); }`) to
   directional chevrons and arrows that should mirror in RTL. Do not flip checkmarks, clocks, or
   symmetric icons.
4. **Physical exceptions:** Keep physical coordinates only where the host platform itself is
   physical (for example, Electron Window Controls Overlay safe-area geometry in `globals.css`).

## Background Electron launches (`FLOCAFE_BACKGROUND_LAUNCH=1`)

When automated agents, screenshot scripts, or local verification jobs start Electron, set
`FLOCAFE_BACKGROUND_LAUNCH=1` so the desktop app never steals OS window focus:

```sh
FLOCAFE_BACKGROUND_LAUNCH=1 electron .
```

Implemented in [`main/window-options.ts`](../main/window-options.ts) and wired into
[`main/early-startup.ts`](../main/early-startup.ts), [`main/index.ts`](../main/index.ts),
[`main/ipc.ts`](../main/ipc.ts), and [`main/status-window.ts`](../main/status-window.ts):

- Window creation forces `show: false` for the main window, KDS window, and local popups.
- Startup and shutdown status progress windows are suppressed, and fatal startup or newer-schema
  database errors log and exit nonzero without opening native error or recovery dialogs.
- When ready, the main window (`revealMainWindow()`), KDS window (`open-kds-window` and
  `revealSecondaryWindow()`), and allowed local popups (`attachChildWindowLifecycleGuards()`)
  reveal via `showInactive()` instead of `show()` or `focus()`.
- Single-instance launches pass background-mode metadata in `requestSingleInstanceLock()` so a
  background secondary launch does not focus an already-running normal instance, and explicit
  `focus()` calls on `second-instance`, tray/menu Show actions, and `open-kds-window` are skipped.
- DevTools auto-open on `ready-to-show` is suppressed.
- On macOS (`darwin`), `applyBackgroundLaunchAppPolicy()` calls `app.dock?.hide()` so the process
  does not bounce or activate in the Dock.
- Normal launches (when `FLOCAFE_BACKGROUND_LAUNCH` is unset or not `'1'`) behave unchanged.
