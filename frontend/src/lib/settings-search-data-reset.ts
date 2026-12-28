import type { SettingsSearchEntry } from './settings-search';

/** Search entries for the destructive cards at the end of Backup & Data. */
export const DATA_RESET_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: 'clear-test-data',
    tab: 'data',
    groupLabelKey: 'navGroupData',
    tabLabelKey: 'tabBackupData',
    titleKey: 'clearTestData',
    hintKey: 'clearTestDataDescription',
    keywords: [
      'clear test data',
      'test orders',
      'practice orders',
      'training orders',
      'delete orders',
      'delete sales',
      'go live',
      'opening day',
    ],
    permission: 'canManageDatabase',
  },
  {
    id: 'initialize-database',
    tab: 'data',
    groupLabelKey: 'navGroupData',
    tabLabelKey: 'tabBackupData',
    titleKey: 'initializeDatabase',
    hintKey: 'initializeDatabaseDescription',
    extraKeys: ['initializeDatabaseButton'],
    keywords: [
      'initialize database',
      'factory reset',
      'wipe database',
      'reset database',
      'erase all data',
      'clear database',
      'blank install',
      'start fresh',
    ],
    permission: 'canManageDatabase',
  },
];
