// Agent relay: lets an operator whose network cannot reach a node's agent port (9101, open to
// Cloudflare's ranges only) talk to that agent through the Worker.
//
//   /agent/<node id>/<path>?public=<token>            or the header  Authorization: Bearer <token>
//
// The Worker adds the real agent secret before forwarding, and that secret can add VPN peers and
// logins on every node. So the caller has to prove they already hold a secret: AGENT_SECRET, or
// PUBLIC_AGENT when it is set to a secret of at least 24 characters. Nothing the Worker has in its
// own configuration ever counts as the caller's token, and there is no unauthenticated mode in
// production. The relay is therefore safe to leave deployed.
import { createHash, timingSafeEqual } from 'node:crypto';

const MIN_TOKEN = 24;
const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export function relayAllowed(request, env, url) {
  if (env.NODE_ENV !== 'production') return true;
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '')?.[1];
  const given = url.searchParams.get('public') || bearer || '';
  if (given.length < MIN_TOKEN) return false;
  return [env.AGENT_SECRET, env.PUBLIC_AGENT].some((t) => typeof t === 'string' && t.length >= MIN_TOKEN && same(given, t));
}

// The body is forwarded unchanged, and whatever the agent answers is returned unchanged.
export async function agentRelay(request, env, url, nodes, fetchFn = fetch) {
  if (!relayAllowed(request, env, url)) return reply(403, { error: 'agent_public_off' });
  // "/agent/<id>/peers" and "/agent/<id>?public=…" both arrive here; a trailing slash is not a segment.
  const [, , nodeId, ...rest] = url.pathname.split('/').filter((s, i) => i < 3 || s !== '');
  const node = nodes.find((n) => n.id === nodeId);
  if (!node?.agentUrl) return reply(404, { error: 'unknown_server' });
  if (!env.AGENT_SECRET) return reply(503, { error: 'not_configured' });
  // agentUrl is the node's own "https://host:9101". When it was produced by a control that already
  // routes through a relay, it names this Worker instead, so the agent path is the root.
  const configured = new URL(node.agentUrl);
  const basePath = configured.pathname.includes('/agent/') ? '' : configured.pathname.replace(/\/$/, '');
  // Only ever a path on the node's own origin: leading slashes or a scheme in `rest` must not
  // be able to send the agent secret somewhere else.
  const target = new URL(configured.origin);
  target.pathname = `${basePath}/${rest.join('/')}`;
  // The caller's own query goes along (GET /blocked?sid=… means nothing without it), all but the
  // relay token, which is for this Worker and not for the node.
  const query = new URLSearchParams(configured.search);
  for (const [k, v] of url.searchParams) if (k !== 'public') query.append(k, v);
  target.search = query.toString();
  const res = await fetchFn(target, {
    method: request.method,
    headers: { authorization: `Bearer ${env.AGENT_SECRET}`, 'content-type': request.headers.get('content-type') || 'application/json' },
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text(),
    redirect: 'manual',
  });
  return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
