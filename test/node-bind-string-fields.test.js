// The hook /bind endpoint must refuse non-string ip/user instead of coercing arrays into identifiers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-bind-'));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'bind-test',
  PROXY_PORT: '19640', AGENT_PORT: '19641', HOOK_PORT: '19642', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const bind = (body) => fetch('http://127.0.0.1:19642/bind', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

test('/bind rejects array and non-object bodies with 400', async () => {
  assert.equal((await bind({ ip: ['10.67.0.2'], user: 'bob', up: true })).status, 400);
  assert.equal((await bind({ ip: '10.67.0.2', user: ['bob'], up: true })).status, 400);
  assert.equal((await bind([])).status, 400);
  assert.equal((await bind('7')).status, 400);
});

test('/bind still accepts string fields', async () => {
  assert.equal((await bind({ ip: '10.67.0.2', user: 'bob', up: false })).status, 204);
});
