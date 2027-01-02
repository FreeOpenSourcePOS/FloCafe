/**
 * Shared print kernel — public surface (#441, epic #438).
 *
 * Consumed by `main/` (compiled into dist), `frontend/` (bundled by Next via
 * the `@print/*` alias), and `tests/`. Purity contract: types + pure
 * functions only — see shared/print/README.md.
 */
export * from './types';
export * from './concepts';
export * from './currency';
export * from './policy';
export * from './direction';
export * from './bilingual';
export * from './document';
export * from './kot-items';
export * from './staff-name';
export * from './kot-layout';
export * from './kot-time';
export * from './merchant-template';
export * from './width';
export * from './raster';
export * from './raster-canvas';
export * from './warnings';
export * from './layout';
export * from './z-report';
export * from './receipt-logo';
