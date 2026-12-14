// Money paths of the control API: payouts can be settled, and parallel requests cannot earn twice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-money-'));
const ADMIN = 'test-admin-key-0123456789abcdef';
Object.assign(process.env, {
  NODE_ENV: 'development', TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef',
  ADMIN_KEY: ADMIN, DB_PATH: path.join(dir, 'veil.db'), NODES_FILE: path.join(dir, 'nodes.json'), BILLING_ME_URL: '', TRUST_PROXY: '1',
  INF512_MASTER_KEY: randomBytes(64).toString('hex'), CID_ISSUER: 'http://127.0.0.1:19702',
});
writeFileSync(process.env.NODES_FILE, JSON.stringify([{ id: 'a', city: 'A', country: 'A', flag: 'a', region: 'global', agentUrl: 'http://127.0.0.1:19703', proxy: { scheme: 'http', host: '127.0.0.1', port: 1 } },
  { id: 'w', city: 'W', country: 'W', flag: 'w', region: 'global', agentUrl: 'http://127.0.0.1:19703', proxy: { scheme: 'http', host: '127.0.0.1', port: 1 }, wg: { endpoint: '127.0.0.1:51820', publicKey: 'A'.repeat(43) + '=' } }]));

let server, db, control, issuer, agent, refuse = false, ip = 0;
const told = new Map(); // public key -> address the node was given
const call = async (p, { method = 'GET', body, token, admin, device } = {}) => {
  ip++; // a fresh client address each time, so the per-address session limit stays out of the way
  const r = await fetch(`http://127.0.0.1:19701${p}`, { method, body: body && JSON.stringify(body), headers: {
    ...(token && { authorization: `Bearer ${token}` }), ...(admin && { authorization: `Bearer ${ADMIN}` }),
    ...(device && { 'x-veil-device': device }), 'x-forwarded-for': `203.0.113.${ip % 250}`,
  } });
  return { status: r.status, body: await r.json() };
};
const session = async (cid) => (await call('/v1/session', { method: 'POST', body: cid ? { cid_token: `${cid}-0123456789012345678901234567` } : {} })).body.token;
const sid = (token) => token.split('.')[0];
const accrue = (token, day, veil) => db.prepare(`INSERT INTO payouts (sid, day, minutes, base_veil, pool_usd, pool_veil, status) VALUES (?, ?, 10, ?, 0, 0, 'accrued')`).run(sid(token), day, veil);

before(async () => {
  issuer = http.createServer((req, res) => res.end(JSON.stringify({ cid: req.headers.authorization.split(' ')[1].split('-')[0] })));
  await new Promise((r) => issuer.listen(19702, '127.0.0.1', r));
  agent = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      if (req.url === '/peers' && refuse) { res.writeHead(500); return res.end('{}'); }
      if (req.url === '/peers') { const p = JSON.parse(b); told.set(p.publicKey, p.ip); }
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => agent.listen(19703, '127.0.0.1', r));
  const c = await import('../control/server.js');
  server = await c.start(19701);
  db = c.db;
  control = c.__control;
});
after(() => { server.close(); server.closeAllConnections(); issuer.close(); agent.close(); agent.closeAllConnections(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test('the settlement queue decrypts every claim: signed in, anonymous, and claimed more than once', async () => {
  const WALLET_A = '7'.repeat(40), WALLET_B = '9'.repeat(40);
  const phone = await session('alice'), laptop = await session('alice'), anon = await session();
  const anon2 = await session();
  for (const [t, w] of [[phone, WALLET_A], [anon, WALLET_B], [anon2, WALLET_B]]) {
    assert.equal((await call('/v1/wallet', { method: 'POST', token: t, body: { address: w } })).status, 200);
  }
  accrue(phone, '2026-01-01', 1); accrue(laptop, '2026-01-02', 2); accrue(anon, '2026-01-01', 4); accrue(anon2, '2026-01-01', 8);
  for (const t of [phone, anon, anon2]) assert.equal((await call('/v1/claim', { method: 'POST', token: t })).status, 200);
  const q = await call('/admin/settlement-queue', { admin: true });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  assert.deepEqual(q.body.queue.map((r) => [r.wallet, r.veil, r.epochs]).sort(), [[WALLET_A, 3, 2], [WALLET_B, 12, 2]]);
});

// Production talks to Postgres over a network, so requests interleave between queries. SQLite
// answers at once; this adapter adds the gap.
const slow = (fn) => new Promise((r) => setTimeout(r, 2)).then(fn);
const slowDb = {
  get: (q, ...v) => slow(() => db.prepare(q).get(...v)),
  all: (q, ...v) => slow(() => db.prepare(q).all(...v)),
  run: (q, ...v) => slow(() => ({ changes: Number(db.prepare(q).run(...v).changes) })),
};
const inParallel = (n, path, token, body, headers = {}) => Promise.all(Array.from({ length: n }, () => control.handle(slowDb, {
  method: 'POST', path, query: new URLSearchParams(), ip: '198.51.100.9',
  header: (k) => ({ authorization: `Bearer ${token}`, ...headers })[k],
}, async () => body)));

test('heartbeats sent at the same moment earn one minute', async () => {
  const t = await session();
  const headers = { 'x-veil-device': 'device-parallel-heartbeat' };
  db.prepare('INSERT INTO conns (sid, node, mode, exp) VALUES (?, ?, ?, ?)').run(sid(t), 'a', 'proxy', Date.now() + 600_000);
  const all = await inParallel(8, '/v1/heartbeat', t, { active: true }, headers);
  assert.equal(all.filter(([, b]) => b.credited).length, 1);
  assert.equal(db.prepare('SELECT minutes FROM usage WHERE sid = ?').get(sid(t)).minutes, 1);
});

test('the same ad event sent at the same moment counts once', async () => {
  const t = await session();
  const ad = (await call('/v1/ads')).body.id;
  const all = await inParallel(8, '/v1/ads/event', t, { ad, kind: 'view' });
  assert.equal(all.filter(([, b]) => b.counted).length, 1);
  assert.equal(db.prepare('SELECT views FROM member_ads WHERE sid = ?').get(sid(t)).views, 1);
});

test('different ads sent at the same moment cannot pass the daily limit or click without a view', async () => {
  const t = await session();
  const ids = JSON.parse(readFileSync('control/ads.json', 'utf8')).map((a) => a.id);
  assert.ok(ids.length > 1);
  const d = new Date().toISOString().slice(0, 10);
  const estimated = () => db.prepare('SELECT estimated_usd AS u FROM revenue WHERE day = ?').get(d)?.u ?? 0;
  const mine = () => ({ ...db.prepare('SELECT views, clicks FROM member_ads WHERE sid = ? AND day = ?').get(sid(t), d) });
  // One view below the default limit of 60: only one of the events may still count.
  db.prepare('INSERT INTO member_ads (sid, day, views, clicks, usd) VALUES (?, ?, 59, 0, 0)').run(sid(t), d);
  const send = (kind) => Promise.all(ids.map((ad) => inParallel(1, '/v1/ads/event', t, { ad, kind }).then((r) => r[0][1])));
  const before = estimated();
  const views = await send('view');
  assert.equal(views.filter((r) => r.counted).length, 1);
  assert.deepEqual([...new Set(views.filter((r) => !r.counted).map((r) => r.reason))], ['ad_limit']);
  assert.equal(mine().views, 60);
  const one = estimated() - before;
  assert.ok(one > 0 && one < 0.05, `revenue grew by one view only, got ${one}`);
  // One view, no click yet: only one click may count, whichever ads they name.
  db.prepare('UPDATE member_ads SET views = 1 WHERE sid = ? AND day = ?').run(sid(t), d);
  const clicks = await send('click');
  assert.equal(clicks.filter((r) => r.counted).length, 1);
  assert.equal(mine().clicks, 1);
});
test('devices connecting at the same moment each get their own WireGuard address', async () => {
  const tokens = [];
  for (let i = 0; i < 6; i++) tokens.push(await session());
  const all = await Promise.all(tokens.map((t, i) => control.handle(slowDb, {
    method: 'POST', path: '/v1/connect', query: new URLSearchParams(), ip: '198.51.100.9',
    header: (k) => ({ authorization: `Bearer ${t}` })[k],
  }, async () => ({ server: 'w', mode: 'wireguard', publicKey: `${String.fromCharCode(65 + i).repeat(43)}=` }))));
  assert.deepEqual(all.map(([code]) => code), Array(6).fill(200), JSON.stringify(all.map(([, b]) => b.error)));
  assert.equal(new Set(all.map(([, b]) => b.wireguard.address)).size, 6);
  // The node was told the same addresses the database holds.
  for (const r of db.prepare('SELECT pubkey, ip FROM wg_peers').all()) assert.equal(told.get(r.pubkey), r.ip);
});

test('a node that refuses the peer does not leave its address reserved', async () => {
  const t = await session();
  const key = `${'z'.repeat(43)}=`;
  refuse = true;
  const r = await call('/v1/connect', { method: 'POST', token: t, body: { server: 'w', mode: 'wireguard', publicKey: key } });
  refuse = false;
  assert.equal(r.status, 502);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM wg_peers WHERE pubkey = ?').get(key).c, 0);
  // Nor a "live" connection that heartbeats could earn on.
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM conns WHERE sid = ?').get(sid(t)).c, 0);
});

test('connect refuses an unknown mode instead of quietly handing out a proxy', async () => {
  const t = await session();
  for (const mode of ['wireguad', 7, { m: 'proxy' }, ['proxy'], '']) {
    const r = await call('/v1/connect', { method: 'POST', token: t, body: { server: 'a', mode } });
    assert.equal(r.status, 400, JSON.stringify(mode)); assert.equal(r.body.error, 'bad_mode');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM conns WHERE sid = ?').get(sid(t)).c, 0);
  // No mode at all is still the browser proxy (what older extension builds send).
  const ok = await call('/v1/connect', { method: 'POST', token: t, body: { server: 'a' } });
  assert.equal(ok.status, 200); assert.equal(ok.body.mode, 'proxy');
});

const wgKey = (tag) => `${tag.padEnd(43, 'q')}=`;
const wgConnect = (token, publicKey, extra = {}) => call('/v1/connect', { method: 'POST', token, body: { server: 'w', mode: 'wireguard', publicKey, ...extra } });
const keysOf = (token) => db.prepare('SELECT pubkey FROM wg_peers WHERE sid = ?').all(sid(token)).map((r) => r.pubkey).sort();

test('disconnecting removes this device\'s key and keeps set-ups made for other devices', async () => {
  const t = await session();
  assert.equal((await wgConnect(t, wgKey('own'))).status, 200);
  assert.equal((await wgConnect(t, wgKey('router'), { manual: true })).status, 200);
  assert.equal((await call('/v1/disconnect', { method: 'POST', token: t })).status, 200);
  assert.deepEqual(keysOf(t), [wgKey('router')]);
});

test('one session cannot hold more than ten WireGuard keys; the one ending soonest makes room', async () => {
  const t = await session();
  assert.equal((await wgConnect(t, wgKey('app'))).status, 200);                      // 15 minutes
  for (let i = 0; i < 12; i++) assert.equal((await wgConnect(t, wgKey(`file${i}x`), { manual: true })).status, 200); // 7 days
  const keys = keysOf(t);
  assert.equal(keys.length, 10);
  assert.ok(!keys.includes(wgKey('app')) && keys.includes(wgKey('file11x')));
  // Renewing a key it already holds evicts nothing.
  assert.equal((await wgConnect(t, wgKey('file11x'), { manual: true })).status, 200);
  assert.deepEqual(keysOf(t), keys);
});

test('housekeeping deletes leases that ended over a day ago and nothing else', async () => {
  const t = await session();
  for (const k of ['old', 'recent', 'unknown']) assert.equal((await wgConnect(t, wgKey(k), { manual: true })).status, 200);
  const set = db.prepare('UPDATE wg_peers SET exp = ? WHERE pubkey = ?');
  set.run(Date.now() - 2 * 86_400_000, wgKey('old'));
  set.run(Date.now() - 3_600_000, wgKey('recent'));
  set.run(0, wgKey('unknown'));
  await control.purgeLeases(slowDb);
  assert.deepEqual(keysOf(t), [wgKey('recent'), wgKey('unknown')].sort());
});

test('a request path that is not a valid URL gets an answer instead of stopping the server', async () => {
  const net = await import('node:net');
  const reply = await new Promise((resolve, reject) => {
    const s = net.connect(19701, '127.0.0.1', () => s.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => resolve(b)); s.on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.1 400/);
  assert.equal((await call('/healthz')).status, 200);
});

test('payouts voided by a ban drop out of the lifetime total', async () => {
  const t = await session();
  accrue(t, '2026-01-05', 5);
  assert.equal((await call('/v1/me', { token: t })).body.lifetime, 5);
  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(t) } });
  const me = (await call('/v1/me', { token: t })).body;
  assert.deepEqual([me.lifetime, me.claimable, me.pending], [0, 0, 0]);
});

test('one ad ticket counts one view, however often it is sent', async (ctx) => {
  const t = await session();
  const finish = async (ticket) => control.handle(slowDb, { method: 'POST', path: '/v1/pass/finish', query: new URLSearchParams(), ip: '198.51.100.10',
    header: (k) => (k === 'authorization' ? `Bearer ${t}` : undefined) }, async () => ({ ticket }));
  const { ticket } = (await call('/v1/pass/start', { method: 'POST', token: t })).body;
  ctx.mock.timers.enable({ apis: ['Date'], now: Date.now() + 20_000 });
  const views = () => db.prepare('SELECT COALESCE(SUM(views), 0) AS v FROM member_ads WHERE sid = ?').get(sid(t)).v;
  assert.equal((await finish(ticket))[0], 200);
  assert.equal(views(), 1);
  ctx.mock.timers.tick(5 * 60_000);   // past the two-minute window that catches double taps
  control.sweep();
  const again = await finish(ticket);
  assert.equal(again[0], 200);
  assert.ok(again[1].pass);
  assert.equal(views(), 1);
  // Wrapping the same ticket in an array or object (String() would unwrap it) is refused,
  // so it cannot slip past the replay check as a "new" ticket and count another paid view.
  ctx.mock.timers.tick(5 * 60_000);
  control.sweep();
  for (const wrapped of [[ticket], { toString: () => ticket }, 42, '']) {
    const r = await finish(wrapped);
    assert.equal(r[0], 400);
    assert.equal(r[1].error, 'bad_ticket');
  }
  assert.equal(views(), 1);
});

test('banning a session also voids what it had already claimed but not been paid', async () => {
  const cheat = await session();
  assert.equal((await call('/v1/wallet', { method: 'POST', token: cheat, body: { address: '5'.repeat(40) } })).status, 200);
  accrue(cheat, '2026-02-01', 100);
  assert.equal((await call('/v1/claim', { method: 'POST', token: cheat })).body.queued, 1);
  const queued = async () => (await call('/admin/settlement-queue', { admin: true })).body.queue.some((r) => r.wallet === '5'.repeat(40));
  assert.equal(await queued(), true);
  assert.equal((await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(cheat) } })).body.voided, 1);
  assert.equal(await queued(), false);
});

test('a ban follows the device and the Cumulus ID into new sessions', async () => {
  const beat = async (token, device) => {
    await call('/v1/connect', { method: 'POST', token, device, body: { server: 'a' } });
    return (await call('/v1/heartbeat', { method: 'POST', token, device, body: { active: true } })).body;
  };
  const first = await session('mallory');
  assert.equal((await beat(first, 'mallory-phone-000001')).credited, true);
  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(first) } });
  // Same person on another device, and a signed-out session on the banned device.
  assert.equal((await beat(await session('mallory'), 'mallory-laptop-00001')).reason, 'under_review');
  assert.equal((await beat(await session(), 'mallory-phone-000001')).reason, 'under_review');
  // Releasing the banned session lifts it.
  await call('/admin/fraud/release', { method: 'POST', admin: true, body: { sid: sid(first) } });
  assert.equal((await beat(await session('mallory'), 'mallory-tablet-00001')).credited, true);
});

test('a ban stops the same person cashing out from another device', async () => {
  const WALLET = '6'.repeat(40);
  const phone = await session('mallory'), laptop = await session('mallory');
  await call('/v1/wallet', { method: 'POST', token: phone, body: { address: WALLET } });
  accrue(laptop, '2026-03-01', 3);
  const queued = async () => (await call('/admin/settlement-queue', { admin: true })).body.queue.some((r) => r.wallet === WALLET);
  assert.equal((await call('/v1/claim', { method: 'POST', token: laptop })).body.queued, 1);
  assert.equal(await queued(), true);

  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(phone) } });
  assert.equal(await queued(), false, 'rows claimed by the other device are held back');
  accrue(laptop, '2026-03-02', 4);
  for (const t of [phone, laptop, await session('mallory')]) {
    const r = await call('/v1/claim', { method: 'POST', token: t });
    assert.deepEqual([r.status, r.body.error], [409, 'under_review']);
  }

  await call('/admin/fraud/release', { method: 'POST', admin: true, body: { sid: sid(phone) } });
  assert.equal(await queued(), true, 'releasing the ban returns the held rows');
  assert.equal((await call('/v1/claim', { method: 'POST', token: laptop })).body.queued, 1);
});

test('a ban follows the device to a new anonymous session', async () => {
  const device = 'device-banned-anonymous-01';
  const first = await session();
  await call('/v1/me', { token: first, device });
  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(first) } });
  const next = await session();
  await call('/v1/wallet', { method: 'POST', token: next, device, body: { address: '4'.repeat(40) } });
  accrue(next, '2026-03-01', 2);
  assert.equal((await call('/v1/claim', { method: 'POST', token: next, device })).body.error, 'under_review');
});

test('closing the same day twice at the same moment pays it once and answers 409, not an error', async () => {
  const d = '2025-03-14';
  const t = await session();
  db.prepare('INSERT INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 30, 0)').run(sid(t), d);
  const r = await Promise.all([1, 2, 3].map(() => call('/admin/epoch/close', { method: 'POST', admin: true, body: { day: d } })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409]);
  for (const x of r.filter((y) => y.status === 409)) assert.equal(x.body.error, 'epoch_already_closed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM epochs WHERE day = ?').get(d).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payouts WHERE day = ? AND sid = ?').get(d, sid(t)).n, 1);
});

test('on a database where both closes pass the check before either writes, the loser still gets 409', async () => {
  // Postgres/D1 behind the Worker run requests side by side: both see "not closed yet", and the
  // epochs primary key decides. That must read as epoch_already_closed, not upstream_error.
  const d = '2025-03-15';
  const t = await session();
  db.prepare('INSERT INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 30, 0)').run(sid(t), d);
  let waiting = 0, open; const gate = new Promise((r) => { open = r; });
  let lock = Promise.resolve();
  const a = {
    get: async (s, ...v) => {
      if (/FROM epochs WHERE day/.test(s)) { if (++waiting === 2) open(); await gate; }
      return db.prepare(s).get(...v);
    },
    all: async (s, ...v) => db.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(db.prepare(s).run(...v).changes) }),
    tx: (fn) => (lock = lock.catch(() => {}).then(async () => {
      db.exec('BEGIN');
      try { const r = await fn(a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    })),
  };
  const r = await Promise.allSettled([control.closeEpoch(a, d), control.closeEpoch(a, d)]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  const err = r.find((x) => x.status === 'rejected').reason;
  assert.equal(err.code, 409);
  assert.equal(err.message, 'epoch_already_closed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payouts WHERE day = ? AND sid = ?').get(d, sid(t)).n, 1);
});

// One adapter for the revenue/close races below: `hook(sql)` runs before each statement, so a test
// can let the other request finish at exactly the wrong moment.
const hooked = (hook) => {
  let lock = Promise.resolve();
  const a = {
    get: async (s, ...v) => { await hook(s); return db.prepare(s).get(...v); },
    all: async (s, ...v) => { await hook(s); return db.prepare(s).all(...v); },
    run: async (s, ...v) => { await hook(s); return { changes: Number(db.prepare(s).run(...v).changes) }; },
    tx: (fn) => (lock = lock.catch(() => {}).then(async () => {
      db.exec('BEGIN');
      try { const r = await fn(a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    })),
  };
  return a;
};
const adminReq = (path) => ({ method: 'POST', path, query: new URLSearchParams(), ip: '198.51.100.10',
  header: (k) => ({ authorization: `Bearer ${ADMIN}` })[k] });

test('revenue reported while the day is being closed cannot change a day that was paid out', async () => {
  const d = '2025-03-16';
  const t = await session();
  db.prepare('INSERT INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 30, 0)').run(sid(t), d);
  db.prepare('INSERT INTO revenue (day, estimated_usd) VALUES (?, 5)').run(d);
  // The revenue route passes its "already closed?" check, then the close runs to the end, then
  // the revenue write arrives.
  let passed = false;
  const a = hooked(async (s) => {
    if (!passed && /INSERT INTO revenue/.test(s)) { passed = true; await control.closeEpoch(db2, d); }
  });
  const db2 = hooked(async () => {});
  assert.deepEqual(await control.handle(a, adminReq('/admin/revenue'), async () => ({ day: d, usd: 900 })),
    [409, { error: 'epoch_already_closed' }]);
  const e = db.prepare('SELECT revenue_usd FROM epochs WHERE day = ?').get(d);
  const r = db.prepare('SELECT estimated_usd, reported_usd FROM revenue WHERE day = ?').get(d);
  assert.equal(e.revenue_usd, 5);
  assert.equal(r.reported_usd, null, 'the paid-out day keeps the figure it was paid from');
  // A day with no revenue row at all must not get one written after it closed either.
  const d2 = '2025-03-17';
  passed = false;
  assert.deepEqual(await control.handle(a, adminReq('/admin/revenue'), async () => ({ day: d2, usd: 7 })),
    [409, { error: 'epoch_already_closed' }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM revenue WHERE day = ?').get(d2).n, 0);
});

test('a close that read the revenue before it was replaced rolls back instead of paying the old figure', async () => {
  const d = '2025-03-18';
  const t = await session();
  db.prepare('INSERT INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 30, 0)').run(sid(t), d);
  db.prepare('INSERT INTO revenue (day, estimated_usd) VALUES (?, 5)').run(d);
  // The close reads the revenue, then /admin/revenue replaces it before the close writes.
  // (Injected right after that read, before the close opens its transaction: in this test both
  // share one SQLite connection, so a write inside the transaction would be rolled back with it.)
  let read = false, done = false;
  const a = hooked(async (s) => {
    if (!read) { read = /FROM revenue WHERE day/.test(s); return; }
    if (!done) {
      done = true;
      const [code, ok] = await control.handle(hooked(async () => {}), adminReq('/admin/revenue'), async () => ({ day: d, usd: 900 }));
      assert.equal(code, 200);
      assert.equal(ok.revenueUsd, 900);
    }
  });
  await assert.rejects(control.closeEpoch(a, d), (e) => e.code === 409 && e.message === 'revenue_changed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM epochs WHERE day = ?').get(d).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payouts WHERE day = ?').get(d).n, 0);
  // Closing again pays from the new figure.
  const p = await control.closeEpoch(db2(), d);
  assert.equal(p.revenueUsd, 900);
  assert.equal(db.prepare('SELECT revenue_usd FROM epochs WHERE day = ?').get(d).revenue_usd, 900);
});
const db2 = () => hooked(async () => {});

test('a ban that lands while a claim is in flight keeps the rows out of the queue and answers under_review', async () => {
  // The claim passes its ban check, then the admin bans the person's other device, then the
  // claim's write arrives (separate requests on Postgres/D1).
  const WALLET = '3'.repeat(40);
  const phone = await session('oscar'), laptop = await session('oscar');
  assert.equal((await call('/v1/wallet', { method: 'POST', token: laptop, body: { address: WALLET } })).status, 200);
  accrue(laptop, '2026-04-01', 5);
  let banned = false;
  const a = hooked(async (s) => {
    if (!banned && /UPDATE payouts SET status = 'queued'/.test(s)) {
      banned = true;
      const [code] = await control.handle(hooked(async () => {}), adminReq('/admin/fraud/ban'), async () => ({ sid: sid(phone) }));
      assert.equal(code, 200);
    }
  });
  const req = { method: 'POST', path: '/v1/claim', query: new URLSearchParams(), ip: '198.51.100.11',
    header: (k) => ({ authorization: `Bearer ${laptop}` })[k] };
  assert.deepEqual(await control.handle(a, req, async () => ({})), [409, { error: 'under_review' }]);
  assert.equal(banned, true);
  const status = () => db.prepare('SELECT status FROM payouts WHERE sid = ? AND day = ?').get(sid(laptop), '2026-04-01').status;
  assert.equal(status(), 'accrued', 'nothing was queued for a banned person');
  // Releasing the ban lets the same rows be claimed normally.
  await call('/admin/fraud/release', { method: 'POST', admin: true, body: { sid: sid(phone) } });
  assert.equal((await call('/v1/claim', { method: 'POST', token: laptop })).body.queued, 1);
  assert.equal(status(), 'queued');
});

test('a wallet changed or removed while a claim is in flight is not paid; the claim answers wallet_changed', async () => {
  // The claim reads the wallet at sign-in, then the person's other device replaces (or removes)
  // it, then the claim's write arrives.
  const OLD = '4'.repeat(40), NEW = '5'.repeat(40);
  const phone = await session('peggy'), laptop = await session('peggy');
  assert.equal((await call('/v1/wallet', { method: 'POST', token: laptop, body: { address: OLD } })).status, 200);
  accrue(laptop, '2026-05-01', 5);
  const claimVia = (change) => {
    let done = false;
    const a = hooked(async (s) => {
      if (!done && /UPDATE payouts SET status = 'queued'/.test(s)) {
        done = true;
        const [code] = await control.handle(hooked(async () => {}), { method: 'POST', path: '/v1/wallet', query: new URLSearchParams(), ip: '198.51.100.12',
          header: (k) => ({ authorization: `Bearer ${phone}` })[k] }, async () => ({ address: change }));
        assert.equal(code, 200);
      }
    });
    return control.handle(a, { method: 'POST', path: '/v1/claim', query: new URLSearchParams(), ip: '198.51.100.13',
      header: (k) => ({ authorization: `Bearer ${laptop}` })[k] }, async () => ({}));
  };
  const status = () => db.prepare('SELECT status FROM payouts WHERE sid = ? AND day = ?').get(sid(laptop), '2026-05-01').status;
  assert.deepEqual(await claimVia(NEW), [409, { error: 'wallet_changed' }]);
  assert.equal(status(), 'accrued', 'nothing was queued to the replaced address');
  assert.deepEqual(await claimVia(null), [409, { error: 'wallet_changed' }]);
  assert.equal(status(), 'accrued', 'nothing was queued to the removed address');
  // With the wallet set again and nothing in flight, the claim pays the current address.
  assert.equal((await call('/v1/wallet', { method: 'POST', token: phone, body: { address: NEW } })).status, 200);
  assert.equal((await call('/v1/claim', { method: 'POST', token: laptop })).body.queued, 1);
  assert.equal(status(), 'queued');
  const q = (await call('/admin/settlement-queue', { admin: true })).body;
  assert.ok(JSON.stringify(q).includes(NEW) && !JSON.stringify(q).includes(OLD), 'queued to the current address only');
});

test('a ban is not lost when another flag is being added to the same session', async () => {
  // A copied token is used (which flags shared_token) while the admin bans the session: the ban
  // lands right before the request writes its flag (separate requests on Postgres/D1).
  const token = await session();
  const me = (device) => ({ method: 'GET', path: '/v1/me', query: new URLSearchParams(), ip: '198.51.100.14',
    header: (k) => ({ authorization: `Bearer ${token}`, 'x-veil-device': device })[k] });
  assert.equal((await control.handle(db2(), me('victor-phone-000001'), async () => ({})))[0], 200);
  let banned = false;
  const a = hooked(async (s) => {
    if (!banned && /UPDATE sessions SET flags/.test(s)) {
      banned = true;
      const [code] = await control.handle(db2(), adminReq('/admin/fraud/ban'), async () => ({ sid: sid(token) }));
      assert.equal(code, 200);
    }
  });
  assert.equal((await control.handle(a, me('victor-copy-0000001'), async () => ({})))[0], 200);
  assert.equal(banned, true);
  const flags = () => db.prepare('SELECT flags FROM sessions WHERE id = ?').get(sid(token)).flags;
  assert.deepEqual(flags().split(',').sort(), ['banned', 'shared_token']);
  assert.equal((await call('/v1/claim', { method: 'POST', token })).body.error, 'under_review');
  // Adding a flag that is already there does not repeat it.
  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(token) } });
  assert.deepEqual(flags().split(',').sort(), ['banned', 'shared_token']);
});

test('wallet links sent at the same moment cannot pass FRAUD_WALLET_MAX', async () => {
  const OLD = 'B'.repeat(40), SHARED = 'C'.repeat(40);
  const tokens = [];
  for (let i = 0; i < 6; i++) tokens.push(await session(i < 3 ? `race${i}` : undefined));
  const link = (t, address) => call('/v1/wallet', { method: 'POST', token: t, body: { address } });
  const walletOf = async (t) => (await call('/v1/me', { token: t })).body.wallet;
  assert.equal((await link(tokens[0], OLD)).status, 200);

  const all = (await Promise.all(tokens.map((t) => inParallel(1, '/v1/wallet', t, { address: SHARED })))).flat();
  const linked = all.filter(([status]) => status === 200).length;
  assert.ok(linked <= 3, `${linked} people linked one wallet`);
  for (const [i, [status, body]] of all.entries()) {
    if (status === 200) continue;
    assert.equal(body.error, 'wallet_in_use');
    assert.equal(await walletOf(tokens[i]), i === 0 ? OLD : null); // a refused link changes nothing
  }
  // One at a time, the free places can still be taken, and no more than that.
  const statuses = [];
  for (const t of tokens) statuses.push((await link(t, SHARED)).status);
  assert.equal(statuses.filter((s) => s === 200).length, 3);
});

test('a banned person cannot add ad revenue from another device or a new session', async () => {
  const device = 'device-banned-ad-farm-0001';
  const view = async (token, dev) => (await call('/v1/ads/event', { method: 'POST', token, device: dev, body: { ad: (await call('/v1/ads')).body.id, kind: 'view' } })).body;
  const first = await session('adfarm');
  assert.deepEqual(await view(first, device), { counted: true });
  await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(first) } });
  const total = () => db.prepare('SELECT COALESCE(SUM(estimated_usd), 0) AS v FROM revenue').get().v;
  const before = total();
  const otherDevice = await session('adfarm'), sameDevice = await session();
  assert.deepEqual(await view(otherDevice), { counted: false, reason: 'under_review' });
  assert.deepEqual(await view(sameDevice, device), { counted: false, reason: 'under_review' });
  assert.equal(total(), before, 'no revenue from a banned person');
  await call('/admin/fraud/release', { method: 'POST', admin: true, body: { sid: sid(first) } });
  assert.deepEqual(await view(otherDevice), { counted: true }, 'releasing the ban lets the ads count again');
});

test('heartbeats from many sessions at the same moment cannot pass FRAUD_NET_MAX', async () => {
  const tokens = [];
  for (let i = 0; i < 12; i++) tokens.push(await session());
  for (const t of tokens) db.prepare('INSERT INTO conns (sid, node, mode, exp) VALUES (?, ?, ?, ?)').run(sid(t), 'a', 'proxy', Date.now() + 600_000);
  const beat = async (t) => (await control.handle(slowDb, { method: 'POST', path: '/v1/heartbeat', query: new URLSearchParams(), ip: '192.0.2.77',
    header: (k) => ({ authorization: `Bearer ${t}`, 'x-veil-device': `farm-${sid(t)}` })[k] }, async () => ({ active: true })))[1];
  const minutes = () => tokens.map((t) => db.prepare('SELECT COALESCE(SUM(minutes), 0) AS m FROM usage WHERE sid = ?').get(sid(t)).m);
  const earning = () => minutes().filter((m) => m > 0).length;

  const all = await Promise.all(tokens.map(beat));
  const credited = all.filter((b) => b.credited).length;
  assert.ok(credited <= 8, `${credited} sessions earned on one network`);
  assert.equal(earning(), credited, 'a refused minute is not kept');
  for (const b of all) if (!b.credited) assert.equal(b.reason, 'network_limit');

  // A minute later, one at a time: the free places can still be taken, and no more than that.
  db.prepare('UPDATE usage SET last_beat = 0').run();
  for (const t of tokens) await beat(t);
  assert.equal(earning(), 8);
});

test('connects sent at the same moment cannot pass the WireGuard key limit of a session', async () => {
  const t = await session();
  const connect = (publicKey) => ({ server: 'w', mode: 'wireguard', publicKey, manual: true });
  const newKey = () => randomBytes(32).toString('base64');
  const held = () => db.prepare('SELECT COUNT(*) AS c FROM wg_peers WHERE sid = ?').get(sid(t)).c;
  const keys = Array.from({ length: 14 }, newKey);
  const all = (await Promise.all(keys.map((k) => inParallel(1, '/v1/connect', t, connect(k))))).flat();

  assert.ok(held() <= 10, `${held()} keys held by one session`);
  for (const [i, [status, body]] of all.entries()) {
    if (status === 200) continue;
    assert.deepEqual([status, body.error], [429, 'peer_limit']);
    assert.equal(told.has(keys[i]), false, 'a refused key never reaches the server');
  }
  // One at a time the limit keeps working as before: a new key replaces the one ending soonest.
  for (let i = 0; i < 12; i++) assert.equal((await call('/v1/connect', { method: 'POST', token: t, body: connect(newKey()) })).status, 200);
  assert.equal(held(), 10);
});

test('paid payouts leave the settlement queue, and only the rows that were named', async () => {
  const wallet = 'PaidRows'.repeat(5);
  const t = await session();
  assert.equal((await call('/v1/wallet', { method: 'POST', token: t, body: { address: wallet } })).status, 200);
  accrue(t, '2026-02-01', 1); accrue(t, '2026-02-02', 2);
  assert.equal((await call('/v1/claim', { method: 'POST', token: t })).status, 200);
  const entry = async () => (await call('/admin/settlement-queue?rows=1', { admin: true })).body.queue.find((x) => x.wallet === wallet);
  const read = await entry();
  assert.deepEqual([read.veil, read.epochs], [3, 2]);
  assert.deepEqual(read.payouts, [{ sid: sid(t), day: '2026-02-01' }, { sid: sid(t), day: '2026-02-02' }]);
  // A claim made after the queue was read must stay queued when the read rows are marked paid.
  accrue(t, '2026-02-03', 4);
  assert.equal((await call('/v1/claim', { method: 'POST', token: t })).body.queued, 1);
  const paid = (payouts, admin = true) => call('/admin/settlement/paid', { method: 'POST', admin, body: { payouts } });
  assert.equal((await paid(read.payouts, false)).status, 401);
  // One bad item refuses the whole list: nothing is written.
  for (const bad of [undefined, [], [...read.payouts, { sid: sid(t), day: '2026-02-30' }], [...read.payouts, null], [{ sid: 7, day: '2026-02-01' }], Array(201).fill(read.payouts[0])]) {
    const r = await paid(bad);
    assert.deepEqual([r.status, r.body.error], [400, 'bad_payouts']);
  }
  assert.equal((await entry()).veil, 7);
  assert.deepEqual((await paid(read.payouts)).body, { paid: 2, alreadyPaid: 0, skipped: [] });
  assert.deepEqual((await paid(read.payouts)).body, { paid: 0, alreadyPaid: 2, skipped: [] });
  const left = await entry();
  assert.deepEqual([left.veil, left.payouts], [4, [{ sid: sid(t), day: '2026-02-03' }]]);
  // Voided by a ban after the queue was read, or never there: reported, not turned into paid.
  assert.equal((await call('/admin/fraud/ban', { method: 'POST', admin: true, body: { sid: sid(t) } })).status, 200);
  assert.deepEqual((await paid([...left.payouts, { sid: 'nobody', day: '2026-02-01' }])).body,
    { paid: 0, alreadyPaid: 0, skipped: [{ sid: sid(t), day: '2026-02-03', status: 'void' }, { sid: 'nobody', day: '2026-02-01', status: null }] });
});

test('behind our own proxy, a client cannot pick its address by sending X-Forwarded-For itself', async () => {
  // The proxy appends the address it saw; what stands before it is the client's own text.
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const r = await fetch('http://127.0.0.1:19701/v1/session', { method: 'POST', headers: { 'x-forwarded-for': `10.${i}.0.1, 198.51.100.77` } });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses, [...Array(10).fill(200), 429]);
});
