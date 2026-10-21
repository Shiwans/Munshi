import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'munshi-safe-'));
process.env.MUNSHI_DATA_DIR = path.join(root, 'data');
process.env.MUNSHI_BACKUP_DIR = path.join(root, 'backups');
process.env.MUNSHI_TRASH_DIR = path.join(root, 'trash');
const crypto = await import('../src/core/crypto.js');
const KEY = crypto.newKey();
process.env.MUNSHI_DATA_KEY = KEY;
const store = await import('../src/core/store.js');
const access = await import('../src/core/access.js');

test('khata on disk is encrypted, owner-only, and round-trips', () => {
  const d = store.load('enc1');
  d.profile.shopName = 'Dadar Tamatar';
  d.customers.push({ id: 'c1', name: 'Sagar Ratna', aliases: [] });
  store.save('enc1', d);
  const raw = fs.readFileSync(store.fileFor('enc1'));
  assert.ok(crypto.isSealed(raw));
  assert.ok(!raw.includes(Buffer.from('Sagar')), 'customer name must not be readable on disk');
  assert.equal(fs.statSync(store.fileFor('enc1')).mode & 0o777, 0o600);
  assert.equal(store.load('enc1').customers[0].name, 'Sagar Ratna');
  const backup = fs.readFileSync(path.join(store.BACKUP_DIR, 'enc1', `${store.nowIST().date}.json`));
  assert.ok(crypto.isSealed(backup), 'daily copy is encrypted too');
});

test('wrong key or tampered file is refused, never half-read', () => {
  const raw = fs.readFileSync(store.fileFor('enc1'));
  assert.throws(() => crypto.open(raw, Buffer.alloc(32, 7)));
  const bad = Buffer.from(raw);
  bad[bad.length - 1] ^= 1;
  assert.throws(() => crypto.open(bad));
  assert.throws(() => crypto.open(raw, null), /MUNSHI_DATA_KEY/);
});

test('old plain JSON files still load, and are encrypted on next save', () => {
  fs.writeFileSync(store.fileFor('plain1'), JSON.stringify({ ...store.defaults(), profile: { shopName: 'Old', language: 'hi' } }));
  const d = store.load('plain1');
  assert.equal(d.profile.shopName, 'Old');
  store.save('plain1', d);
  assert.ok(crypto.isSealed(fs.readFileSync(store.fileFor('plain1'))));
});

test('snapshot: one sealed file with every khata; restore adds missing, keeps existing', () => {
  const { buffer, traders } = store.snapshot();
  assert.equal(traders, 2);
  assert.ok(crypto.isSealed(buffer));
  store.remove('plain1');
  const r = store.restoreSnapshot(buffer);
  assert.deepEqual(r, { restored: 1, skipped: 1 });
  assert.equal(store.load('plain1').profile.shopName, 'Old');
  assert.throws(() => store.readSnapshot(crypto.seal('{"x":1}')));
});

test('retention: daily copies older than 30 days and old trash are removed', () => {
  const dir = path.join(store.BACKUP_DIR, 'enc1');
  fs.writeFileSync(path.join(dir, '2020-01-01.json'), 'x');
  const old = path.join(store.TRASH_DIR, `gone--${Date.now() - 40 * 86400000}`);
  const fresh = path.join(store.TRASH_DIR, `recent--${Date.now() - 2 * 86400000}`);
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(fresh, { recursive: true });
  assert.equal(store.pruneBackups(30), 1);
  assert.ok(fs.existsSync(path.join(dir, `${store.nowIST().date}.json`)), "today's copy stays");
  assert.equal(store.purgeTrash(30), 1);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh), '/wapas still works inside the 30 days');
});

test('invite-only: strangers refused, invite link lets exactly N people in, admins always in', () => {
  process.env.MUNSHI_ACCESS = 'invite';
  process.env.MUNSHI_ADMINS = '999';
  assert.equal(access.check('111', 'hello').ok, false);
  assert.equal(access.check('999', 'hello').ok, true);
  assert.equal(access.check('enc1', 'hi').ok, true, 'existing traders keep access');
  const code = access.createInvite({ uses: 2, note: 'Dadar' });
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.deepEqual(access.check('111', `/start ${code}`), { ok: true, joined: true });
  assert.equal(access.check('111', 'Sagar 72kg 28 rate').ok, true, 'member stays in');
  assert.equal(access.check('222', `/start ${code.toLowerCase()}`).ok, true);
  assert.equal(access.check('333', `/start ${code}`).ok, false, 'used up');
  assert.equal(access.listInvites().length, 0);
  assert.ok(!fs.readFileSync(path.join(store.DATA_DIR, '_system', 'access.json')).includes(Buffer.from(code)), 'invite state is encrypted');
  process.env.MUNSHI_ACCESS = 'open';
  assert.equal(access.check('444', 'hi').ok, true);
});

test('daily caps: per trader per kind, taps free, shared model cap', () => {
  process.env.MUNSHI_LIMIT_PHOTOS = '2';
  process.env.MUNSHI_DAILY_MODEL_CAP = '3';
  assert.ok(access.allow('t9', 'photo'));
  assert.ok(access.allow('t9', 'photo'));
  assert.equal(access.allow('t9', 'photo'), false);
  assert.ok(access.allow('t8', 'photo'), 'other traders unaffected');
  assert.ok(access.allow('t9', 'tap'));
  assert.ok(access.allow('t9', 'text'));
  const before = access.today().total.model;
  let ok = 0;
  for (let i = 0; i < 5; i++) ok += access.allowModel() ? 1 : 0;
  assert.equal(ok, 3 - before);
  assert.equal(crypto.tag('5777540786').length, 8);
  assert.notEqual(crypto.tag('5777540786'), '5777540786');
});
