// A reply is passed to the client only if it comes from the resolver and answers that query (same id).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { startDnsFilter, createCounter } from '../node/blocker.js';

const query = Buffer.concat([
  Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  Buffer.from([3, 119, 119, 119, 7, 101, 120, 97, 109, 112, 108, 101, 0, 0, 1, 0, 1]),
]);

test('dns filter (UDP): a forged or mismatched reply is not relayed; the real one is', async () => {
  const resolver = dgram.createSocket('udp4');
  const client = dgram.createSocket('udp4');
  await new Promise((r) => resolver.bind(19371, '127.0.0.1', r));
  const filter = await startDnsFilter({ listen: '127.0.0.1:19370', upstream: '127.0.0.1:19371', list: () => new Set(), counter: createCounter(), allows: () => false });
  const forger = dgram.createSocket('udp4');
  try {
    const got = [];
    client.on('message', (m) => got.push(Buffer.from(m)));
    resolver.on('message', (msg, from) => {
      const good = Buffer.from(msg); good[2] |= 0x80;
      const wrongId = Buffer.from(good); wrongId[1] ^= 0xff;
      const notResponse = Buffer.from(msg);
      forger.send(good, from.port, '127.0.0.1');            // right content, wrong source port
      resolver.send(wrongId, from.port, from.address);      // wrong id
      resolver.send(notResponse, from.port, from.address);  // not a response
      setTimeout(() => resolver.send(good, from.port, from.address), 50);
    });
    client.send(query, 19370, '127.0.0.1');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(got.length, 1);
    assert.equal(got[0][0], 0x12); assert.equal(got[0][1], 0x34); assert.ok(got[0][2] & 0x80);
  } finally { forger.close(); client.close(); resolver.close(); filter.close(); }
});
