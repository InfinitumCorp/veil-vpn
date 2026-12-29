// A JSON body that is not an object (null, number, list) is bad input (400), not a crash (500).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'veil-shape-'));
const AGENT = 'test-agent-secret-0123456789abcdef';
Object.assign(process.env, {
  TOKEN_SECRET: 'test-token-secret-0123456789abcdef', AGENT_SECRET: AGENT, NODE_ID: 'shape-test', PROXY_PORT: '19620', AGENT_PORT: '19621', HOOK_PORT: '19622',
  WG_DRY_RUN: '1', ALLOW_PRIVATE: '1', PEERS_FILE: path.join(dir, 'peers.json'),
});
let servers;
before(async () => { const node = await import('../node/node.js'); servers = await node.start(); });
after(() => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } rmSync(dir, { recursive: true, force: true }); });

const post = (url, body) => fetch(`http://127.0.0.1:19621${url}`, { method: 'POST', headers: { authorization: `Bearer ${AGENT}` }, body, signal: AbortSignal.timeout(3000) });

for (const body of ['null', '7', '[]', '"x"']) {
  for (const url of ['/peers', '/peers/remove', '/accounts']) {
    test(`POST ${url} with ${body} answers 400`, async () => {
      assert.equal((await post(url, body)).status, 400);
    });
  }
  test(`POST /accounts/remove with ${body} answers 200`, async () => {
    assert.equal((await post('/accounts/remove', body)).status, 200);
  });
}
