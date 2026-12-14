// A finished proxy connection must not stay open for as long as the client likes. Each client here
// never closes its side; the node has to drop the socket itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sign } from '../shared/token.js';

const SECRET = 'test-token-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: SECRET, AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'close-test',
  PROXY_PORT: '19820', AGENT_PORT: '19821', HOOK_PORT: '19822', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1',
  CLOSE_LINGER_MS: '200',
});

let servers, proxy, site;
before(async () => {
  site = net.createServer((s) => s.end('bye'));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const node = await import('../node/node.js');
  servers = await node.start();
  [, proxy] = servers;
});
after(() => { site.close(); for (const s of servers) { s.close(); s.closeAllConnections?.(); } });

const auth = `Proxy-Authorization: Basic ${Buffer.from(`veil:${sign({ sid: 's1', node: 'close-test', exp: Date.now() + 60_000 }, SECRET)}`).toString('base64')}\r\n`;
const open = () => new Promise((resolve, reject) => proxy.getConnections((e, n) => (e ? reject(e) : resolve(n))));

// Sends a CONNECT, reads until the node ends its side, and reports the answer and what is left open.
async function connect(dest, header) {
  const c = net.connect({ port: 19820, host: '127.0.0.1', allowHalfOpen: true });
  c.on('error', () => {});
  let answer = '';
  c.on('data', (d) => { answer += d; });
  c.write(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}\r\n${header}\r\n`);
  await new Promise((r) => c.once('end', r));
  let left = await open();
  for (let i = 0; left && i < 40; i++) { await new Promise((r) => setTimeout(r, 50)); left = await open(); }
  c.destroy();
  return { status: Number(answer.split(' ')[1]), answer, left };
}

test('a refused client that never closes is dropped', { timeout: 15_000 }, async () => {
  for (const [dest, header, status] of [['example.com:443', '', 407], ['127.0.0.1:25', auth, 403]]) {
    const r = await connect(dest, header);
    assert.equal(r.status, status, dest);
    assert.equal(r.left, 0, `${status}: socket still open`);
  }
});

test('a tunnel whose destination has closed is dropped, after its data is delivered', { timeout: 15_000 }, async () => {
  const r = await connect(`127.0.0.1:${site.address().port}`, auth);
  assert.equal(r.status, 200);
  assert.match(r.answer, /bye$/);
  assert.equal(r.left, 0, 'socket still open');
});
