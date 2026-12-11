// The access token is the key for per-token limits (node tunnels, one ad view per ticket), so one
// token must have exactly one accepted spelling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, verify } from '../shared/token.js';

const SECRET = 'test-token-secret-0123456789abcdef';

test('a signed token verifies', () => {
  const t = sign({ sid: 'abc', exp: Date.now() + 60_000 }, SECRET);
  assert.equal(verify(t, SECRET).sid, 'abc');
});

test('a token with extra segments is refused, so a suffix cannot make a new token', () => {
  const t = sign({ sid: 'abc', exp: Date.now() + 60_000 }, SECRET);
  for (const v of [`${t}.`, `${t}.1`, `${t}.x.y`]) assert.equal(verify(v, SECRET), null, v);
});

test('expired, tampered and non-object tokens are refused', () => {
  assert.equal(verify(sign({ exp: Date.now() - 1 }, SECRET), SECRET), null);
  const t = sign({ exp: Date.now() + 60_000 }, SECRET);
  assert.equal(verify(`${t.split('.')[0]}x.${t.split('.')[1]}`, SECRET), null);
  assert.equal(verify(sign(null, SECRET), SECRET), null);
  assert.equal(verify(123, SECRET), null);
});
