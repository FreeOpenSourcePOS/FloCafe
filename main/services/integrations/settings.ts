import {
  MENU_FIELD_GROUPS,
  type IntegrationSettings,
  type MenuFieldGroup,
} from '../../../shared/integrations';
import { getSettingValue, upsertSettings, withTxn } from '../../db';
import { electronSecretStorage } from '../../security/lan-tls/ca-store';
import { recordAudit } from '../audit-log';
import { IntegrationError } from './errors';

export const API_ENABLED_SETTING = 'integrations_api_enabled';
export const MENU_WRITE_SETTING = 'integrations_menu_write_groups';

export function isIntegrationApiEnabled(): boolean {
  return getSettingValue(API_ENABLED_SETTING) === '1';
}

export function menuWriteGroups(): MenuFieldGroup[] {
  try {
    const parsed = JSON.parse(getSettingValue(MENU_WRITE_SETTING) || '[]');
    return Array.isArray(parsed) ? MENU_FIELD_GROUPS.filter((group) => parsed.includes(group)) : [];
  } catch {
    return [];
  }
}

export function readIntegrationSettings(): IntegrationSettings {
  return {
    api_enabled: isIntegrationApiEnabled(),
    menu_write_groups: menuWriteGroups(),
    webhooks_supported: electronSecretStorage().isAvailable(),
  };
}

export function updateIntegrationSettings(input: {
  api_enabled?: unknown;
  menu_write_groups?: unknown;
}): IntegrationSettings {
  if (input.api_enabled !== undefined && typeof input.api_enabled !== 'boolean') {
    throw new IntegrationError(400, 'invalid_settings', 'api_enabled must be a boolean');
  }
  const groups = input.menu_write_groups;
  if (
    groups !== undefined &&
    (!Array.isArray(groups) ||
      !groups.every((group) => (MENU_FIELD_GROUPS as readonly unknown[]).includes(group)))
  ) {
    throw new IntegrationError(400, 'invalid_settings', 'menu_write_groups holds unknown groups');
  }
  withTxn(() => {
    const before = readIntegrationSettings();
    upsertSettings({
      ...(input.api_enabled === undefined
        ? {}
        : { [API_ENABLED_SETTING]: input.api_enabled ? '1' : '0' }),
      ...(groups === undefined
        ? {}
        : { [MENU_WRITE_SETTING]: JSON.stringify([...new Set(groups)]) }),
    });
    const after = readIntegrationSettings();
    recordAudit({ action: 'integration_settings.updated', before, after });
  });
  return readIntegrationSettings();
}
