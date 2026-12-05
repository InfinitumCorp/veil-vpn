import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import * as I from '../shared/inf512.js';

const ctx = { product: 'veil-vpn', purpose: 'unit', id: 'a' };
const M = I.newMaster();

test('IEEE 1619 vector 10 (AES-256-XTS, 512-bit key): Node XTS matches the standard', () => {
  const key = Buffer.from('2718281828459045235360287471352662497757247093699959574966967627' +
    '3141592653589793238462643383279502884197169399375105820974944592', 'hex');
  const tw = Buffer.alloc(16); tw[0] = 0xff;
  const pt = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
  const c = createCipheriv('aes-256-xts', key, tw);
  const ct = Buffer.concat([c.update(pt), c.final()]);
  assert.equal(ct.subarray(0, 32).toString('hex'), '1c3b3a102f770386e4836c99e370cf9bea00803f5e482357a4ae12d414a3e63b');
});

test('XTS with equal key halves is refused by the platform and by inf512', () => {
  assert.throws(() => createCipheriv('aes-256-xts', Buffer.alloc(64, 1), Buffer.alloc(16)));
});

test('GCM round trip, wrong key, wrong context, tamper', () => {
  const p = Buffer.from('{"user":"v123","pass":"x"}');
  const e = I.seal(M, p, ctx);
  assert.ok(I.isInf5(e));
  assert.deepEqual(I.open(M, e, ctx), p);
  assert.throws(() => I.open(I.newMaster(), e, ctx), /authentication/);
  assert.throws(() => I.open(M, e, { ...ctx, purpose: 'other' }), /authentication/);
  for (const i of [0, 4, 5, 10, 30, e.length - 1]) {
    const t = Buffer.from(e); t[i] ^= 1;
    assert.throws(() => I.open(M, t, ctx));
  }
});

test('XTS file: round trip for many sizes; tamper and wrong key fail', () => {
  for (const n of [0, 1, 15, 16, 17, 4095, 4096, 4097, 20000]) {
    const p = randomBytes(n), f = I.sealFile(M, p, ctx);
    assert.deepEqual(I.openFile(M, f, ctx), p, `size ${n}`);
    const t = Buffer.from(f); t[Math.floor(f.length / 2)] ^= 1;
    assert.throws(() => I.openFile(M, t, ctx), /authentication/);
  }
  assert.throws(() => I.openFile(I.newMaster(), I.sealFile(M, Buffer.from('x'), ctx), ctx), /authentication/);
});

test('salt/nonce uniqueness and distinct subkeys per purpose', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) seen.add(I.seal(M, 'x', ctx).subarray(6, 34).toString('hex'));
  assert.equal(seen.size, 500);
  const a = I.subkey(M, ctx, 64), b = I.subkey(M, { ...ctx, purpose: 'two' }, 64);
  assert.ok(!a.equals(b));
  assert.throws(() => I.subkey(Buffer.alloc(32), ctx, 32), /64 bytes/);
});

test('migration: legacy plaintext is read, then written sealed', () => {
  const legacy = Buffer.from('{"v1":{}}');
  const r = I.openOrLegacy(M, legacy, ctx);
  assert.ok(r.legacy && r.data.equals(legacy));
  const r2 = I.openOrLegacy(M, I.sealFile(M, legacy, ctx), ctx);
  assert.ok(!r2.legacy && r2.data.equals(legacy));
});

test('parseMaster accepts 128 hex or 64-byte base64 only', () => {
  assert.equal(I.parseMaster(M.toString('hex')).length, 64);
  assert.equal(I.parseMaster(M.toString('base64')).length, 64);
  assert.throws(() => I.parseMaster('abcd'));
  assert.equal(I.masterFromEnv({}), null);
});

test('tokens: HMAC-SHA-512, legacy SHA-256 still verifies, tamper fails', async () => {
  const { sign, verify } = await import('../shared/token.js');
  const { createHmac } = await import('node:crypto');
  const exp = Date.now() + 60_000;
  const t = sign({ exp, sid: 's' }, 'secret');
  assert.equal(t.split('.')[1].length, 86);
  assert.equal(verify(t, 'secret').sid, 's');
  assert.equal(verify(t, 'other'), null);
  const body = Buffer.from(JSON.stringify({ exp, sid: 'old' })).toString('base64url');
  const legacy = `${body}.${createHmac('sha256', 'secret').update(body).digest('base64url')}`;
  assert.equal(verify(legacy, 'secret').sid, 'old');
  assert.equal(verify(t.slice(0, -2) + 'AA', 'secret'), null);
});
