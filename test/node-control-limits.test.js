// The hook and agent servers must bound open sockets and header count.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-limits-'));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'limits-test',
  PROXY_PORT: '19630', AGENT_PORT: '19631', HOOK_PORT: '19632', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

test('hook and agent servers cap connections and headers', () => {
  const [hook, , agent] = servers;
  for (const s of [hook, agent]) {
    assert.ok(s.maxConnections > 0 && s.maxConnections <= 256, `maxConnections ${s.maxConnections}`);
    assert.ok(s.maxHeadersCount > 0 && s.maxHeadersCount <= 50, `maxHeadersCount ${s.maxHeadersCount}`);
  }
});
