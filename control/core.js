// VEIL</>™ control API, independent of the runtime and the database.
// Issues sessions tied to a Cumulus ID, hands out short-lived VPN credentials, counts rewarded minutes,
// records ad events and revenue, and closes daily community-pool epochs on an internal ledger.
// It never receives or stores the sites users visit, DNS queries, or client IP addresses.
//
// Sign-in: people sign in with Cumulus ID (id.cumuluscloud.app, or the mirror in CID_ISSUER). The app
// sends the CID access token once, to POST /v1/session; the server checks it at the issuer's
// /api/id/userinfo and stores only a keyed hash of the CID (sessions.account). Every device the
// person signs in on gets its own session token, and all of them share one earning account.
//
// Runs in two places with the same rules:
//   control/server.js            Node.js + SQLite (local development, tests, self-hosting)
//   deploy/api/src/worker.js     Cloudflare Worker + Supabase Postgres (schema veil_vpn)
//
// Database adapter `db` (async, `?` placeholders, SQL written to run on SQLite and Postgres):
//   get(sql, ...args) -> row | undefined     all(sql, ...args) -> rows
//   run(sql, ...args) -> { changes }         tx(async (db) => ...) -> result
//   Optional, for databases that run writers side by side (Postgres): lock(key), inside tx only, and
//   locked(key, async (db) => ...). SQLite has one writer at a time and provides neither.
//
// Request `req`: { method, path, query: URLSearchParams, header(name), ip }. `ip` is used only as an
// in-memory rate-limit key and for the daily-keyed network hash in fraud.js; it is never stored.
import { randomBytes, randomInt, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { sign, verify } from '../shared/token.js';
import { networkOf } from '../shared/ip.js';
import { modesOf, clientBundle, serviceBlocks, PROXY_MODES, responseKey, issues } from '../shared/proxyproto.js';
import { createFraud } from './fraud.js';
import { createAtRest } from './atrest.js';
import { RATE_PER_MIN, MAX_MIN, REF_PRICE, split, memberShare } from '../shared/economics.js';

export class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
export const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const num = (v) => Number(v ?? 0);
// A real calendar day as YYYY-MM-DD (rejects 2026-13-45, 2026-02-30 and the like).
export const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)
  && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
// Upper bound for one day's reported ad revenue. Far above any real day; it only stops typos
// and absurd values (1e999 parses to Infinity) from turning into payout amounts.
export const MAX_DAY_REVENUE_USD = 10_000_000;
// Rows one /admin/settlement/paid call may name (fits in the 16 KB body limit).
export const MAX_PAID_ROWS = 200;
// Compares secrets in constant time, so response timing says nothing about how much matched.
const sameSecret = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-veil-device, x-veil-platform, x-veil-integrity',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

export function createControl({ env, nodes, ads, fetchFn = fetch, log = console }) {
  const TOKEN_SECRET = env('TOKEN_SECRET', '');
  const AGENT_SECRET = env('AGENT_SECRET', '');
  const ADMIN_KEY = env('ADMIN_KEY', '');
  const CPM_USD = Number(env('CPM_USD', 2.0));   // estimated revenue per 1,000 views
  const CPC_USD = Number(env('CPC_USD', 0.10));  // estimated revenue per click
  const TOKEN_TTL = Number(env('TOKEN_TTL_MS', 15 * 60_000));
  const MANUAL_TTL = Number(env('MANUAL_TTL_MS', 7 * 86_400_000));
  // WireGuard keys one session may hold at once (this device plus set-ups for others). Without a
  // limit, one session can register new keys until a server runs out of tunnel addresses.
  const MAX_PEERS = Math.max(1, Number(env('MAX_PEERS_PER_SESSION', 10)));
  // Countries whose networks block plain WireGuard; apps there start on AmneziaWG.
  const OBFUSCATE = new Set(String(env('OBFUSCATE_COUNTRIES', 'RU,BY,IR,CN,TM')).split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));
  const MODES = ['proxy', 'wireguard', 'amneziawg', 'ikev2', 'openvpn', ...PROXY_MODES];
  const DEV = env('NODE_ENV', 'development') !== 'production';
  // Cumulus ID. CID_ISSUER may point at a mirror (e.g. one reachable from Russia without a VPN).
  const CID_ISSUER = String(env('CID_ISSUER', 'https://id.cumuluscloud.app')).replace(/\/+$/, '');
  // Anyone may use VEIL VPN without signing in: sessions without a Cumulus ID are allowed unless
  // CID_REQUIRED=1 is set. Signing in with Cumulus ID stays optional (it ties devices to one person).
  const CID_REQUIRED = env('CID_REQUIRED', '0') === '1';
  // VEIL Premium (no ads) is sold on the Cumulus billing hub, which reports what a CID pays for.
  // Set BILLING_ME_URL to '' to turn Premium checks off.
  const BILLING_ME_URL = String(env('BILLING_ME_URL', 'https://mail.cumuluscloud.app/api/billing/me'));
  for (const [k, v] of Object.entries({ TOKEN_SECRET, AGENT_SECRET, ADMIN_KEY })) {
    if (v.length < 24) throw new Error(`${k} must be set to at least 24 characters`);
  }

  const NODES = nodes;
  for (const n of NODES) {
    const bad = issues(n);
    if (bad.length) throw new Error(`node ${n.id || '?'}: ${bad.join('; ')}`);
  }
  const ADS = ads;
  // Free access, paid for by ads: watching one curated ad at start-up unlocks 24 hours. The server times
  // the ad itself (a signed ticket at the start, a signed pass only once PASS_AD_SECONDS have gone by),
  // and /v1/connect refuses a session without a current pass. Off by default in local development.
  const PASS_REQUIRED = env('PASS_REQUIRED', DEV ? '0' : '1') === '1';
  const PASS_AD_MS = Math.max(1, Number(env('PASS_AD_SECONDS', '15'))) * 1000;
  const PASS_MS = Math.max(1, Number(env('PASS_HOURS', '24'))) * 3_600_000;
  const fraud = createFraud({ secret: TOKEN_SECRET, maxMinutes: MAX_MIN, env });
  // inf512-v1 at-rest encryption (wallets). Without INF512_MASTER_KEY this is a pass-through
  // and behaviour is exactly what it was before -- see SECURITY-ENCRYPTION.md.
  const atrest = createAtRest({ env });

  // ---------- memory-only state (per process / per Worker isolate) ----------
  const health = new Map(NODES.map((n) => [n.id, { up: false, load: 0, checked: 0 }]));
  const buckets = new Map();  // rate limits; client IPs are only transient keys
  const hold = new Map();     // sid -> reason the last minute was not credited
  const adSeen = new Map();   // `${sid}:${ad}:${kind}` -> ms, dedupes repeated events
  const usedTickets = new Map(); // ad ticket -> when it expires; each pays for one view
  let swept = Date.now();
  function sweep(now = Date.now()) {
    swept = now;
    for (const [k, b] of buckets) if (now - b.t > 3_600_000) buckets.delete(k);
    for (const [k, t] of adSeen) if (now - t > 120_000) adSeen.delete(k);
    for (const [k, exp] of usedTickets) if (exp <= now) usedTickets.delete(k);
    if (hold.size > 50_000) hold.clear();
  }
  const limit = (key, max, windowMs) => {
    const now = Date.now(); const b = buckets.get(key);
    if (!b || now - b.t > windowMs) { buckets.set(key, { t: now, n: 1 }); return; }
    if (++b.n > max) fail(429, 'rate_limited');
  };

  // ---------- nodes ----------
  async function agent(node, method, path, body) {
    const r = await fetchFn(new URL(path, node.agentUrl), {
      method, headers: { authorization: `Bearer ${AGENT_SECRET}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(Number(env('AGENT_TIMEOUT_MS', 5000))),
    });
    if (!r.ok) throw new Error(`agent ${node.id} ${path} ${r.status} ${(await r.text()).slice(0, 80)}`);
    return r.json();
  }
  async function pollHealth() {
    await Promise.all(NODES.map(async (n) => {
      try {
        const h = await agent(n, 'GET', '/health');
        health.set(n.id, { up: true, load: Math.min(100, Math.round(h.load ?? 0)), checked: Date.now(), services: h.services && typeof h.services === 'object' ? h.services : null });
      } catch { health.set(n.id, { up: false, load: 0, checked: Date.now(), services: null }); }
    }));
  }
  // Workers have no background timers: refresh node health when it is older than 30 s.
  let polling = null;
  const freshHealth = () => {
    const stale = NODES.some((n) => Date.now() - health.get(n.id).checked > 30_000);
    if (stale && !polling) polling = pollHealth().finally(() => { polling = null; });
    return polling || Promise.resolve();
  };

  const publicNode = (n) => ({ id: n.id, city: n.city, country: n.country, flag: n.flag, region: n.region,
    load: health.get(n.id).load, online: health.get(n.id).up, modes: modesOf(n), tor: !!n.tor });
  const nodeById = (id) => NODES.find((n) => n.id === id) || fail(404, 'unknown_server');

  // ---------- auth ----------
  async function auth(db, req) {
    const m = /^Bearer ([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{32,64})$/.exec(req.header('authorization') || '');
    if (!m) fail(401, 'unauthorized');
    const s = await db.get('SELECT id, key_hash, wallet, wallet_tag, device_hash, account, premium_until FROM sessions WHERE id = ?', m[1]);
    if (!s || !sameSecret(s.key_hash, hash(m[2]))) fail(401, 'unauthorized');
    if (CID_REQUIRED && !s.account) fail(401, 'sign_in_required');
    await upgradeWallet(db, s);
    await fraud.observe(db, req, s);
    return s;
  }
  // A wallet linked before the wallet_tag column existed has no tag, so the per-wallet limits do not see
  // it; one linked before a master key was set is still plain text. Both are rewritten the first time
  // the session is used. `s` is updated to match what is stored.
  async function upgradeWallet(db, s) {
    if (!s.wallet) return;
    const sealed = atrest.isEnvelope(s.wallet);
    const current = s.wallet_tag != null && (sealed || !atrest.masterConfigured);
    if (current || (sealed && !atrest.masterConfigured)) return;   // an envelope cannot be opened without the key
    let address;
    try { address = atrest.openWallet(s.id, s.wallet); }
    catch { log.error(`wallet for session ${s.id} could not be decrypted`); return; }
    const wallet = atrest.sealWallet(s.id, address), tag = atrest.walletTag(address);
    // Only if the wallet is still the one read above: another device may have just changed it.
    const w = await db.run('UPDATE sessions SET wallet = ?, wallet_tag = ? WHERE id = ? AND wallet = ?', wallet, tag, s.id, s.wallet);
    if (Number(w.changes) > 0) Object.assign(s, { wallet, wallet_tag: tag });
  }
  // Until when this CID has VEIL Premium (ms since epoch), asked of the billing hub with the same
  // CID token. 0: no Premium. null: the hub gave no answer, which is not the same as "cancelled".
  // Sign-in never fails because of billing.
  async function premiumUntil(token) {
    if (!BILLING_ME_URL) return 0;
    try {
      const r = await fetchFn(BILLING_ME_URL, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) { log.warn?.('premium check failed', r.status); return null; }
      const b = await r.json();
      const p = (Array.isArray(b?.products) ? b.products : [])
        .find((x) => x?.product === 'veil' && x.plan === 'veil_premium' && ['active', 'trialing'].includes(x.status));
      if (!p) return 0;
      const end = Date.parse(p.renews);
      // Three days of grace past the period end, so a renewal that is a little late never shows ads.
      return (Number.isFinite(end) ? end : Date.now() + 31 * 86_400_000) + 3 * 86_400_000;
    } catch (e) {
      log.warn?.('premium check failed', e?.message);
      return null;
    }
  }
  const isPremium = (s) => num(s?.premium_until) > Date.now();

  // The person behind a Cumulus ID token, asked of the issuer itself. Returns a keyed hash of the CID:
  // the raw CID, name and email are not stored here.
  async function cidAccount(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{20,8000}$/.test(token)) fail(401, 'sign_in_required');
    let r;
    try {
      r = await fetchFn(`${CID_ISSUER}/api/id/userinfo`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    } catch { fail(503, 'cid_unreachable'); }
    if (r.status === 401 || r.status === 403) fail(401, 'sign_in_required');
    if (!r.ok) fail(503, 'cid_unreachable');
    const p = await r.json().catch(() => ({}));
    const cid = typeof p.cid === 'string' ? p.cid : typeof p.sub === 'string' ? p.sub : '';
    if (!cid || cid.length > 200) fail(401, 'sign_in_required');
    return createHmac('sha256', TOKEN_SECRET).update(`cid|${cid}`).digest('base64url').slice(0, 32);
  }
  // SQL that selects every session of this person (all their signed-in devices), or just this one.
  const mine = (s) => (s.account ? ['sid IN (SELECT id FROM sessions WHERE account = ?)', s.account] : ['sid = ?', s.id]);

  const admin = (req) => { if (!sameSecret(req.header('authorization') || '', `Bearer ${ADMIN_KEY}`)) fail(401, 'unauthorized'); };
  // A session id for fraud release/ban: a non-empty string of sane length naming an existing session.
  async function reviewSid(db, sid) {
    if (typeof sid !== 'string' || !sid.trim() || sid.length > 128) fail(400, 'bad_sid');
    if (!(await db.get('SELECT 1 AS x FROM sessions WHERE id = ?', sid))) fail(404, 'unknown_session');
    return sid;
  }

  // ---------- domain ----------
  // WireGuard peers get 10.66.0.0/16 (wg0); AmneziaWG peers 10.70.0.0/16 (awg0). 10.67-10.69 are IKEv2 / OpenVPN.
  const WG_NET = { wireguard: '10.66', amneziawg: '10.70' };
  // The `skip`-th free address on the node (0 = the lowest).
  async function nextWgIp(db, nodeId, net, skip = 0) {
    const used = new Set((await db.all('SELECT ip FROM wg_peers WHERE node = ?', nodeId)).map((r) => String(r.ip)));
    for (let i = 2; i < 65_000; i++) { const ip = `${net}.${i >> 8}.${i & 255}`; if (!used.has(ip) && skip-- <= 0) return ip; }
    fail(503, 'server_full');
  }
  // Whether wg_peers has `exp` and `manual`. The API can be deployed before the database migration
  // that adds them; until then VPN connections keep working, without the cap and the clean-up.
  let leaseColumns = false;
  async function hasLeases(db) {
    if (leaseColumns) return true;
    try { await db.get('SELECT exp, manual FROM wg_peers LIMIT 1'); return (leaseColumns = true); }
    catch (e) {
      if (!/column/i.test(e.message)) throw e;
      log.error('wg_peers has no lease columns: apply supabase/migrations/20261211_veil_peer_leases.sql');
      return false;
    }
  }
  // `peer` is { pubkey, sid, node, ip, exp, manual }; manual: a 7-day set-up for another device.
  const savePeer = async (db, p) => ((await hasLeases(db))
    ? db.run(`INSERT INTO wg_peers (pubkey, sid, node, ip, exp, manual) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (pubkey) DO UPDATE SET node = excluded.node, ip = excluded.ip, sid = excluded.sid, exp = excluded.exp, manual = excluded.manual`,
      p.pubkey, p.sid, p.node, p.ip, p.exp, p.manual)
    : db.run(`INSERT INTO wg_peers (pubkey, sid, node, ip) VALUES (?, ?, ?, ?)
        ON CONFLICT (pubkey) DO UPDATE SET node = excluded.node, ip = excluded.ip, sid = excluded.sid`, p.pubkey, p.sid, p.node, p.ip));
  // Tells the node to forget a key, then forgets it here. A node that cannot be reached drops
  // the key by itself when its lease runs out.
  async function dropPeer(db, p) {
    const n = NODES.find((x) => x.id === p.node);
    if (n) await agent(n, 'POST', '/peers/remove', { publicKey: p.pubkey, ip: String(p.ip) }).catch(() => {});
    await db.run('DELETE FROM wg_peers WHERE pubkey = ?', p.pubkey);
  }
  // Makes room for `pubkey` when the session is at its limit: the leases ending soonest go first.
  async function trimPeers(db, sid, pubkey) {
    if (!(await hasLeases(db))) return;
    const others = await db.all('SELECT pubkey, node, ip FROM wg_peers WHERE sid = ? AND pubkey != ? ORDER BY exp', sid, pubkey);
    for (const p of others.slice(0, Math.max(0, others.length - MAX_PEERS + 1))) await dropPeer(db, p);
  }
  // Housekeeping: rows whose lease ended over a day ago (the node removed the key long before).
  // exp 0 means the row predates leases and its end is unknown.
  async function purgeLeases(db, now = Date.now()) {
    const before = now - 86_400_000;
    const peers = (await hasLeases(db)) ? (await db.run('DELETE FROM wg_peers WHERE exp > 0 AND exp < ?', before)).changes : 0;
    const conns = (await db.run('DELETE FROM conns WHERE exp < ?', before)).changes;
    return { peers, conns };
  }
  // Takes an address for this key before the node hears about it. UNIQUE (node, ip) settles a tie
  // between devices connecting at once; the loser picks again, spread out so they stop colliding.
  async function reserveWgIp(db, peer, net, keep) {
    for (let attempt = 0; ; attempt++) {
      const ip = (attempt === 0 && keep) || await nextWgIp(db, peer.node, net, attempt && randomInt(8 * attempt));
      try { await savePeer(db, { ...peer, ip }); return ip; }
      catch (e) { if (attempt >= 8 || !/unique|duplicate key/i.test(e.message)) throw e; }
    }
  }

  // IKEv2 (EAP-MSCHAPv2) and OpenVPN logins. Derived from the session, so they stay the same across
  // reconnects and a saved profile keeps working; the node accepts them only until `exp`.
  const account = (s, n) => ({
    user: `v${hash(`acct:${s.id}`).slice(0, 15)}`,
    pass: createHmac('sha256', TOKEN_SECRET).update(`acct|${s.id}|${n.id}`).digest('base64url').slice(0, 24),
  });
  const LOGIN_MODES = ['ikev2', 'openvpn'];
  // Ends this session's 15-minute login lease on a node; a 7-day set-up made there stays.
  async function dropLogin(s, nodeId) {
    const n = NODES.find((x) => x.id === nodeId);
    if (n) await agent(n, 'POST', '/accounts/remove', { user: account(s, n).user }).catch(() => {});
  }
  // OpenVPN client profile (OpenVPN Connect, Tunnelblick, openvpn 2.5+). UDP first, TCP as fallback.
  const ovpnProfile = (n) => {
    const o = n.openvpn;
    return ['# VEIL</>™ ' + n.city + ' · OpenVPN', 'client', 'dev tun', 'nobind', 'persist-key', 'persist-tun',
      ...(o.udp !== false ? [`remote ${o.host} ${o.udp || 1194} udp`] : []), ...(o.tcp !== false ? [`remote ${o.host} ${o.tcp || 1194} tcp`] : []),
      'resolv-retry infinite', 'remote-cert-tls server', `verify-x509-name ${o.name || o.host} name`, 'auth-user-pass', 'auth-nocache',
      'data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305', 'auth SHA256', 'tls-version-min 1.2', 'ignore-unknown-option block-outside-dns', 'block-outside-dns', 'verb 3',
      '<ca>', String(o.ca).trim(), '</ca>', ...(o.tlsCrypt ? ['<tls-crypt>', String(o.tlsCrypt).trim(), '</tls-crypt>'] : []), ''].join('\n');
  };

  const today = async (db, sid) => {
    const t = await db.get('SELECT minutes, last_beat FROM usage WHERE sid = ? AND day = ?', sid, day());
    return t ? { minutes: num(t.minutes), last_beat: num(t.last_beat) } : { minutes: 0, last_beat: 0 };
  };

  async function me(db, s) {
    const [scope, key] = mine(s);
    // Today's minutes and the payouts of every device signed in with this Cumulus ID.
    const minutes = num((await db.get(`SELECT COALESCE(SUM(minutes), 0) AS m FROM usage WHERE ${scope} AND day = ?`, key, day())).m);
    const t = { minutes: Math.min(minutes, MAX_MIN) };
    const acc = num((await db.get(`SELECT COALESCE(SUM(base_veil + pool_veil), 0) AS v FROM payouts WHERE ${scope} AND status = 'accrued'`, key)).v);
    const life = num((await db.get(`SELECT COALESCE(SUM(base_veil + pool_veil), 0) AS v FROM payouts WHERE ${scope} AND status != 'void'`, key)).v);
    const base = t.minutes * RATE_PER_MIN;
    const c = await db.get('SELECT node, mode, exp FROM conns WHERE sid = ?', s.id);
    // The stored wallet is an inf512-v1 envelope when a master key is set; the member sees the address.
    const wallet = s.wallet ? atrest.openWallet(s.id, s.wallet) : null;
    return {
      today: { minutes: t.minutes, maxMinutes: MAX_MIN, veil: base },
      pending: base + acc, claimable: acc, lifetime: life + base, wallet: wallet ?? null,
      connection: c && num(c.exp) > Date.now() ? { node: c.node, mode: c.mode, exp: num(c.exp) } : null,
      hold: hold.get(s.id) || null,
      signedIn: !!s.account,
      premium: isPremium(s),
    };
  }

  // The address in a queued payout. /v1/claim binds it to the Cumulus ID account when there is
  // one, otherwise to the session. A row that cannot be opened must not hide the rest of the queue.
  function openClaim({ sid, wallet, account }) {
    for (const scope of [account, sid]) {
      if (!scope) continue;
      try { return atrest.openPayout(scope, wallet); } catch { /* bound to the other id */ }
    }
    log.error(`payout wallet for session ${sid} could not be decrypted`);
    return null;
  }

  async function poolStats(db, d = day()) {
    const u = await db.get('SELECT COUNT(*) AS members, COALESCE(SUM(minutes), 0) AS minutes FROM usage WHERE day = ? AND minutes > 0', d);
    const r = (await db.get('SELECT estimated_usd, reported_usd FROM revenue WHERE day = ?', d)) || { estimated_usd: 0, reported_usd: null };
    const revenue = r.reported_usd == null ? num(r.estimated_usd) : num(r.reported_usd);
    const members = num(u.members);
    const s = split(members, revenue);
    return { day: d, members, minutes: num(u.minutes), revenueUsd: revenue, revenueSource: r.reported_usd == null ? 'estimated' : 'reported', poolUsd: s.usd.community, ...s };
  }

  async function closeEpoch(db, d) {
    if (d >= day()) fail(400, 'epoch_not_finished');
    if (await db.get('SELECT 1 AS x FROM epochs WHERE day = ?', d)) fail(409, 'epoch_already_closed');
    const p = await poolStats(db, d);
    // Minutes after the per-device and per-wallet caps; flagged sessions are paid into 'held'.
    const rows = (await fraud.epochRows(db, d)).filter((r) => r.minutes > 0);
    const total = rows.reduce((a, r) => a + r.minutes, 0);
    // Two closes of one day can both pass the check above (Postgres/D1 run requests side by side).
    // The primary keys on epochs and payouts let only one write; the other rolls back and is
    // answered like any repeat close instead of as a server error.
    await db.tx(async (t) => {
      // Holds off /admin/revenue for this day until the close has committed.
      await t.lock?.(`revenue:${d}`);
      for (const r of rows) {
        const m = memberShare({ poolUsd: p.poolUsd, myMinutes: r.minutes, totalMinutes: total, boost: p.boost, price: REF_PRICE });
        await t.run('INSERT INTO payouts (sid, day, minutes, base_veil, pool_usd, pool_veil, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
          r.sid, d, r.minutes, r.minutes * RATE_PER_MIN, m.usd, m.veil, r.held ? 'held' : 'accrued');
      }
      await t.run(`INSERT INTO epochs (day, members, minutes, revenue_usd, tier, community_pct, pool_usd, boost, price, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, d, p.members, p.minutes, p.revenueUsd, p.tier, p.percent.community, p.poolUsd, p.boost, REF_PRICE, new Date().toISOString());
      // /admin/revenue may have replaced the figure after poolStats read it. Paying out from the
      // old one would leave the revenue row and the payouts disagreeing, so roll back instead.
      const now = await t.get('SELECT estimated_usd, reported_usd FROM revenue WHERE day = ?', d);
      const nowUsd = !now ? 0 : now.reported_usd == null ? num(now.estimated_usd) : num(now.reported_usd);
      if (nowUsd !== p.revenueUsd) fail(409, 'revenue_changed');
    }).catch((e) => {
      if (/unique|duplicate key/i.test(e?.message || '') || e?.code === '23505') fail(409, 'epoch_already_closed');
      throw e;
    });
    return { ...p, paidMembers: rows.length, heldMembers: rows.filter((r) => r.held).length, cappedMinutes: p.minutes - total };
  }

  // ---------- ads and the 24-hour pass ----------
  // Contextual ads: chosen by the server's region only, never by user profile.
  const pickAd = (region) => {
    const pool = ADS.filter((a) => a.regions.includes(region) || a.regions.includes('global'));
    return (pool.length ? pool : ADS)[Math.floor(Math.random() * (pool.length || ADS.length))];
  };
  const publicAd = (a) => ({ id: a.id, mark: a.mark, title: a.title, body: a.body, url: a.url, sponsor: a.sponsor });
  async function countAd(db, s, a, kind) {
    const k = `${s.id}:${a.id}:${kind}`;
    if (adSeen.has(k)) return { counted: false };
    adSeen.set(k, Date.now()); // claimed before the first await, so a parallel copy sees it
    const d = day();
    const blocked = await fraud.adBlock(db, s, kind, d).catch((e) => { adSeen.delete(k); throw e; });
    if (blocked) { adSeen.delete(k); return { counted: false, reason: blocked }; }
    const v = kind === 'view' ? 1 : 0, c = kind === 'click' ? 1 : 0;
    const usd = kind === 'view' ? CPM_USD / 1000 : CPC_USD;
    // The check above and this write are separate requests on Postgres/D1, and events for different
    // ads do not share an adSeen key: the write carries the same limits, and nothing else is
    // counted unless it changed a row.
    // Per-member count only (no ad or site detail), so members can see the revenue they helped generate.
    const room = kind === 'view' ? 'member_ads.views < ?' : 'member_ads.clicks < ? AND member_ads.clicks < member_ads.views';
    const w = await db.run(`INSERT INTO member_ads (sid, day, views, clicks, usd) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (sid, day) DO UPDATE SET views = member_ads.views + excluded.views, clicks = member_ads.clicks + excluded.clicks, usd = member_ads.usd + excluded.usd
      WHERE ${room}`, s.id, d, v, c, usd, kind === 'view' ? fraud.cfg.adViews : fraud.cfg.adClicks);
    if (!(Number(w.changes) > 0)) { adSeen.delete(k); return { counted: false, reason: 'ad_limit' }; }
    await db.run(`INSERT INTO ad_stats (day, ad, views, clicks) VALUES (?, ?, ?, ?)
      ON CONFLICT (day, ad) DO UPDATE SET views = ad_stats.views + excluded.views, clicks = ad_stats.clicks + excluded.clicks`, d, a.id, v, c);
    await db.run(`INSERT INTO revenue (day, estimated_usd) VALUES (?, ?)
      ON CONFLICT (day) DO UPDATE SET estimated_usd = revenue.estimated_usd + excluded.estimated_usd`, d, usd);
    return { counted: true };
  }
  // A pass is good only for the session it was earned on, and only until it expires.
  const validPass = (s, pass) => {
    const p = verify(typeof pass === 'string' ? pass : '', TOKEN_SECRET);
    return p && p.typ === 'pass' && p.sid === hash(s.id).slice(0, 16) ? p : null;
  };

  // ---------- routes ----------
  const routes = {
    'GET /healthz': () => ({ ok: true }),

    // { cid_token } is an optional Cumulus ID access token. Without one the session is anonymous
    // (refused only when CID_REQUIRED=1).
    'POST /v1/session': async (db, req, body) => {
      // One IPv6 customer holds a whole /64 of addresses, so that is what gets the limit.
      limit(`s:${String(req.ip).includes(':') ? networkOf(req.ip, 4) : req.ip}`, 10, 3_600_000);
      const cidToken = body.cid_token ?? null;
      if (cidToken == null && CID_REQUIRED) fail(401, 'sign_in_required');
      const account = cidToken == null ? null : await cidAccount(cidToken);
      const checked = account ? await premiumUntil(cidToken) : 0;
      // No answer from the billing hub: keep what this person's other devices already have.
      const premium = checked ?? num((await db.get('SELECT MAX(premium_until) AS p FROM sessions WHERE account = ?', account))?.p);
      const id = randomBytes(12).toString('base64url'); const key = randomBytes(24).toString('base64url');
      await db.run('INSERT INTO sessions (id, key_hash, created, account, premium_until) VALUES (?, ?, ?, ?, ?)', id, hash(key), day(), account, premium);
      // Signing in again after buying (or cancelling) Premium updates every device of this person.
      if (account && checked !== null) await db.run('UPDATE sessions SET premium_until = ? WHERE account = ?', premium, account);
      // A wallet already linked on another of this person's devices applies here too: copy the
      // lookup tag for matching and store a fresh envelope bound to THIS session id.
      const w = account && await db.get('SELECT wallet_tag FROM sessions WHERE account = ? AND wallet IS NOT NULL LIMIT 1', account);
      if (w && w.wallet_tag != null) {
        // Re-seal under the new sid via any sibling session's plaintext view is impossible here
        // without the address; instead read the oldest envelope and re-bind it.
        const src = await db.get('SELECT id, wallet FROM sessions WHERE account = ? AND wallet IS NOT NULL ORDER BY created LIMIT 1', account);
        if (src?.wallet) {
          const addr = atrest.openWallet(src.id, src.wallet);
          await db.run('UPDATE sessions SET wallet = ?, wallet_tag = ? WHERE id = ?', atrest.sealWallet(id, addr), w.wallet_tag, id);
        }
      }
      await fraud.observe(db, req, { id, device_hash: null });
      return { token: `${id}.${key}`, signedIn: !!account, premium: premium > Date.now() };
    },

    // Where clients send people to sign in (the issuer, or its mirror).
    'GET /v1/cid': () => ({ issuer: CID_ISSUER, client: 'veil-vpn', required: CID_REQUIRED }),

    // `network`: the caller's country as Cloudflare sees it (never stored) and the VPN protocol to use there.
    // Where DPI drops plain WireGuard after the handshake (Russia and others), apps should start on AmneziaWG.
    'GET /v1/servers': async (db, req) => {
      await freshHealth();
      const cc = String(req.header('cf-ipcountry') || '').toUpperCase();
      const country = /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : null;
      return { servers: NODES.map(publicNode), network: { country, recommend: country && OBFUSCATE.has(country) ? 'amneziawg' : 'wireguard' } };
    },

    // The start-up ad: a curated ad and a ticket that is worth a pass once the ad has run its full time.
    'POST /v1/pass/start': async (db, req, body) => {
      const s = await auth(db, req); limit(`ps:${s.id}`, 60, 3_600_000);
      const a = pickAd(String(body.region || 'global'));
      const now = Date.now();
      const ticket = sign({ typ: 'adticket', sid: hash(s.id).slice(0, 16), ad: a.id, t: now, exp: now + 30 * 60_000 }, TOKEN_SECRET);
      return { ad: publicAd(a), seconds: PASS_AD_MS / 1000, ticket, hours: PASS_MS / 3_600_000 };
    },
    'POST /v1/pass/finish': async (db, req, body) => {
      const s = await auth(db, req); limit(`pf:${s.id}`, 60, 3_600_000);
      const now = Date.now();
      // Only a plain string: the replay check below keys on the exact value, so an array or object
      // wrapping a good ticket (which String() would unwrap) must not pass as a new ticket each time.
      const ticket = typeof body.ticket === 'string' && body.ticket.length <= 4096 ? body.ticket : null;
      const t = ticket && verify(ticket, TOKEN_SECRET, now);
      if (!t || t.typ !== 'adticket' || t.sid !== hash(s.id).slice(0, 16)) fail(400, 'bad_ticket');
      if (now - t.t < PASS_AD_MS - 1000) fail(425, 'ad_not_finished');
      const a = ADS.find((x) => x.id === t.ad);
      // Sending a ticket again (a retry after a lost answer) still gets a pass, but counts no second view.
      if (a && !usedTickets.has(ticket)) {
        usedTickets.set(ticket, t.exp);
        await countAd(db, s, a, 'view').catch(() => {});
      }
      const exp = now + PASS_MS;
      return { pass: sign({ typ: 'pass', sid: hash(s.id).slice(0, 16), exp }, TOKEN_SECRET), exp };
    },
    // Whether this session's pass (sent back by the app) is still good, and until when.
    'POST /v1/pass/check': async (db, req, body) => {
      const s = await auth(db, req);
      const p = validPass(s, body.pass);
      return { required: PASS_REQUIRED && !isPremium(s), exp: p ? p.exp : 0 };
    },

    'POST /v1/connect': async (db, req, body) => {
      const s = await auth(db, req); limit(`c:${s.id}`, 30, 600_000);
      if (PASS_REQUIRED && !isPremium(s) && !validPass(s, body.pass)) fail(402, 'pass_required');
      const n = nodeById(String(body.server || ''));
      await freshHealth();
      if (!health.get(n.id).up && !DEV) fail(503, 'server_offline');
      // No mode means the browser proxy. A mode we do not know (a typo, an old build, a number)
      // is refused: quietly handing out a proxy instead would leave a "VPN" app tunnelling nothing.
      if (body.mode != null && !MODES.includes(body.mode)) fail(400, 'bad_mode');
      const mode = body.mode ?? 'proxy';
      // VLESS and Shadowsocks have one credential per node, so they cannot follow a single user into Tor.
      const tor = body.tor === true && !PROXY_MODES.includes(mode);
      if (tor && !n.tor) fail(400, 'tor_unavailable');
      // Tracker blocking is on unless the user switched it off. Xray's resolver is node-wide, so it stays on.
      const block = PROXY_MODES.includes(mode) ? true : body.block !== false;
      // Geo routing is opt-in. Omitted unless the client turned the Settings switch on.
      // VLESS and Shadowsocks share Xray node-wide, so geo routing does not apply to them.
      const geo = body.geo === true && !PROXY_MODES.includes(mode);
      // "manual": a set-up for another device (a .conf / .ovpn file or IKEv2 details) that lasts 7 days
      // and earns nothing; it does not replace this device's own connection lease.
      const manual = body.manual === true;
      const exp = Date.now() + (manual ? MANUAL_TTL : TOKEN_TTL);
      if (mode !== 'proxy' && !modesOf(n).includes(mode)) fail(400, `${mode}_unavailable`);
      if (serviceBlocks(health.get(n.id).services, mode)) fail(503, 'server_offline');
      if (manual && mode === 'proxy') fail(400, 'manual_needs_vpn_protocol');
      // Recorded only once the server has accepted the device: a failed connect must not
      // leave a "live" connection behind that heartbeats could earn on.
      const live = async () => {
        if (manual) return;
        const was = await db.get('SELECT node, mode, exp FROM conns WHERE sid = ?', s.id);
        await db.run(`INSERT INTO conns (sid, node, mode, exp) VALUES (?, ?, ?, ?)
          ON CONFLICT (sid) DO UPDATE SET node = excluded.node, mode = excluded.mode, exp = excluded.exp`, s.id, n.id, mode, exp);
        // An IKEv2 / OpenVPN login left behind (another server, or another protocol) stays good until its
        // lease ends, and disconnect only knows the latest connection: end it now. Only on a server that answers.
        const kept = was?.node === n.id && LOGIN_MODES.includes(mode);
        if (was && LOGIN_MODES.includes(was.mode) && !kept && num(was.exp) > Date.now() && health.get(was.node)?.up) await dropLogin(s, was.node);
      };

      if (PROXY_MODES.includes(mode)) {
        const bundle = clientBundle(n, mode);
        await live();
        return { mode, server: publicNode(n), exp, tor: false, block: true, manual, [responseKey(mode)]: bundle };
      }
      if (LOGIN_MODES.includes(mode)) {
        const acct = account(s, n);
        await agent(n, 'POST', '/accounts', { ...acct, exp, tor, block, manual, protocol: mode, ...(geo && { geo: true }) });
        await live();
        const common = { mode, server: publicNode(n), exp, tor, block, manual, ...(geo && { geo: true }) };
        if (mode === 'ikev2') return { ...common, ikev2: { server: n.ikev2.host, remoteId: n.ikev2.remoteId || n.ikev2.host, username: acct.user, password: acct.pass, auth: 'eap-mschapv2', dns: n.ikev2.dns || '10.66.0.1' } };
        return { ...common, openvpn: { username: acct.user, password: acct.pass, profile: ovpnProfile(n) } };
      }
      // WireGuard, and AmneziaWG: WireGuard with junk packets and changed headers (Jc..H4), which
      // DPI in Russia does not recognise. Same keys and peer handling; its own interface and address pool.
      if (mode === 'wireguard' || mode === 'amneziawg') {
        const pub = String(body.publicKey || '');
        if (!/^[A-Za-z0-9+/]{43}=$/.test(pub)) fail(400, 'bad_public_key');
        const net = WG_NET[mode];
        const columns = (await hasLeases(db)) ? 'pubkey, sid, node, ip, exp, manual' : 'pubkey, sid, node, ip';
        const old = await db.get(`SELECT ${columns} FROM wg_peers WHERE pubkey = ?`, pub);
        const keep = old && old.node === n.id && String(old.ip).startsWith(`${net}.`) ? String(old.ip) : null;
        if (!old || old.sid !== s.id) await trimPeers(db, s.id, pub);
        const ip = await reserveWgIp(db, { pubkey: pub, sid: s.id, node: n.id, exp, manual: manual ? 1 : 0 }, net, keep);
        // Connects sent at the same moment can all make room before any of them has stored its key. Count
        // again now that ours is stored, and take it back before the node hears of it if the limit is passed.
        if ((!old || old.sid !== s.id) && (await hasLeases(db))
          && num((await db.get('SELECT COUNT(*) AS c FROM wg_peers WHERE sid = ?', s.id)).c) > MAX_PEERS) {
          if (old) await savePeer(db, { ...old, ip: String(old.ip) }).catch(() => {});
          else await db.run('DELETE FROM wg_peers WHERE pubkey = ?', pub);
          fail(429, 'peer_limit');
        }
        // The same key moving between wg0 and awg0 on one node: drop it from the other interface first.
        if (old && old.node === n.id && String(old.ip) !== ip) await agent(n, 'POST', '/peers/remove', { publicKey: pub, ip: String(old.ip) }).catch(() => {});
        try {
          await agent(n, 'POST', '/peers', { publicKey: pub, ip, tor, block, exp, ...(geo && { geo: true }) });
        } catch (e) {
          // The node never got it: put the table back as it was.
          if (old) await savePeer(db, { ...old, ip: String(old.ip) }).catch(() => {});
          else await db.run('DELETE FROM wg_peers WHERE pubkey = ?', pub);
          throw e;
        }
        // The key left another server, which still has it until its lease ends (7 days for a set-up file),
        // and the table no longer says so: tell it now. Only for this session's own key, and only a server
        // that answers, so moving off a dead one is not held up.
        if (old && old.node !== n.id && old.sid === s.id && health.get(old.node)?.up) {
          await agent(NODES.find((x) => x.id === old.node), 'POST', '/peers/remove', { publicKey: pub, ip: String(old.ip) }).catch(() => {});
        }
        await live();
        const cfg = mode === 'amneziawg' ? n.awg : n.wg;
        const base = { address: `${ip}/32`, dns: cfg.dns || n.wg?.dns || '10.66.0.1', peerPublicKey: cfg.publicKey, endpoint: cfg.endpoint, allowedIps: '0.0.0.0/0, ::/0', keepalive: 25 };
        if (mode === 'wireguard') return { mode, server: publicNode(n), exp, tor, block, ...(geo && { geo: true }), wireguard: base };
        const { jc, jmin, jmax, s1, s2, h1, h2, h3, h4 } = n.awg;
        return { mode, server: publicNode(n), exp, tor, block, ...(geo && { geo: true }), amneziawg: { ...base, jc, jmin, jmax, s1, s2, h1, h2, h3, h4 } };
      }
      const token = sign({ sid: hash(s.id).slice(0, 16), node: n.id, exp, ...(tor && { tor: true }), ...(!block && { block: false }), ...(geo && { geo: true }) }, TOKEN_SECRET);
      await live();
      return { mode: 'proxy', server: publicNode(n), exp, tor, block, ...(geo && { geo: true }), proxy: { scheme: n.proxy.scheme, host: n.proxy.host, port: n.proxy.port, username: 'veil', password: token } };
    },

    'POST /v1/disconnect': async (db, req) => {
      const s = await auth(db, req);
      const c = await db.get('SELECT node, mode FROM conns WHERE sid = ?', s.id);
      await db.run('DELETE FROM conns WHERE sid = ?', s.id);
      // IKEv2 / OpenVPN: this device's login lease ends on that node (set-ups for other devices keep their 7 days).
      if (c && LOGIN_MODES.includes(c.mode)) await dropLogin(s, c.node);
      // The same goes for WireGuard: only this device's own keys, not the set-up files made for others.
      const ownOnly = (await hasLeases(db)) ? ' AND manual = 0' : '';
      for (const p of await db.all(`SELECT pubkey, node, ip FROM wg_peers WHERE sid = ?${ownOnly}`, s.id)) await dropPeer(db, p);
      return { ok: true };
    },

    // One rewarded minute per call, at most once every 55 s, only while a connection is live.
    'POST /v1/heartbeat': async (db, req, body) => {
      const s = await auth(db, req);
      const c = await db.get('SELECT exp FROM conns WHERE sid = ?', s.id);
      if (!c || num(c.exp) < Date.now()) fail(409, 'not_connected');
      const t = await today(db, s.id); const now = Date.now();
      let credited = false, reason = null;
      if (body.active === true && now - t.last_beat >= 55_000 && t.minutes < MAX_MIN) {
        const d = day();
        reason = await fraud.earnBlock(db, req, s, d);
        if (!reason) {
          // The 55 s and daily limits are repeated inside the write: parallel heartbeats all
          // read the same row above, and only one of them may add the minute.
          const w = await db.run(`INSERT INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 1, ?)
            ON CONFLICT (sid, day) DO UPDATE SET minutes = usage.minutes + 1, last_beat = excluded.last_beat
            WHERE usage.last_beat <= ? AND usage.minutes < ?`, s.id, d, now, now - 55_000, MAX_MIN);
          credited = w.changes > 0;
          // The network limit was passed by others between the check and here: take the minute back.
          if (credited && !(await fraud.claimNetwork(db, req, s, d))) {
            await db.run('UPDATE usage SET minutes = minutes - 1 WHERE sid = ? AND day = ?', s.id, d);
            credited = false; reason = 'network_limit';
          }
        }
        if (reason) hold.set(s.id, reason); else hold.delete(s.id);
      }
      return { credited, reason, ...(await me(db, s)) };
    },

    'GET /v1/me': async (db, req) => me(db, await auth(db, req)),

    // Trackers blocked today on the current connection. The node keeps only a count, never the names.
    'GET /v1/blocked': async (db, req) => {
      const s = await auth(db, req);
      const c = await db.get('SELECT node, mode, exp FROM conns WHERE sid = ?', s.id);
      if (!c || num(c.exp) < Date.now()) return { blocked: 0, connected: false };
      const n = NODES.find((x) => x.id === c.node);
      if (!n) return { blocked: 0, connected: false };
      const p = new URLSearchParams({ sid: hash(s.id).slice(0, 16) });
      const own = (await hasLeases(db)) ? 'ORDER BY manual, exp DESC' : '';
      const wg = await db.get(`SELECT ip FROM wg_peers WHERE sid = ? AND node = ? ${own} LIMIT 1`, s.id, n.id);
      if (wg) p.set('ip', String(wg.ip));
      if (c.mode === 'ikev2' || c.mode === 'openvpn') p.set('acct', account(s, n).user);
      try { const r = await agent(n, 'GET', `/blocked?${p}`); return { blocked: Number(r.blocked) || 0, connected: true }; }
      catch { return { blocked: 0, connected: true }; }
    },

    'POST /v1/wallet': async (db, req, body) => {
      const s = await auth(db, req);
      // Only a string: String(['<address>']) would otherwise pass the check below.
      if (body.address != null && typeof body.address !== 'string') fail(400, 'bad_solana_address');
      const w = body.address ?? null;
      if (w !== null && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w)) fail(400, 'bad_solana_address');
      const tag = w === null ? null : atrest.walletTag(w);
      const wb = await fraud.walletBlock(db, s, tag); if (wb) fail(409, wb);
      // One wallet per person: it applies to every device signed in with the same Cumulus ID.
      // Stored as an inf512-v1 envelope bound to each session's id, plus a keyed tag for matching.
      if (w === null) {
        await db.run('UPDATE sessions SET wallet = NULL, wallet_tag = NULL WHERE ' + (s.account ? 'account = ?' : 'id = ?'), s.account ?? s.id);
      } else {
        const rows = await db.all('SELECT id, wallet, wallet_tag FROM sessions WHERE ' + (s.account ? 'account = ?' : 'id = ?'), s.account ?? s.id);
        const written = [];
        for (const r of rows) {
          const sealed = atrest.sealWallet(r.id, w);
          await db.run('UPDATE sessions SET wallet = ?, wallet_tag = ? WHERE id = ?', sealed, tag, r.id);
          written.push([r, sealed]);
        }
        // Links sent at the same moment can all pass the check above. Count again now that ours is stored,
        // and put the previous wallet back if the limit is passed (unless it has been changed since).
        const over = await fraud.walletBlock(db, s, tag);
        if (over) {
          for (const [r, sealed] of written) await db.run('UPDATE sessions SET wallet = ?, wallet_tag = ? WHERE id = ? AND wallet = ?', r.wallet, r.wallet_tag, r.id, sealed);
          fail(409, over);
        }
      }
      return me(db, { ...s, wallet: w });
    },

    // Moves accrued payouts to the settlement queue. On-chain settlement is a separate job.
    'POST /v1/claim': async (db, req) => {
      const s = await auth(db, req);
      // Banning one session voids only its own rows: the person's other sessions must not cash out.
      if (await fraud.banned(db, s)) fail(409, 'under_review');
      if (!s.wallet) fail(400, 'no_wallet');
      const [scope, key] = mine(s);
      // The settlement queue only groups by wallet; each payout row carries an envelope the
      // settlement job can open with this session's (or account's) id as its info binding.
      const stored = atrest.sealPayoutBatch(s.account || s.id, atrest.openWallet(s.id, s.wallet));
      // The ban check above and this write are separate requests on Postgres/D1, so a ban can land
      // in between. The write therefore carries the same rule: rows a banned identity has a part in
      // stay 'accrued' (release lets them be claimed again), and the member is told under_review
      // instead of being shown them as queued.
      // The address was read at sign-in of this request. Another device of the same person can
      // change or remove it before this write (a member who removes a wallet they lost must not
      // have a claim in flight pay it), so the write only happens while the session still holds
      // exactly the stored value that was read; otherwise nothing is queued and the claim answers
      // wallet_changed, and a retry queues to the current address.
      const r = await db.run(`UPDATE payouts SET status = 'queued', wallet = ?, wallet_tag = ? WHERE ${scope} AND status = 'accrued' AND ${fraud.notBanned}
        AND EXISTS (SELECT 1 FROM sessions w WHERE w.id = ? AND w.wallet = ?)`,
        stored, atrest.walletTag(atrest.openWallet(s.id, s.wallet)), key, s.id, s.wallet);
      if (!(Number(r.changes) > 0)) {
        if (await fraud.banned(db, s)) fail(409, 'under_review');
        const now = await db.get('SELECT wallet FROM sessions WHERE id = ?', s.id);
        if (!now || now.wallet !== s.wallet) fail(409, 'wallet_changed');
      }
      return { queued: Number(r.changes) || 0, ...(await me(db, s)) };
    },

    // Contextual ads: chosen by the server's region only, never by user profile.
    // VEIL Premium members get no ad.
    'GET /v1/ads': async (db, req) => {
      if (req.header('authorization')) {
        const s = await auth(db, req).catch(() => null);
        if (isPremium(s)) return { premium: true };
      }
      return publicAd(pickAd(req.query.get('region') || 'global'));
    },

    'POST /v1/ads/event': async (db, req, body) => {
      const s = await auth(db, req);
      if (isPremium(s)) fail(409, 'premium_no_ads');
      // A typo or junk kind used to be counted as a paid view; only 'view' (default) and 'click' count.
      if (typeof body.ad !== 'string' || !body.ad || body.ad.length > 128) fail(400, 'bad_ad');
      const kind = body.kind === undefined || body.kind === null ? 'view' : body.kind;
      if (kind !== 'view' && kind !== 'click') fail(400, 'bad_kind');
      const a = ADS.find((x) => x.id === body.ad) || fail(404, 'unknown_ad');
      return countAd(db, s, a, kind);
    },

    'GET /v1/pool': async (db, req) => {
      const d = req.query.get('day') || day();
      if (!isDay(d)) fail(400, 'bad_day');
      const closed = await db.get('SELECT 1 AS x FROM epochs WHERE day = ?', d);
      return { ...(await poolStats(db, d)), closed: !!closed, refPrice: REF_PRICE };
    },

    // Ad revenue: today's network revenue and pool, what this member's ad views generated,
    // their estimated share, and recent closed epochs with their own payout.
    'GET /v1/revenue': async (db, req) => {
      const s = await auth(db, req); const d = day();
      const p = await poolStats(db, d);
      const ads = await db.get('SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(clicks), 0) AS clicks FROM ad_stats WHERE day = ?', d);
      const m = (await db.get('SELECT views, clicks, usd FROM member_ads WHERE sid = ? AND day = ?', s.id, d)) || { views: 0, clicks: 0, usd: 0 };
      const mine = { views: num(m.views), clicks: num(m.clicks), usd: num(m.usd) };
      const minutes = (await today(db, s.id)).minutes;
      const share = memberShare({ poolUsd: p.poolUsd, myMinutes: minutes, totalMinutes: p.minutes, boost: p.boost, price: REF_PRICE });
      const history = (await db.all(`SELECT e.day, e.revenue_usd AS "revenueUsd", e.pool_usd AS "poolUsd", e.tier, e.community_pct AS "communityPct", e.members,
        COALESCE(p.minutes, 0) AS minutes, COALESCE(p.pool_usd, 0) AS "myUsd", COALESCE(p.pool_veil, 0) AS "myVeil", p.status
        FROM epochs e LEFT JOIN payouts p ON p.day = e.day AND p.sid = ? ORDER BY e.day DESC LIMIT 14`, s.id))
        .map((h) => ({ ...h, revenueUsd: num(h.revenueUsd), poolUsd: num(h.poolUsd), communityPct: num(h.communityPct), members: num(h.members),
          minutes: num(h.minutes), myUsd: num(h.myUsd), myVeil: num(h.myVeil) }));
      return { today: { ...p, views: num(ads.views), clicks: num(ads.clicks) }, mine: { ...mine, minutes, shareUsd: share.usd, shareVeil: share.veil, weight: share.weight }, history, refPrice: REF_PRICE };
    },

    'GET /v1/epochs': async (db) => ({ epochs: await db.all('SELECT * FROM epochs ORDER BY day DESC LIMIT 60') }),

    // Replace the impression estimate with the ad network's reported revenue for a day.
    'POST /admin/revenue': async (db, req, body) => {
      admin(req);
      const usd = typeof body.usd === 'number' || (typeof body.usd === 'string' && body.usd.trim() !== '') ? Number(body.usd) : NaN;
      if (!isDay(body.day) || !Number.isFinite(usd) || usd < 0 || usd > MAX_DAY_REVENUE_USD) fail(400, 'bad_input');
      // A closed epoch has already been paid out from the old figure; changing it now would make
      // /v1/pool disagree with the payouts and epochs rows.
      if (await db.get('SELECT 1 AS x FROM epochs WHERE day = ?', body.day)) fail(409, 'epoch_already_closed');
      // The check above and the write are separate requests on Postgres/D1, so a close can land in
      // between. The write itself therefore only happens while the day is still open; if it
      // changed nothing, the day was closed meanwhile.
      // On Postgres that is not enough for a close that has not committed yet, so the write also waits
      // for the day's lock and then sees the epoch.
      const write = (t) => t.run(`INSERT INTO revenue (day, estimated_usd, reported_usd) SELECT ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM epochs WHERE day = ?)
        ON CONFLICT (day) DO UPDATE SET reported_usd = excluded.reported_usd WHERE NOT EXISTS (SELECT 1 FROM epochs WHERE day = ?)`,
        body.day, usd, body.day, body.day);
      const w = db.locked ? await db.locked(`revenue:${body.day}`, write) : await write(db);
      if (!w || !(Number(w.changes) > 0)) fail(409, 'epoch_already_closed');
      return poolStats(db, body.day);
    },

    'POST /admin/epoch/close': (db, req, body) => {
      admin(req);
      const d = body.day || day(Date.now() - 86_400_000);
      if (!isDay(d)) fail(400, 'bad_day');
      return closeEpoch(db, d);
    },

    // Fraud review: flagged sessions and their held payouts; release (pay) or ban (void).
    'GET /admin/fraud': async (db, req) => {
      admin(req);
      const flagged = (await fraud.review(db)).map((r) => ({ ...r, created: String(r.created), heldVeil: num(r.heldVeil) }));
      return { flagged, rules: fraud.cfg };
    },
    // The id must name a real session: a typo, an empty body or a non-string (which String()
    // would turn into "[object Object]") used to answer 200 with 0 rows, so a ban that never
    // happened looked like one that found nothing to void.
    'POST /admin/fraud/release': async (db, req, body) => { admin(req); return { released: await fraud.release(db, await reviewSid(db, body.sid)) }; },
    'POST /admin/fraud/ban': async (db, req, body) => { admin(req); return { voided: await fraud.ban(db, await reviewSid(db, body.sid)) }; },

    // Queued payouts, one entry per wallet. With ?rows=1 each entry also lists the rows its amount
    // is made of; the settlement job reports exactly those back to /admin/settlement/paid.
    'GET /admin/settlement-queue': async (db, req) => {
      admin(req);
      // One query, so an entry's amount and its rows cannot disagree when a claim lands meanwhile.
      const rows = await db.all(`SELECT payouts.sid AS sid, payouts.day AS day, payouts.wallet AS wallet, payouts.wallet_tag AS tag,
        payouts.base_veil + payouts.pool_veil AS veil, s.account AS account
        FROM payouts LEFT JOIN sessions s ON s.id = payouts.sid WHERE payouts.status = 'queued' AND ${fraud.notBanned}
        ORDER BY payouts.day, payouts.sid`);
      // Group by the keyed wallet tag (stable across claims; rows queued before tags existed hold
      // the plain address).
      const groups = new Map();
      for (const r of rows) {
        const key = r.tag ?? r.wallet;
        const g = groups.get(key) || groups.set(key, { key, first: r, veil: 0, payouts: [] }).get(key);
        g.veil += num(r.veil);
        g.payouts.push({ sid: r.sid, day: String(r.day) });
      }
      const withRows = req.query.get('rows') === '1';
      return { queue: [...groups.values()].map((g) => ({
        // One row per group is opened to recover the address: the envelope and the id it is bound to
        // come from the same row.
        wallet: g.key == null ? null : openClaim(g.first),
        veil: Math.round(g.veil * 1e6) / 1e6, epochs: g.payouts.length,
        ...(withRows && { payouts: g.payouts }),
      })) };
    },

    // Records that queued rows were paid, so they leave the queue and are not paid twice. Rows are
    // named one by one: marking "everything queued for this wallet" would also cover a claim made
    // after the queue was read. Safe to repeat. A row that is no longer queued is left as it is and
    // reported back (e.g. 'void' when a ban landed after the queue was read).
    'POST /admin/settlement/paid': async (db, req, body) => {
      admin(req);
      const list = body.payouts;
      // The whole list is checked before anything is written.
      if (!Array.isArray(list) || !list.length || list.length > MAX_PAID_ROWS
        || !list.every((p) => p && typeof p.sid === 'string' && p.sid && p.sid.length <= 128 && isDay(p.day))) fail(400, 'bad_payouts');
      let paid = 0, alreadyPaid = 0;
      const skipped = [];
      for (const { sid, day: d } of list) {
        const w = await db.run(`UPDATE payouts SET status = 'paid' WHERE sid = ? AND day = ? AND status = 'queued'`, sid, d);
        if (Number(w.changes) > 0) { paid++; continue; }
        const row = await db.get('SELECT status FROM payouts WHERE sid = ? AND day = ?', sid, d);
        if (row?.status === 'paid') alreadyPaid++;
        else skipped.push({ sid, day: d, status: row?.status ?? null });
      }
      return { paid, alreadyPaid, skipped };
    },
  };

  // Returns [status, body]. `readBody` is called only for POST and must resolve to parsed JSON.
  async function handle(db, req, readBody) {
    if (Date.now() - swept > 60_000) sweep();
    const h = routes[`${req.method} ${req.path}`];
    if (!h) return [404, { error: 'not_found' }];
    try {
      const body = req.method === 'POST' ? await readBody() : {};
      return [200, await h(db, req, body)];
    } catch (e) {
      if (e instanceof HttpError) return [e.code, { error: e.message }];
      log.error(e.message);
      // With DEBUG_ERRORS the cause rides in the body: tail/logs need account access a runner
      // may not have. The message is ours (a driver or agent error), never user data.
      const detail = process.env.DEBUG_ERRORS === '1' ? { detail: e.message } : {};
      return [502, { error: 'upstream_error', ...detail }];
    }
  }

  return { handle, closeEpoch, pollHealth, sweep, purgeLeases, fraud, health, atrest };
}

export const MAX_BODY_BYTES = 16_384;

// Reads the body of a fetch Request without ever holding much more than the limit: request.text()
// would buffer the whole upload first, and this runs before the caller is authenticated.
export async function readBodyText(request, max = MAX_BODY_BYTES) {
  const tooLarge = () => new HttpError(413, 'body_too_large');
  if (Number(request.headers.get('content-length')) > max) throw tooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return new TextDecoder().decode(Buffer.concat(chunks));
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
}

// Parses a JSON body of at most 16 KB.
export function parseBody(text) {
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large');
  if (!text) return {};
  try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : {}; } catch { throw new HttpError(400, 'bad_json'); }
}
