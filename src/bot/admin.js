// Owner commands, only for the Telegram ids in MUNSHI_ADMINS. Plain text replies; numbers come from code.
//   /stats            traders, today's use, model calls, errors, backups
//   /invite [n] [note] one-tap invite link (n people may use it, default 1) + a message ready to forward on WhatsApp
//   /invites          open invite links          /revoke CODE   cancel one
//   /backup           send the encrypted snapshot now
//   /broadcast text   preview, then a button sends it to every trader

import fs from 'node:fs';
import * as access from '../core/access.js';
import * as store from '../core/store.js';
import { keyFrom } from '../core/crypto.js';
import { providerName } from '../ai/provider.js';
import { backend as whisperBackend } from '../ai/whisper.js';

export const ADMIN_COMMANDS = [
  { command: 'stats', description: 'Owner: usage today' },
  { command: 'invite', description: 'Owner: new invite link (/invite 5 Dadar market)' },
  { command: 'invites', description: 'Owner: open invite links' },
  { command: 'backup', description: 'Owner: send encrypted backup now' },
  { command: 'broadcast', description: 'Owner: message every trader' },
];

export function stats({ startedAt, lastBackup }) {
  const u = access.today();
  const traders = store.listTraders();
  let entries = 0;
  let active = 0;
  for (const id of traders) {
    try {
      const d = store.load(id);
      const n = d.entries.filter((e) => e.ts?.startsWith(u.date)).length;
      entries += n;
      if (n) active++;
    } catch {
      /* unreadable file is reported by the nightly job */
    }
  }
  const up = Math.round((Date.now() - startedAt) / 3600000);
  return [
    `📊 Munshi · ${u.date}`,
    `Traders: ${traders.length} (members ${access.memberCount()}, access ${access.mode()})`,
    `Today: ${Object.keys(u.traders).length} traders chatted · ${active} saved ${entries} entries`,
    `Messages ${u.total.text || 0} · photos ${u.total.photo || 0} · voice ${u.total.voice || 0}`,
    `Model calls ${u.total.model || 0} / ${access.LIMITS().model} · errors ${u.total.errors || 0}`,
    `AI ${providerName()} · voice ${whisperBackend()} · encryption ${keyFrom() ? 'ON' : 'OFF ⚠️'}`,
    `Last backup: ${lastBackup || 'not yet'} · up ${up} h`,
  ].join('\n');
}

export function invite(args, { botUsername, by }) {
  const m = String(args || '').trim().match(/^(\d{1,3})?\s*(.*)$/);
  const uses = Number(m[1] || 1);
  const note = m[2] || '';
  const code = access.createInvite({ uses, note, by });
  const link = `https://t.me/${botUsername}?start=${code}`;
  return [
    `🎟️ Invite ${code} · ${uses} ${uses === 1 ? 'person' : 'people'}${note ? ` · ${note}` : ''}`,
    `Forward this message on WhatsApp 👇`,
    `Namaste 🙏 Ye Munshi hai — aapka hisaab-kitaab, chat mein. Likhiye, bolke bhejiye ya diary ka photo bhejiye, Munshi khata bana dega.\n\n1. Ye link dabaiye: ${link}\n2. Telegram khulega, neeche "Start" dabaiye.\nBas! (Telegram na ho to Play Store se "Telegram" install kariye.)`,
  ];
}

export function invites() {
  const list = access.listInvites();
  if (!list.length) return ['No open invites. Make one: /invite 5 Dadar market'];
  return [['Open invites:', ...list.map((i) => `• ${i.code} · ${i.used}/${i.uses} used${i.note ? ` · ${i.note}` : ''}`), 'Cancel: /revoke CODE'].join('\n')];
}

export const revoke = (code) => (access.revokeInvite(String(code).trim().toUpperCase()) ? 'Cancelled.' : 'No such invite.');

export function diskFree(dir = store.DATA_DIR) {
  try {
    const s = fs.statfsSync(dir);
    return Math.round((s.bavail * s.bsize) / 1e9);
  } catch {
    return null;
  }
}
