// Restore khatas from a nightly backup file (the .mns document Munshi sends to the owner's Telegram).
//   npm run restore -- munshi-backup-2026-10-21.mns            # adds khatas that are missing, keeps existing ones
//   npm run restore -- munshi-backup-2026-10-21.mns --check    # only reads it: proves the backup and key work
//   npm run restore -- munshi-backup-2026-10-21.mns --overwrite
// Needs the same MUNSHI_DATA_KEY in .env. Stop the bot first (docker compose stop munshi) when overwriting.
import 'dotenv/config';
import fs from 'node:fs';
import * as store from '../src/core/store.js';

const [file, ...flags] = process.argv.slice(2);
if (!file || !fs.existsSync(file)) {
  console.error('usage: npm run restore -- <backup.mns> [--check | --overwrite]');
  process.exit(1);
}
const buf = fs.readFileSync(file);
const body = store.readSnapshot(buf);
const traders = Object.entries(body.traders);
const entries = traders.reduce((n, [, d]) => n + (d.entries?.length || 0), 0);
console.log(`Backup from ${body.createdAt}: ${traders.length} traders, ${entries} entries. Key OK.`);
if (flags.includes('--check')) process.exit(0);
const r = store.restoreSnapshot(buf, { overwrite: flags.includes('--overwrite') });
console.log(`Restored ${r.restored}, kept ${r.skipped} existing (use --overwrite to replace them). Data dir: ${store.DATA_DIR}`);
