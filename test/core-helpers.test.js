import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDay, day, parseBody, HttpError, MAX_BODY_BYTES } from '../control/core.js';

test('isDay accepts only real calendar days', () => {
  for (const d of ['2026-12-31', '2028-02-29', '2027-01-02']) assert.equal(isDay(d), true, d);
  for (const d of ['2026-13-45', '2027-02-30', '2027-2-3', '2027-01-02T00:00', '', null, 20270102, undefined, ' 2027-01-02'])
    assert.equal(isDay(d), false, String(d));
});

test('day formats a timestamp as a UTC date', () => {
  assert.equal(day(Date.UTC(2027, 0, 2, 23, 59)), '2027-01-02');
  assert.equal(isDay(day()), true);
});

test('parseBody handles empty, object, non-object and bad JSON', () => {
  assert.deepEqual(parseBody(''), {});
  assert.deepEqual(parseBody('{"a":1}'), { a: 1 });
  assert.deepEqual(parseBody('5'), {});
  assert.deepEqual(parseBody('null'), {});
  assert.throws(() => parseBody('{bad'), (e) => e instanceof HttpError && e.code === 400);
  assert.throws(() => parseBody('x'.repeat(MAX_BODY_BYTES + 1)), (e) => e instanceof HttpError && e.code === 413);
});
