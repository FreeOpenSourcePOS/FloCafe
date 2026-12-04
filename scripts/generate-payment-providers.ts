import fs from 'node:fs';
import path from 'node:path';
import { PAYMENT_PROVIDERS, validatePaymentProviderRegistry } from '../shared/payment-providers';

const target = path.resolve('docs/reference/payment-providers.md');
const errors = validatePaymentProviderRegistry();
if (errors.length) throw new Error(errors.join('\n'));

const rows = PAYMENT_PROVIDERS.map(
  (provider) =>
    `| ${provider.name} | ${provider.level} | ${provider.status} | ${provider.countries.join(', ')} | ${provider.currencies.join(', ')} | ${provider.methods.join(', ')} | ${provider.capabilities.refunds ? 'yes' : 'no'} |`,
);
const output = `# Payment providers\n\nThis registry is generated from [\`shared/payment-providers\`](../../shared/payment-providers/index.ts). Run \`npm run generate:payment-providers\` after changing it. An \`unverified\` provider is hidden in normal builds and cannot be enabled. Provider availability and onboarding remain subject to the provider's terms.\n\n| Provider | Integration | Status | Countries | Currencies | Methods | Refunds |\n| --- | --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n\n## Integration levels\n\n- **Automated** uses a hosted checkout adapter, but only after a recorded sandbox conformance run changes its status to \`verified\`.\n- **Aggregator-covered** describes methods exposed by an automated provider; it is not a separate adapter.\n- **Manual-confirm** shows instructions or a payment link. Staff verify the customer reference and confirm it manually. FloCafe never labels it paid automatically.\n\nCard-present terminals are outside this registry. Hosted checkout keeps card data outside FloCafe and the reference gateway.\n`;

if (process.argv.includes('--check')) {
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== output) {
    console.error(`${target} is stale; run npm run generate:payment-providers`);
    process.exitCode = 1;
  }
} else {
  fs.writeFileSync(target, output);
}
