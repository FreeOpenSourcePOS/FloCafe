'use strict';

// Refreshes the roadmap list bundled with a release. Run by hand, never by a build.

const fs = require('node:fs');
const path = require('node:path');

const SOURCE_URL = 'https://blue.flopos.com/api/roadmap';
const TARGET = path.join(__dirname, '..', 'shared', 'roadmap-snapshot.json');
const MAX_BYTES = 2 * 1024 * 1024;
const STATUSES = ['under_review', 'planned', 'in_progress', 'shipped', 'declined'];

const isText = (value, max) => typeof value === 'string' && value.length <= max;

function isFeature(item) {
  return (
    !!item &&
    typeof item.id === 'string' &&
    /^[A-Za-z0-9_-]{1,32}$/.test(item.id) &&
    isText(item.title, 300) &&
    item.title !== '' &&
    isText(item.summary, 600) &&
    isText(item.category, 100) &&
    STATUSES.includes(item.status) &&
    (item.note === null || isText(item.note, 1000)) &&
    (item.issue_number === null ||
      (Number.isSafeInteger(item.issue_number) && item.issue_number >= 0)) &&
    (item.issue_url === null || isText(item.issue_url, 300))
  );
}

/** The new file contents, or a throw when `body` must not replace `current`. */
function nextSnapshot(body, current) {
  if (!body || !Array.isArray(body.items) || !body.items.every(isFeature)) {
    throw new Error('The downloaded roadmap is malformed; the bundled list was kept.');
  }
  if (body.items.length === 0 && current.items.length > 0) {
    throw new Error('The downloaded roadmap is empty; the bundled list was kept.');
  }
  const items = body.items.map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    category: item.category,
    status: item.status,
    note: item.note,
    issue_number: item.issue_number,
    issue_url: item.issue_url,
  }));
  return `${JSON.stringify({ items }, null, 2)}\n`;
}

async function main() {
  const response = await fetch(SOURCE_URL, {
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('The downloaded roadmap is too large.');
  const current = JSON.parse(fs.readFileSync(TARGET, 'utf8'));
  fs.writeFileSync(TARGET, nextSnapshot(JSON.parse(text), current));
  console.log(`Wrote ${path.relative(process.cwd(), TARGET)}`);
}

module.exports = { nextSnapshot };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
