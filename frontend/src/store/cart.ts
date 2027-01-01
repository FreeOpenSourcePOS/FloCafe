import { create } from 'zustand';
import { EMPTY_DRIVE_THROUGH, type DriveThroughDraft } from '@/lib/drive-through';
import type { Customer, Product, Addon, CartItem, ProductVariant } from '@/lib/types';
import { generateCartItemId, normalizeCartItems } from '@/lib/cart-identity';
import { cartLineUnitPrice, normalizeOverridePrice } from '@/lib/cart-price';
import { useOrderTypesStore } from './order-types';
import { onSessionBoundary } from './session-events';

export { generateCartItemId, normalizeCartItems } from '@/lib/cart-identity';

export type CartOrderType = 'dine_in' | 'takeaway' | 'delivery' | 'online' | 'drive_through';

interface CartState {
  items: CartItem[];
  /** Monotonic count of successful addItem calls, used by guided tour Practice checks. */
  addCount: number;
  orderType: CartOrderType;
  tableId: string | null;
  heldOrderId: string | null;
  customerId: number | string | null;
  customer: Customer | null;
  customerSource: 'explicit' | 'reservation' | null;
  guestCount: number;
  deliveryAddress: string;
  driveThrough: DriveThroughDraft;
  /** '' is unknown; 'pending', 'cash', 'card', or a custom method name otherwise. */
  expectedPaymentMethod: string;
  /** Configured-method identity for a custom choice; built-ins and sentinels keep it null. */
  expectedPaymentMethodId: number | null;
  deliveryNote: string;
  onlinePlatform: string;
  externalOrderId: string;
  orderNotes: string;
  /** Temporary plate, buzzer, tent or caller name. */
  orderLabel: string;
  scheduledFor: string;

  addItem: (
    product: Product,
    quantity?: number,
    addons?: Addon[],
    specialInstructions?: string,
    variant?: ProductVariant | null,
  ) => void;
  updateItemDetails: (
    cartItemId: string,
    quantity: number,
    addons: Addon[],
    specialInstructions: string,
    variant?: ProductVariant | null,
  ) => void;
  removeItem: (cartItemId: string) => void;
  /** Sets (or with null clears) the owner-approved selling price for one line. */
  setItemPriceOverride: (
    cartItemId: string,
    override: { price: number; reason: string } | null,
  ) => void;
  clearPriceOverrides: () => void;
  updateQuantity: (cartItemId: string, quantity: number) => void;
  clearCart: () => void;
  setDriveThrough: (patch: Partial<DriveThroughDraft>) => void;
  loadItems: (
    items: CartItem[],
    tableId: string | null,
    customerId: number | string | null,
    guestCount: number,
    orderNotes?: string,
    heldOrderId?: string,
    waivedChargeIds?: string[],
    optedInChargeIds?: string[],
    orderLabel?: string,
  ) => void;
  setOrderType: (type: CartState['orderType']) => void;
  setTableId: (id: string | null) => void;
  setCustomerId: (id: number | string | null) => void;
  setCustomer: (customer: Customer | null) => void;
  hydrateCustomer: (expectedCustomerId: number | string, customer: Customer) => void;
  setReservationCustomer: (customer: Customer | null) => void;
  setGuestCount: (count: number) => void;
  setDeliveryAddress: (address: string) => void;
  setExpectedPaymentMethod: (method: string, methodId?: number | null) => void;
  setDeliveryNote: (note: string) => void;
  setOnlinePlatform: (platform: string) => void;
  setExternalOrderId: (id: string) => void;
  setOrderNotes: (notes: string) => void;
  setOrderLabel: (label: string) => void;
  setScheduledFor: (value: string) => void;
  /** Charge ids the cashier has waived in this cart. */
  waivedChargeIds: Set<string>;
  /** Opt-in (not default-active) charges the cashier has added to this cart. */
  optedInChargeIds: Set<string>;
  toggleWaiveCharge: (chargeId: string) => void;
  toggleOptedInCharge: (chargeId: string) => void;
  resetCharges: () => void;

  subtotal: () => number;
  itemCount: () => number;
}

export const useCartStore = create<CartState>((set, get) => ({
  items: [],
  addCount: 0,
  orderType: useOrderTypesStore.getState().default,
  tableId: null,
  heldOrderId: null,
  customerId: null,
  customer: null,
  customerSource: null,
  guestCount: 1,
  deliveryAddress: '',
  driveThrough: { ...EMPTY_DRIVE_THROUGH },
  expectedPaymentMethod: '',
  expectedPaymentMethodId: null,
  deliveryNote: '',
  onlinePlatform: '',
  externalOrderId: '',
  orderNotes: '',
  orderLabel: '',
  scheduledFor: '',
  waivedChargeIds: new Set<string>(),
  optedInChargeIds: new Set<string>(),

  // Waivers are explicit state, never inferred from a zero amount: a waived
  // charge and a fee configured at 0 must stay distinguishable.
  toggleWaiveCharge: (chargeId) =>
    set((state) => {
      const waivedChargeIds = new Set(state.waivedChargeIds);
      if (waivedChargeIds.has(chargeId)) waivedChargeIds.delete(chargeId);
      else waivedChargeIds.add(chargeId);
      return { waivedChargeIds };
    }),

  toggleOptedInCharge: (chargeId) =>
    set((state) => {
      const optedInChargeIds = new Set(state.optedInChargeIds);
      if (optedInChargeIds.has(chargeId)) optedInChargeIds.delete(chargeId);
      else optedInChargeIds.add(chargeId);
      return { optedInChargeIds };
    }),

  resetCharges: () =>
    set({ waivedChargeIds: new Set<string>(), optedInChargeIds: new Set<string>() }),

  addItem: (product, quantity = 1, addons = [], specialInstructions = '', variant = null) => {
    const items = get().items;
    const itemId = generateCartItemId(product.id, variant?.id ?? null, addons, specialInstructions);
    const existing = items.find((i) => i.id === itemId);

    if (existing) {
      set({
        addCount: get().addCount + 1,
        items: items.map((i) => (i.id === itemId ? { ...i, quantity: i.quantity + quantity } : i)),
      });
    } else {
      set({
        addCount: get().addCount + 1,
        items: [
          ...items,
          {
            id: itemId,
            product,
            quantity,
            addons,
            special_instructions: specialInstructions,
            variant,
          },
        ],
      });
    }
  },

  updateItemDetails: (cartItemId, quantity, addons, specialInstructions, variant) => {
    const items = get().items;
    const target = items.find((i) => i.id === cartItemId);
    if (!target) return;

    // Omitting the variant keeps the one already chosen on the line.
    const nextVariant = variant === undefined ? (target.variant ?? null) : variant;
    const newId = generateCartItemId(
      target.product.id,
      nextVariant?.id ?? null,
      addons,
      specialInstructions,
      target.price_override,
    );
    if (newId === cartItemId) {
      set({
        items: items.map((i) =>
          i.id === cartItemId
            ? {
                ...i,
                quantity,
                addons,
                special_instructions: specialInstructions,
                variant: nextVariant,
              }
            : i,
        ),
      });
      return;
    }

    // The edit produced a config that matches another existing line — merge into it.
    const collision = items.find((i) => i.id === newId && i.id !== cartItemId);
    if (collision) {
      set({
        items: items
          .filter((i) => i.id !== cartItemId)
          .map((i) => (i.id === newId ? { ...i, quantity: i.quantity + quantity } : i)),
      });
    } else {
      set({
        items: items.map((i) =>
          i.id === cartItemId
            ? {
                ...i,
                id: newId,
                quantity,
                addons,
                special_instructions: specialInstructions,
                variant: nextVariant,
              }
            : i,
        ),
      });
    }
  },

  removeItem: (cartItemId) => {
    set({ items: get().items.filter((i) => i.id !== cartItemId) });
  },

  setItemPriceOverride: (cartItemId, override) => {
    const items = get().items;
    const target = items.find((i) => i.id === cartItemId);
    if (!target) return;
    const nextOverride = override
      ? { price: normalizeOverridePrice(override.price), reason: override.reason }
      : null;
    const newId = generateCartItemId(
      target.product.id,
      target.variant?.id ?? null,
      target.addons,
      target.special_instructions,
      nextOverride,
    );
    const updated = { ...target, id: newId, price_override: nextOverride };
    const collision = items.find((i) => i.id === newId && i.id !== cartItemId);
    set({
      items: collision
        ? items
            .filter((i) => i.id !== cartItemId)
            .map((i) => (i.id === newId ? { ...i, quantity: i.quantity + target.quantity } : i))
        : items.map((i) => (i.id === cartItemId ? updated : i)),
    });
  },

  clearPriceOverrides: () => {
    const items = get().items;
    const hasOverrides = items.some((i) => Boolean(i.price_override));
    const hasWaivers = get().waivedChargeIds.size > 0;
    if (!hasOverrides && !hasWaivers) return;
    const merged: CartItem[] = [];
    for (const item of items) {
      const cleanId = generateCartItemId(
        item.product.id,
        item.variant?.id ?? null,
        item.addons,
        item.special_instructions,
        null,
      );
      const existing = merged.find((m) => m.id === cleanId);
      if (existing) {
        existing.quantity += item.quantity;
      } else {
        merged.push({ ...item, id: cleanId, price_override: null });
      }
    }
    set({
      items: merged,
      waivedChargeIds: new Set<string>(),
    });
  },

  updateQuantity: (cartItemId, quantity) => {
    if (quantity <= 0) {
      get().removeItem(cartItemId);
      return;
    }
    set({
      items: get().items.map((i) => (i.id === cartItemId ? { ...i, quantity } : i)),
    });
  },

  clearCart: () => {
    set({
      items: [],
      tableId: null,
      heldOrderId: null,
      customerId: null,
      customer: null,
      customerSource: null,
      guestCount: 1,
      orderType: useOrderTypesStore.getState().default,
      driveThrough: { ...EMPTY_DRIVE_THROUGH },
      deliveryAddress: '',
      expectedPaymentMethod: '',
      expectedPaymentMethodId: null,
      deliveryNote: '',
      onlinePlatform: '',
      externalOrderId: '',
      orderNotes: '',
      orderLabel: '',
      scheduledFor: '',
      waivedChargeIds: new Set<string>(),
      optedInChargeIds: new Set<string>(),
    });
  },

  loadItems: (
    items,
    tableId,
    customerId,
    guestCount,
    orderNotes,
    heldOrderId,
    waivedChargeIds,
    optedInChargeIds,
    orderLabel,
  ) => {
    set((state) => ({
      items: normalizeCartItems(items),
      tableId,
      heldOrderId: heldOrderId || null,
      customerId,
      customer:
        state.customer && customerId != null && String(state.customer.id) === String(customerId)
          ? state.customer
          : null,
      customerSource: customerId == null ? null : 'explicit',
      guestCount,
      orderNotes: orderNotes || '',
      orderLabel: orderLabel || '',
      scheduledFor: '',
      // Independent Sets: a resumed cart must not alias the arrays it came from.
      waivedChargeIds: new Set(waivedChargeIds ?? []),
      optedInChargeIds: new Set(optedInChargeIds ?? []),
    }));
  },

  setOrderType: (type) =>
    set((state) => ({
      orderType: type,
      driveThrough: type === 'drive_through' ? state.driveThrough : { ...EMPTY_DRIVE_THROUGH },
      deliveryAddress: type !== 'delivery' ? '' : state.deliveryAddress,
      expectedPaymentMethod: type !== 'delivery' ? '' : state.expectedPaymentMethod,
      expectedPaymentMethodId: type !== 'delivery' ? null : state.expectedPaymentMethodId,
      deliveryNote: type !== 'delivery' ? '' : state.deliveryNote,
      onlinePlatform: type !== 'online' ? '' : state.onlinePlatform,
      externalOrderId: type !== 'online' ? '' : state.externalOrderId,
      scheduledFor: type === 'takeaway' || type === 'delivery' ? state.scheduledFor : '',
      // Only a real change of order type resets charges: re-selecting the type the
      // cart already has must not silently un-waive a fee the cashier removed.
      ...(state.orderType === type
        ? {}
        : { waivedChargeIds: new Set<string>(), optedInChargeIds: new Set<string>() }),
    })),
  setTableId: (id) => set({ tableId: id, heldOrderId: null }),
  setCustomerId: (id) =>
    set((state) => ({
      customerId: id,
      customer:
        state.customer && id != null && String(state.customer.id) === String(id)
          ? state.customer
          : null,
      customerSource: id == null ? null : 'explicit',
    })),
  setCustomer: (customer) =>
    set({
      customer,
      customerId: customer?.id ?? null,
      customerSource: customer ? 'explicit' : null,
    }),
  hydrateCustomer: (expectedCustomerId, customer) =>
    set((state) => {
      if (
        state.customerId == null ||
        String(state.customerId) !== String(expectedCustomerId) ||
        String(customer.id) !== String(expectedCustomerId) ||
        state.customer !== null
      ) {
        return state;
      }
      return { customer };
    }),
  setReservationCustomer: (customer) =>
    set({
      customer,
      customerId: customer?.id ?? null,
      customerSource: customer ? 'reservation' : null,
    }),
  setGuestCount: (count) => set({ guestCount: count }),
  setDriveThrough: (patch) =>
    set((state) => ({ driveThrough: { ...state.driveThrough, ...patch } })),
  setDeliveryAddress: (address) => set({ deliveryAddress: address }),
  setExpectedPaymentMethod: (method, methodId) =>
    set({ expectedPaymentMethod: method, expectedPaymentMethodId: methodId ?? null }),
  setDeliveryNote: (note) => set({ deliveryNote: note }),
  setOnlinePlatform: (platform) => set({ onlinePlatform: platform }),
  setExternalOrderId: (id) => set({ externalOrderId: id }),
  setOrderNotes: (notes) => set({ orderNotes: notes }),
  setOrderLabel: (label) => set({ orderLabel: label }),
  setScheduledFor: (value) => set({ scheduledFor: value }),

  subtotal: () => {
    const state = get();
    const onlinePlatformSelected =
      state.orderType === 'online' && state.onlinePlatform.trim().length > 0;
    return state.items.reduce((sum, item) => {
      const itemPrice = cartLineUnitPrice(item, onlinePlatformSelected);
      const itemQty = Number(item.quantity) || 1;
      const addonTotal = (item.addons || []).reduce(
        (a, addon) => a + (Number(addon.price) || 0) * (Number(addon.quantity) || 1),
        0,
      );
      return normalizeOverridePrice(sum + (itemPrice + addonTotal) * itemQty);
    }, 0);
  },

  itemCount: () => {
    return get().items.reduce((sum, item) => sum + item.quantity, 0);
  },
}));

onSessionBoundary(() => {
  useCartStore.getState().clearPriceOverrides();
});
