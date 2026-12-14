/**
 * Opt-in live check that a real vision model reads an uploaded image.
 * Run: npm run live:ai-vision
 *
 * Keys come from the untracked `.env.ai-live.local` file at the repository root (or the process
 * environment). Without them the script prints why and exits 0. It is not part of `npm test` or CI.
 *
 *   FLO_LIVE_AI_PROVIDER=openrouter            # or openai-compatible
 *   FLO_LIVE_AI_API_KEY=...
 *   FLO_LIVE_AI_VISION_MODEL=openai/gpt-4.1-mini
 *   FLO_LIVE_AI_BASE_URL=https://api.openai.com/v1   # openai-compatible only
 */
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';

function loadEnvFile(): void {
  const file = path.resolve(__dirname, '../../.env.ai-live.local');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(FLO_LIVE_AI_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const kind = process.env.FLO_LIVE_AI_PROVIDER || 'openrouter';
  const apiKey = process.env.FLO_LIVE_AI_API_KEY;
  const model = process.env.FLO_LIVE_AI_VISION_MODEL;
  const baseUrl = process.env.FLO_LIVE_AI_BASE_URL;
  if (!apiKey || !model || (kind !== 'openrouter' && !baseUrl)) {
    console.log(
      'ai-vision live test skipped: set FLO_LIVE_AI_API_KEY and FLO_LIVE_AI_VISION_MODEL (and FLO_LIVE_AI_BASE_URL for openai-compatible) in .env.ai-live.local',
    );
    return;
  }
  const { sanitizeAttachments } = require('../../main/services/ai-attachments');
  const { createAiProvider } = require('../../main/services/ai-provider');
  const { solidPng } = require('../helpers/solid-png');

  const attachments = sanitizeAttachments([
    { name: 'square.png', dataBase64: solidPng(220, 20, 20, 96).toString('base64') },
  ]);
  const provider = createAiProvider({ provider: kind, baseUrl, apiKey });
  const result = await provider.chat({
    model,
    attachments,
    timeoutMs: 60_000,
    messages: [
      {
        role: 'user',
        content: 'What single colour fills this image? Answer with one lowercase word.',
      },
    ],
  });
  const reply = String(result.text).toLowerCase();
  if (!reply.includes('red')) {
    throw new Error(`The vision model did not report red: ${JSON.stringify(reply.slice(0, 200))}`);
  }
  console.log(`ai-vision live test ok (${result.model}, ${result.usage.inputTokens} input tokens)`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
