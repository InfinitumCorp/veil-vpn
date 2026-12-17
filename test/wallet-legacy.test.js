// Wallets linked before wallet_tag existed, or before INF512_MASTER_KEY was set, are brought up to
// date when their session is next used, so the per-wallet limits and encryption at rest cover them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createControl } from '../control/core.js';
import { createAtRest } from '../control/atrest.js';

const WALLET = '7'.repeat(40);
const MASTER = randomBytes(64).toString('hex');
const KEY = 'k'.repeat(32);

function setup(extra = {}) {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, wallet_tag TEXT,
      device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE usage (sid TEXT, day TEXT, minutes INTEGER NOT NULL DEFAULT 0, last_beat INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, day));
    CREATE TABLE conns (sid TEXT PRIMARY KEY, node TEXT NOT NULL, mode TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE TABLE payouts (sid TEXT, day TEXT, minutes INTEGER, base_veil REAL, pool_usd REAL, pool_veil REAL, status TEXT, wallet TEXT, wallet_tag TEXT, PRIMARY KEY (sid, day));
  `);
  const db = {
    get: async (s, ...v) => d.prepare(s).get(...v),
    all: async (s, ...v) => d.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(d.prepare(s).run(...v).changes) }),
  };
  const vars = { TOKEN_SECRET: 't'.repeat(32), AGENT_SECRET: 'a'.repeat(32), ADMIN_KEY: 'x'.repeat(32), BILLING_ME_URL: '', ...extra };
  const env = (k, fallback) => vars[k] ?? fallback;
  const errors = [];
  const control = createControl({ env, ads: [], nodes: [], log: { error: (m) => errors.push(m), warn() {} } });
  const add = (id, wallet, tag = null) => d.prepare('INSERT INTO sessions (id, key_hash, created, wallet, wallet_tag) VALUES (?, ?, ?, ?, ?)')
    .run(id, createHash('sha256').update(KEY).digest('hex'), '2026-01-01', wallet, tag);
  const call = (id, method, path, body = {}) => control.handle(db, {
    method, path, query: new URLSearchParams(), ip: '203.0.113.1', header: (k) => (k === 'authorization' ? `Bearer ${id}.${KEY}` : undefined),
  }, async () => body);
  const row = (id) => d.prepare('SELECT wallet, wallet_tag FROM sessions WHERE id = ?').get(id);
  return { d, add, call, row, env, errors };
}
const sid = (n) => `legacy-session-${n}`;

test('untagged wallets count towards the per-wallet limit once their sessions are used', async () => {
  const { add, call, row } = setup();
  for (const n of [1, 2, 3]) { add(sid(n), WALLET); assert.equal((await call(sid(n), 'GET', '/v1/me'))[0], 200); }
  assert.equal(row(sid(1)).wallet, WALLET);
  assert.equal(row(sid(1)).wallet_tag, WALLET);
  add(sid(4), null);
  assert.deepEqual(await call(sid(4), 'POST', '/v1/wallet', { address: WALLET }), [409, { error: 'wallet_in_use' }]);
});

for (const [name, tag] of [['has no tag', null], ['is tagged with the address', WALLET]]) {
  test(`with a master key, a plain-text wallet that ${name} is encrypted on the next request and can still be claimed to`, async () => {
    const { d, add, call, row, env } = setup({ INF512_MASTER_KEY: MASTER });
    const atrest = createAtRest({ env });
    add(sid(1), WALLET, tag);
    d.prepare(`INSERT INTO payouts (sid, day, minutes, base_veil, pool_usd, pool_veil, status) VALUES (?, '2026-01-01', 10, 1, 0, 0, 'accrued')`).run(sid(1));
    const [code, body] = await call(sid(1), 'POST', '/v1/claim');
    assert.equal(code, 200, JSON.stringify(body));
    assert.equal(body.queued, 1);
    assert.equal(body.wallet, WALLET);
    const stored = row(sid(1));
    assert.ok(atrest.isEnvelope(stored.wallet));
    assert.equal(atrest.openWallet(sid(1), stored.wallet), WALLET);
    assert.equal(stored.wallet_tag, atrest.walletTag(WALLET));
    // Once current, the row is left alone.
    await call(sid(1), 'GET', '/v1/me');
    assert.deepEqual(row(sid(1)), stored);
  });
}

test('an envelope that cannot be opened does not lock the session out of its other requests', async () => {
  const { add, call, row, errors } = setup({ INF512_MASTER_KEY: MASTER });
  const other = createAtRest({ env: () => randomBytes(64).toString('hex') });
  const sealed = other.sealWallet(sid(1), WALLET);
  add(sid(1), sealed);
  assert.equal((await call(sid(1), 'POST', '/v1/pass/check'))[0], 200);
  assert.equal(row(sid(1)).wallet, sealed);
  assert.match(errors.join(), /could not be decrypted/);
});
