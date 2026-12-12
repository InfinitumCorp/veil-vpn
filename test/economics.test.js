// Reward math guards (shared/economics.js) and the day validator used by admin and pool routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, memberShare, tierOf, TIERS, REF_PRICE } from '../shared/economics.js';
import { isDay } from '../control/core.js';

test('memberShare pays by minutes and the tier boost', () => {
  const m = memberShare({ poolUsd: 50, myMinutes: 30, totalMinutes: 120, boost: 1.5, price: REF_PRICE });
  assert.equal(m.weight, 0.25);
  assert.equal(m.usd, 12.5);
  assert.ok(Math.abs(m.veil - 1875) < 1e-9);
});

test('memberShare never returns NaN, Infinity, negatives or more than the pool', () => {
  const zero = { usd: 0, veil: 0, weight: 0 };
  const base = { poolUsd: 50, myMinutes: 30, totalMinutes: 120, boost: 1, price: REF_PRICE };
  for (const bad of [{ totalMinutes: 0 }, { myMinutes: 0 }, { myMinutes: -5 }, { totalMinutes: -1 },
    { myMinutes: NaN }, { totalMinutes: Infinity }, { price: 0 }, { price: -1 }, { price: NaN }]) {
    assert.deepEqual(memberShare({ ...base, ...bad }), zero, JSON.stringify(bad));
  }
  const over = memberShare({ ...base, myMinutes: 500 });
  assert.equal(over.weight, 1); assert.equal(over.usd, 50);
  for (const poolUsd of [-10, NaN, Infinity]) {
    const r = memberShare({ ...base, poolUsd });
    assert.equal(r.usd, 0); assert.equal(r.veil, 0);
  }
  assert.equal(memberShare({ ...base, boost: -2 }).veil, 0);
});

test('split treats bad revenue or member counts as zero', () => {
  for (const rev of [-100, NaN, Infinity, -Infinity]) {
    const s = split(10, rev);
    assert.ok(Object.values(s.usd).every((v) => v === 0), String(rev));
  }
  assert.equal(split(NaN, 100).tier, 'Launch');
  assert.equal(split(-5, 100).tier, 'Launch');
  assert.equal(tierOf(TIERS[3][1]).at(0), 'Mass');
});

test('isDay accepts only real calendar days', () => {
  for (const d of ['2026-12-12', '2024-02-29', '2000-01-01']) assert.ok(isDay(d), d);
  for (const d of ['2026-13-01', '2026-02-30', '2025-02-29', '2026-00-10', '2026-12-32', '2026-1-1',
    ' 2026-12-12', '2026-12-12T00:00', '', null, undefined, 20261212, ['2026-12-12']]) assert.ok(!isDay(d), String(d));
});
