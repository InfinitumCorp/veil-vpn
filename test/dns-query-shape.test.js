// Blocked-name NXDOMAIN is only built for a standard query with exactly one question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryName } from '../node/blocker.js';

const q = (flags, qd) => Buffer.concat([Buffer.from([0, 7, flags >> 8, flags & 255, 0, qd, 0, 0, 0, 0, 0, 0]), Buffer.from([3, 97, 98, 99, 0, 0, 1, 0, 1])]);

test('queryName: standard single-question query is read', () => {
  assert.equal(queryName(q(0x0100, 1)), 'abc');
});
test('queryName: non-zero opcode (UPDATE/NOTIFY) is not read', () => {
  assert.equal(queryName(q(0x2800, 1)), null);
  assert.equal(queryName(q(0x2000, 1)), null);
});
test('queryName: qdcount other than 1 is not read', () => {
  assert.equal(queryName(q(0x0100, 0)), null);
  assert.equal(queryName(q(0x0100, 2)), null);
});
