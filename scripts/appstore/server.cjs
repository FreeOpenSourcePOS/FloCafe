'use strict';

// Isolated demo server for App Store screenshots: the showcase seed plus a fuller menu and history.
// Run with: ELECTRON_RUN_AS_NODE=1 MAS_BUILD=1 electron scripts/appstore/server.cjs

const fs = require('fs');
const path = require('path');
const seedModule = require('../demo/seed-harbor-bean.cjs');
const { seedStoreData } = require('./seed.cjs');

process.env.PORT = process.env.PORT || '3201';
process.env.KDS_PORT = process.env.KDS_PORT || '3202';
process.env.SERVER_APP_PORT = process.env.SERVER_APP_PORT || '3203';

const baseSeed = seedModule.seedHarborBean;
seedModule.seedHarborBean = (db) => {
  baseSeed(db);
  seedStoreData(db, process.env.STORE_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone);
};

if (!fs.existsSync(path.resolve(__dirname, '../../dist/main/db.js'))) {
  throw new Error('Build first: MAS_BUILD=1 npm run build:frontend && MAS_BUILD=1 npm run build');
}

// Age the live tickets so timers look natural, and add a backup so no overdue warning shows.
function finishDemoState() {
  const { app } = require('electron');
  const db = require('../../dist/main/db').getDatabase();
  const {
    getLocalBackupDir,
    localBackupFileName,
  } = require('../../dist/main/services/local-backup');
  [14, 9, 6, 3].forEach((minutes, index) => {
    const row = db
      .prepare("SELECT id FROM orders WHERE status != 'completed' ORDER BY id LIMIT 1 OFFSET ?")
      .get(index);
    if (!row) return;
    const at = new Date(Date.now() - minutes * 60000).toISOString().replace('T', ' ').slice(0, 19);
    db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(at, row.id);
    db.prepare('UPDATE order_items SET created_at = ? WHERE order_id = ?').run(at, row.id);
  });
  const dir = getLocalBackupDir();
  if (!dir.startsWith(app.getPath('userData'))) throw new Error(`Unexpected backup folder: ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, localBackupFileName(new Date())), 'demo');
}

require('../demo/showcase-server.cjs')
  .start()
  .then(finishDemoState)
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
