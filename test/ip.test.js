import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkOf, ipv6Groups } from '../shared/ip.js';

test('IPv4 networks are the /24, also when written as IPv4-mapped IPv6', () => {
  assert.equal(networkOf('203.0.113.7'), '203.0.113');
  assert.equal(networkOf('::ffff:203.0.113.9'), '203.0.113');
  assert.equal(networkOf('::ffff:cb00:7109'), '203.0.113');
});

test('one IPv6 /48 gives one network however its addresses are written', () => {
  const same = ['2001:db8::1', '2001:db8::ffff:2', '2001:0DB8:0000:0001::5', '2001:db8:0:9:a:b:c:d', '2001:db8::1%eth0'];
  assert.deepEqual([...new Set(same.map((ip) => networkOf(ip)))], ['2001:db8:0']);
  assert.notEqual(networkOf('2001:db8:1::1'), '2001:db8:0');
  assert.equal(networkOf('::1'), networkOf('::2'));
});

test('a /64 keeps different subnets apart and joins the hosts inside one', () => {
  assert.equal(networkOf('2001:db8:1:2::1', 4), networkOf('2001:db8:1:2:ffff:ffff:ffff:ffff', 4));
  assert.notEqual(networkOf('2001:db8:1:2::1', 4), networkOf('2001:db8:1:3::1', 4));
});

test('anything else is left as it came', () => {
  assert.equal(networkOf(''), '');
  assert.equal(networkOf('not:an:address'), 'not:an:address');
  assert.equal(ipv6Groups('1::2::3'), null);
});
