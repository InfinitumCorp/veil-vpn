// inf512-v1: 512-bit key material for VEIL data at rest and in tokens.
// 512-bit master -> HKDF-SHA-512 subkeys -> AES-256-GCM (records) or AES-256-XTS (512-bit key,
// files) with HMAC-SHA-512 over the whole file. There is no "AES-512"; see SECURITY-ENCRYPTION.md.
// Node built-in crypto only.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const FORMAT = 'inf512-v1';
export const MAGIC = Buffer.from('INF5');
export const VERSION = 1;
export const ALG_GCM = 1;
export const ALG_XTS = 2;
const SECTOR = 4096;
const SALT = 16;
const GCM_HEAD = 4 + 1 + 1 + SALT + 12;
const XTS_HEAD = 4 + 1 + 1 + SALT + 8;
const MAC = 64;

export const sha512 = (data) => createHash('sha512').update(data).digest();
export const hmac512 = (key, data) => createHmac('sha512', key).update(data).digest();
export function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Master key: 64 bytes, given as 128 hex characters or base64 (env / config / keystore).
export function parseMaster(text) {
  const s = String(text || '').trim();
  const buf = /^[0-9a-fA-F]{128}$/.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 64) throw new Error('inf512: master key must be 64 bytes (128 hex characters)');
  return buf;
}
export const newMaster = () => randomBytes(64);

const ctxInfo = ({ product = 'veil-vpn', purpose, id = '' }) => {
  if (!purpose) throw new Error('inf512: purpose required');
  return `${FORMAT}|${product}|${purpose}|${id}`;
};

export function subkey(master, ctx, len, salt = Buffer.alloc(0), label = '') {
  if (!Buffer.isBuffer(master) || master.length !== 64) throw new Error('inf512: master key must be 64 bytes');
  return Buffer.from(hkdfSync('sha512', master, salt, ctxInfo(ctx) + label, len));
}

const head = (alg, salt, tail) => Buffer.concat([MAGIC, Buffer.from([VERSION, alg]), salt, tail]);
export const isInf5 = (buf) => Buffer.isBuffer(buf) && buf.length > 6 && buf.subarray(0, 4).equals(MAGIC);

// Records, messages, tokens: AES-256-GCM, fresh random 96-bit nonce, AAD = header + product|purpose|id.
export function seal(master, plain, ctx) {
  const salt = randomBytes(SALT), nonce = randomBytes(12);
  const h = head(ALG_GCM, salt, nonce);
  const c = createCipheriv('aes-256-gcm', subkey(master, ctx, 32, salt), nonce);
  c.setAAD(Buffer.concat([h, Buffer.from(ctxInfo(ctx))]));
  const ct = Buffer.concat([c.update(Buffer.from(plain)), c.final()]);
  return Buffer.concat([h, ct, c.getAuthTag()]);
}

export function open(master, blob, ctx) {
  if (!isInf5(blob) || blob[4] !== VERSION || blob[5] !== ALG_GCM || blob.length < GCM_HEAD + 16) throw new Error('inf512: bad envelope');
  const h = blob.subarray(0, GCM_HEAD);
  const d = createDecipheriv('aes-256-gcm', subkey(master, ctx, 32, h.subarray(6, 6 + SALT)), h.subarray(6 + SALT));
  d.setAAD(Buffer.concat([h, Buffer.from(ctxInfo(ctx))]));
  d.setAuthTag(blob.subarray(blob.length - 16));
  try { return Buffer.concat([d.update(blob.subarray(GCM_HEAD, blob.length - 16)), d.final()]); }
  catch { throw new Error('inf512: authentication failed'); }
}

// ---------- files: AES-256-XTS (512-bit key) + HMAC-SHA-512 ----------
// XTS has no authentication, so the whole file (header + ciphertext) is covered by HMAC-SHA-512,
// verified before any decryption. Tweak = 128-bit little-endian sector number; the key is unique per
// file (random salt through HKDF-SHA-512), so tweaks never repeat under one key.
function xtsKey(master, ctx, salt) {
  const k = subkey(master, ctx, 64, salt, '|xts');
  if (k.subarray(0, 32).equals(k.subarray(32))) throw new Error('inf512: XTS key halves must differ');
  return k;
}
const tweak = (n) => { const t = Buffer.alloc(16); t.writeBigUInt64LE(BigInt(n)); return t; };

function xts(mode, key, data) {
  const out = [];
  for (let i = 0, n = 0; i < data.length; i += SECTOR, n++) {
    const c = (mode === 'enc' ? createCipheriv : createDecipheriv)('aes-256-xts', key, tweak(n));
    out.push(c.update(data.subarray(i, i + SECTOR)), c.final());
  }
  return Buffer.concat(out);
}

export function sealFile(master, plain, ctx) {
  const salt = randomBytes(SALT), p = Buffer.from(plain);
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(p.length));
  const padded = Buffer.concat([p, Buffer.alloc(Math.max(16, Math.ceil(p.length / 16) * 16) - p.length)]);
  const h = head(ALG_XTS, salt, len);
  const body = Buffer.concat([h, xts('enc', xtsKey(master, ctx, salt), padded)]);
  return Buffer.concat([body, hmac512(subkey(master, ctx, 64, salt, '|mac'), body)]);
}

export function openFile(master, blob, ctx) {
  if (!isInf5(blob) || blob[4] !== VERSION || blob[5] !== ALG_XTS || blob.length < XTS_HEAD + 16 + MAC) throw new Error('inf512: bad envelope');
  const body = blob.subarray(0, blob.length - MAC), salt = blob.subarray(6, 6 + SALT);
  if (!equal(hmac512(subkey(master, ctx, 64, salt, '|mac'), body), blob.subarray(blob.length - MAC))) throw new Error('inf512: authentication failed');
  const len = Number(blob.readBigUInt64LE(6 + SALT)), ct = body.subarray(XTS_HEAD);
  if (ct.length % 16 || len > ct.length) throw new Error('inf512: bad envelope');
  return xts('dec', xtsKey(master, ctx, salt), ct).subarray(0, len);
}

// Read a file written by sealFile; a legacy plaintext file is returned as-is (migrate on next write).
export function openOrLegacy(master, blob, ctx) {
  return isInf5(blob) ? { data: openFile(master, blob, ctx), legacy: false } : { data: blob, legacy: true };
}

// Master key from the environment (VEIL_MASTER_KEY); null when unset, so nothing is encrypted by accident.
export const masterFromEnv = (env = process.env) => (env.VEIL_MASTER_KEY ? parseMaster(env.VEIL_MASTER_KEY) : null);
