import test from 'node:test';
import assert from 'node:assert/strict';
import { isBlocked, queryName, nxdomain, createCounter } from '../node/blocker.js';

function query(name, flags = 0x0100) {
  const parts = name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  const hdr = Buffer.alloc(12); hdr.writeUInt16BE(0xabcd, 0); hdr.writeUInt16BE(flags, 2); hdr.writeUInt16BE(1, 4);
  return Buffer.concat([hdr, ...parts, Buffer.from([0, 0, 1, 0, 1])]);
}

test('isBlocked matches listed names and their subdomains only', () => {
  const set = new Set(['tracker.com']);
  assert.equal(isBlocked(set, 'tracker.com'), true);
  assert.equal(isBlocked(set, 'ADS.Tracker.com.'), true);
  assert.equal(isBlocked(set, 'nottracker.com'), false);
  assert.equal(isBlocked(set, 'com'), false);
});

test('queryName parses and rejects malformed packets', () => {
  assert.equal(queryName(query('ads.example.com')), 'ads.example.com');
  assert.equal(queryName(Buffer.alloc(5)), null);
  const bad = query('example.com'); bad[12] = 200;
  assert.equal(queryName(bad), null);
});

test('nxdomain keeps id and question, sets RCODE 3 and no answers', () => {
  const q = query('ads.example.com');
  const r = nxdomain(q);
  assert.equal(r.readUInt16BE(0), 0xabcd);
  assert.equal(r[2] & 0x80, 0x80);
  assert.equal(r[3] & 0x0f, 3);
  assert.equal(r.readUInt16BE(4), 1);
  assert.equal(r.readUInt16BE(6), 0);
  assert.equal(r.length, q.length);
});

test('counter counts per key', () => {
  const c = createCounter();
  c.add('a'); c.add('a'); c.add('b');
  assert.equal(c.get('a'), 2);
  assert.equal(c.total(), 3);
});
