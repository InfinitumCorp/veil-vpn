// The hook and agent servers carry tiny bodies, so they must not wait minutes for a slow client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-timeouts-'));
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: 'test-agent-secret-0123456789abcdef', NODE_ID: 'timeout-test',
  PROXY_PORT: '19620', AGENT_PORT: '19621', HOOK_PORT: '19622', WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

test('hook and agent servers cap header and request time', () => {
  const [hook, , agent] = servers;
  for (const s of [hook, agent]) {
    assert.ok(s.headersTimeout > 0 && s.headersTimeout <= 10_000, `headersTimeout ${s.headersTimeout}`);
    assert.ok(s.requestTimeout > 0 && s.requestTimeout <= 15_000, `requestTimeout ${s.requestTimeout}`);
  }
});
