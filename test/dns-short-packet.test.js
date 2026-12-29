// A UDP packet shorter than a DNS header is dropped, not forwarded to the node's resolver
// (it would hold a socket and a query slot for 4 s each). A real query still goes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { startDnsFilter, createCounter } from '../node/blocker.js';

test('dns filter: UDP packets under 12 bytes never reach the resolver', async () => {
  const seen = [];
  const resolver = dgram.createSocket('udp4');
  resolver.on('message', (m) => seen.push(m.length));
  await new Promise((r) => resolver.bind(19371, '127.0.0.1', r));
  const filter = await startDnsFilter({ listen: '127.0.0.1:19370', upstream: '127.0.0.1:19371', list: () => new Set(), counter: createCounter(), allows: () => false });
  const udp = dgram.createSocket('udp4');
  try {
    for (const n of [1, 2, 5, 11]) udp.send(Buffer.alloc(n, 1), 19370, '127.0.0.1');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(seen, [], 'short packets dropped');
    const q = Buffer.concat([Buffer.from([0, 9, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), Buffer.from([3, 97, 98, 99, 0, 0, 1, 0, 1])]);
    udp.send(q, 19370, '127.0.0.1');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(seen, [q.length], 'real query forwarded');
  } finally { udp.close(); filter.close(); resolver.close(); }
});
