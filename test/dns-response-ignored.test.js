// The DNS filter only answers queries. A packet with the response bit set is dropped, so two filters
// (or a filter and a forged source) cannot keep answering each other's NXDOMAIN replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { startDnsFilter, createCounter } from '../node/blocker.js';

const packet = (flags) => Buffer.concat([
  Buffer.from([0, 9, flags >> 8, flags & 255, 0, 1, 0, 0, 0, 0, 0, 0]),
  Buffer.from([3, 97, 100, 115, 7, 101, 120, 97, 109, 112, 108, 101, 0, 0, 1, 0, 1]),   // ads.example A IN
]);

test('dns filter: a query is answered, a response packet gets no reply (UDP and TCP)', async () => {
  const counter = createCounter();
  const filter = await startDnsFilter({ listen: '127.0.0.1:19367', upstream: '127.0.0.1:19368', list: () => new Set(['ads.example']), counter, allows: () => false });
  const udp = dgram.createSocket('udp4');
  try {
    const ask = (msg) => new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 300);
      udp.once('message', (m) => { clearTimeout(t); resolve(m); });
      udp.send(msg, 19367, '127.0.0.1');
    });
    const answer = await ask(packet(0x0100));
    assert.ok(answer, 'query answered');
    assert.equal(answer[3] & 0x0f, 3);
    assert.equal(await ask(packet(0x8183)), null, 'response packet ignored');
    assert.equal(counter.total(), 1);

    const tcpGot = await new Promise((resolve) => {
      const s = net.connect(19367, '127.0.0.1', () => { const m = packet(0x8183); s.write(Buffer.concat([Buffer.from([m.length >> 8, m.length & 255]), m])); });
      const t = setTimeout(() => { s.destroy(); resolve(false); }, 300);
      s.once('data', () => { clearTimeout(t); s.destroy(); resolve(true); }); s.on('error', () => {});
    });
    assert.equal(tcpGot, false);
    assert.equal(counter.total(), 1);
  } finally { udp.close(); filter.close(); }
});
