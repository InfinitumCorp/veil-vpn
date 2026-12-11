// The Worker's agent relay adds the real agent secret to whatever it forwards, so these tests are
// about who is allowed through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentRelay } from '../deploy/api/src/relay.js';

const AGENT_SECRET = 'test-agent-secret-0123456789abcdef';
const OPERATOR = 'test-operator-token-0123456789abcdef';
const nodes = [{ id: 'ams', agentUrl: 'https://ams.example:9101' }];
const prod = { NODE_ENV: 'production', AGENT_SECRET };

async function hit(path, env = prod, init = {}) {
  const sent = [];
  const request = new Request(`https://api.test${path}`, init);
  const res = await agentRelay(request, env, new URL(request.url), nodes, async (url, o) => {
    sent.push({ url: String(url), ...o });
    return new Response('{"ok":true}', { status: 200 });
  });
  return { status: res.status, sent };
}

test('relay: a request with no token is refused, whatever the Worker has configured', async () => {
  for (const env of [prod, { ...prod, PUBLIC_AGENT: 'local' }, { ...prod, PUBLIC_AGENT: OPERATOR }]) {
    const r = await hit('/agent/ams/peers', env, { method: 'POST', body: '{}' });
    assert.equal(r.status, 403);
    assert.equal(r.sent.length, 0);
  }
});

test('relay: short or wrong tokens are refused', async () => {
  const env = { ...prod, PUBLIC_AGENT: 'local' };
  for (const path of ['/agent/ams/health?public=local', '/agent/ams/health?public=', `/agent/ams/health?public=${OPERATOR}`]) {
    assert.equal((await hit(path, env)).status, 403, path);
  }
});

test('relay: the agent secret or a long PUBLIC_AGENT gets through, by query or header', async () => {
  const env = { ...prod, PUBLIC_AGENT: OPERATOR };
  for (const [path, init] of [
    [`/agent/ams/health?public=${AGENT_SECRET}`, {}],
    [`/agent/ams/health?public=${OPERATOR}`, {}],
    ['/agent/ams/health', { headers: { authorization: `Bearer ${AGENT_SECRET}` } }],
  ]) {
    const r = await hit(path, env, init);
    assert.equal(r.status, 200);
    assert.equal(r.sent[0].url, 'https://ams.example:9101/health');
    assert.equal(r.sent[0].headers.authorization, `Bearer ${AGENT_SECRET}`);
  }
});

test('relay: the path cannot move the request to another host', async () => {
  for (const tail of ['https://evil.example/x', '%2F%2Fevil.example/x']) {
    const r = await hit(`/agent/ams/${tail}?public=${AGENT_SECRET}`);
    assert.equal(new URL(r.sent[0].url).host, 'ams.example:9101', tail);
  }
});

test('relay: unknown node', async () => {
  assert.equal((await hit(`/agent/nowhere/health?public=${AGENT_SECRET}`)).status, 404);
});

test('relay: the caller\'s query reaches the node, without the relay token', async () => {
  const r = await hit(`/agent/ams/blocked?sid=abc123&ip=10.66.0.9&public=${AGENT_SECRET}`);
  assert.equal(r.status, 200);
  const sent = new URL(r.sent[0].url);
  assert.equal(sent.pathname, '/blocked');
  assert.equal(sent.searchParams.get('sid'), 'abc123');
  assert.equal(sent.searchParams.get('ip'), '10.66.0.9');
  assert.equal(sent.searchParams.has('public'), false);
});
