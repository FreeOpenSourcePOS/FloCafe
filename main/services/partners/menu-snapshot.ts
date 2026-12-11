import { buildPublicMenu } from '../gateway/menu';
import type { PartnerMenuItem, PartnerMenuSnapshot } from './types';

/** Reshapes the public menu (the one catalog view FloCafe keeps) for partners; variants become lines. */
export function buildPartnerMenuSnapshot(): PartnerMenuSnapshot {
  const menu = buildPublicMenu();
  const digits = 10 ** menu.store.fraction_digits;
  const minor = (price: number) => Math.round(price * digits);
  return {
    currency: menu.store.currency,
    categories: menu.categories.map((c) => ({
      id: c.id,
      name: c.name,
      parent_id: c.parent_id,
      sort_order: c.sort_order,
    })),
    items: menu.products.flatMap((product): PartnerMenuItem[] => {
      const base = {
        product_id: product.id,
        category_id: product.category_id,
        description: product.description,
        modifier_group_ids: product.addon_group_ids,
        sort_order: product.sort_order,
      };
      const variants = product.variants;
      if (variants.length === 0)
        return [
          {
            ...base,
            variant_id: null,
            name: product.name,
            price_minor: minor(product.price),
            available: product.available,
          },
        ];
      return variants.map((variant) => ({
        ...base,
        variant_id: variant.id,
        name: `${product.name} (${variant.name})`,
        price_minor: minor(variant.price),
        available: product.available && variant.available,
      }));
    }),
    modifier_groups: menu.addon_groups.map((group) => ({
      id: group.id,
      name: group.name,
      required: group.required,
      min_selection: group.min_selection,
      max_selection: group.max_selection,
      modifiers: group.addons.map((addon) => ({
        addon_id: addon.id,
        name: addon.name,
        price_minor: minor(addon.price),
        available: addon.available,
      })),
    })),
  };
}
