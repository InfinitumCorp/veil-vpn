// DNS over TCP: only a response with the query's id is relayed to the client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startDnsFilter, createCounter } from '../node/blocker.js';

const query = Buffer.concat([
  Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  Buffer.from([3, 119, 119, 119, 7, 101, 120, 97, 109, 112, 108, 101, 0, 0, 1, 0, 1]),
]);
const framed = (m) => Buffer.concat([Buffer.from([m.length >> 8, m.length & 255]), m]);

async function ask(mutate) {
  const upstream = net.createServer((s) => {
    s.on('error', () => {});
    s.once('data', (d) => {
      const m = Buffer.from(d.subarray(2));
      mutate(m);
      s.write(framed(m));
    });
  });
  await new Promise((r) => upstream.listen(19381, '127.0.0.1', r));
  const filter = await startDnsFilter({ listen: '127.0.0.1:19380', upstream: '127.0.0.1:19381', list: () => new Set(), counter: createCounter(), allows: () => false });
  const c = net.connect(19380, '127.0.0.1');
  c.on('error', () => {});
  const chunks = [];
  c.on('data', (d) => chunks.push(d));
  c.write(framed(query));
  await new Promise((r) => setTimeout(r, 300));
  c.destroy(); filter.close(); upstream.close();
  return Buffer.concat(chunks);
}

test('dns filter (TCP): a reply with the right id and response bit is relayed', async () => {
  const got = await ask((m) => { m[2] |= 0x80; });
  assert.equal(got.length, 2 + query.length);
  assert.equal(got[2], 0x12); assert.equal(got[3], 0x34);
});

test('dns filter (TCP): a wrong-id reply or a non-response is not relayed', async () => {
  assert.equal((await ask((m) => { m[2] |= 0x80; m[1] ^= 0xff; })).length, 0);
  assert.equal((await ask(() => {})).length, 0);
});
