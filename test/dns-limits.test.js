// The node's DNS filter limits what one tunnel client, and all of them together, can keep waiting.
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
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const udp = async (port, host) => { const s = dgram.createSocket('udp4'); await new Promise((r) => s.bind(port, host, r)); return s; };
const options = { list: () => new Set(['ads.example']), counter: createCounter(), allows: () => false };

test('dns filter (UDP): waiting queries are limited per client and in total, and places come back', async () => {
  const waiting = [];   // queries the upstream has received and not yet answered
  const upstream = await udp(19374, '127.0.0.1');
  upstream.on('message', (msg, from) => waiting.push({ msg, from }));
  const filter = await startDnsFilter({ ...options, listen: '127.0.0.1:19373', upstream: '127.0.0.1:19374', limits: { perClient: 3, total: 5 } });
  const a = await udp(0, '127.0.0.2'), b = await udp(0, '127.0.0.3');
  const got = [];
  a.on('message', (m) => got.push(m));
  const ask = (s, id, name = `n${id}.example.org`) => s.send(query(id, name), 19373, '127.0.0.1');
  try {
    for (let i = 0; i < 10; i++) ask(a, i);
    await pause();
    assert.equal(waiting.length, 3);
    // A blocked name needs no upstream, so it is still answered.
    ask(a, 50, 'ads.example');
    await pause();
    assert.equal(got.length, 1);
    // Another client still gets through, up to the total.
    for (let i = 100; i < 110; i++) ask(b, i);
    await pause();
    assert.equal(waiting.length, 5);
    // Answers free the places.
    for (const { msg, from } of waiting.splice(0)) upstream.send(Buffer.concat([Buffer.from([msg[0], msg[1], msg[2] | 0x80]), msg.subarray(3)]), from.port, from.address);   // a real response has the QR bit
    await pause();
    for (let i = 200; i < 210; i++) ask(a, i);
    await pause();
    assert.equal(waiting.length, 3);
  } finally {
    a.close(); b.close(); filter.close(); upstream.close();
  }
});

test('dns filter: the node\'s own address (Xray, asking for all its users) has its own limit', async () => {
  const waiting = [];
  const upstream = await udp(19378, '127.0.0.1');
  upstream.on('message', (msg) => waiting.push(msg));
  const filter = await startDnsFilter({ ...options, listen: '127.0.0.1:19377', upstream: '127.0.0.1:19378', limits: { perClient: 3, own: 6, total: 8 } });
  const node = await udp(0, '127.0.0.1'), client = await udp(0, '127.0.0.2');
  const ask = (s, id) => s.send(query(id, `n${id}.example.org`), 19377, '127.0.0.1');
  try {
    for (let i = 0; i < 10; i++) ask(node, i);
    await pause();
    assert.equal(waiting.length, 6);
    // It cannot take the whole table: a tunnel client still gets the places left under the total.
    for (let i = 100; i < 110; i++) ask(client, i);
    await pause();
    assert.equal(waiting.length, 8);
  } finally {
    node.close(); client.close(); filter.close(); upstream.close();
  }
});

test('dns filter (TCP): connections per client are limited, and the query limit spans connections', async () => {
  let opened = 0; const held = [];
  const upstream = net.createServer((s) => { opened++; held.push(s); s.on('error', () => {}); });
  await new Promise((r) => upstream.listen(19376, '127.0.0.1', r));
  const filter = await startDnsFilter({ ...options, listen: '127.0.0.1:19375', upstream: '127.0.0.1:19376', limits: { perClient: 3, tcpPerClient: 2 } });
  const clients = [];
  const connect = async () => {
    // From another address than the filter's own, as a tunnel client is.
    const s = net.connect({ port: 19375, host: '127.0.0.1', localAddress: '127.0.0.2' });
    s.closedByFilter = false;
    s.on('error', () => {}); s.on('close', () => { s.closedByFilter = true; });
    clients.push(s);
    await new Promise((r) => s.once('connect', r));
    await pause(50);
    return s;
  };
  try {
    const one = await connect(), two = await connect(), three = await connect();
    assert.deepEqual([one, two, three].map((s) => s.closedByFilter), [false, false, true]);
    one.write(Buffer.concat([1, 2].map((i) => framed(query(i, `a${i}.example.org`)))));
    await pause();
    two.write(Buffer.concat([3, 4].map((i) => framed(query(i, `b${i}.example.org`)))));
    await pause();
    assert.equal(opened, 3);
    assert.equal(two.closedByFilter, true);
    // The closed connection's place is free again.
    assert.equal((await connect()).closedByFilter, false);
  } finally {
    for (const s of [...clients, ...held]) s.destroy();
    filter.close(); upstream.close();
  }
});
