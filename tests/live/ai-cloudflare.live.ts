/**
 * Opt-in live check of Cloudflare Workers AI: lists the models, then finishes a chat that uses a tool.
 * Run: npm run live:ai-cloudflare
 *
 * Credentials come from the untracked `.env.ai-live.local` file at the repository root (or the
 * process environment). Without them the script prints why and exits 0. Not part of `npm test` or CI.
 *
 *   CLOUDFLARE_ACCOUNT_ID=...
 *   CLOUDFLARE_API_TOKEN=...
 *   FLO_LIVE_AI_CLOUDFLARE_MODEL=@cf/...   # optional; defaults to the first model with tool support
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-cloudflare-live-'));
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
process.env.NODE_ENV = 'test';
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

const NAMES = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'FLO_LIVE_AI_CLOUDFLARE_MODEL'];

function loadEnvFile(): void {
  const file = path.resolve(__dirname, '../../.env.ai-live.local');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && NAMES.includes(match[1]) && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiKey = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiKey) {
    console.log(
      'ai-cloudflare live test skipped: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env.ai-live.local',
    );
    return;
  }
  const { initTestDb } = require('../helpers/test-setup');
  initTestDb();
  const registry = require('../../main/services/ai/registry');
  const { refreshAiModels } = require('../../main/services/ai/discovery');
  const { createAiChatProvider, transportFor } = require('../../main/services/ai/chat-target');

  const config = registry.createAiProviderConfig({
    name: 'Cloudflare',
    kind: 'cloudflare',
    accountId,
    apiKey,
    consent: true,
  });
  const models = await refreshAiModels(config.id);
  const model =
    process.env.FLO_LIVE_AI_CLOUDFLARE_MODEL ||
    models.find((item: any) => item.tools === 'supported')?.id;
  if (!model) throw new Error(`None of the ${models.length} models supports tools`);
  console.log(`listed ${models.length} chat models; using ${model}`);

  const provider = createAiChatProvider({ config, transport: transportFor(config.kind), model });
  const tools = [
    {
      type: 'function',
      function: {
        name: 'stock_level',
        description: 'Returns how many units of an item are in stock.',
        parameters: {
          type: 'object',
          properties: { item: { type: 'string' } },
          required: ['item'],
        },
      },
    },
  ];
  const messages: any[] = [
    { role: 'user', content: 'Use the tool to check how many croissants are in stock.' },
  ];
  const ask = (toolChoice: string) =>
    provider.chat({ messages, tools, toolChoice, model, onDelta: () => {} });
  const first = await ask('auto');
  const call = first.toolCalls?.[0];
  if (call?.name !== 'stock_level') throw new Error('The model did not call the tool');
  messages.push(
    {
      role: 'assistant',
      content: first.text || '',
      tool_calls: [
        { id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } },
      ],
    },
    { role: 'tool', tool_call_id: call.id, name: call.name, content: '{"in_stock":37}' },
  );
  const second = await ask('none');
  if (!second.text.includes('37')) throw new Error('The answer did not use the tool result');
  console.log(`ai-cloudflare live test ok (${second.usage.outputTokens} output tokens)`);
}

main()
  .then(
    () => 0,
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      return 1;
    },
  )
  .then((status) => {
    fs.rmSync(testDir, { recursive: true, force: true });
    process.exit(status);
  });
