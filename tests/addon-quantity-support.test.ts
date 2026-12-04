import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { generateCartItemId } from '../frontend/src/lib/cart-identity';
import { SUPPORT_LINKS, isSafeSupportUrl } from '../shared/support-links';
import {
  SUPPORT_PROMPT_INTERVAL_MS,
  shouldShowSupportPrompt,
} from '../frontend/src/lib/support-frequency';
import { isStoreBuild } from '../main/build-flavor';

const root = path.resolve(__dirname, '..');
const source = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function addon(id: string, quantity: number) {
  return {
    id,
    addon_group_id: 'group',
    name: id,
    price: 1,
    quantity,
    track_inventory: false,
    stock_quantity: 0,
    low_stock_threshold: 0,
    is_active: true,
    sort_order: 0,
  };
}

function run(): void {
  assert.doesNotMatch(
    source('main/routes/pos-info.ts'),
    /is_store_build|build-flavor/,
    'the QR-rendering pos-info route does not carry the store-build flag',
  );
  assert.match(
    source('main/server.ts'),
    /store_build: isStoreBuild\(\),\s+offline: isOfflineMode\(\)/,
    'browser and LAN terminals learn the store-build and offline flags from /api/health',
  );
  const quantityOne = generateCartItemId('coffee', null, [addon('shot', 1)], '');
  const quantityThree = generateCartItemId('coffee', null, [addon('shot', 3)], '');
  assert.notEqual(quantityOne, quantityThree, 'add-on quantity is part of cart line identity');
  assert.equal(
    generateCartItemId('coffee', null, [addon('oat', 1), addon('shot', 3)], ''),
    generateCartItemId('coffee', null, [addon('shot', 3), addon('oat', 1)], ''),
    'equivalent add-ons remain order-independent for line merging',
  );

  const enabled = SUPPORT_LINKS.filter((link) => link.enabled);
  assert.deepEqual(
    enabled.map((link) => link.url),
    ['https://github.com/sponsors/FreeOpenSourcePOS'],
    'only the verified GitHub Sponsors link is enabled',
  );
  assert.equal(isSafeSupportUrl(enabled[0].url), true);
  assert.equal(isSafeSupportUrl('http://github.com/sponsors/FreeOpenSourcePOS'), false);
  assert.equal(isSafeSupportUrl('https://user:pass@github.com/sponsors/FreeOpenSourcePOS'), false);
  assert.equal(
    isSafeSupportUrl('https://github.com.evil.example/sponsors/FreeOpenSourcePOS'),
    false,
  );
  assert.equal(isSafeSupportUrl('https://github.com/sponsors/AnotherAccount'), false);

  const now = Date.UTC(2026, 11, 2);
  const base = { lastPromptAt: null, promptedVersion: null, dontRemind: false };
  assert.equal(shouldShowSupportPrompt(base, '3.15.0', now), true);
  assert.equal(
    shouldShowSupportPrompt({ ...base, promptedVersion: '3.15.0' }, '3.15.0', now),
    false,
    'one update prompts at most once',
  );
  assert.equal(
    shouldShowSupportPrompt(
      { ...base, lastPromptAt: now - SUPPORT_PROMPT_INTERVAL_MS + 1 },
      '3.15.0',
      now,
    ),
    false,
    'the 30-day prompt interval is enforced',
  );
  assert.equal(
    shouldShowSupportPrompt(
      { ...base, lastPromptAt: now - SUPPORT_PROMPT_INTERVAL_MS },
      '3.15.0',
      now,
    ),
    true,
  );
  assert.equal(shouldShowSupportPrompt({ ...base, dontRemind: true }, '3.15.0', now), false);

  const previousMas = process.env.MAS_BUILD;
  process.env.MAS_BUILD = '1';
  assert.equal(isStoreBuild(), true, 'Mac App Store builds suppress donation surfaces');
  if (previousMas === undefined) delete process.env.MAS_BUILD;
  else process.env.MAS_BUILD = previousMas;

  const supportUi = source('frontend/src/components/support/SupportFloCafe.tsx');
  assert.match(supportUi, /tenantCan\(currentTenant, 'settings\.manage'\)/);
  assert.match(supportUi, /isSupportSurfaceVisible\(/);
  assert.match(supportUi, /!info\.isStoreBuild/);
  assert.match(supportUi, /Object\.keys\(LANGUAGES\)\.length/);

  const ipc = source('main/ipc.ts');
  assert.match(ipc, /isSafeSupportUrl\(rawUrl\)/);
  assert.match(ipc, /authorizeRendererPermission\(event, authToken, 'settings\.manage'\)/);
  assert.match(ipc, /FLO_E2E_SKIP_OPTIONAL_NETWORK/);
  assert.match(ipc, /isOfflineMode\(\)/);

  const modal = source('frontend/src/components/pos/AddonModal.tsx');
  assert.match(modal, /addon\.max_quantity != null && newQty > addon\.max_quantity/);
  assert.match(modal, /onKeyDown=/);
  assert.match(modal, /RepeatButton/);

  console.log('✓ add-on quantity and Support FloCafe contracts verified');
}

run();
