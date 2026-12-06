// Integration tests for control/core.js on an in-memory SQLite database (same adapter shape as control/server.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createControl, parseBody, HttpError, day } from '../control/core.js';
import { RATE_PER_MIN } from '../shared/economics.js';

const SCHEMA = `
CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE usage (sid TEXT, day TEXT, minutes INTEGER NOT NULL DEFAULT 0, last_beat INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, day));
CREATE TABLE conns (sid TEXT PRIMARY KEY, node TEXT NOT NULL, mode TEXT NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE wg_peers (pubkey TEXT PRIMARY KEY, sid TEXT NOT NULL, node TEXT NOT NULL, ip TEXT NOT NULL, UNIQUE (node, ip));
CREATE TABLE ad_stats (day TEXT, ad TEXT, views INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, ad));
CREATE TABLE member_ads (sid TEXT, day TEXT, views INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (sid, day));
CREATE TABLE revenue (day TEXT PRIMARY KEY, estimated_usd REAL NOT NULL DEFAULT 0, reported_usd REAL);
CREATE TABLE epochs (day TEXT PRIMARY KEY, members INTEGER, minutes INTEGER, revenue_usd REAL, tier TEXT, community_pct REAL, pool_usd REAL, boost REAL, price REAL, closed_at TEXT);
CREATE TABLE payouts (sid TEXT, day TEXT, minutes INTEGER, base_veil REAL, pool_usd REAL, pool_veil REAL, status TEXT NOT NULL DEFAULT 'accrued', wallet TEXT, PRIMARY KEY (sid, day));
CREATE TABLE net_day (day TEXT, net TEXT, sid TEXT, PRIMARY KEY (day, net, sid));
`;

function sqlite(d) {
  const a = {
    get: async (s, ...v) => d.prepare(s).get(...v),
    all: async (s, ...v) => d.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(d.prepare(s).run(...v).changes) }),
    tx: async (fn) => { d.exec('BEGIN'); try { const r = await fn(a); d.exec('COMMIT'); return r; } catch (e) { d.exec('ROLLBACK'); throw e; } },
  };
  return a;
}

const SECRET = 'x'.repeat(32);
const NODES = [{ id: 'n1', city: 'T', country: 'T', flag: '', region: 'global', agentUrl: 'http://127.0.0.1:1',
  proxy: { scheme: 'http', host: '127.0.0.1', port: 9100 } }];
const ADS = [{ id: 'ad1', mark: 'A', sponsor: 's', title: 't', body: 'b', url: 'https://example.com', regions: ['global'] }];

function setup(extra = {}, { nodes = NODES, fetchFn } = {}) {
  const raw = new DatabaseSync(':memory:'); raw.exec(SCHEMA);
  const db = sqlite(raw);
  const envs = { TOKEN_SECRET: SECRET, AGENT_SECRET: SECRET, ADMIN_KEY: SECRET, NODE_ENV: 'development', BILLING_ME_URL: '', ...extra };
  const control = createControl({ env: (k, d) => envs[k] ?? d, nodes, ads: ADS, ...(fetchFn && { fetchFn }), log: { error() {}, warn() {} } });
  let n = 0;
  const call = async (method, path, { token, body, ip = '10.0.0.1', device, headers = {} } = {}) => {
    const h = { ...(token && { authorization: `Bearer ${token}` }), ...(device && { 'x-veil-device': device }), ...headers };
    const q = path.includes('?') ? new URLSearchParams(path.split('?')[1]) : new URLSearchParams();
    return control.handle(db, { method, path: path.split('?')[0], query: q, header: (k) => h[k.toLowerCase()], ip }, async () => body || {});
  };
  const session = async (device, ip) => {
    const [c, b] = await call('POST', '/v1/session', { ip: ip || `10.0.${++n}.1` });
    assert.equal(c, 200);
    return { token: b.token, device, ip: ip || `10.0.${n}.1` };
  };
  return { raw, db, control, call, session };
}

test('parseBody: size limit, empty, bad json, non-object', () => {
  assert.deepEqual(parseBody(''), {});
  assert.deepEqual(parseBody('null'), {});
  assert.deepEqual(parseBody('5'), {});
  assert.throws(() => parseBody('{'), (e) => e instanceof HttpError && e.code === 400);
  assert.throws(() => parseBody('x'.repeat(16_385)), (e) => e instanceof HttpError && e.code === 413);
});

test('createControl refuses short secrets', () => {
  assert.throws(() => createControl({ env: (k, d) => (k === 'TOKEN_SECRET' ? 'short' : 'y'.repeat(30)), nodes: NODES, ads: ADS }), /TOKEN_SECRET/);
});

test('routes: unknown route 404, bad bearer 401', async () => {
  const { call } = setup();
  assert.equal((await call('GET', '/nope'))[0], 404);
  assert.equal((await call('GET', '/v1/me'))[0], 401);
  assert.equal((await call('GET', '/v1/me', { token: 'a'.repeat(16) + '.' + 'b'.repeat(32) }))[0], 401);
});

test('session -> connect(proxy) -> heartbeat earns one minute, then throttles at 55 s', async () => {
  const { call, session } = setup();
  const s = await session('d'.repeat(20));
  const opts = { token: s.token, device: s.device, ip: s.ip };
  const [cc, conn] = await call('POST', '/v1/connect', { ...opts, body: { server: 'n1', mode: 'proxy' } });
  assert.equal(cc, 200); assert.equal(conn.mode, 'proxy');
  const [, hb1] = await call('POST', '/v1/heartbeat', { ...opts, body: { active: true } });
  assert.equal(hb1.credited, true); assert.equal(hb1.today.minutes, 1);
  assert.equal(hb1.today.veil, RATE_PER_MIN);
  const [, hb2] = await call('POST', '/v1/heartbeat', { ...opts, body: { active: true } });
  assert.equal(hb2.credited, false); assert.equal(hb2.today.minutes, 1);
  const [, hb3] = await call('POST', '/v1/heartbeat', { ...opts, body: { active: false } });
  assert.equal(hb3.credited, false);
});

test('heartbeat: needs a live connection; unverified device earns nothing', async () => {
  const { call, session } = setup();
  const s = await session('e'.repeat(20));
  assert.equal((await call('POST', '/v1/heartbeat', { token: s.token, device: s.device, body: { active: true } }))[0], 409);
  const anon = await session(null);
  await call('POST', '/v1/connect', { token: anon.token, body: { server: 'n1' } });
  const [, hb] = await call('POST', '/v1/heartbeat', { token: anon.token, body: { active: true } });
  assert.equal(hb.credited, false); assert.equal(hb.reason, 'device_unverified');
});

test('a copied token used from another device is flagged and stops earning', async () => {
  const { call, session } = setup();
  const s = await session('f'.repeat(20));
  await call('POST', '/v1/connect', { token: s.token, device: s.device, body: { server: 'n1' } });
  const [, hb] = await call('POST', '/v1/heartbeat', { token: s.token, device: 'g'.repeat(20), body: { active: true } });
  assert.equal(hb.credited, false); assert.equal(hb.reason, 'under_review');
});

test('connect validates server, mode availability and wireguard key', async () => {
  const { call, session } = setup();
  const s = await session('h'.repeat(20)); const o = { token: s.token, device: s.device };
  assert.equal((await call('POST', '/v1/connect', { ...o, body: { server: 'zzz' } }))[0], 404);
  assert.equal((await call('POST', '/v1/connect', { ...o, body: { server: 'n1', mode: 'openvpn' } }))[0], 400);
  assert.equal((await call('POST', '/v1/connect', { ...o, body: { server: 'n1', tor: true } }))[0], 400);
  assert.equal((await call('POST', '/v1/connect', { ...o, body: { server: 'n1', mode: 'proxy', manual: true } }))[0], 400);
});

test('pass: required in production-like mode, issued only after the ad time', async () => {
  const { call, session } = setup({ PASS_REQUIRED: '1', PASS_AD_SECONDS: '15' });
  const s = await session('i'.repeat(20)); const o = { token: s.token, device: s.device };
  assert.equal((await call('POST', '/v1/connect', { ...o, body: { server: 'n1' } }))[0], 402);
  const [, st] = await call('POST', '/v1/pass/start', { ...o, body: {} });
  assert.equal((await call('POST', '/v1/pass/finish', { ...o, body: { ticket: st.ticket } }))[0], 425);
  assert.equal((await call('POST', '/v1/pass/finish', { ...o, body: { ticket: 'junk' } }))[0], 400);
  // fast ad time: a pass is issued and works on this session only
  const f = setup({ PASS_REQUIRED: '1', PASS_AD_SECONDS: '0.001' });
  const a = await f.session('j'.repeat(20)); const b = await f.session('k'.repeat(20));
  const [, t] = await f.call('POST', '/v1/pass/start', { token: a.token, device: a.device, body: {} });
  await new Promise((r) => setTimeout(r, 5));
  const [pc, pass] = await f.call('POST', '/v1/pass/finish', { token: a.token, device: a.device, body: { ticket: t.ticket } });
  assert.equal(pc, 200);
  assert.equal((await f.call('POST', '/v1/connect', { token: a.token, device: a.device, body: { server: 'n1', pass: pass.pass } }))[0], 200);
  assert.equal((await f.call('POST', '/v1/connect', { token: b.token, device: b.device, body: { server: 'n1', pass: pass.pass } }))[0], 402);
  const [, chk] = await f.call('POST', '/v1/pass/check', { token: a.token, device: a.device, body: { pass: pass.pass } });
  assert.ok(chk.exp > Date.now());
});

test('ads: events dedupe and a click needs a view first', async () => {
  const { call, session } = setup();
  const s = await session('l'.repeat(20)); const o = { token: s.token, device: s.device };
  assert.equal((await call('POST', '/v1/ads/event', { ...o, body: { ad: 'nope' } }))[0], 404);
  assert.deepEqual((await call('POST', '/v1/ads/event', { ...o, body: { ad: 'ad1', kind: 'click' } }))[1], { counted: false, reason: 'ad_limit' });
  assert.equal((await call('POST', '/v1/ads/event', { ...o, body: { ad: 'ad1', kind: 'view' } }))[1].counted, true);
  assert.equal((await call('POST', '/v1/ads/event', { ...o, body: { ad: 'ad1', kind: 'view' } }))[1].counted, false);
  assert.equal((await call('POST', '/v1/ads/event', { ...o, body: { ad: 'ad1', kind: 'click' } }))[1].counted, true);
});

test('wallet validation, claim needs a wallet, epoch close pays and claim queues payouts', async () => {
  const { call, session, db, control } = setup();
  const s = await session('m'.repeat(20)); const o = { token: s.token, device: s.device, ip: s.ip };
  assert.equal((await call('POST', '/v1/wallet', { ...o, body: { address: 'bad' } }))[0], 400);
  assert.equal((await call('POST', '/v1/claim', o))[0], 400);
  const wallet = '4Nd1mYqXzvBn3sKq1K8pVg7s7TnF5vJ2m9H6x3Qw8Rt1';
  assert.equal((await call('POST', '/v1/wallet', { ...o, body: { address: wallet } }))[1].wallet, wallet);
  await call('POST', '/v1/connect', { ...o, body: { server: 'n1' } });
  await call('POST', '/v1/heartbeat', { ...o, body: { active: true } });
  // earn on a past day so the epoch can close
  const past = day(Date.now() - 86_400_000);
  await db.run('UPDATE usage SET day = ?', past);
  await call('POST', '/admin/revenue', { token: SECRET, body: { day: past, usd: 10 } });
  assert.equal((await call('POST', '/admin/epoch/close', { token: 'wrong', body: { day: past } }))[0], 401);
  const [cc, closed] = await call('POST', '/admin/epoch/close', { token: SECRET, body: { day: past } });
  assert.equal(cc, 200); assert.equal(closed.paidMembers, 1);
  assert.equal((await call('POST', '/admin/epoch/close', { token: SECRET, body: { day: past } }))[0], 409);
  assert.equal((await call('POST', '/admin/epoch/close', { token: SECRET, body: { day: day() } }))[0], 400);
  const row = await db.get('SELECT status, minutes FROM payouts WHERE sid = ?', s.token.split('.')[0]);
  assert.equal(row.status, 'accrued'); assert.equal(row.minutes, 1);
  const [, claimed] = await call('POST', '/v1/claim', o);
  assert.equal(claimed.queued, 1);
  const [, q] = await call('GET', '/admin/settlement-queue', { token: SECRET });
  assert.equal(q.queue[0].wallet, wallet);
  assert.ok(control.fraud);
});

test('wallet shared by more than walletMax people is refused', async () => {
  const { call, session } = setup({ FRAUD_WALLET_MAX: '1' });
  const wallet = '4Nd1mYqXzvBn3sKq1K8pVg7s7TnF5vJ2m9H6x3Qw8Rt1';
  const a = await session('n'.repeat(20)); const b = await session('o'.repeat(20));
  assert.equal((await call('POST', '/v1/wallet', { token: a.token, device: a.device, body: { address: wallet } }))[0], 200);
  assert.equal((await call('POST', '/v1/wallet', { token: b.token, device: b.device, body: { address: wallet } }))[0], 409);
});

test('session creation is rate limited per IP and CID_REQUIRED refuses anonymous', async () => {
  const { call } = setup();
  let last;
  for (let i = 0; i < 11; i++) last = (await call('POST', '/v1/session', { ip: '9.9.9.9' }))[0];
  assert.equal(last, 429);
  const r = setup({ CID_REQUIRED: '1' });
  assert.equal((await r.call('POST', '/v1/session', {}))[0], 401);
});

test('GET /v1/pool rejects a malformed day', async () => {
  const { call } = setup();
  assert.equal((await call('GET', '/v1/pool?day=garbage'))[0], 400);
  assert.equal((await call('GET', '/v1/pool'))[0], 200);
});

test('wireguard connect: concurrent devices get distinct addresses; rejected peer releases its address', async () => {
  const WG_NODE = { ...NODES[0], wg: { publicKey: Buffer.alloc(32, 7).toString('base64'), endpoint: '203.0.113.5:51820', dns: '10.66.0.1' } };
  let reject = false; const programmed = [];
  const fetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/peers') {
      await new Promise((r) => setTimeout(r, 5));
      if (reject) return { ok: false, status: 500, json: async () => ({}) };
      programmed.push(JSON.parse(init.body).ip);
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { call, session, raw } = setup({}, { nodes: [WG_NODE], fetchFn });
  const key = (b) => Buffer.alloc(32, b).toString('base64');
  const devs = await Promise.all([1, 2, 3, 4].map(() => session('d'.repeat(20))));
  const res = await Promise.all(devs.map((s, i) => call('POST', '/v1/connect', { token: s.token, device: s.device, ip: s.ip, body: { server: 'n1', mode: 'wireguard', publicKey: key(i + 10) } })));
  for (const [c] of res) assert.equal(c, 200);
  const ips = res.map(([, b]) => b.wireguard.address);
  assert.equal(new Set(ips).size, 4);
  assert.equal(new Set(programmed).size, 4);
  reject = true;
  const s = await session('e'.repeat(20));
  const [c] = await call('POST', '/v1/connect', { token: s.token, device: s.device, ip: s.ip, body: { server: 'n1', mode: 'wireguard', publicKey: key(99) } });
  assert.notEqual(c, 200);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM wg_peers').get().n, 4);
});

test('disconnect: removes the connection and WireGuard peer on the node, frees the address, ends heartbeats', async () => {
  const WG_NODE = { ...NODES[0], wg: { publicKey: Buffer.alloc(32, 7).toString('base64'), endpoint: '203.0.113.5:51820', dns: '10.66.0.1' } };
  const removed = [];
  const fetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/peers/remove') removed.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { call, session, raw } = setup({}, { nodes: [WG_NODE], fetchFn });
  const s = await session('f'.repeat(20));
  const opts = { token: s.token, device: s.device, ip: s.ip };
  const pub = Buffer.alloc(32, 21).toString('base64');
  const [cc, conn] = await call('POST', '/v1/connect', { ...opts, body: { server: 'n1', mode: 'wireguard', publicKey: pub } });
  assert.equal(cc, 200);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM wg_peers').get().n, 1);
  const [dc] = await call('POST', '/v1/disconnect', opts);
  assert.equal(dc, 200);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM wg_peers').get().n, 0);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM conns').get().n, 0);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].publicKey, pub);
  assert.ok(String(removed[0].ip).startsWith(conn.wireguard.address.split('/')[0]));
  assert.equal((await call('POST', '/v1/heartbeat', { ...opts, body: { active: true } }))[0], 409);
  // Disconnecting again is harmless.
  assert.equal((await call('POST', '/v1/disconnect', opts))[0], 200);
  assert.equal(removed.length, 1);
});

test('amneziawg connect: own address pool, obfuscation params returned, same key moving from wireguard drops the old peer', async () => {
  const awg = { jc: 4, jmin: 40, jmax: 70, s1: 15, s2: 23, h1: 11, h2: 22, h3: 33, h4: 44 };
  const NODE = { ...NODES[0],
    wg: { publicKey: Buffer.alloc(32, 7).toString('base64'), endpoint: '203.0.113.5:51820', dns: '10.66.0.1' },
    awg: { publicKey: Buffer.alloc(32, 8).toString('base64'), endpoint: '203.0.113.5:51821', dns: '10.70.0.1', ...awg } };
  const removed = [];
  const fetchFn = async (url, init) => {
    if (new URL(url).pathname === '/peers/remove') removed.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { call, session, raw } = setup({}, { nodes: [NODE], fetchFn });
  const s = await session('h'.repeat(20));
  const opts = { token: s.token, device: s.device, ip: s.ip };
  const pub = Buffer.alloc(32, 31).toString('base64');
  const [c1, wg] = await call('POST', '/v1/connect', { ...opts, body: { server: 'n1', mode: 'wireguard', publicKey: pub } });
  assert.equal(c1, 200);
  assert.ok(wg.wireguard.address.startsWith('10.66.'));
  const [c2, a] = await call('POST', '/v1/connect', { ...opts, body: { server: 'n1', mode: 'amneziawg', publicKey: pub } });
  assert.equal(c2, 200);
  assert.ok(a.amneziawg.address.startsWith('10.70.'));
  assert.equal(a.amneziawg.endpoint, '203.0.113.5:51821');
  assert.equal(a.amneziawg.peerPublicKey, NODE.awg.publicKey);
  for (const k of Object.keys(awg)) assert.equal(a.amneziawg[k], awg[k]);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].ip, wg.wireguard.address.split('/')[0]);
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM wg_peers').get().n, 1);
});
