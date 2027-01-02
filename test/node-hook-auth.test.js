// The loopback hook API: /auth accepts only a live account with the right password; /bind refuses bad input.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-hook-'));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'hook-test',
  PROXY_PORT: '19660', AGENT_PORT: '19661', HOOK_PORT: '19662', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
const USER = 'v0123456789abcde', PASS = 'A'.repeat(24);
before(async () => {
  const node = await import('../node/node.js'); servers = await node.start();
  const r = await fetch('http://127.0.0.1:19661/accounts', { method: 'POST', headers: { authorization: 'Bearer test-agent-secret-0123456789abcdef', 'content-type': 'application/json' },
    body: JSON.stringify({ user: USER, pass: PASS, exp: Date.now() + 3600_000 }) });
  assert.equal(r.status, 200);
});
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const hook = (p, body, method = 'POST') => fetch('http://127.0.0.1:19662' + p, { method, body });

test('/auth accepts the right password only', async () => {
  assert.equal((await hook('/auth', `${USER}\n${PASS}\n`)).status, 204);
  assert.equal((await hook('/auth', `${USER}\n${'B'.repeat(24)}\n`)).status, 403);
  assert.equal((await hook('/auth', `v${'f'.repeat(15)}\n${PASS}\n`)).status, 403);
  assert.equal((await hook('/auth', '')).status, 403);
});

test('/bind refuses non-string and out-of-range addresses', async () => {
  const bind = (o) => hook('/bind', JSON.stringify(o));
  assert.equal((await bind({ ip: ['10.67.0.2'], user: USER, up: true })).status, 400);
  assert.equal((await bind({ ip: '10.66.0.2', user: USER, up: true })).status, 400);
  assert.equal((await bind({ ip: '8.8.8.8', user: USER, up: true })).status, 400);
  assert.equal((await bind({ ip: '10.67.0.2', user: USER, up: true })).status, 204);
});

test('unknown hook routes and methods are 404', async () => {
  assert.equal((await hook('/authx', 'x')).status, 404);
  assert.equal((await hook('/auth', undefined, 'GET')).status, 404);
});
