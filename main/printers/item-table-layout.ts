import type { RasterTextLayout, SemanticLabel } from '../../shared/print';

export interface ItemTableGeometry {
  readonly nameLen: number;
  readonly amtLen: number;
  readonly cols: number;
}

/** Raster column layout for one item-table line: name, quantity, amount. */
export function itemTableLayout(
  [name, quantity, amount]: readonly [string, string, string],
  { nameLen, amtLen, cols }: ItemTableGeometry,
): RasterTextLayout {
  return {
    kind: 'financial-item',
    columns: [
      { text: name, align: 'left', widthRatio: nameLen / cols },
      { text: quantity, align: 'left', widthRatio: 4 / cols },
      { text: amount, align: 'right', widthRatio: amtLen / cols },
    ],
  };
}

/** Raster source for the item-table header, laid out on the same columns as the rows. */
export function itemTableHeaderRaster(
  header: { item: SemanticLabel; quantity: SemanticLabel; amount: SemanticLabel },
  geometry: ItemTableGeometry,
): {
  sourceLines: string[];
  sourceLayouts: RasterTextLayout[];
  financialSourceLines: boolean[];
} {
  const labels: [string, string, string] = [
    header.item.primary,
    header.quantity.primary,
    header.amount.primary,
  ];
  return {
    sourceLines: [labels.join(' ')],
    sourceLayouts: [itemTableLayout(labels, geometry)],
    financialSourceLines: [false],
  };
}
