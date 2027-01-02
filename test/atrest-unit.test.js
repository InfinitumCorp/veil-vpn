import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { parseMasterKey, createAtRest } from '../control/atrest.js';

const HEX = randomBytes(64).toString('hex');
const quiet = { warn() {} };
const mk = (key) => createAtRest({ env: (n, d) => (n === 'INF512_MASTER_KEY' ? key : d), log: quiet });

test('parseMasterKey: unset -> null; hex/base64/base64url ok; bad -> throws', () => {
  assert.equal(parseMasterKey(undefined), null);
  assert.equal(parseMasterKey(''), null);
  const b = randomBytes(64);
  assert.equal(Buffer.from(parseMasterKey(HEX)).length, 64);
  assert.deepEqual(Buffer.from(parseMasterKey(b.toString('base64'))), b);
  assert.deepEqual(Buffer.from(parseMasterKey(b.toString('base64url'))), b);
  assert.throws(() => parseMasterKey('abc'));
  assert.throws(() => parseMasterKey(randomBytes(32).toString('hex')));
  assert.throws(() => parseMasterKey('!'.repeat(88)));
});

test('without a master key values pass through and warn once', () => {
  let n = 0;
  const a = createAtRest({ env: () => '', log: { warn: () => n++ } });
  assert.equal(a.masterConfigured, false);
  assert.equal(a.sealWallet('s', 'ADDR'), 'ADDR');
  assert.equal(a.walletTag('ADDR'), 'ADDR');
  assert.equal(a.sealPayoutBatch('s', 'ADDR'), 'ADDR');
  assert.equal(a.openWallet('s', 'ADDR'), 'ADDR');
  assert.equal(n, 1);
});

test('wallet envelope round-trips and is bound to its session id', () => {
  const a = mk(HEX);
  const env = a.sealWallet('sid1', 'ADDR');
  assert.notEqual(env, 'ADDR');
  assert.ok(a.isEnvelope(env));
  assert.equal(a.openWallet('sid1', env), 'ADDR');
  assert.throws(() => a.openWallet('sid2', env));
});

test('legacy plaintext and empty values open safely', () => {
  const a = mk(HEX);
  assert.equal(a.openWallet('s', 'plainaddr'), 'plainaddr');
  assert.equal(a.openWallet('s', null), null);
  assert.equal(a.openWallet('s', ''), null);
  assert.equal(a.openPayout('s', ''), null);
  assert.equal(a.isEnvelope(42), false);
});

test('payout batch envelope binds scope; wallet and payout envelopes are not interchangeable', () => {
  const a = mk(HEX);
  const p = a.sealPayoutBatch('scope', 'ADDR');
  assert.equal(a.openPayout('scope', p), 'ADDR');
  assert.throws(() => a.openPayout('other', p));
  assert.throws(() => a.openWallet('scope', p));
});

test('walletTag is deterministic hex, key-dependent, and hides the address', () => {
  const a = mk(HEX), b = mk(randomBytes(64).toString('hex'));
  const t = a.walletTag('ADDR');
  assert.match(t, /^[0-9a-f]{128}$/);
  assert.equal(a.walletTag('ADDR'), t);
  assert.notEqual(a.walletTag('ADDR2'), t);
  assert.notEqual(b.walletTag('ADDR'), t);
});
