import type { PaymentProvider } from '../types';
import {
  adyenProvider,
  checkoutComProvider,
  paypalProvider,
  squareProvider,
  stripeProvider,
} from './global';
import {
  flutterwaveProvider,
  mercadoPagoProvider,
  mollieProvider,
  paystackProvider,
  razorpayProvider,
} from './regional';
import type { AdapterConfig } from './shared';

export type { AdapterConfig } from './shared';

/** Adapters exist for Wave 1 but stay unreachable until their registry entry is verified. */
export const WAVE1_ADAPTERS: Record<string, (cfg: AdapterConfig) => PaymentProvider> = {
  stripe: stripeProvider,
  paypal: paypalProvider,
  adyen: adyenProvider,
  square: squareProvider,
  mollie: mollieProvider,
  razorpay: razorpayProvider,
  paystack: paystackProvider,
  flutterwave: flutterwaveProvider,
  'mercado-pago': mercadoPagoProvider,
  'checkout-com': checkoutComProvider,
};
