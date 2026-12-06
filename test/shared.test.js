// Unit tests for shared/token.js, shared/economics.js and the epoch-cap logic in control/fraud.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, verify } from '../shared/token.js';
import { split, tierOf, memberShare, TIERS, MAX_DAY, RATE_PER_MIN, MAX_MIN } from '../shared/economics.js';
import { createFraud } from '../control/fraud.js';

test('token: round trip, expiry, tampering, wrong secret, oversize', () => {
  const t = sign({ exp: Date.now() + 60_000, sid: 'a' }, 's3cret');
  assert.equal(verify(t, 's3cret').sid, 'a');
  assert.equal(verify(t, 'other'), null);
  assert.equal(verify(t, 's3cret', Date.now() + 120_000), null);
  const [b, m] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ exp: Date.now() + 9e9, sid: 'x' })).toString('base64url');
  assert.equal(verify(`${forged}.${m}`, 's3cret'), null);
  assert.equal(verify(`${b}.`, 's3cret'), null);
  assert.equal(verify(null, 's3cret'), null);
  assert.equal(verify('x'.repeat(2000), 's3cret'), null);
  assert.equal(verify(sign({ sid: 'noexp' }, 's3cret'), 's3cret'), null);
});

test('economics: tier splits always add to 100%', () => {
  for (const t of TIERS) assert.equal(t[2] + t[3] + t[4] + t[5] + t[6], 100);
  assert.equal(MAX_DAY, RATE_PER_MIN * MAX_MIN);
  assert.equal(tierOf(0)[0], 'Launch');
  assert.equal(tierOf(100_000)[0], 'Growth');
  assert.equal(tierOf(99_999)[0], 'Launch');
  assert.equal(tierOf(50_000_000)[0], 'Mass');
  const s = split(1_000_000, 1000);
  assert.equal(s.tier, 'Network');
  assert.equal(Object.values(s.usd).reduce((a, b) => a + b, 0), 1000);
});

test('economics: memberShare handles empty pools and applies the boost', () => {
  assert.deepEqual(memberShare({ poolUsd: 10, myMinutes: 0, totalMinutes: 10, boost: 1 }), { usd: 0, veil: 0, weight: 0 });
  assert.deepEqual(memberShare({ poolUsd: 10, myMinutes: 5, totalMinutes: 0, boost: 1 }), { usd: 0, veil: 0, weight: 0 });
  const r = memberShare({ poolUsd: 10, myMinutes: 50, totalMinutes: 100, boost: 2, price: 0.01 });
  assert.equal(r.usd, 5); assert.equal(r.veil, 1000); assert.equal(r.weight, 0.5);
});

test('fraud.epochRows: caps shared device/account/wallet minutes and holds flagged sessions', async () => {
  const rows = [
    { sid: 'a', minutes: 200, device: 'd1', account: null, wallet: null, flags: '' },
    { sid: 'b', minutes: 200, device: 'd1', account: null, wallet: null, flags: '' },
    { sid: 'c', minutes: 100, device: 'd2', account: null, wallet: 'w', flags: 'banned' },
    { sid: 'd', minutes: 100, device: 'd3', account: null, wallet: 'w', flags: '' },
    { sid: 'e', minutes: 50, device: 'd4', account: null, wallet: null, flags: 'other' },
  ];
  const fraud = createFraud({ secret: 'x', maxMinutes: 240, env: (_k, d) => d });
  const out = await fraud.epochRows({ all: async () => rows }, '2026-12-06');
  const by = Object.fromEntries(out.map((r) => [r.sid, r]));
  assert.equal(by.a.minutes + by.b.minutes <= 240, true);
  assert.equal(by.c.held, true);
  assert.equal(by.d.held, false);
  assert.equal(by.e.held, false);
  assert.equal(by.e.minutes, 50);
  assert.equal(by.c.minutes + by.d.minutes, 200);
});
