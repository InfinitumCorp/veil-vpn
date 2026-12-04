import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUsableLatency, rankServers, pickDefaultServer } from '../shared/server-rank.js';

const S = (id) => ({ id, name: id.toUpperCase() });

test('usable latency is a finite non-negative number only', () => {
  assert.equal(isUsableLatency(0), true);
  assert.equal(isUsableLatency(42.5), true);
  assert.equal(isUsableLatency(-1), false);
  assert.equal(isUsableLatency(NaN), false);
  assert.equal(isUsableLatency(Infinity), false);
  assert.equal(isUsableLatency(null), false);
  assert.equal(isUsableLatency(undefined), false);
  assert.equal(isUsableLatency('12'), false);
});

test('ranks measured servers fastest first, unmeasured last in their original order', () => {
  const servers = [S('ams'), S('fra'), S('lon'), S('nyc'), S('sgp')];
  const ranked = rankServers(servers, { ams: 80, fra: 30, nyc: null, lon: 55, sgp: undefined });
  assert.deepEqual(ranked.map((s) => s.id), ['fra', 'lon', 'ams', 'nyc', 'sgp']);
});

test('ties keep the original order, and the input array is not reordered', () => {
  const servers = [S('a'), S('b'), S('c')];
  const snapshot = servers.map((s) => s.id);
  const ranked = rankServers(servers, { a: 50, b: 50, c: 50 });
  assert.deepEqual(ranked.map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(servers.map((s) => s.id), snapshot);
});

test('accepts a Map of measurements and treats bad values as unmeasured', () => {
  const servers = [S('x'), S('y'), S('z')];
  const ranked = rankServers(servers, new Map([['x', -5], ['y', 120], ['z', 10]]));
  assert.deepEqual(ranked.map((s) => s.id), ['z', 'y', 'x']);
});

test('no measurements or a non-array list gives the original order or an empty list', () => {
  const servers = [S('p'), S('q')];
  assert.deepEqual(rankServers(servers, undefined).map((s) => s.id), ['p', 'q']);
  assert.deepEqual(rankServers(null, {}), []);
});

test('default server: the last connected server wins while it is still listed', () => {
  const servers = [S('ams'), S('fra')];
  assert.equal(pickDefaultServer(servers, { fra: 5, ams: 90 }, 'ams').id, 'ams');
  // A last server that has left the list falls back to the fastest measured one.
  assert.equal(pickDefaultServer(servers, { fra: 5, ams: 90 }, 'gone').id, 'fra');
});

test('default server: fastest measured, then first listed; empty list gives null', () => {
  assert.equal(pickDefaultServer([S('ams'), S('fra')], { ams: 70, fra: 20 }).id, 'fra');
  assert.equal(pickDefaultServer([S('ams'), S('fra')], {}).id, 'ams');
  assert.equal(pickDefaultServer([], {}), null);
  assert.equal(pickDefaultServer(undefined, undefined), null);
});
