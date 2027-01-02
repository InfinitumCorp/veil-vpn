// Geo helpers: normalizeHost and parseIp edge cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHost, parseIp } from '../node/geo.js';

test('normalizeHost trims, lowercases, strips trailing dot and brackets', () => {
  assert.equal(normalizeHost('  Example.COM. '), 'example.com');
  assert.equal(normalizeHost('[::1]'), '::1');
  assert.equal(normalizeHost(null), '');
  assert.equal(normalizeHost(undefined), '');
});

test('parseIp parses IPv4 and rejects malformed input', () => {
  assert.deepEqual([...parseIp('1.2.3.4').v4], [1, 2, 3, 4]);
  assert.equal(parseIp('1.2.3.256'), null);
  assert.equal(parseIp('1.2.3'), null);
  assert.equal(parseIp('not-an-ip'), null);
  assert.equal(parseIp(''), null);
});

test('parseIp parses IPv6 forms and maps IPv4-mapped addresses to v4', () => {
  const lo = parseIp('::1');
  assert.equal(lo.v4, null);
  assert.equal(lo.v6[15], 1);
  assert.deepEqual([...parseIp('[::ffff:1.2.3.4]').v4], [1, 2, 3, 4]);
  assert.deepEqual([...parseIp('::ffff:102:304').v4], [1, 2, 3, 4]);
  assert.deepEqual([...parseIp('0:0:0:0:0:ffff:1.2.3.4').v4], [1, 2, 3, 4]);
  assert.equal(parseIp('2001:db8::1').v4, null);
  assert.equal(parseIp('1::2::3'), null);
});
