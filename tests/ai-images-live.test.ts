/**
 * Opt-in live image generation check against real providers. It spends real money, so it is not
 * part of `npm test` or CI and does nothing unless you ask for it.
 *
 *   cp tests/ai-images-live.env.example .env.ai-live.local   # untracked; fill in the keys you have
 *   FLO_LIVE_CONFIRM_COST=1 npm run live:ai-images
 *
 * Run: node tests/run-electron-node-test.cjs tests/ai-images-live.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENV_FILE = path.join(__dirname, '..', '.env.ai-live.local');

/** `KEY=value` lines; blank lines and `#` comments are ignored. Never printed. */
function readEnvFile(): Record<string, string> {
  if (!fs.existsSync(ENV_FILE)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trim().startsWith('#')) out[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...readEnvFile(), ...process.env } as Record<string, string | undefined>;

const TARGETS = [
  {
    name: 'OpenAI',
    kind: 'openai',
    key: 'FLO_LIVE_OPENAI_KEY',
    model: 'FLO_LIVE_OPENAI_IMAGE_MODEL',
    edit: true,
  },
  {
    name: 'OpenRouter',
    kind: 'openrouter',
    key: 'FLO_LIVE_OPENROUTER_KEY',
    model: 'FLO_LIVE_OPENROUTER_IMAGE_MODEL',
    edit: true,
  },
  {
    name: 'Gemini',
    kind: 'gemini',
    key: 'FLO_LIVE_GEMINI_KEY',
    model: 'FLO_LIVE_GEMINI_IMAGE_MODEL',
    edit: true,
  },
  {
    name: 'OpenAI-compatible',
    kind: 'openai-compatible',
    key: 'FLO_LIVE_COMPATIBLE_KEY',
    model: 'FLO_LIVE_COMPATIBLE_IMAGE_MODEL',
    url: 'FLO_LIVE_COMPATIBLE_URL',
    edit: false,
  },
].filter((target) => env[target.key] && env[target.model]);

function skip(reason: string): never {
  console.log(`  - skipped: ${reason}`);
  process.exit(0);
}

if (TARGETS.length === 0) {
  skip('no provider keys and image models found (see tests/ai-images-live.env.example)');
}
if (env.FLO_LIVE_CONFIRM_COST !== '1') {
  console.log(
    `  ! This run would generate ${TARGETS.length} real image(s) (${TARGETS.map((t) => t.name).join(', ')}) and may be billed.`,
  );
  skip('set FLO_LIVE_CONFIRM_COST=1 to accept the cost');
}

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-images-live-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');
process.env.NODE_ENV = 'test';
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const { initTestDb, assertOrThrow } = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const { runImageJob, estimateImageJob } = require('../main/services/ai/image-service');
  const { getDatabase } = require('../main/db');
  const { seedOwnerUser } = require('./helpers/test-setup');
  const owner = seedOwnerUser(getDatabase());

  let failures = 0;
  for (const target of TARGETS) {
    try {
      const provider = registry.createAiProviderConfig({
        name: target.name,
        kind: target.kind,
        ...('url' in target ? { baseUrl: env[(target as { url: string }).url] } : {}),
        apiKey: env[target.key],
        consent: true,
      });
      assignments.setAiAssignment('image_generation', {
        providerId: provider.id,
        model: env[target.model],
        acknowledged: true,
      });
      const estimate = estimateImageJob({
        prompt: 'A cup of coffee on a wooden table',
        aspect: '1:1',
      });
      console.log(
        `  ${target.name}: estimate ${estimate.costMicros === null ? 'unknown' : `${estimate.costMicros / 1e6} USD`} (${estimate.basis})`,
      );
      const result = await runImageJob(
        owner.userId,
        { prompt: 'A cup of coffee on a wooden table, simple flat illustration', aspect: '1:1' },
        AbortSignal.timeout(180_000),
      );
      const asset = result.assets[0];
      assertOrThrow(asset && asset.byteSize > 1000, `${target.name}: an image came back`);
      assertOrThrow(
        /^image\/(png|jpeg|webp)$/.test(asset.mimeType),
        `${target.name}: a real image type`,
      );
      console.log(`  ✓ ${target.name}: generated ${asset.mimeType}, ${asset.byteSize} bytes`);
      if (target.edit && env.FLO_LIVE_IMAGE_EDIT === '1') {
        const edited = await runImageJob(
          owner.userId,
          { operation: 'edit', prompt: 'Make the lighting warmer', assetId: asset.id },
          AbortSignal.timeout(180_000),
        );
        assertOrThrow(edited.assets.length === 1, `${target.name}: edit returned an image`);
        console.log(`  ✓ ${target.name}: edited`);
      }
    } catch (error) {
      failures += 1;
      // Messages never carry keys; the status and code are what tell providers apart.
      console.log(`  ✗ ${target.name}: ${(error as Error).message}`);
    }
  }
  fs.rmSync(testDir, { recursive: true, force: true });
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
