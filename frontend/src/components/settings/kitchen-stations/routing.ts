export type StationMode = 'all' | 'selected' | 'rest';

export interface RoutedStation {
  id: string;
  name: string;
  category_ids?: string | null;
  routing_mode?: string | null;
  product_ids?: string | null;
  printer_id?: string | null;
}

export interface MenuCategory {
  id: string;
  name: string;
  parent_id?: string | null;
  is_active?: number | boolean;
}

export interface MenuProduct {
  id: string;
  name: string;
  category_id: string | null;
  is_active?: number | boolean;
}

export function parseIdList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** A saved mode wins; older stations derive it from their categories. */
export function stationMode(station: RoutedStation): StationMode {
  const mode = station.routing_mode;
  if (mode === 'all' || mode === 'selected' || mode === 'rest') return mode;
  return parseIdList(station.category_ids).length > 0 ? 'selected' : 'rest';
}

export function stationPicks(station: RoutedStation) {
  if (stationMode(station) !== 'selected') return { categories: [], products: [] };
  return {
    categories: parseIdList(station.category_ids),
    products: parseIdList(station.product_ids),
  };
}

export interface CategoryNode {
  category: MenuCategory;
  children: CategoryNode[];
}

/** Categories nested at every level; orphans of a missing parent become top level. */
export function buildCategoryTree(categories: MenuCategory[]): CategoryNode[] {
  const ids = new Set(categories.map((c) => c.id));
  const childrenOf = new Map<string, MenuCategory[]>();
  const roots: MenuCategory[] = [];
  for (const category of categories) {
    if (category.parent_id && ids.has(category.parent_id)) {
      childrenOf.set(category.parent_id, [...(childrenOf.get(category.parent_id) ?? []), category]);
    } else {
      roots.push(category);
    }
  }
  const toNode = (category: MenuCategory): CategoryNode => ({
    category,
    children: (childrenOf.get(category.id) ?? []).map(toNode),
  });
  return roots.map(toNode);
}

export function isUsablePrinter(
  printerId: string | null | undefined,
  printers: { id: string; connection_type?: string }[],
): boolean {
  if (!printerId) return false;
  const printer = printers.find((p) => p.id === printerId);
  return !!printer && printer.connection_type !== 'webusb';
}

export type DefaultRoute =
  | { kind: 'unpicked'; alsoCopies: boolean }
  | { kind: 'copies' }
  | { kind: 'nothing'; station: string; by: 'all' | 'rest' };

/** What the default printer receives, mirroring the print router. */
export function describeDefaultRoute(
  stations: RoutedStation[],
  printers: { id: string; connection_type?: string }[],
): DefaultRoute {
  const usable = (s: RoutedStation) => isUsablePrinter(s.printer_id, printers);
  const withMode = stations.map((station) => ({ station, mode: stationMode(station) }));
  const usableRest = withMode.find((s) => s.mode === 'rest' && usable(s.station));
  const usableAll = withMode.find((s) => s.mode === 'all' && usable(s.station));
  const unusableAll = withMode.some((s) => s.mode === 'all' && !usable(s.station));
  const unusableSelected = withMode.some((s) => s.mode === 'selected' && !usable(s.station));
  const copies = unusableAll || (unusableSelected && !usableRest);
  if (!usableRest && !usableAll) return { kind: 'unpicked', alsoCopies: copies };
  if (copies) return { kind: 'copies' };
  const covering = usableRest ?? usableAll!;
  return { kind: 'nothing', station: covering.station.name, by: usableRest ? 'rest' : 'all' };
}
