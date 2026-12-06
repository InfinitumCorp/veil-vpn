// VEIL</>™ control API as a Cloudflare Worker, backed by Supabase Postgres (schema veil_vpn).
// Same routes and rules as control/server.js: both run control/core.js.
//
// Configuration (Worker env):
//   secrets  TOKEN_SECRET, AGENT_SECRET, ADMIN_KEY (24+ chars each)
//            DATABASE_URL (Supabase pooler URI, port 6543), unless the HYPERDRIVE binding is set
//   vars     NODE_ENV=production, optional CPM_USD, CPC_USD, FRAUD_* tuning,
//            CID_ISSUER (Cumulus ID issuer or its mirror, default https://id.cumuluscloud.app),
//            CID_REQUIRED (default 0: anyone may use VEIL VPN without signing in; 1 requires Cumulus ID)
//            VLESS_IDS (optional): {"<node id>": "<VLESS uuid>"} for nodes with VLESS Reality (see withVlessIds)
//   servers  deploy/api/nodes.json, bundled into the Worker (a text var is capped at 5.1 kB, and each
//            server's entry is ~1.8 kB). An env NODES (JSON array) overrides it; the tests use that.
// Client IPs (cf-connecting-ip) are used only in memory for rate limits and the daily-keyed
// network hash; nothing here writes an IP address anywhere.
import postgres from 'postgres';
import { createControl, parseBody, CORS } from '../../../control/core.js';
import ads from '../../../control/ads.json' with { type: 'json' };
import bundledNodes from '../nodes.json' with { type: 'json' };
import { postgresAdapter, PG_TYPES } from './pg.js';

const json = (code, body) => new Response(code === 204 ? null : JSON.stringify(body), {
  status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS },
});

// Opens a database connection for one request. postgres.js connects lazily on the first query,
// so routes that do not touch the database (ads, server list) open no connection.
export function openPostgres(env) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL or the HYPERDRIVE binding must be set');
  const sql = postgres(url, { prepare: false, max: 1, fetch_types: false, types: PG_TYPES, idle_timeout: 5 });
  return { db: postgresAdapter(sql, env.DB_SCHEMA || 'veil_vpn'), close: () => sql.end({ timeout: 5 }) };
}

// Optional: the agent on a node that the caller's network cannot reach directly (agent port 9101
// is opened to Cloudflare's ranges only, so a laptop verifying from home is filtered out).
//
//   POST /agent/<node id>/<path>                       authenticated by PUBLIC_AGENT
//   POST /agent/<node id>/<path>?public=<PUBLIC_AGENT>  the node's own agent secret never leaves
//
// The body is forwarded unchanged, and whatever the agent answers is returned unchanged.
const AGENT_HOPS = 3;
async function agentProxy(request, env, url) {
  // "/agent/<id>/peers" and "/agent/<id>?public=…" both arrive here; a trailing slash is not a segment.
  const [, , nodeId, ...rest] = url.pathname.split('/').filter((s, i) => i < 3 || s !== '');
  const nodes = env.NODES ? JSON.parse(env.NODES) : bundledNodes;
  const node = nodes.find((n) => n.id === nodeId);
  if (!node?.agentUrl) return json(404, { error: 'unknown_server' });
  const secret = env.AGENT_SECRET || url.searchParams.get('public');
  if (!secret) return json(401, { error: 'unauthorized' });
  // agentUrl is the node's own "https://host:9101". When it was produced by a control that already
  // routes through a relay, it names this Worker instead, so the agent path is the root.
  const configured = new URL(node.agentUrl);
  const basePath = configured.pathname.includes('/agent/') ? '' : configured.pathname.replace(/\/$/, '');
  const target = new URL(rest.join('/'), `${configured.origin}${basePath}/`);
  target.search = configured.search;
  const res = await fetch(target, {
    method: request.method,
    headers: { authorization: `Bearer ${secret}`, 'content-type': request.headers.get('content-type') || 'application/json' },
    body: request.method === 'GET' ? undefined : await request.text(),
  });
  return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}


// which is a node secret. The ids come from the VLESS_IDS secret, {"<node id>": "<uuid>", ...}. A node without an
// id there offers no VLESS (clients fall back to its HTTPS proxy).
export function withVlessIds(nodes, idsJson) {
  let ids = {};
  if (idsJson) {
    try { ids = typeof idsJson === 'string' ? JSON.parse(idsJson) : idsJson; } catch { console.error('VLESS_IDS is not JSON'); }
  }
  return nodes.map((n) => {
    if (!n.vless) return n;
    const id = n.vless.id || ids[n.id];
    if (!id) { const { vless, ...rest } = n; return rest; }
    return { ...n, vless: { ...n.vless, id } };
  });
}

export function makeWorker(openDb = openPostgres, { fetchFn = fetch } = {}) {
  let control = null; // one per isolate: holds node health, rate limits and dedupe maps
  const get = (env) => control ??= createControl({
    env: (k, d) => (env[k] ?? d),
    nodes: withVlessIds(typeof env.NODES === 'string' ? JSON.parse(env.NODES) : (env.NODES || bundledNodes), env.VLESS_IDS),
    ads,
    fetchFn: (...a) => fetchFn(...a),
  });

  return {
    async fetch(request, env, ctx) {
      if (request.method === 'OPTIONS') return json(204);
      let relay = null;
      if (new URL(request.url).pathname.startsWith('/agent/')) {
        const url = new URL(request.url);
        // The token is PUBLIC_AGENT, or the agent secret when that is unset. Accept it from the
        // query, or from the node-url query the caller spliced in (the control drops our search).
        const given = url.searchParams.get('public') || env.PUBLIC_AGENT;
        const allowed = env.NODE_ENV !== 'production' ? true : !!given && (given === env.PUBLIC_AGENT || given === env.AGENT_SECRET);
        if (!allowed) return json(403, { error: 'agent_public_off' });
        try { return await agentProxy(request, env, url); } catch (e) { return json(502, { error: 'agent_unreachable', detail: e.message }); }
      }
      let c;
      try { c = get(env); } catch (e) { console.error(e.message); return json(503, { error: 'not_configured' }); }
      const url = new URL(request.url);
      const req = {
        method: request.method, path: url.pathname, query: url.searchParams,
        header: (k) => request.headers.get(k) ?? undefined,
        ip: request.headers.get('cf-connecting-ip') || '',
      };
      let conn, dbError = null;
      const db = new Proxy({}, { get: (_, k) => {
        try { conn ??= openDb(env); } catch (e) { dbError = e.message; throw e; }
        return conn.db[k];
      } });
      try {
        const [code, body] = await c.handle(db, req, async () => parseBody(await request.text()));
        // An upstream_error names no cause; add ours so a misconfigured server is diagnosable
        // from the response alone (tail/logs need account access the runner may not have).
        if (code === 502 && body?.error === 'upstream_error' && (dbError || body.detail || process.env.DEBUG_ERRORS === '1')) {
          return json(code, { ...body, detail: dbError || body.detail || 'see logs' });
        }
        return json(code, body);
      } catch (e) {
        console.error(e.message);
        // Name the cause so an unbound database is distinguishable from a query bug.
        return json(503, { error: 'not_configured', detail: dbError || e.message });
      } finally {
        if (conn) { const p = conn.close(); if (ctx?.waitUntil) ctx.waitUntil(p); else await p; }
      }
    },

    // Hourly: delete network tags older than 3 days (fraud.js privacy rule).
    async scheduled(event, env, ctx) {
      const c = get(env); const { db, close } = openDb(env);
      try { await c.fraud.purge(db); } finally { ctx.waitUntil(close()); }
    },
  };
}

export default makeWorker();
