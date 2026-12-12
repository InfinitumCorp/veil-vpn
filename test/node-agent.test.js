// The node agent's peer leases and the proxy's tunnel accounting, over real sockets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sign } from '../shared/token.js';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-agent-'));
const SECRET = 'test-token-secret-0123456789abcdef';
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: SECRET, AGENT_SECRET: AGENT, NODE_ID: 'agent-test', PROXY_PORT: '19600', AGENT_PORT: '19601', HOOK_PORT: '19602',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', MAX_CONNS_PER_TOKEN: '3', PEER_GRACE_MS: '1000', TUNNEL_IDLE_MS: '300', PEERS_FILE: path.join(dir, 'peers.json'),
});

let servers, target, node;
const call = async (p, body) => (await fetch(`http://127.0.0.1:19601${p}`, {
  method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${AGENT}` }, body: body && JSON.stringify(body),
})).json();
const health = () => call('/health');
const key = (c) => `${c.repeat(43)}=`;

before(async () => {
  node = await import('../node/node.js');
  servers = await node.start();
  target = http.createServer((req, res) => {
    if (req.url === '/bad-status') return req.socket.end('HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n');
    res.end('hello');
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
});
after(() => {
  for (const s of servers) { s.close(); s.closeAllConnections?.(); }
  target.close();
  rmSync(dir, { recursive: true, force: true });
});

test('renewing a peer does not count it twice', async () => {
  const peer = { publicKey: key('A'), ip: '10.66.0.2', exp: Date.now() + 60_000 };
  for (let i = 0; i < 3; i++) await call('/peers', peer);
  assert.equal((await health()).peers, 1);
  await call('/peers/remove', peer);
  await call('/peers/remove', peer);
  assert.equal((await health()).peers, 0);
});

test('a peer is removed once its lease and the grace period are over', async () => {
  const now = Date.now();
  await call('/peers', { publicKey: key('B'), ip: '10.66.0.3', exp: now + 60_000 });
  await call('/peers', { publicKey: key('C'), ip: '10.70.0.4', exp: now + 7 * 86_400_000 });
  await call('/peers', { publicKey: key('D'), ip: '10.66.0.5' });   // an older control server sends no exp
  assert.equal(await node.expirePeers(now + 60_500), 0, 'still inside the grace period');
  assert.equal(await node.expirePeers(now + 62_000), 1);
  assert.equal((await health()).peers, 2);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(process.env.PEERS_FILE, 'utf8'))).sort(), [key('C'), key('D')]);
});

test('an address handed to a new key replaces the old one', async () => {
  const before = (await health()).peers;
  await call('/peers', { publicKey: key('E'), ip: '10.66.0.9', exp: Date.now() + 60_000 });
  const lines = [], log = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try { await call('/peers', { publicKey: key('F'), ip: '10.66.0.9', exp: Date.now() + 60_000 }); }
  finally { console.log = log; }
  assert.equal((await health()).peers, before + 1);
  // The old key is taken off the interface, not just forgotten (nothing would ever expire it).
  assert.ok(lines.includes(`[dry-run] wg set wg0 peer ${key('E')} remove`), lines.join('\n'));
});

const auth = () => `Basic ${Buffer.from(`veil:${sign({ sid: 's1', node: 'agent-test', exp: Date.now() + 60_000 }, SECRET)}`).toString('base64')}`;
const viaProxy = (agent, proxyAuth, urlPath = '/') => new Promise((resolve, reject) => {
  const url = `http://127.0.0.1:${target.address().port}${urlPath}`;
  http.get({ host: '127.0.0.1', port: 19600, path: url, agent, headers: { 'proxy-authorization': proxyAuth } }, (r) => {
    r.resume(); r.on('end', () => resolve(r.statusCode));
  }).on('error', reject);
});

test('many requests on one keep-alive connection do not use up the tunnel limit', async () => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const token = auth();
  for (let i = 0; i < 10; i++) assert.equal(await viaProxy(agent, token), 200, `request ${i}`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await health()).tunnels, 0);
  agent.destroy();
});

test('an upstream status Node cannot forward becomes a 502, not a crash', async () => {
  assert.equal(await viaProxy(false, auth(), '/bad-status'), 502);
  assert.equal(await viaProxy(false, auth()), 200);
});

test('the DNS filter survives forwarding timeouts and answers blocked names', async () => {
  const { startDnsFilter, createCounter } = await import('../node/blocker.js');
  const filter = await startDnsFilter({ listen: '127.0.0.1:19653', upstream: '127.0.0.1:19654', list: () => new Set(['ads.example']), counter: createCounter(), allows: () => false });
  const query = Buffer.concat([Buffer.from([0, 7, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 3]), Buffer.from('ads'), Buffer.from([7]), Buffer.from('example'), Buffer.from([0, 0, 1, 0, 1])]);
  const client = dgram.createSocket('udp4');
  const reply = await new Promise((r) => { client.once('message', r); client.send(query, 19653, '127.0.0.1'); });
  assert.equal(reply[3] & 0x0f, 3);
  client.close(); filter.close();
});

test('a hook call with an empty or null body is refused, not a crash', async () => {
  for (const body of ['null', '', '7']) {
    const r = await fetch('http://127.0.0.1:19602/bind', { method: 'POST', body });
    assert.equal(r.status, 400, `body ${JSON.stringify(body)}`);
  }
  assert.equal((await health()).node, 'agent-test');
});

test('a late down for a reauthenticated IKEv2 / OpenVPN tunnel does not unbind the one still up', async () => {
  const bind = (b) => fetch('http://127.0.0.1:19602/bind', { method: 'POST', body: JSON.stringify(b) }).then((r) => r.status);
  const user = 'v0123456789abcde', other = 'vfedcba987654321';
  for (const u of [user, other]) await call('/accounts', { user: u, pass: 'p'.repeat(24), exp: Date.now() + 60_000 });
  const start = (await health()).logins;
  // Make-before-break: the new SA comes up, then the old one goes down, both on 10.67.0.20.
  assert.equal(await bind({ user, ip: '10.67.0.20', up: true }), 204);
  assert.equal(await bind({ user, ip: '10.67.0.20', up: true }), 204);
  assert.equal(await bind({ user, ip: '10.67.0.20', up: false }), 204);
  assert.equal((await health()).logins, start + 1, 'the new tunnel is still bound');
  // A down from a login that no longer holds the address leaves its new owner alone.
  assert.equal(await bind({ user: other, ip: '10.67.0.20', up: false }), 204);
  assert.equal((await health()).logins, start + 1);
  assert.equal(await bind({ user, ip: '10.67.0.20', up: false }), 204);
  assert.equal((await health()).logins, start, 'the last down unbinds it');
});

test('blocklist: punycode and underscore names load; addresses do not', async () => {
  const { loadBlocklist, isBlocked } = await import('../node/blocker.js');
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'veil-list-')), 'list.txt');
  writeFileSync(file, '0.0.0.0 ads.xn--p1ai\n0.0.0.0 tracking_pixel.example.com\nxn--e1afmkfd.xn--p1ai\n0.0.0.0 0.0.0.0\n127.0.0.1 localhost\n');
  const set = loadBlocklist([file]);
  assert.deepEqual([...set].sort(), ['ads.xn--p1ai', 'tracking_pixel.example.com', 'xn--e1afmkfd.xn--p1ai']);
  assert.ok(isBlocked(set, 'cdn.ads.xn--p1ai'));
  rmSync(path.dirname(file), { recursive: true, force: true });
});

test('a tunnel closed for being idle closes the client side too', { timeout: 5000 }, async () => {
  const held = [];
  const silent = net.createServer((c) => { held.push(c); c.on('error', () => {}); });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const dest = `127.0.0.1:${silent.address().port}`;
  const client = net.connect(19600, '127.0.0.1', () => client.write(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}\r\nProxy-Authorization: ${auth()}\r\n\r\n`));
  client.on('error', () => {});
  await new Promise((r) => client.once('data', r));
  assert.equal((await health()).tunnels, 1);
  await new Promise((r) => client.once('close', r));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await health()).tunnels, 0);
  for (const c of held) c.destroy();
  silent.close();
});

test('tunnels opened all at once still stop at the per-token limit', { timeout: 5000 }, async () => {
  const held = [];
  const silent = net.createServer((c) => { held.push(c); c.on('error', () => {}); });
  await new Promise((r) => silent.listen(0, r));   // every interface: localhost may be ::1 or 127.0.0.1
  // A name, not an address: resolving it is the wait during which parallel tunnels used to slip past.
  const dest = `localhost:${silent.address().port}`;
  const token = auth();
  const open = () => new Promise((resolve) => {
    const c = net.connect(19600, '127.0.0.1', () => c.write(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}\r\nProxy-Authorization: ${token}\r\n\r\n`));
    c.on('error', () => {});
    c.once('data', (d) => resolve({ c, status: Number(String(d).split(' ')[1]) }));
    c.once('close', () => resolve({ c, status: 0 }));
  });
  const all = await Promise.all(Array.from({ length: 8 }, open));
  const statuses = all.map((x) => x.status);
  assert.equal(statuses.filter((s) => s === 200).length, 3, statuses.join(','));
  assert.equal(statuses.filter((s) => s === 429).length, 5, statuses.join(','));
  for (const { c } of all) c.destroy();
  for (const c of held) c.destroy();
  silent.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await health()).tunnels, 0);
});
