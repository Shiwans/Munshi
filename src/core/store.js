// One JSON file per trader in data/<traderId>.json. Atomic writes (tmp + rename). No database.
// With MUNSHI_DATA_KEY set, every file on disk is AES-256-GCM encrypted (src/core/crypto.js). Files are owner-only (0600).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { seal, open } from './crypto.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DATA_DIR = process.env.MUNSHI_DATA_DIR || path.join(ROOT, 'data');
// Second copy: one snapshot per trader per day. Point MUNSHI_BACKUP_DIR at a synced folder or USB drive.
export const BACKUP_DIR = process.env.MUNSHI_BACKUP_DIR || path.join(DATA_DIR, '..', 'backups');

const safeId = (traderId) => String(traderId).replace(/[^a-zA-Z0-9_-]/g, '_');
export const fileFor = (traderId) => path.join(DATA_DIR, `${safeId(traderId)}.json`);

export function nowIST(d = new Date()) {
  // Asia/Kolkata is a fixed +05:30, no DST.
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  const iso = ist.toISOString().slice(0, 19);
  return { ts: `${iso}+05:30`, date: iso.slice(0, 10) };
}

export function newId(prefix = 'x') {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

export function defaults() {
  return {
    profile: { shopName: '', language: 'hinglish', diaryProfile: '', lastPage: null, createdAt: nowIST().ts },
    customers: [],
    entries: [],
    pending: null,
  };
}

export function exists(traderId) {
  return fs.existsSync(fileFor(traderId));
}

// read/write any data file: decrypts sealed files, encrypts when a key is set, atomic, owner-only
export function readJson(f) {
  return JSON.parse(open(fs.readFileSync(f)).toString('utf8'));
}

export function writeJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, seal(JSON.stringify(obj)), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function load(traderId) {
  const f = fileFor(traderId);
  if (!fs.existsSync(f)) return defaults();
  const raw = readJson(f);
  const d = defaults();
  return { ...d, ...raw, profile: { ...d.profile, ...(raw.profile || {}) } };
}

export function save(traderId, data) {
  writeJson(fileFor(traderId), data);
  backup(traderId, data);
}

function backup(traderId, data) {
  try {
    writeJson(path.join(BACKUP_DIR, safeId(traderId), `${nowIST().date}.json`), data);
  } catch (err) {
    console.error('[backup]', err.message); // a failed backup never blocks the trader
  }
}

// every trader with a khata (system files start with "_")
export function listTraders() {
  if (!fs.existsSync(DATA_DIR)) return [];
  return fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => f.slice(0, -5));
}

// small shared state (invites, usage counters) in data/_system/<name>.json, encrypted like everything else
export function loadSystem(name, fallback = {}) {
  const f = path.join(DATA_DIR, '_system', `${name}.json`);
  return fs.existsSync(f) ? readJson(f) : structuredClone(fallback);
}
export function saveSystem(name, obj) {
  writeJson(path.join(DATA_DIR, '_system', `${name}.json`), obj);
}

// --- retention ------------------------------------------------------------------
// Daily snapshots older than `days` are pruned; deleted khatas are erased for good after `days` (the /wapas window).
const ageDays = (ms) => (Date.now() - ms) / 86400000;

export function pruneBackups(days = Number(process.env.MUNSHI_KEEP_DAYS || 30)) {
  let removed = 0;
  if (!fs.existsSync(BACKUP_DIR)) return removed;
  const cutoff = nowIST(new Date(Date.now() - days * 86400000)).date;
  for (const id of fs.readdirSync(BACKUP_DIR)) {
    const dir = path.join(BACKUP_DIR, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < cutoff) fs.rmSync(path.join(dir, f)), removed++;
    }
  }
  return removed;
}

export function purgeTrash(days = Number(process.env.MUNSHI_KEEP_DAYS || 30)) {
  let removed = 0;
  if (!fs.existsSync(TRASH_DIR)) return removed;
  for (const d of fs.readdirSync(TRASH_DIR)) {
    const deletedAt = Number(d.split('--')[1]);
    if (deletedAt && ageDays(deletedAt) > days) fs.rmSync(path.join(TRASH_DIR, d), { recursive: true, force: true }), removed++;
  }
  return removed;
}

// --- off-site snapshot ----------------------------------------------------------------
// One file with every khata (+ system state), gzipped then sealed with the data key. Sent to the owner's Telegram
// every night: off-site, free, and unreadable to anyone without MUNSHI_DATA_KEY.
export function snapshot() {
  const traders = {};
  for (const id of listTraders()) traders[id] = readJson(path.join(DATA_DIR, `${id}.json`));
  const system = {};
  const sys = path.join(DATA_DIR, '_system');
  if (fs.existsSync(sys)) for (const f of fs.readdirSync(sys).filter((x) => x.endsWith('.json'))) system[f.slice(0, -5)] = readJson(path.join(sys, f));
  const body = { v: 1, createdAt: nowIST().ts, traders, system };
  return { buffer: seal(zlib.gzipSync(JSON.stringify(body))), traders: Object.keys(traders).length };
}

export function readSnapshot(buf) {
  const body = JSON.parse(zlib.gunzipSync(open(buf)).toString('utf8'));
  if (body.v !== 1 || !body.traders) throw new Error('not a Munshi snapshot');
  return body;
}

// writes a snapshot back. Existing khatas are kept unless overwrite=true.
export function restoreSnapshot(buf, { overwrite = false } = {}) {
  const body = readSnapshot(buf);
  const out = { restored: 0, skipped: 0 };
  for (const [id, data] of Object.entries(body.traders)) {
    if (exists(id) && !overwrite) { out.skipped++; continue; }
    writeJson(fileFor(id), data);
    out.restored++;
  }
  for (const [name, obj] of Object.entries(body.system || {})) {
    if (overwrite || !fs.existsSync(path.join(DATA_DIR, '_system', `${name}.json`))) saveSystem(name, obj);
  }
  return out;
}

export function remove(traderId) {
  const f = fileFor(traderId);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

// /delete is a soft delete: the khata and its backups move to trash/, and /wapas brings them back.
export const TRASH_DIR = process.env.MUNSHI_TRASH_DIR || path.join(DATA_DIR, '..', 'trash');

export function trash(traderId) {
  const id = safeId(traderId);
  const dest = path.join(TRASH_DIR, `${id}--${Date.now()}`);
  fs.mkdirSync(dest, { recursive: true });
  const f = fileFor(traderId);
  if (fs.existsSync(f)) fs.renameSync(f, path.join(dest, 'khata.json'));
  const b = path.join(BACKUP_DIR, id);
  if (fs.existsSync(b)) fs.renameSync(b, path.join(dest, 'backups'));
  return dest;
}

export function restore(traderId) {
  const id = safeId(traderId);
  if (!fs.existsSync(TRASH_DIR)) return false;
  const latest = fs.readdirSync(TRASH_DIR).filter((d) => d.startsWith(`${id}--`)).sort().at(-1);
  if (!latest) return false;
  const src = path.join(TRASH_DIR, latest);
  if (!fs.existsSync(path.join(src, 'khata.json'))) return false;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.renameSync(path.join(src, 'khata.json'), fileFor(traderId));
  const b = path.join(BACKUP_DIR, id);
  if (fs.existsSync(path.join(src, 'backups'))) {
    fs.rmSync(b, { recursive: true, force: true }); // only the empty post-delete snapshot lives here
    fs.renameSync(path.join(src, 'backups'), b);
  }
  fs.rmSync(src, { recursive: true, force: true });
  return true;
}

// --- customers -------------------------------------------------------------

const NOISE = /\b(hotel|stores?|store|shop|wale|wala|waale|bhai|seth|ji|sahab|saheb|and|&|co|traders?|enterprises?)\b/g;

export function normaliseName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function addCustomer(data, name) {
  const c = { id: newId('c'), name: String(name).trim(), aliases: [], createdAt: nowIST().ts };
  data.customers.push(c);
  return c;
}

export function addAlias(data, customerId, alias) {
  const c = data.customers.find((x) => x.id === customerId);
  if (!c) return null;
  const a = String(alias).trim().toLowerCase();
  if (a && a !== c.name.toLowerCase() && !c.aliases.includes(a)) c.aliases.push(a);
  return c;
}

export function getCustomer(data, id) {
  return data.customers.find((c) => c.id === id) || null;
}

// exact name → alias → normalised name/alias. Returns a customer or null.
export function findCustomerByText(data, text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  const exact = data.customers.find((c) => c.name.toLowerCase() === t);
  if (exact) return exact;
  const alias = data.customers.find((c) => c.aliases.includes(t));
  if (alias) return alias;
  const n = normaliseName(t);
  if (!n) return null;
  return (
    data.customers.find((c) => normaliseName(c.name) === n || c.aliases.some((a) => normaliseName(a) === n)) || null
  );
}
