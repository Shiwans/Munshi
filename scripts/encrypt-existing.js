// One-time: encrypt every khata and daily copy that is still plain JSON (after you first set MUNSHI_DATA_KEY).
// Safe to run again: already-encrypted files are skipped.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { keyFrom, isSealed } from '../src/core/crypto.js';
import * as store from '../src/core/store.js';

if (!keyFrom()) {
  console.error('Set MUNSHI_DATA_KEY in .env first (npm run keygen).');
  process.exit(1);
}
let done = 0;
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.json') && !isSealed(fs.readFileSync(p))) store.writeJson(p, store.readJson(p)), done++;
  }
}
for (const d of [store.DATA_DIR, store.BACKUP_DIR, store.TRASH_DIR]) walk(d);
console.log(`Encrypted ${done} files.`);
