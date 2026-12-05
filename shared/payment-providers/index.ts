export type PaymentIntegrationLevel = 'automated' | 'aggregator-covered' | 'manual-confirm';
export type PaymentProviderStatus = 'verified' | 'unverified' | 'deprecated';
export type AmountUnit = 'minor' | 'major';

export type PaymentProviderDefinition = {
  id: string;
  name: string;
  countries: readonly string[];
  currencies: readonly string[];
  level: PaymentIntegrationLevel;
  status: PaymentProviderStatus;
  enabledByDefault: false;
  capabilities: {
    hostedCheckout: boolean;
    webhooks: boolean;
    statusFetch: boolean;
    refunds: boolean;
    partialRefunds: boolean;
  };
  methods: readonly string[];
  verification: 'signature' | 'refetch' | 'signature+refetch' | 'manual';
  testKeyPattern: string | null;
  amountUnit: AmountUnit;
  onboarding: string;
  docsUrl: string;
  conformanceRun: string | null;
};

const automatic = (
  id: string,
  name: string,
  docsUrl: string,
  countries: readonly string[],
  currencies: readonly string[],
  methods: readonly string[],
  options: Partial<Pick<PaymentProviderDefinition, 'amountUnit' | 'verification'>> = {},
): PaymentProviderDefinition => ({
  id,
  name,
  countries,
  currencies,
  level: 'automated',
  status: 'unverified',
  enabledByDefault: false,
  capabilities: {
    hostedCheckout: true,
    webhooks: true,
    statusFetch: true,
    refunds: true,
    partialRefunds: true,
  },
  methods,
  verification: options.verification ?? 'signature+refetch',
  testKeyPattern: null,
  amountUnit: options.amountUnit ?? 'minor',
  onboarding:
    'Provider account and business verification are required. Availability varies by country.',
  docsUrl,
  conformanceRun: null,
});

export const PAYMENT_PROVIDERS = [
  automatic(
    'stripe',
    'Stripe',
    'https://docs.stripe.com/payments/checkout',
    ['US', 'GB', 'AU', 'CA', 'IN', 'JP', 'SG', 'BR', 'MX', 'AE', 'EU'],
    ['USD', 'GBP', 'EUR', 'AUD', 'CAD', 'INR', 'JPY', 'SGD', 'BRL', 'MXN', 'AED'],
    ['cards', 'wallets', 'bank transfer', 'BNPL'],
  ),
  automatic(
    'paypal',
    'PayPal',
    'https://developer.paypal.com/docs/checkout/',
    ['US', 'GB', 'AU', 'CA', 'IN', 'JP', 'SG', 'BR', 'MX', 'EU'],
    ['USD', 'GBP', 'EUR', 'AUD', 'CAD', 'INR', 'JPY', 'SGD', 'BRL', 'MXN'],
    ['PayPal', 'cards', 'wallets'],
  ),
  automatic(
    'adyen',
    'Adyen',
    'https://docs.adyen.com/online-payments/',
    ['US', 'GB', 'AU', 'CA', 'IN', 'JP', 'SG', 'BR', 'MX', 'AE', 'EU'],
    ['USD', 'GBP', 'EUR', 'AUD', 'CAD', 'INR', 'JPY', 'SGD', 'BRL', 'MXN', 'AED'],
    ['cards', 'wallets', 'bank transfer', 'mobile money', 'BNPL'],
  ),
  automatic(
    'square',
    'Square',
    'https://developer.squareup.com/docs/checkout-api',
    ['US', 'CA', 'GB', 'AU', 'JP', 'IE', 'FR', 'ES'],
    ['USD', 'CAD', 'GBP', 'AUD', 'JPY', 'EUR'],
    ['cards', 'wallets'],
  ),
  automatic(
    'mollie',
    'Mollie',
    'https://docs.mollie.com/docs/hosted-checkout',
    ['EU', 'GB'],
    ['EUR', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN'],
    ['cards', 'wallets', 'bank transfer', 'BNPL'],
  ),
  automatic(
    'razorpay',
    'Razorpay',
    'https://razorpay.com/docs/payments/payment-gateway/web-integration/hosted/',
    ['IN'],
    ['INR'],
    ['cards', 'UPI', 'wallets', 'bank transfer'],
  ),
  automatic(
    'paystack',
    'Paystack',
    'https://paystack.com/docs/payments/accept-payments/',
    ['NG', 'GH', 'ZA', 'KE', 'CI', 'EG', 'RW'],
    ['NGN', 'GHS', 'ZAR', 'KES', 'XOF', 'EGP', 'RWF', 'USD'],
    ['cards', 'bank transfer', 'mobile money', 'QR'],
  ),
  automatic(
    'flutterwave',
    'Flutterwave',
    'https://developer.flutterwave.com/docs/collecting-payments/standard',
    ['NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'ZM', 'CM', 'CI', 'US', 'GB', 'EU'],
    ['NGN', 'GHS', 'KES', 'ZAR', 'UGX', 'TZS', 'RWF', 'ZMW', 'XAF', 'XOF', 'USD', 'GBP', 'EUR'],
    ['cards', 'bank transfer', 'mobile money'],
    { amountUnit: 'major' },
  ),
  automatic(
    'mercado-pago',
    'Mercado Pago',
    'https://www.mercadopago.com/developers/en/docs/checkout-pro/overview',
    ['AR', 'BR', 'CL', 'CO', 'MX', 'PE', 'UY'],
    ['ARS', 'BRL', 'CLP', 'COP', 'MXN', 'PEN', 'UYU'],
    ['cards', 'wallets', 'bank transfer'],
  ),
  automatic(
    'checkout-com',
    'Checkout.com',
    'https://www.checkout.com/docs/payments/accept-payments/accept-a-payment-on-your-website',
    ['US', 'GB', 'AU', 'CA', 'SG', 'HK', 'JP', 'AE', 'EU'],
    ['USD', 'GBP', 'EUR', 'AUD', 'CAD', 'SGD', 'HKD', 'JPY', 'AED'],
    ['cards', 'wallets', 'bank transfer', 'BNPL'],
  ),
  {
    id: 'manual-payment-link',
    name: 'Payment link or instructions',
    countries: ['*'],
    currencies: ['*'],
    level: 'manual-confirm',
    status: 'verified',
    enabledByDefault: false,
    capabilities: {
      hostedCheckout: false,
      webhooks: false,
      statusFetch: false,
      refunds: false,
      partialRefunds: false,
    },
    methods: ['payment link', 'bank transfer', 'mobile money'],
    verification: 'manual',
    testKeyPattern: null,
    amountUnit: 'major',
    onboarding: 'Cashier verifies the reference in the provider account before confirming.',
    docsUrl: '',
    conformanceRun: 'manual-v1',
  },
] as const satisfies readonly PaymentProviderDefinition[];

export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number]['id'];

export function visiblePaymentProviders(options: { developer?: boolean; demo?: boolean } = {}) {
  if (options.demo) return [];
  return PAYMENT_PROVIDERS.filter(
    (provider) => provider.status === 'verified' || options.developer === true,
  );
}

export function validatePaymentProviderRegistry(): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const provider of PAYMENT_PROVIDERS) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(provider.id)) errors.push(`invalid id: ${provider.id}`);
    if (ids.has(provider.id)) errors.push(`duplicate id: ${provider.id}`);
    ids.add(provider.id);
    if (
      provider.level === 'automated' &&
      provider.status === 'verified' &&
      !provider.conformanceRun
    ) {
      errors.push(`verified automated provider lacks conformance run: ${provider.id}`);
    }
    if (provider.level === 'manual-confirm' && provider.verification !== 'manual') {
      errors.push(`manual provider is labelled automatic: ${provider.id}`);
    }
  }
  return errors;
}
