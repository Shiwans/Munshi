// Telegram adapter (grammy, long polling). Converts updates → handleMessage → replies. No bookkeeping logic here.
// Production duties also live here: who may chat (invites), daily caps, owner commands and alerts, the evening
// summary, the nightly encrypted backup to the owner's Telegram, a /healthz endpoint and a clean shutdown.

import 'dotenv/config';
import http from 'node:http';
import { Bot, InputFile, InlineKeyboard } from 'grammy';
import { createHandler, eveningSummary } from './handler.js';
import { loadImage } from '../ai/image.js';
import * as store from '../core/store.js';
import * as access from '../core/access.js';
import { keyFrom, tag } from '../core/crypto.js';
import { t } from '../core/prompts.js';
import { providerName, chat } from '../ai/provider.js';
import { transcribe, warm } from '../ai/whisper.js';
import * as admin from './admin.js';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('TELEGRAM_BOT_TOKEN missing in .env');
  process.exit(1);
}
keyFrom(); // a malformed MUNSHI_DATA_KEY stops the bot here, before any file is written
const bot = new Bot(token);
const startedAt = Date.now();
let botUsername = '';

// every model call counts against the day's shared cap (protects the free quota and the bill)
const cappedChat = async (req) => {
  if (!access.allowModel()) {
    alert('cap', `⚠️ Daily model cap reached (${access.LIMITS().model}). Traders see "busy". Raise MUNSHI_DAILY_MODEL_CAP if this is real use.`);
    throw new Error('busy');
  }
  return chat(req);
};
const { handleMessage } = createHandler({ chat: cappedChat, transcribe });

// one message at a time per trader, so two quick messages never race on the same file
const queues = new Map();
function serial(id, fn) {
  const prev = queues.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.catch(() => {});
  queues.set(id, settled);
  settled.then(() => queues.get(id) === settled && queues.delete(id));
  return next;
}

async function download(ctx) {
  const file = await ctx.getFile();
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
  if (!res.ok) throw new Error(`telegram file ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Telegram caps a message at 4096 chars: split long cards on line breaks.
function chunks(text, max = 3900) {
  const out = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (cur && cur.length + line.length + 1 > max) out.push(cur), (cur = '');
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) out.push(cur);
  return out;
}

function keyboard(buttons) {
  const kb = new InlineKeyboard();
  buttons.forEach((row, i) => {
    row.forEach((b) => kb.text(b.label, b.data));
    if (i < buttons.length - 1) kb.row();
  });
  return kb;
}

async function sendTo(chatId, replies) {
  for (const r of replies) {
    if (!r) continue;
    if (typeof r === 'string') {
      for (const part of chunks(r)) await bot.api.sendMessage(chatId, part);
    } else if (r.document) {
      await bot.api.sendDocument(chatId, new InputFile(r.document.data, r.document.filename), { caption: r.caption });
    } else {
      const parts = r.html && r.html.length <= 3900 ? [r.html] : chunks(r.text);
      const html = parts.length === 1 && !!r.html && r.html.length <= 3900;
      for (let i = 0; i < parts.length; i++) {
        const last = i === parts.length - 1;
        await bot.api.sendMessage(chatId, parts[i], {
          ...(html ? { parse_mode: 'HTML' } : {}),
          ...(last && r.buttons ? { reply_markup: keyboard(r.buttons) } : {}),
        });
      }
    }
  }
}

const lang = (id) => {
  try {
    return t(store.load(id).profile.language);
  } catch {
    return t('hinglish');
  }
};

// --- owner alerts: at most one per kind every 10 minutes ------------------------------
const lastAlert = new Map();
function alert(kind, text) {
  if (Date.now() - (lastAlert.get(kind) || 0) < 600_000) return;
  lastAlert.set(kind, Date.now());
  for (const id of access.admins()) bot.api.sendMessage(id, text).catch(() => {});
}

// --- one incoming message ---------------------------------------------------------------
function run(ctx, kind, build) {
  const traderId = String(ctx.from.id);
  return serial(traderId, async () => {
    const started = Date.now();
    try {
      const text = ctx.message?.text || '';
      const gate = access.check(traderId, text);
      if (!gate.ok) return void (await ctx.reply(t('hinglish').notInvited));
      if (gate.joined) {
        await ctx.reply(t('hinglish').joined);
        alert(`join-${traderId}`, `🎉 New trader joined (${tag(traderId)}) · members ${access.memberCount()}`);
      }
      if (!access.allow(traderId, kind)) return void (await ctx.reply(lang(traderId).limit));
      if (isAdmin(ctx) && (await adminCommand(ctx, text))) return;
      await ctx.replyWithChatAction('typing');
      const msg = await build(traderId);
      const replies = await handleMessage({ traderId, ...msg });
      await sendTo(ctx.chat.id, replies);
    } catch (err) {
      console.error(`[telegram] ${tag(traderId)} ${err.message}`);
      access.countError();
      alert('error', `⚠️ Error for a trader: ${String(err.message).slice(0, 200)}`);
      await ctx.reply(lang(traderId).tryAgain).catch(() => {});
    } finally {
      console.log(`[${tag(traderId)}] ${kind} ${Date.now() - started} ms`); // never the text, never the Telegram id
    }
  });
}

const isAdmin = (ctx) => access.isAdmin(ctx.from?.id);

// --- owner commands ----------------------------------------------------------------------
const drafts = new Map(); // admin id → broadcast text awaiting the Send button

async function adminCommand(ctx, text) {
  const m = text.match(/^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/);
  if (!m) return false;
  const [, cmd, args] = m;
  const reply = (r) => sendTo(ctx.chat.id, [r]);
  switch (cmd) {
    case 'stats':
      await reply(admin.stats({ startedAt, lastBackup: store.loadSystem('jobs').backup }) + `\nDisk free: ${admin.diskFree() ?? '?'} GB`);
      return true;
    case 'invite':
      for (const r of admin.invite(args, { botUsername, by: tag(ctx.from.id) })) await reply(r);
      return true;
    case 'invites':
      for (const r of admin.invites()) await reply(r);
      return true;
    case 'revoke':
      await reply(admin.revoke(args));
      return true;
    case 'backup':
      await reply(await nightlyBackup(true));
      return true;
    case 'broadcast': {
      if (!args.trim()) {
        await reply('Write the message after the command: /broadcast Kal market band hai');
        return true;
      }
      drafts.set(String(ctx.from.id), args.trim().slice(0, 3500));
      const n = store.listTraders().length;
      await reply({ text: `Preview:\n\n${args.trim()}\n\nSend to ${n} traders?`, buttons: [[{ label: `📣 Send to ${n}`, data: 'admin:bcast' }, { label: '❌ Cancel', data: 'admin:cancel' }]] });
      return true;
    }
    default:
      return false;
  }
}

async function broadcast(adminId) {
  const text = drafts.get(adminId);
  drafts.delete(adminId);
  if (!text) return 'Nothing to send.';
  let sent = 0;
  for (const id of store.listTraders()) {
    try {
      await bot.api.sendMessage(id, text);
      sent++;
    } catch {
      /* blocked the bot / deleted account */
    }
    await new Promise((r) => setTimeout(r, 60)); // Telegram allows ~30 messages a second
  }
  return `📣 Sent to ${sent} traders.`;
}

// --- handlers ----------------------------------------------------------------------------
bot.on('message:text', (ctx) => run(ctx, 'text', async () => ({ text: ctx.message.text })));

// Tap on a card button = the same as typing it. The keyboard is removed so an old card can't be tapped twice.
bot.on('callback_query:data', async (ctx) => {
  await ctx.answerCallbackQuery().catch(() => {});
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  const data = ctx.callbackQuery.data;
  if (data.startsWith('admin:')) {
    if (!isAdmin(ctx)) return;
    return ctx.reply(data === 'admin:bcast' ? await broadcast(String(ctx.from.id)) : 'Cancelled.');
  }
  return run(ctx, 'tap', async () => ({ text: data }));
});

bot.on(['message:photo', 'message:document'], (ctx) => {
  const doc = ctx.message.document;
  if (doc && !/^image\/|^application\/pdf$/.test(doc.mime_type || '')) return;
  return run(ctx, 'photo', async (traderId) => {
    await ctx.reply(lang(traderId).ackPhoto);
    return { text: ctx.message.caption || '', image: await loadImage(await download(ctx)) };
  });
});

bot.on(['message:voice', 'message:audio'], (ctx) =>
  run(ctx, 'voice', async (traderId) => {
    await ctx.reply(lang(traderId).ackVoice);
    return { audio: await download(ctx) };
  }),
);

bot.catch((err) => {
  console.error('[grammy]', err.message);
  alert('grammy', `⚠️ Bot error: ${String(err.message).slice(0, 200)}`);
});

// --- scheduled jobs (IST): evening summary, nightly backup + retention --------------------
const hhmm = () => store.nowIST().ts.slice(11, 16);
const plus2h = (t) => `${String(Math.min(23, Number(t.slice(0, 2)) + 2)).padStart(2, '0')}${t.slice(2)}`;
const EVENING_AT = process.env.MUNSHI_EVENING_AT ?? '20:30'; // "off" disables
const BACKUP_AT = process.env.MUNSHI_BACKUP_AT ?? '02:30';

async function eveningJob() {
  const day = store.nowIST().date;
  let sent = 0;
  for (const id of store.listTraders()) {
    try {
      const r = eveningSummary(id, day);
      if (r) await sendTo(id, [r]), sent++;
    } catch {
      /* blocked the bot */
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  console.log(`[evening] sent ${sent}`);
}

// Encrypted snapshot of every khata → each owner's Telegram (off-site, free). Then prune old copies.
async function nightlyBackup(manual = false) {
  const lines = [];
  try {
    if (!keyFrom()) {
      lines.push('⚠️ Off-site backup skipped: MUNSHI_DATA_KEY is not set, so the snapshot would not be encrypted.');
    } else {
      const { buffer, traders } = store.snapshot();
      const name = `munshi-backup-${store.nowIST().date}.mns`;
      for (const id of access.admins()) {
        await bot.api.sendDocument(id, new InputFile(buffer, name), {
          caption: `🔒 Encrypted backup · ${traders} traders · ${Math.ceil(buffer.length / 1024)} KB\nRestore: npm run restore -- ${name}`,
          disable_notification: !manual,
        });
      }
      lines.push(`✅ Backup sent (${traders} traders).`);
    }
    const pruned = store.pruneBackups();
    const purged = store.purgeTrash();
    if (pruned || purged) lines.push(`Retention: ${pruned} old daily copies removed, ${purged} deleted khatas erased for good.`);
    const free = admin.diskFree();
    if (free !== null && free < 2) lines.push(`⚠️ Disk almost full: ${free} GB free.`);
    store.saveSystem('jobs', { ...store.loadSystem('jobs'), backup: store.nowIST().ts.slice(0, 16).replace('T', ' ') });
  } catch (err) {
    lines.push(`⚠️ Backup failed: ${err.message}`);
  }
  const text = lines.join('\n');
  console.log('[backup]', text);
  if (!manual && /⚠️/.test(text)) alert('backup', text);
  return text;
}

function scheduler() {
  setInterval(async () => {
    const jobs = store.loadSystem('jobs');
    const day = store.nowIST().date;
    const now = hhmm();
    // a 2-hour window: a bot restarted at midnight doesn't send "today's hisaab" late at night
    if (EVENING_AT !== 'off' && now >= EVENING_AT && now < plus2h(EVENING_AT) && jobs.evening !== day) {
      store.saveSystem('jobs', { ...jobs, evening: day });
      await eveningJob().catch((e) => console.error('[evening]', e.message));
    }
    if (now >= BACKUP_AT && store.loadSystem('jobs').backupDay !== day) {
      store.saveSystem('jobs', { ...store.loadSystem('jobs'), backupDay: day });
      await nightlyBackup();
    }
  }, 60_000).unref();
}

// --- health: /healthz is 200 while Telegram polling is alive --------------------------------
let lastPoll = Date.now();
bot.api.config.use(async (prev, method, payload, signal) => {
  const res = await prev(method, payload, signal);
  if (method === 'getUpdates') lastPoll = Date.now();
  return res;
});

function healthServer() {
  const port = Number(process.env.MUNSHI_HEALTH_PORT || 0);
  if (!port) return null;
  const server = http.createServer((req, res) => {
    const ok = Date.now() - lastPoll < 120_000;
    res.writeHead(req.url === '/healthz' ? (ok ? 200 : 503) : 404, { 'content-type': 'application/json' });
    res.end(req.url === '/healthz' ? JSON.stringify({ ok, uptimeS: Math.round((Date.now() - startedAt) / 1000) }) : '{}');
  });
  server.listen(port, process.env.MUNSHI_HEALTH_HOST || '127.0.0.1');
  return server;
}

// --- start / stop ---------------------------------------------------------------------------
const COMMANDS = [
  { command: 'hisaab', description: 'Aaj ka hisaab (/hisaab kal · hafta · mahina)' },
  { command: 'baaki', description: 'Kiska kitna baaki: /baaki Sagar' },
  { command: 'statement', description: 'Customer ko bhejne layak hisaab: /statement Sagar' },
  { command: 'customers', description: 'Sab customers aur baaki' },
  { command: 'last', description: 'Pichhli 10 entries (galti <n> se cancel)' },
  { command: 'undo', description: 'Pichhli entry cancel karo' },
  { command: 'help', description: 'Kaise use kare' },
  { command: 'bhasha', description: 'Bhasha badlo: hinglish / hindi / marathi / gujarati / english' },
  { command: 'export', description: 'Pura khata file mein' },
  { command: 'shaam', description: 'Roz shaam ka hisaab: /shaam band · /shaam chalu' },
  { command: 'naam', description: 'Customer ka naam badlo: /naam Sagar = Sagar Ratna' },
  { command: 'privacy', description: 'Aapka data kaise surakshit hai' },
  { command: 'delete', description: 'Mera data hatao (/wapas se laut aata hai)' },
  { command: 'wapas', description: 'Hataya hua khata wapas lao' },
];

async function setProfile() {
  await bot.api.setMyCommands(COMMANDS).catch(() => {});
  for (const id of access.admins()) await bot.api.setMyCommands([...admin.ADMIN_COMMANDS, ...COMMANDS], { scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
  // shown on the empty chat before the trader presses Start
  await bot.api.setMyShortDescription('Aapka hisaab-kitaab, chat mein. Likho, bolo ya diary ka photo bhejo. 📒').catch(() => {});
  await bot.api.setMyDescription(
    'Munshi — aapka hisaab-kitaab, chat mein 📒\n\n✍️ Likhiye: "Sagar 72kg 28 rate udhaar"\n🎤 Bolke bhejiye\n📷 Diary ke page ka photo bhejiye\n\nMunshi hisaab karta hai aur aapke "haan" ke baad hi likhta hai. Hindi, Marathi, Gujarati, English.\n\nNeeche START dabaiye 👇',
  ).catch(() => {});
}

const health = healthServer();
let stopping = false;
async function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  console.log(`[munshi] ${sig}: finishing messages in progress…`);
  await bot.stop().catch(() => {});
  await Promise.race([Promise.allSettled([...queues.values()]), new Promise((r) => setTimeout(r, 20_000))]);
  health?.close();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => {
  console.error('[unhandled]', err?.message || err);
  alert('unhandled', `⚠️ Unhandled error: ${String(err?.message || err).slice(0, 200)}`);
});

await setProfile();
scheduler();
warm();
bot.start({
  drop_pending_updates: false, // after a restart, messages sent while it was down are still answered
  onStart: (me) => {
    botUsername = me.username;
    const enc = keyFrom() ? 'encrypted' : 'NOT encrypted';
    console.log(`Munshi on Telegram as @${me.username} · AI ${providerName()} · data ${enc} · access ${access.mode()}`);
    if (!keyFrom()) console.warn('[munshi] MUNSHI_DATA_KEY not set: khata files are stored as plain JSON. Run: npm run keygen');
    alert('start', `✅ Munshi started · AI ${providerName()} · data ${enc} · access ${access.mode()} · ${store.listTraders().length} traders`);
  },
});
