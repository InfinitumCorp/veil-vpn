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

// Replies the client has not taken are held in the node's memory, so while they pile up the filter
// has to stop reading further queries.
test('dns filter (TCP): a client that does not read its replies is not read from either; none are lost', async () => {
  const counter = createCounter();
  const filter = await startDnsFilter({ listen: '127.0.0.1:19365', upstream: '127.0.0.1:19366', list: () => new Set(['ads.example']), counter, allows: () => false });
  const name = `${Array(3).fill('a'.repeat(63)).join('.')}.ads.example`;   // a long name: long replies
  const one = framed(query(7, name));
  const perWrite = 4000, writes = 40, sent = perWrite * writes;            // about 40 MB each way
  const s = net.connect(19365, '127.0.0.1');
  try {
    await new Promise((r, j) => { s.once('connect', r); s.once('error', j); });
    const block = Buffer.concat(Array(perWrite).fill(one));
    for (let i = 0; i < writes; i++) s.write(block);                        // and nothing is read yet
    await new Promise((r) => setTimeout(r, 1500));
    const answered = counter.total();
    assert.ok(answered < sent / 2, `answered ${answered} of ${sent} while the client read nothing`);

    // Once the client reads, the rest is answered: an NXDOMAIN reply here is as long as its query.
    let got = 0;
    await new Promise((resolve, reject) => {
      s.on('data', (d) => { got += d.length; if (got >= sent * one.length) resolve(); });
      s.on('close', () => reject(new Error(`closed after ${got} bytes`)));
      s.on('error', reject);
    });
    assert.equal(got, sent * one.length);
    assert.equal(counter.total(), sent);
  } finally {
    s.destroy(); filter.close();
  }
});
