// In-app account deletion: POST /v1/account/delete erases what VEIL keeps about the person
// (every session of their Cumulus ID, or this device's anonymous session) and nothing of anyone else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-del-'));
const ISSUER_PORT = 18911;
Object.assign(process.env, {
  NODE_ENV: 'development', CID_REQUIRED: '0', CID_ISSUER: `http://127.0.0.1:${ISSUER_PORT}/`,
  BILLING_ME_URL: `http://127.0.0.1:${ISSUER_PORT}/api/billing/me`,
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef',
  ADMIN_KEY: 'test-admin-key-0123456789abcdef', DB_PATH: path.join(dir, 'veil.db'), NODES_FILE: path.join(dir, 'nodes.json'),
});
writeFileSync(process.env.NODES_FILE, JSON.stringify([{ id: 'dev', city: 'Test', country: 'Here', flag: '🖥️', region: 'global',
  agentUrl: 'http://127.0.0.1:1', proxy: { scheme: 'http', host: '127.0.0.1', port: 1 } }]));

const B = 'http://127.0.0.1:18912';
const PEOPLE = { 'alice-token-0123456789abcdef': 'cid_alice', 'alice-phone-0123456789abcdef': 'cid_alice' };
let issuer, control, db;
const j = async (p, { method = 'GET', body, token, device = 'del-test-device-0001' } = {}) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), 'x-veil-device': device, 'x-veil-platform': 'test' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const rows = (table, where, ...args) => db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`).get(...args).c;
const sidOf = (token) => token.split('.')[0];

before(async () => {
  issuer = http.createServer((req, res) => {
    const t = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const cid = req.url === '/api/id/userinfo' && PEOPLE[t];
    res.writeHead(cid ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(cid ? { cid, username: cid.slice(4) } : { error: 'Not signed in' }));
  });
  await new Promise((r) => issuer.listen(ISSUER_PORT, '127.0.0.1', r));
  const c = await import('../control/server.js');
  control = await c.start(18912);
  db = c.db;
});
after(() => { control?.close(); issuer?.close(); db?.close(); rmSync(dir, { recursive: true, force: true }); });

test('deleting needs an explicit confirmation and a session', async () => {
  const s = await j('/v1/session', { method: 'POST' });
  assert.deepEqual(await j('/v1/account/delete', { method: 'POST', token: s.body.token, body: {} }), { status: 400, body: { error: 'confirm_required' } });
  assert.equal((await j('/v1/account/delete', { method: 'POST', body: { confirm: true } })).status, 401);
  assert.equal(rows('sessions', 'id = ?', sidOf(s.body.token)), 1);
});

test('an anonymous session and everything tied to it is erased, other people are untouched', async () => {
  const me = await j('/v1/session', { method: 'POST', device: 'del-test-device-0002' });
  const other = await j('/v1/session', { method: 'POST', device: 'del-test-device-0003' });
  const tok = me.body.token, sid = sidOf(tok);
  await j('/v1/wallet', { method: 'POST', token: tok, device: 'del-test-device-0002', body: { address: '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2' } });
  await j('/v1/connect', { method: 'POST', token: tok, device: 'del-test-device-0002', body: { server: 'dev', mode: 'proxy' } });
  await j('/v1/heartbeat', { method: 'POST', token: tok, device: 'del-test-device-0002', body: { active: true } });
  db.prepare("INSERT INTO payouts (sid, day, minutes, base_veil, pool_usd, pool_veil, status) VALUES (?, '2026-11-01', 5, 1, 0, 0, 'accrued'), (?, '2026-11-02', 5, 1, 0, 0, 'queued')").run(sid, sid);
  db.prepare("INSERT INTO net_day (day, net, sid) VALUES ('2026-12-03', 'n', ?)").run(sid);
  assert.ok(rows('usage', 'sid = ?', sid) > 0 && rows('conns', 'sid = ?', sid) > 0);

  const r = await j('/v1/account/delete', { method: 'POST', token: tok, device: 'del-test-device-0002', body: { confirm: true } });
  assert.deepEqual(r, { status: 200, body: { ok: true, deleted: 1 } });
  for (const t of ['usage', 'conns', 'wg_peers', 'member_ads', 'net_day']) assert.equal(rows(t, 'sid = ?', sid), 0, t);
  assert.equal(rows('sessions', 'id = ?', sid), 0);
  assert.equal(rows('payouts', "sid = ? AND status = 'accrued'", sid), 0);
  assert.equal(rows('payouts', "sid = ? AND status = 'queued'", sid), 1);   // already queued for settlement: bookkeeping stays
  // The deleted session no longer works; the other person's does.
  assert.equal((await j('/v1/me', { token: tok, device: 'del-test-device-0002' })).status, 401);
  assert.equal((await j('/v1/me', { token: other.body.token, device: 'del-test-device-0003' })).status, 200);
});

test('with a Cumulus ID, every device of that person is erased', async () => {
  const laptop = await j('/v1/session', { method: 'POST', device: 'del-test-device-0004', body: { cid_token: 'alice-token-0123456789abcdef' } });
  const phone = await j('/v1/session', { method: 'POST', device: 'del-test-device-0005', body: { cid_token: 'alice-phone-0123456789abcdef' } });
  assert.equal(laptop.status, 200); assert.equal(phone.status, 200);
  assert.equal(rows('sessions', 'account IS NOT NULL'), 2);
  const r = await j('/v1/account/delete', { method: 'POST', token: laptop.body.token, device: 'del-test-device-0004', body: { confirm: true } });
  assert.deepEqual(r.body, { ok: true, deleted: 2 });
  assert.equal(rows('sessions', 'account IS NOT NULL'), 0);
  assert.equal((await j('/v1/me', { token: phone.body.token, device: 'del-test-device-0005' })).status, 401);
});
