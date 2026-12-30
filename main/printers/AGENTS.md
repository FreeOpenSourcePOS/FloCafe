# Printers agent guide

Area rules for `main/printers/` and its boundary with `shared/print/`.
Root invariants and repository-wide rules live in [AGENTS.md](../../AGENTS.md).

## Reference docs

- **Printing architecture:** [docs/architecture/printing.md](../../docs/architecture/printing.md).
- **Physical printer testing:** [docs/guides/testing-printers.md](../../docs/guides/testing-printers.md).
- **Template contracts:** [merchant print templates](../../docs/reference/merchant-print-templates.md)
  and [compliance print templates](../../docs/reference/print-templates-compliance.md).

## Print kernel purity (`shared/print/**`)

- `shared/print/` is a pure kernel: no Electron, DOM, React, Node built-ins (`node:*`, `fs`, `net`,
  `path`, `crypto`), Express, database, or imports from `main/` or `frontend/`.
- Keep the dependency direction one-way (`registry -> call site -> kernel`). Language selection
  facts are injected through `LanguageRegistryFacts`, never imported into the kernel.
- `.oxlintrc.json` enforces restricted imports on `shared/**/*.ts`; verify with
  `npm run test:print-kernel`.

## Receipt width and column oracle

- `tests/receipt-column-oracle.test.ts` measures display cells directly from emitted ESC/POS bytes
  (never from a production width helper) and pins them against golden receipts.
- Any receipt width, column budget, or text-size layout change on either render path must pass
  `npm run test:receipt-column-oracle`.
- When an intentional layout change updates the golden output, regenerate with
  `RECEIPT_COLUMN_GOLDEN=write npm run test:receipt-column-oracle` and inspect the reflowed diff.

## Rendering, profiles, and transport rules

- **Measurement:** Measure text width with `shared/print/width.ts` (grapheme clusters and display
  cells), never `String.length`, so combining marks and Indic/RTL scripts do not misalign or split.
- **Financial safety:** When a financial row contains text a printer cannot represent natively and
  raster fallback is disabled or fails, refuse the whole receipt rather than dropping digits or
  printing an incomplete total. Latin text is the exception: it prints without accents.
- **Impact printers:** Profiles with `raster.enabled: false` (such as `escpos-impact-76`) must
  never emit `{RAW_BYTES:...}` logos, QR bitmaps, or text raster bands.
- **Labels:** Never hand-edit `main/print/print-labels.generated.ts`. Update
  `shared/print/concepts.ts` and `frontend/src/lib/i18n/messages/en.json` in lockstep, then run
  `npm run generate:print-labels` and verify with `npm run generate:print-labels -- --check`.
- **Network safety:** Route every network print, probe, and discovery target through
  `validateNetworkPrinterTarget()` and serialize single-connection `:9100` traffic with
  `withNetworkPortLock()` (`main/printers/network-port-lock.ts`).

## Verification

Run focused suites matching your change:

```sh
npm run test:receipt-column-oracle
npm run test:print-kernel
npm run test:print-document
npm run test:printer
```
