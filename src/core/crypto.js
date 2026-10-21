// Encryption at rest. With MUNSHI_DATA_KEY set (32 random bytes, base64), every khata file, backup and snapshot is
// AES-256-GCM: a stolen disk, a leaked backup or a forwarded snapshot is unreadable without the key.
// Format: "MNS1" | 12-byte IV | 16-byte auth tag | ciphertext. Files without the magic are plain JSON (old data),
// so turning encryption on needs no migration: each file is encrypted the next time it is saved.

import crypto from 'node:crypto';

const MAGIC = Buffer.from('MNS1');

export function keyFrom(env = process.env.MUNSHI_DATA_KEY) {
  if (!env) return null;
  const key = Buffer.from(env, 'base64');
  if (key.length !== 32) throw new Error('MUNSHI_DATA_KEY must be 32 bytes, base64 (generate: npm run keygen)');
  return key;
}

export const newKey = () => crypto.randomBytes(32).toString('base64');

export const isSealed = (buf) => Buffer.isBuffer(buf) && buf.length > 32 && buf.subarray(0, 4).equals(MAGIC);

export function seal(data, key = keyFrom()) {
  const plain = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  if (!key) return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

export function open(buf, key = keyFrom()) {
  if (!isSealed(buf)) return buf;
  if (!key) throw new Error('this file is encrypted: set MUNSHI_DATA_KEY');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]); // throws on a wrong key or a tampered file
}

// stable, non-reversible id for logs: the Telegram id never appears in a log line
export const tag = (id) => crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 8);
