// DNS over TCP on the node's filter: a client cannot make it open upstream connections without limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dgram from 'node:dgram';
import { startDnsFilter, createCounter } from '../node/blocker.js';

const query = (id, name) => Buffer.concat([
  Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  ...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])),
  Buffer.from([0, 0, 1, 0, 1]),
]);
const framed = (m) => Buffer.concat([Buffer.from([m.length >> 8, m.length & 255]), m]);

test('dns filter (TCP): empty frames open no upstream connection; too many at once closes the client', async () => {
  let opened = 0; const held = [];
  // An upstream that never answers, so every forwarded query stays in flight.
  const upstream = net.createServer((s) => { opened++; held.push(s); s.on('error', () => {}); });
  await new Promise((r) => upstream.listen(19364, '127.0.0.1', r));
  const udpUp = dgram.createSocket('udp4'); await new Promise((r) => udpUp.bind(19364, '127.0.0.1', r));
  const filter = await startDnsFilter({ listen: '127.0.0.1:19363', upstream: '127.0.0.1:19364', list: () => new Set(['ads.example']), counter: createCounter(), allows: () => false });
  try {
    // A thousand zero-length frames, then a blocked name: answered by the filter, nothing sent upstream.
    const reply = await new Promise((resolve, reject) => {
      const s = net.connect(19363, '127.0.0.1', () => s.write(Buffer.concat([Buffer.alloc(2000), framed(query(5, 'ads.example'))])));
      s.once('data', (d) => { s.destroy(); resolve(d); }); s.on('error', reject);
    });
    assert.equal(reply[2 + 3] & 0x0f, 3);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(opened, 0);

    // Forty forwarded queries in one write: the client is cut off after the in-flight limit.
    const closed = await new Promise((resolve) => {
      const s = net.connect(19363, '127.0.0.1', () => s.write(Buffer.concat(Array.from({ length: 40 }, (_, i) => framed(query(i, `n${i}.example.org`))))));
      s.on('close', () => resolve(true)); s.on('error', () => {});
    });
    assert.equal(closed, true);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(opened <= 16, `opened ${opened}`);
  } finally {
    filter.close(); for (const s of held) s.destroy(); upstream.close(); udpUp.close();
  }
});
