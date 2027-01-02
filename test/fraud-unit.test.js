import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFraud } from '../control/fraud.js';

const mk = (max = 60) => createFraud({ secret: 's3cret', maxMinutes: max, env: (_k, d) => d });

test('epochRows: scales per device/account/wallet and holds flagged sessions', async () => {
  const f = mk(60);
  const rows = [
    { sid: 'a', minutes: 60, device: 'd1', account: null, wallet: null, flags: '' },
    { sid: 'b', minutes: 60, device: 'd1', account: null, wallet: null, flags: '' },
    { sid: 'c', minutes: 30, device: 'd2', account: 'acc', wallet: 'w', flags: 'banned' },
    { sid: 'd', minutes: 30, device: 'd3', account: 'acc', wallet: 'w', flags: 'other' },
    { sid: 'e', minutes: 30, device: 'd4', account: 'acc', wallet: 'w', flags: '' },
  ];
  const out = await f.epochRows({ all: async () => rows }, '2027-01-02');
  const by = Object.fromEntries(out.map((r) => [r.sid, r]));
  assert.equal(by.a.minutes, 30); assert.equal(by.b.minutes, 30);
  assert.equal(by.c.minutes, 20); assert.equal(by.d.minutes, 20); assert.equal(by.e.minutes, 20);
  assert.equal(by.a.rawMinutes, 60);
  assert.equal(by.c.held, true); assert.equal(by.d.held, false); assert.equal(by.e.held, false);
});

test('epochRows: under the cap nothing is scaled', async () => {
  const out = await mk(60).epochRows({ all: async () => [{ sid: 'x', minutes: 59, device: 'd', account: null, wallet: null, flags: '' }] }, 'd');
  assert.equal(out[0].minutes, 59);
});

test('walletBlock: no tag ok; at walletMax refused', async () => {
  const f = mk();
  assert.equal(await f.walletBlock({}, { id: 's' }, null), null);
  assert.equal(await f.walletBlock({ get: async () => ({ c: 2 }) }, { id: 's' }, 't'), null);
  assert.equal(await f.walletBlock({ get: async () => ({ c: 3 }) }, { id: 's' }, 't'), 'wallet_in_use');
});

test('adBlock: flags, view cap and click needs a view', async () => {
  const f = mk();
  const db = (sess, ads) => ({ get: async (q) => (q.includes('FROM sessions WHERE id') && !q.includes('flags LIKE') ? sess : q.includes('member_ads') ? ads : null) });
  const ok = { device_hash: 'h', account: null, flags: '' };
  assert.equal(await f.adBlock(db({ ...ok, flags: 'shared_token' }, null), { id: 's' }, 'view', 'd'), 'under_review');
  assert.equal(await f.adBlock(db(ok, { views: 60, clicks: 0 }), { id: 's' }, 'view', 'd'), 'ad_limit');
  assert.equal(await f.adBlock(db(ok, { views: 5, clicks: 5 }), { id: 's' }, 'click', 'd'), 'ad_limit');
  assert.equal(await f.adBlock(db(ok, null), { id: 's' }, 'click', 'd'), 'ad_limit');
  assert.equal(await f.adBlock(db(ok, { views: 5, clicks: 1 }), { id: 's' }, 'click', 'd'), null);
});

test('observe: binds device, flags a different one, ignores malformed ids', async () => {
  const f = mk();
  const runs = [];
  const db = { run: async (...a) => { runs.push(a); return { changes: 1 }; } };
  const req = (h) => ({ header: (k) => h[k] });
  const s = { id: 's1' };
  await f.observe(db, req({ 'x-veil-device': 'A'.repeat(20), 'x-veil-platform': 'android' }), s);
  assert.ok(s.device_hash); assert.match(runs[0][0], /SET device_hash/);
  await f.observe(db, req({ 'x-veil-device': 'B'.repeat(20) }), s);
  assert.match(runs[1][0], /flags/); assert.equal(runs[1][1], 'shared_token');
  const n = runs.length;
  await f.observe(db, req({ 'x-veil-device': 'bad id!' }), s);
  assert.equal(runs.length, n);
});
