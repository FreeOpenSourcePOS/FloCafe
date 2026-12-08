import type { SettingsTabValue } from '@/lib/settings-search';

export type CommandPaletteCategory = 'all' | 'pages' | 'settings' | 'actions';

export type CommandPaletteItemKind = 'pages' | 'settings' | 'actions';

export type CommandPaletteIconName =
  | 'pos'
  | 'dashboard'
  | 'channel-orders'
  | 'orders'
  | 'whatsapp'
  | 'products'
  | 'inventory'
  | 'expenses'
  | 'tables'
  | 'kds'
  | 'customers'
  | 'staff'
  | 'audit'
  | 'support'
  | 'settings'
  | 'printer'
  | 'cash-drawer'
  | 'theme'
  | 'lock'
  | 'ai'
  | 'tour'
  | 'shift'
  | 'kds-window'
  | 'whats-new';

export type CommandPaletteActionId =
  | 'test-print'
  | 'kick-drawer'
  | 'toggle-theme'
  | 'lock-terminal'
  | 'open-ai-assistant'
  | 'start-page-tour'
  | 'open-day-close'
  | 'open-kds-window'
  | 'open-whats-new';

export interface CommandPaletteItem {
  id: string;
  kind: CommandPaletteItemKind;
  title: string;
  subtitle: string;
  icon: CommandPaletteIconName;
  href?: string;
  settingsTab?: SettingsTabValue;
  settingsSectionId?: string;
  settingsFallbackSectionId?: string;
  actionId?: CommandPaletteActionId;
  keywords?: readonly string[];
  score: number;
}

export interface CommandPaletteCategoryCounts {
  all: number;
  pages: number;
  settings: number;
  actions: number;
}

export interface CommandPaletteSearchOutput {
  items: CommandPaletteItem[];
  counts: CommandPaletteCategoryCounts;
}
