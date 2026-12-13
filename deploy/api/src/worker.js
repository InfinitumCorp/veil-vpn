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
import { createControl, parseBody, readBodyText, CORS } from '../../../control/core.js';
import ads from '../../../control/ads.json' with { type: 'json' };
import bundledNodes from '../nodes.json' with { type: 'json' };
import { postgresAdapter, PG_TYPES } from './pg.js';
import { agentRelay } from './relay.js';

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

// VLESS_IDS: nodes.json is public, so it leaves out each node's VLESS user id,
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
      const url = new URL(request.url);
      if (url.pathname.startsWith('/agent/')) {
        try { return await agentRelay(request, env, url, env.NODES ? JSON.parse(env.NODES) : bundledNodes); }
        catch (e) { console.error(e.message); return json(502, { error: 'agent_unreachable' }); }
      }
      let c;
      try { c = get(env); } catch (e) { console.error(e.message); return json(503, { error: 'not_configured' }); }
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
        const [code, body] = await c.handle(db, req, async () => parseBody(await readBodyText(request)));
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

    // Hourly: delete network tags older than 3 days (fraud.js privacy rule) and finished VPN leases.
    async scheduled(event, env, ctx) {
      const c = get(env); const { db, close } = openDb(env);
      try { await c.fraud.purge(db); await c.purgeLeases(db); } finally { ctx.waitUntil(close()); }
    },
  };
}

export default makeWorker();
