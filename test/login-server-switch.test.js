// IKEv2 / OpenVPN: the login lease is per node, and disconnect only knows the latest connection. So a
// session that moves to another node, or to another protocol, must end the lease it leaves behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createControl } from '../control/core.js';

const KEY = 'k'.repeat(32);
const SID = 'login-switch-session';
const node = (id) => ({ id, city: id, country: id, flag: id, region: 'global', agentUrl: `http://${id}.test`,
  proxy: { scheme: 'http', host: `${id}.test`, port: 8443 }, ikev2: { host: `${id}.test` }, openvpn: { host: `${id}.test`, ca: 'CA' } });

function setup() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, wallet_tag TEXT,
      device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE conns (sid TEXT PRIMARY KEY, node TEXT NOT NULL, mode TEXT NOT NULL, exp INTEGER NOT NULL);
  `);
  d.prepare('INSERT INTO sessions (id, key_hash, created) VALUES (?, ?, ?)').run(SID, createHash('sha256').update(KEY).digest('hex'), '2026-01-01');
  const db = {
    get: async (s, ...v) => d.prepare(s).get(...v),
    all: async (s, ...v) => d.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(d.prepare(s).run(...v).changes) }),
  };
  const removed = [];
  const down = new Set();
  const fetchFn = async (url) => {
    const { hostname, pathname } = new URL(url);
    const id = hostname.split('.')[0];
    if (pathname === '/accounts/remove') removed.push(id);
    const ok = !(down.has(id) && pathname === '/accounts');
    return { ok, status: ok ? 200 : 500, json: async () => ({ ok, load: 0 }), text: async () => '' };
  };
  const vars = { TOKEN_SECRET: 't'.repeat(32), AGENT_SECRET: 'a'.repeat(32), ADMIN_KEY: 'x'.repeat(32), BILLING_ME_URL: '', PASS_REQUIRED: '0' };
  const control = createControl({ env: (k, fallback) => vars[k] ?? fallback, ads: [], nodes: [node('a'), node('b')], fetchFn, log: { error() {}, warn() {} } });
  const connect = async (server, mode, extra) => (await control.handle(db, {
    method: 'POST', path: '/v1/connect', query: new URLSearchParams(), ip: '203.0.113.1', header: (k) => (k === 'authorization' ? `Bearer ${SID}.${KEY}` : undefined),
  }, async () => ({ server, mode, ...extra })))[0];
  return { connect, removed, down };
}

test('moving a login to another server ends the lease on the one it left', async () => {
  const { connect, removed } = setup();
  assert.equal(await connect('a', 'ikev2'), 200);
  assert.equal(await connect('a', 'ikev2'), 200);
  assert.equal(await connect('a', 'openvpn'), 200);
  assert.deepEqual(removed, [], 'the same server keeps its one login');
  assert.equal(await connect('b', 'openvpn'), 200);
  assert.deepEqual(removed, ['a']);
});

test('switching to a protocol without a login ends the lease', async () => {
  const { connect, removed } = setup();
  assert.equal(await connect('a', 'openvpn'), 200);
  assert.equal(await connect('a', 'proxy'), 200);
  assert.deepEqual(removed, ['a']);
});

test('a set-up for another device, or a refused connect, ends nothing', async () => {
  const { connect, removed, down } = setup();
  assert.equal(await connect('a', 'ikev2'), 200);
  assert.equal(await connect('b', 'ikev2', { manual: true }), 200);
  down.add('b');
  assert.equal(await connect('b', 'ikev2'), 502);
  assert.deepEqual(removed, []);
});
