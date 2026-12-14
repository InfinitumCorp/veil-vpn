import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkOf, ipv6Groups, forwardedIp } from '../shared/ip.js';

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

test('the forwarded client address is the one our own proxies appended', () => {
  const header = '192.0.2.1, 203.0.113.5, 198.51.100.2';
  assert.equal(forwardedIp(header, 1), '198.51.100.2');
  assert.equal(forwardedIp(header, 2), '203.0.113.5');
  assert.equal(forwardedIp('203.0.113.5', 1), '203.0.113.5');
  // No proxy to trust, a header shorter than the chain, or none: the caller uses the socket address.
  for (const [h, hops] of [[header, 0], [header, NaN], [header, 4], [undefined, 1], ['', 1]]) assert.equal(forwardedIp(h, hops), '');
});
