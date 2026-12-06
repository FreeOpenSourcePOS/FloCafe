# shared/print - print kernel

Neutral, dependency-free print semantics shared by the Electron main process
(`main/`), the Next.js renderer (`frontend/`), and the test suite.

## Purity rules (binding)

`shared/print/**` contains **types and pure functions only**:

- No Electron, DOM, React, Node built-ins (`node:*`, `fs`, `path`, ...),
  database, filesystem, network, or transport IO.
- The kernel imports nothing outside `shared/print/`; in particular, it has no
  imports from `frontend/` or `main/`.
- No hardcoded language unions (`'en' | 'fa' | ...`). The central language
  registry (`frontend/src/lib/i18n/languages.ts`) is authoritative; the
  kernel treats codes as structural strings (`PrintLanguageCode = string`).
- Enforced in CI by the public consumer-boundary checks in
  `tests/kernel-purity.test.ts`, the static forbidden-import audit in
  `tests/print-document.test.ts`, and the shared-scope lint rules described in
  [the frontend architecture guide](../../docs/architecture/frontend.md#lint-engine).

## Registry-injection pattern

Call sites inject registry-derived facts as plain parameters:

```ts
import { parsePrintLanguagePolicy } from '@print/policy'; // frontend
import { LANGUAGES } from '@/lib/i18n';

const result = parsePrintLanguagePolicy(payload, {
  isSelectableLanguage: (code) => code in LANGUAGES && LANGUAGES[code].selectable,
});
```

The backend injects its own view of "registered + selectable" derived from
the generated print-label table (`main/print/print-labels.generated.ts`).
This keeps the dependency direction one-way: registry -> call site -> kernel,
never kernel -> registry.

## Module map

| File | Contents |
| --- | --- |
| `index.ts` | Public barrel re-exporting the shared print kernel surface. |
| `types.ts` | `PrintLanguageCode`, policy shapes (`ReceiptLanguagePolicy`, `KotLanguagePolicy`), `DirectionScope`, and registry-facts interfaces. |
| `concepts.ts` | Typed `PrintConceptId` catalog boundary shared by semantic documents and generated locale views. |
| `currency.ts` | Shared ASCII currency fallback tokens (`CURRENCY_ASCII_MAP`) and canonical three-letter code validation. |
| `policy.ts` | Resolution (`resolveReceiptLanguages`, `resolveKotLanguage`) and validation (`parsePrintLanguagePolicy`, `parseKotLanguagePolicy`); max-2 documents enforced at type level. |
| `direction.ts` | Per-scope direction (`document` / `block` / `value`) and LTR-island classification. |
| `bilingual.ts` | `BilingualLabel` and width-fit strategies (`inline` vs `stacked`) parameterized by column count. |
| `document.ts` | Renderer-independent `PrintDocument` v1 / `KotDocument` v1: receipt and kitchen-ticket block types, `PrintData` / `PrintContext` snapshots, and pure `buildBillDocument` / `buildKotDocument`. See [docs/architecture/printing.md](../../docs/architecture/printing.md). |
| `merchant-template.ts` | Tenant-owned semantic receipt template model, validation, and application onto `PrintDocument`. See [docs/reference/merchant-print-templates.md](../../docs/reference/merchant-print-templates.md). |
| `z-report.ts` | Pure Z-report snapshot types and semantic document builder for shift and day-close summaries. |
| `width.ts` | Canonical thermal paper widths (`58mm`, `80mm`, `cols-32`..`cols-48`), grapheme display-cell measurement, and line wrapping. |
| `text-size.ts` | `PrinterTextSize` (`normal`, `large`, `extra_large`) and layout/physical column conversion helpers. |
| `layout.ts` | Shared thermal layout context and bilingual/line formatting helpers. |
| `thermal-capabilities.ts` | Capability policy (`ThermalCodePage`, `ThermalScript`, raster opt-in, unsupported/financial text policies) shared by native ESC/POS and WebUSB encoders. |
| `raster.ts` | Renderer- and transport-neutral ESC/POS raster band contract (`GS v 0`, MSB-first pixel packing). |
| `raster-canvas.ts` | Self-contained 2D canvas painter shared by the Electron raster surface and browser WebUSB path. |
| `image-raster.ts` | Pure image rasterization and dithering helpers for ESC/POS receipt logos. |
| `warnings.ts` | Shared `PrintWarning` contract and fail-closed financial refusal messages. |
| `printer-facts.ts` | Closed enum sets (`PORT_KINDS`, failure classifications) shared by diagnostics and scrubbed telemetry. |

Consumers: `main/*` imports the relative path `../../shared/print` and gets
one compiled runtime copy under `dist/shared/print`; `frontend/*` imports
via the `@print/*` tsconfig alias so Next bundles kernel sources directly
into renderer bundles. There must never be a second compiled copy of this
kernel inside the Electron main bundle.
