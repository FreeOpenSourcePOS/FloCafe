import { getSettingValue, upsertSettings } from '../../../db';
import { AiError } from '../../ai-error';
import { listAiTools } from './registry';
import type { AiTool } from './types';

export const AI_TOOLS_ENABLED_KEY = 'ai_tools_enabled';
export const AI_TOOLS_DISABLED_KEY = 'ai_tools_disabled';

export type AiToolSettings = {
  /** Kill switch: when false no AI tool runs for chat or local MCP clients. */
  enabled: boolean;
  /** Dotted ids of tools the owner turned off one by one (read tools and chat-only write tools). */
  disabledReadTools: string[];
};

export type AiToolCatalogueEntry = { id: string; tier: number; description: string };

/** Tools the owner can turn off one by one: every read tool and the chat-only write tools. */
function switchableTools(): AiTool[] {
  return listAiTools().filter((tool) => tool.tier === 0 || tool.switchable) as AiTool[];
}

export function getAiToolSettings(): AiToolSettings {
  const known = new Set(switchableTools().map((tool) => tool.id));
  let disabled: string[] = [];
  try {
    const parsed: unknown = JSON.parse(getSettingValue(AI_TOOLS_DISABLED_KEY) || '[]');
    if (Array.isArray(parsed)) {
      disabled = parsed.filter((id): id is string => typeof id === 'string' && known.has(id));
    }
  } catch {
    disabled = [];
  }
  return {
    enabled: getSettingValue(AI_TOOLS_ENABLED_KEY) !== 'false',
    disabledReadTools: disabled,
  };
}

export function isAiToolAvailable(tool: AiTool, settings = getAiToolSettings()): boolean {
  if (!settings.enabled) return false;
  return !settings.disabledReadTools.includes(tool.id);
}

/** Strictly validates and saves the owner's tool switches; unknown fields and ids are rejected. */
export function saveAiToolSettings(input: unknown): AiToolSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AiError(400, 'Invalid tool settings');
  }
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (key !== 'enabled' && key !== 'disabledReadTools') {
      throw new AiError(400, `Unknown tool setting: ${key}`);
    }
  }
  const current = getAiToolSettings();
  let { enabled } = current;
  let disabled = current.disabledReadTools;
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw new AiError(400, 'enabled must be true or false');
    enabled = body.enabled;
  }
  if (body.disabledReadTools !== undefined) {
    const known = new Set(switchableTools().map((tool) => tool.id));
    if (
      !Array.isArray(body.disabledReadTools) ||
      body.disabledReadTools.some((id) => typeof id !== 'string' || !known.has(id))
    ) {
      throw new AiError(400, 'disabledReadTools must list switchable tool ids');
    }
    disabled = [...new Set(body.disabledReadTools as string[])].sort();
  }
  upsertSettings({
    [AI_TOOLS_ENABLED_KEY]: enabled ? 'true' : 'false',
    [AI_TOOLS_DISABLED_KEY]: JSON.stringify(disabled),
  });
  return { enabled, disabledReadTools: disabled };
}

/** Tools the owner can switch one by one. */
export function listSwitchableAiTools(): AiToolCatalogueEntry[] {
  return switchableTools().map((tool) => ({
    id: tool.id,
    tier: tool.tier,
    description: tool.description,
  }));
}
