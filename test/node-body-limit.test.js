// Oversized bodies on the node's hook and agent APIs get a 413 and the handler ends (it used to wait forever).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-body-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'body-test', PROXY_PORT: '19610', AGENT_PORT: '19611', HOOK_PORT: '19612',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

test('hook API: body over 1 KiB gets 413', async () => {
  const r = await fetch('http://127.0.0.1:19612/bind', { method: 'POST', body: 'x'.repeat(5000), signal: AbortSignal.timeout(3000) });
  assert.equal(r.status, 413);
});
test('agent API: body over 4 KiB gets 413', async () => {
  const r = await fetch('http://127.0.0.1:19611/peers', { method: 'POST', headers: { authorization: `Bearer ${AGENT}` }, body: 'x'.repeat(9000), signal: AbortSignal.timeout(3000) });
  assert.equal(r.status, 413);
});
test('agent API: small bodies still work', async () => {
  const r = await fetch('http://127.0.0.1:19611/health', { headers: { authorization: `Bearer ${AGENT}` } });
  assert.equal(r.status, 200);
});
