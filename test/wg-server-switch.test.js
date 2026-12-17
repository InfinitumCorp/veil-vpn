// An app keeps one WireGuard key and uses it on every server. When it moves, the server it left is told
// to drop the key: the database only remembers the new one, so nothing else could revoke the old peer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createControl } from '../control/core.js';

const KEY = 'k'.repeat(32);
const PUB = `${'P'.repeat(43)}=`;
const sid = (n) => `switch-session-${n}`;
const node = (id) => ({ id, city: id, country: id, flag: id, region: 'global', agentUrl: `http://${id}.test`,
  proxy: { scheme: 'http', host: `${id}.test`, port: 8443 }, wg: { endpoint: `${id}.test:51820`, publicKey: `${'A'.repeat(43)}=` } });

function setup() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, wallet_tag TEXT,
      device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE conns (sid TEXT PRIMARY KEY, node TEXT NOT NULL, mode TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE TABLE wg_peers (pubkey TEXT PRIMARY KEY, sid TEXT NOT NULL, node TEXT NOT NULL, ip TEXT NOT NULL,
      exp INTEGER NOT NULL DEFAULT 0, manual INTEGER NOT NULL DEFAULT 0, UNIQUE (node, ip));
  `);
  const db = {
    get: async (s, ...v) => d.prepare(s).get(...v),
    all: async (s, ...v) => d.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(d.prepare(s).run(...v).changes) }),
  };
  // Stands in for both node agents: records who was told what.
  const told = [];
  const down = new Set();
  const fetchFn = async (url, opts) => {
    const { hostname, pathname } = new URL(url);
    const id = hostname.split('.')[0];
    if (pathname !== '/health') told.push([id, pathname, JSON.parse(opts.body).publicKey, JSON.parse(opts.body).ip]);
    const ok = !(down.has(id) && pathname === '/peers');
    return { ok, status: ok ? 200 : 500, json: async () => ({ ok, load: 0 }), text: async () => '' };
  };
  const vars = { TOKEN_SECRET: 't'.repeat(32), AGENT_SECRET: 'a'.repeat(32), ADMIN_KEY: 'x'.repeat(32), BILLING_ME_URL: '', PASS_REQUIRED: '0' };
  const control = createControl({ env: (k, fallback) => vars[k] ?? fallback, ads: [], nodes: [node('a'), node('b')], fetchFn, log: { error() {}, warn() {} } });
  const add = (id) => d.prepare('INSERT INTO sessions (id, key_hash, created) VALUES (?, ?, ?)')
    .run(id, createHash('sha256').update(KEY).digest('hex'), '2026-01-01');
  const connect = (id, server, publicKey = PUB) => control.handle(db, {
    method: 'POST', path: '/v1/connect', query: new URLSearchParams(), ip: '203.0.113.1', header: (k) => (k === 'authorization' ? `Bearer ${id}.${KEY}` : undefined),
  }, async () => ({ server, mode: 'wireguard', publicKey }));
  const removed = () => told.filter(([, p]) => p === '/peers/remove');
  const row = () => d.prepare('SELECT sid, node, ip FROM wg_peers WHERE pubkey = ?').get(PUB);
  return { add, connect, removed, row, down };
}

test('moving a key to another server removes it from the one it left', async () => {
  const { add, connect, removed, row } = setup();
  add(sid(1));
  assert.equal((await connect(sid(1), 'a'))[0], 200);
  const first = row().ip;
  assert.equal((await connect(sid(1), 'a'))[0], 200);
  assert.deepEqual(removed(), [], 'a renewal on the same server removes nothing');
  assert.equal((await connect(sid(1), 'b'))[0], 200);
  assert.deepEqual(removed(), [['a', '/peers/remove', PUB, first]]);
  assert.equal(row().node, 'b');
});

test('if the new server refuses the key, the old one keeps it', async () => {
  const { add, connect, removed, row, down } = setup();
  add(sid(1));
  assert.equal((await connect(sid(1), 'a'))[0], 200);
  down.add('b');
  assert.equal((await connect(sid(1), 'b'))[0], 502);
  assert.deepEqual(removed(), []);
  assert.equal(row().node, 'a');
});

test('naming another session\'s key does not remove it from its server', async () => {
  const { add, connect, removed } = setup();
  add(sid(1)); add(sid(2));
  assert.equal((await connect(sid(1), 'a'))[0], 200);
  assert.equal((await connect(sid(2), 'b'))[0], 200);
  assert.deepEqual(removed(), []);
});
