// Local control server over the full node list, for script/verify-server.mjs.py.
//
// Development mode: the ad gate (PASS_REQUIRED) is off, so a verifier run needs no 15 s ad delay.
//
// The agent lives on port 9101 of each node, which is open to Cloudflare's ranges only, so
// agentUrl is rewritten through a Worker's agent relay. That relay and the deployed Worker sign
// nodes with different secrets, so health is pinned up rather than polled.
import { readFileSync, writeFileSync } from 'node:fs';

const RELAY = process.env.AGENT_RELAY || 'https://api.infinitumveilvpn.app';
// The relay only answers to someone who holds the agent secret (deploy/api/src/relay.js).
const TOKEN = process.env.RELAY_TOKEN || process.env.AGENT_SECRET;
if (!TOKEN) { console.error('Set RELAY_TOKEN (or AGENT_SECRET) to use the agent relay.'); process.exit(1); }
const base = JSON.parse(readFileSync('deploy/api/nodes.json', 'utf8'));
// The control calls `${agentUrl}/peers`, and agentUrl's own query is lost, so the public token has
// to travel inside the path segment the relay forwards to the node.
writeFileSync('.verify-nodes.json', JSON.stringify(base.map((n) => ({
  ...n,
  agentUrl: `${RELAY}/agent/${n.id}/?public=${encodeURIComponent(TOKEN)}`,
}))));

process.env.NODE_ENV = 'development';
process.env.NODES_FILE = '.verify-nodes.json';
process.env.DB_PATH = '.verify.sqlite';
process.env.PORT = '8788';
process.env.AGENT_TIMEOUT_MS = '45000';  // the agent is reached through a relay here
for (const k of ['TOKEN_SECRET', 'AGENT_SECRET', 'ADMIN_KEY']) {
  process.env[k] ||= 'verify-only-secret-value-0123456789abcdef';
}

const server = await import('../control/server.js');
await server.start(8788);

const pin = () => {
  for (const [, h] of server.__control?.health ?? []) Object.assign(h, { up: true, checked: Date.now() });
};
pin();
setInterval(pin, 2000).unref();

console.log(`control ready on 8788 with ${base.length} nodes (dev mode, relay ${RELAY})`);
