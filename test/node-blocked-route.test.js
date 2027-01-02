// The agent /blocked route must match only /blocked (with optional query), not any path that merely starts with it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-blocked-'));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'blocked-test',
  PROXY_PORT: '19650', AGENT_PORT: '19651', HOOK_PORT: '19652', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const get = (p) => fetch('http://127.0.0.1:19651' + p, { headers: { authorization: 'Bearer test-agent-secret-0123456789abcdef' } });

test('/blocked answers with and without a query', async () => {
  assert.equal((await get('/blocked')).status, 200);
  assert.equal((await get('/blocked?ip=10.66.0.2')).status, 200);
});

test('paths that only start with /blocked are 404', async () => {
  assert.equal((await get('/blockedfoo')).status, 404);
  assert.equal((await get('/blocked/x')).status, 404);
});
