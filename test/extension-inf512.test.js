import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIdb } from './helpers/fake-idb.js';

installFakeIdb();
const X = await import('../extension/inf512.js');

test('extension inf512: round trip, purpose binding, tamper, fresh salt/nonce', async () => {
  const v = { token: 't', n: 1 };
  const a = await X.seal(v, 'session'), b = await X.seal(v, 'session');
  assert.ok(X.isSealed(a));
  assert.notEqual(a, b);
  assert.deepEqual(await X.open(a, 'session'), v);
  await assert.rejects(X.open(a, 'cid'));
  const raw = Buffer.from(a, 'base64'); raw[raw.length - 1] ^= 1;
  await assert.rejects(X.open(raw.toString('base64'), 'session'));
  const hdr = Buffer.from(a, 'base64'); hdr[10] ^= 1;
  await assert.rejects(X.open(hdr.toString('base64'), 'session'));
});

test('extension inf512: a different master key cannot open it', async () => {
  const a = await X.seal({ x: 1 }, 'pass');
  globalThis.indexedDB = undefined;
  installFakeIdb();
  const Y = await import('../extension/inf512.js?second');
  await assert.rejects(Y.open(a, 'pass'));
});
