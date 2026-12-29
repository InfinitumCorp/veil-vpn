// A /peers call with a malformed exp is refused instead of creating a peer that never expires.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-exp-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'exp-test', PROXY_PORT: '19620', AGENT_PORT: '19621', HOOK_PORT: '19622',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const key = (c) => c.repeat(43) + '=';
const post = (body) => fetch('http://127.0.0.1:19621/peers', { method: 'POST', headers: { authorization: `Bearer ${AGENT}` }, body: JSON.stringify(body) });

test('string, null and negative exp are refused', async () => {
  for (const exp of ['123', null, -5, {}, [1]]) {
    const r = await post({ publicKey: key('A'), ip: '10.66.0.2', exp });
    assert.equal(r.status, 400, `exp=${JSON.stringify(exp)}`);
  }
});
test('absent and numeric exp are accepted', async () => {
  assert.equal((await post({ publicKey: key('B'), ip: '10.66.0.3' })).status, 200);
  assert.equal((await post({ publicKey: key('C'), ip: '10.66.0.4', exp: Date.now() + 60_000 })).status, 200);
});
