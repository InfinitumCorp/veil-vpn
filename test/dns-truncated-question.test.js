// A query cut off before QTYPE/QCLASS is not answered with a malformed NXDOMAIN of our own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryName, nxdomain } from '../node/blocker.js';

const head = Buffer.from([0, 7, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
const name = Buffer.from([3, 97, 98, 99, 0]);

test('queryName: needs QTYPE and QCLASS after the name', () => {
  assert.equal(queryName(Buffer.concat([head, name, Buffer.from([0, 1, 0, 1])])), 'abc');
  assert.equal(queryName(Buffer.concat([head, name, Buffer.from([0, 1, 0])])), null);
  assert.equal(queryName(Buffer.concat([head, name])), null);
  assert.equal(nxdomain(Buffer.concat([head, name, Buffer.from([0, 1, 0, 1])])).length, head.length + name.length + 4);
});
