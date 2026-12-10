// Deploying the API does not run database migrations, so it must keep connecting people while the
// wg_peers lease columns are still missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createControl } from '../control/core.js';

test('WireGuard connect and disconnect work before the lease migration is applied', async () => {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, wallet_tag TEXT,
      device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE conns (sid TEXT PRIMARY KEY, node TEXT NOT NULL, mode TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE TABLE wg_peers (pubkey TEXT PRIMARY KEY, sid TEXT NOT NULL, node TEXT NOT NULL, ip TEXT NOT NULL, UNIQUE (node, ip));
  `);
  const db = {
    get: async (s, ...v) => d.prepare(s).get(...v),
    all: async (s, ...v) => d.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(d.prepare(s).run(...v).changes) }),
  };
  const errors = [];
  const vars = { TOKEN_SECRET: 't'.repeat(32), AGENT_SECRET: 'a'.repeat(32), ADMIN_KEY: 'k'.repeat(32), BILLING_ME_URL: '' };
  const control = createControl({
    env: (k, fallback) => vars[k] ?? fallback, ads: [], log: { error: (m) => errors.push(m), warn() {} },
    fetchFn: async () => new Response('{"ok":true}'),
    nodes: [{ id: 'w', city: 'W', country: 'W', flag: 'w', region: 'global', agentUrl: 'http://node.test', proxy: { scheme: 'http', host: 'node.test', port: 1 }, wg: { endpoint: 'node.test:51820', publicKey: `${'A'.repeat(43)}=` } }],
  });
  let token = '';
  const post = (path, body = {}) => control.handle(db, {
    method: 'POST', path, query: new URLSearchParams(), ip: '203.0.113.1', header: (k) => (k === 'authorization' && token ? `Bearer ${token}` : undefined),
  }, async () => body);

  token = (await post('/v1/session'))[1].token;
  const [code, body] = await post('/v1/connect', { server: 'w', mode: 'wireguard', publicKey: `${'B'.repeat(43)}=` });
  assert.equal(code, 200, JSON.stringify(body));
  assert.equal((await post('/v1/disconnect'))[0], 200);
  assert.equal(d.prepare('SELECT COUNT(*) AS c FROM wg_peers').get().c, 0);
  assert.deepEqual(await control.purgeLeases(db), { peers: 0, conns: 0 });
  assert.match(errors.join(), /20261211_veil_peer_leases/);
});
