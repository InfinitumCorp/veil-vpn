// The browser proxy must not be a way into the node itself: a connection to one of its own public
// addresses goes over loopback, past the firewall that keeps the agent port for the control server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sign } from '../shared/token.js';

const SECRET = 'test-token-secret-0123456789abcdef';
// 192.0.32.10 and 2001:500:88::10 stand in for the node's public addresses; nothing is sent to them.
Object.assign(process.env, {
  TOKEN_SECRET: SECRET, AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'self-test',
  PROXY_PORT: '19810', AGENT_PORT: '19811', HOOK_PORT: '19812', WG_DRY_RUN: '1', ALLOW_PRIVATE: '',
  SELF_ADDRESSES: '192.0.32.10, 2001:500:88::10',
});

let servers, node;
before(async () => { node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } });

const auth = `Basic ${Buffer.from(`veil:${sign({ sid: 's1', node: 'self-test', exp: Date.now() + 60_000 }, SECRET)}`).toString('base64')}`;
const status = (head) => new Promise((resolve, reject) => {
  const c = net.connect(19810, '127.0.0.1', () => c.write(`${head}\r\nProxy-Authorization: ${auth}\r\n\r\n`));
  c.once('data', (d) => { c.destroy(); resolve(Number(String(d).split(' ')[1])); });
  c.once('error', reject);
  c.setTimeout(2000, () => { c.destroy(); resolve(0); });
});

test('the proxy refuses the node\'s own public address, except on the web ports', async () => {
  for (const dest of ['192.0.32.10:9101', '192.0.32.10:22', '[2001:500:88:0::10]:9101', '[::ffff:192.0.32.10]:9101']) {
    assert.equal(await status(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}`), 403, dest);
  }
  assert.equal(await status('GET http://192.0.32.10:9101/health HTTP/1.1\r\nHost: 192.0.32.10:9101'), 403);
});

// Both used to get through: an empty host connected to localhost (here the agent port, 19811), and a
// port that is not a whole number threw outside any handler, which stops the node.
test('the proxy refuses a target with no host or a port that is not a whole number', async () => {
  for (const dest of [':19811', '[]:19811', '192.0.32.10:80.5', '1.1.1.1:443.5']) {
    assert.equal(await status(`CONNECT ${dest} HTTP/1.1\r\nHost: x`), 403, dest);
  }
});

test('own addresses are read from the network interfaces, in any spelling', () => {
  const interfaces = { eth0: [{ address: '203.0.114.7' }, { address: '2a01:4f8::1' }] };
  for (const ip of ['203.0.114.7', '::ffff:203.0.114.7', '2a01:4f8:0:0:0:0:0:1', '2A01:04F8::0001', '192.0.32.10']) assert.ok(node.isOwnAddress(ip, interfaces), ip);
  for (const ip of ['203.0.114.8', '2a01:4f8::2', '1.1.1.1']) assert.ok(!node.isOwnAddress(ip, interfaces), ip);
});
