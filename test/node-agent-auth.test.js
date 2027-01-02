// The agent API is bearer-gated: no/wrong/prefix-only secrets get 401 before any body is read or route matched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-agentauth-'));
const SECRET = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: SECRET, NODE_ID: 'agentauth-test',
  PROXY_PORT: '19670', AGENT_PORT: '19671', HOOK_PORT: '19672', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { servers = await (await import('../node/node.js')).start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const call = (p, headers = {}, method = 'GET', body) => fetch('http://127.0.0.1:19671' + p, { method, headers, body });

test('requests without the right bearer secret are 401', async () => {
  for (const h of [{}, { authorization: '' }, { authorization: SECRET }, { authorization: 'Bearer wrong' },
    { authorization: `Bearer ${SECRET.slice(0, -1)}` }, { authorization: `Bearer ${SECRET}x` }, { authorization: `bearer ${SECRET}` }]) {
    assert.equal((await call('/health', h)).status, 401, JSON.stringify(h));
  }
  assert.equal((await call('/accounts', {}, 'POST', '{}')).status, 401);
  assert.equal((await call('/peers/remove', { authorization: 'Bearer nope' }, 'POST', '{}')).status, 401);
});

test('the right secret gets through', async () => {
  const r = await call('/health', { authorization: `Bearer ${SECRET}` });
  assert.equal(r.status, 200);
});
