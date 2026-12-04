# Payment providers

This registry is generated from [`shared/payment-providers`](../../shared/payment-providers/index.ts). Run `npm run generate:payment-providers` after changing it. An `unverified` provider is hidden in normal builds and cannot be enabled. Provider availability and onboarding remain subject to the provider's terms.

| Provider | Integration | Status | Countries | Currencies | Methods | Refunds |
| --- | --- | --- | --- | --- | --- | --- |
| Stripe | automated | unverified | US, GB, AU, CA, IN, JP, SG, BR, MX, AE, EU | USD, GBP, EUR, AUD, CAD, INR, JPY, SGD, BRL, MXN, AED | cards, wallets, bank transfer, BNPL | yes |
| PayPal | automated | unverified | US, GB, AU, CA, IN, JP, SG, BR, MX, EU | USD, GBP, EUR, AUD, CAD, INR, JPY, SGD, BRL, MXN | PayPal, cards, wallets | yes |
| Adyen | automated | unverified | US, GB, AU, CA, IN, JP, SG, BR, MX, AE, EU | USD, GBP, EUR, AUD, CAD, INR, JPY, SGD, BRL, MXN, AED | cards, wallets, bank transfer, mobile money, BNPL | yes |
| Square | automated | unverified | US, CA, GB, AU, JP, IE, FR, ES | USD, CAD, GBP, AUD, JPY, EUR | cards, wallets | yes |
| Mollie | automated | unverified | EU, GB | EUR, GBP, CHF, SEK, NOK, DKK, PLN | cards, wallets, bank transfer, BNPL | yes |
| Razorpay | automated | unverified | IN | INR | cards, UPI, wallets, bank transfer | yes |
| Paystack | automated | unverified | NG, GH, ZA, KE, CI, EG, RW | NGN, GHS, ZAR, KES, XOF, EGP, RWF, USD | cards, bank transfer, mobile money, QR | yes |
| Flutterwave | automated | unverified | NG, GH, KE, ZA, UG, TZ, RW, ZM, CM, CI, US, GB, EU | NGN, GHS, KES, ZAR, UGX, TZS, RWF, ZMW, XAF, XOF, USD, GBP, EUR | cards, bank transfer, mobile money | yes |
| Mercado Pago | automated | unverified | AR, BR, CL, CO, MX, PE, UY | ARS, BRL, CLP, COP, MXN, PEN, UYU | cards, wallets, bank transfer | yes |
| Checkout.com | automated | unverified | US, GB, AU, CA, SG, HK, JP, AE, EU | USD, GBP, EUR, AUD, CAD, SGD, HKD, JPY, AED | cards, wallets, bank transfer, BNPL | yes |
| Payment link or instructions | manual-confirm | verified | * | * | payment link, bank transfer, mobile money | no |

## Integration levels

- **Automated** uses a hosted checkout adapter, but only after a recorded sandbox conformance run changes its status to `verified`.
- **Aggregator-covered** describes methods exposed by an automated provider; it is not a separate adapter.
- **Manual-confirm** shows instructions or a payment link. Staff verify the customer reference and confirm it manually. FloCafe never labels it paid automatically.

Card-present terminals are outside this registry. Hosted checkout keeps card data outside FloCafe and the reference gateway.
