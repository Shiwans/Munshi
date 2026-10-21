// Who may use the bot, and how much per day. Channel-agnostic; state lives in data/_system (encrypted).
//
// MUNSHI_ACCESS=invite → only people who opened an invite link (t.me/<bot>?start=<code>), existing traders and
// admins. MUNSHI_ACCESS=open → anyone. Daily caps protect the model quota and the bill from one runaway chat.

import crypto from 'node:crypto';
import * as store from './store.js';

export const admins = () => String(process.env.MUNSHI_ADMINS || '').split(/[\s,]+/).filter(Boolean);
export const isAdmin = (id) => admins().includes(String(id));
export const mode = () => (process.env.MUNSHI_ACCESS === 'invite' ? 'invite' : 'open');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: codes get read out over the phone

function state() {
  return store.loadSystem('access', { invites: {}, members: {} });
}

export function createInvite({ note = '', uses = 1, by = null } = {}) {
  const s = state();
  let code;
  do code = Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
  while (s.invites[code]);
  s.invites[code] = { note: String(note).slice(0, 60), uses: Math.max(1, Math.min(500, Number(uses) || 1)), used: 0, by, createdAt: store.nowIST().ts };
  store.saveSystem('access', s);
  return code;
}

export function listInvites() {
  return Object.entries(state().invites)
    .filter(([, v]) => v.used < v.uses)
    .map(([code, v]) => ({ code, ...v }));
}

export function revokeInvite(code) {
  const s = state();
  if (!s.invites[code]) return false;
  delete s.invites[code];
  store.saveSystem('access', s);
  return true;
}

export const memberCount = () => Object.keys(state().members).length;

// → { ok: true, joined?: true } or { ok: false }
export function check(id, text = '') {
  id = String(id);
  if (isAdmin(id) || mode() === 'open') return { ok: true };
  const s = state();
  if (s.members[id] || store.exists(id)) return { ok: true };
  const code = String(text).match(/^\/start\s+([A-Z0-9]{6,16})\b/i)?.[1]?.toUpperCase();
  const inv = code && s.invites[code];
  if (!inv || inv.used >= inv.uses) return { ok: false };
  inv.used++;
  s.members[id] = { joinedAt: store.nowIST().ts, via: code };
  store.saveSystem('access', s);
  return { ok: true, joined: true };
}

// --- daily usage -----------------------------------------------------------------

export const LIMITS = () => ({
  text: Number(process.env.MUNSHI_LIMIT_MSGS || 300),
  photo: Number(process.env.MUNSHI_LIMIT_PHOTOS || 40),
  voice: Number(process.env.MUNSHI_LIMIT_VOICE || 60),
  model: Number(process.env.MUNSHI_DAILY_MODEL_CAP || 5000), // all traders together
});

function usage() {
  const today = store.nowIST().date;
  const u = store.loadSystem('usage', {});
  return u.date === today ? u : { date: today, traders: {}, total: { text: 0, photo: 0, voice: 0, model: 0, errors: 0 } };
}

// counts one incoming message; → false when this trader is over today's cap for that kind (tap buttons are free)
export function allow(id, kind) {
  if (kind === 'tap' || isAdmin(id)) return true;
  const u = usage();
  const t = (u.traders[String(id)] ||= { text: 0, photo: 0, voice: 0 });
  if (t[kind] >= LIMITS()[kind]) return false;
  t[kind]++;
  u.total[kind] = (u.total[kind] || 0) + 1;
  store.saveSystem('usage', u);
  return true;
}

// one model call across all traders; → false when the day's shared cap is used up
export function allowModel() {
  const u = usage();
  if (u.total.model >= LIMITS().model) return false;
  u.total.model++;
  store.saveSystem('usage', u);
  return true;
}

export function countError() {
  const u = usage();
  u.total.errors = (u.total.errors || 0) + 1;
  store.saveSystem('usage', u);
}

export const today = () => usage();
