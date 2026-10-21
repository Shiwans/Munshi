// Voice notes → text with open-weight Whisper large-v3-turbo. Local, no API, audio never leaves the machine.
// Telegram ogg/opus → ffmpeg 16 kHz mono wav → Whisper → text. The audio and wav are deleted right after.
//   WHISPER_BACKEND=mlx     Apple Silicon laptop: mlx-whisper via uvx (default on a Mac)
//   WHISPER_BACKEND=faster  any Linux server: faster-whisper int8 on CPU, one long-lived worker (default elsewhere)
//   WHISPER_BACKEND=off     voice notes get a polite "please type" reply

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const backend = () =>
  process.env.WHISPER_BACKEND || (process.platform === 'darwin' && process.arch === 'arm64' ? 'mlx' : 'faster');
export const WHISPER_MODEL = () =>
  process.env.WHISPER_MODEL || (backend() === 'mlx' ? 'mlx-community/whisper-large-v3-turbo' : 'large-v3-turbo');
const PROMPT = 'Sagar ne 1500 diye. Gupta 3 jalli 72 kilo 28 rate udhaar. Aaj ka hisaab.';

// input: Buffer or file path → transcript string
export async function transcribe(input, { language = process.env.WHISPER_LANGUAGE } = {}) {
  if (backend() === 'off') throw new Error('voice off');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munshi-voice-'));
  try {
    const src = typeof input === 'string' ? input : path.join(dir, 'in.ogg');
    if (typeof input !== 'string') fs.writeFileSync(src, input);
    const wav = path.join(dir, 'voice.wav');
    // cap at 3 minutes: a khata line is never longer, and it bounds CPU time per note
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-t', '180', '-ar', '16000', '-ac', '1', wav]);
    return backend() === 'mlx' ? await mlx(wav, dir, language) : await faster(wav, language);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function mlx(wav, dir, language) {
  const args = ['--python', '3.12', '--from', 'mlx-whisper', 'mlx_whisper', '--model', WHISPER_MODEL(), '--output-dir', dir, '--output-format', 'txt', '--verbose', 'False'];
  if (language) args.push('--language', language);
  args.push('--initial-prompt', PROMPT, wav);
  await run('uvx', args, { timeout: 120000, maxBuffer: 10 * 1024 * 1024 });
  return fs.readFileSync(path.join(dir, 'voice.txt'), 'utf8').trim();
}

// --- faster-whisper worker: started on the first voice note, restarted if it dies ---------
let worker = null;

function startWorker() {
  const py = process.env.WHISPER_PYTHON || 'python3';
  const child = spawn(py, [path.join(ROOT, 'scripts/whisper_worker.py')], {
    env: { ...process.env, WHISPER_MODEL: WHISPER_MODEL() },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const waiting = [];
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));
  lines.on('line', (l) => {
    let msg;
    try { msg = JSON.parse(l); } catch { return; }
    if (msg.ready) return readyResolve();
    waiting.shift()?.(msg);
  });
  const w = {
    ready,
    ask: (req) => new Promise((resolve) => { waiting.push(resolve); child.stdin.write(JSON.stringify(req) + '\n'); }),
  };
  child.on('exit', () => {
    if (worker === w) worker = null;
    while (waiting.length) waiting.shift()({ error: 'whisper worker stopped' });
    readyResolve();
  });
  return w;
}

let chain = Promise.resolve(); // one note at a time: the worker answers in order
function faster(wav, language) {
  const job = chain.then(async () => {
    worker ||= startWorker();
    const w = worker;
    // first start downloads/loads the model; later notes take a few seconds
    await Promise.race([w.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('whisper start timeout')), 600000))]);
    const res = await Promise.race([w.ask({ wav, language: language || null }), new Promise((_, rej) => setTimeout(() => rej(new Error('whisper timeout')), 120000))]);
    if (res.error) throw new Error(res.error);
    return String(res.text || '').trim();
  });
  chain = job.catch(() => {});
  return job;
}

// warm the model at boot so the first trader doesn't wait for it
export function warm() {
  if (backend() !== 'faster') return;
  worker ||= startWorker();
}
