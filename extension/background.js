// VEIL</>™ extension background worker (Chrome / Edge / Firefox, Manifest V3).
// Routes this browser's traffic through a VEIL node's HTTPS proxy, answers its auth
// challenge with a short-lived token, sends reward heartbeats and enforces the kill switch.
import { CONTROL_URL, CID_ISSUER, CID_RETURN } from './config.js';
import { seal, open as openSealed, isSealed } from './inf512.js';

const S = { local: chrome.storage.local, session: chrome.storage.session };
// Secrets in chrome.storage.local (session token, Cumulus ID token, ad pass) are sealed with inf512-v1.
// A value saved in plain text by an older version is read as-is and sealed the next time it is written.
const SECRET = new Set(['session', 'cid', 'pass']);
const get = async (area, k) => {
  const v = (await S[area].get(k))[k];
  if (area !== 'local' || !SECRET.has(k) || !isSealed(v)) return v;
  try { return await openSealed(v, k); } catch { await S.local.remove(k); return undefined; }
};
const set = async (area, k, v) => S[area].set({ [k]: area === 'local' && SECRET.has(k) ? await seal(v, k) : v });
const DEFAULTS = { block: true, geo: false, kill: true, tor: false, auto: false, earn: true, proto: 'HTTPS' };
const settings = async () => ({ ...DEFAULTS, ...(await get('local', 'settings')) });

// ---------- control API ----------
// A random install ID, sent with every call so the server can tell one device from many
// (fraud protection: one earning session per device). The server stores only a keyed hash.
async function device() {
  let d = await get('local', 'device');
  if (!d) { d = [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, '0')).join(''); await set('local', 'device', d); }
  return d;
}
const idHeaders = async () => ({ 'x-veil-device': await device(), 'x-veil-platform': typeof chrome.proxy.onRequest !== 'undefined' ? 'firefox' : 'chrome' });
// Anyone may use VEIL VPN without signing in: with no session yet, this gets an anonymous one.
// Signing in with Cumulus ID (below) replaces it with a session tied to the person.
let anonPending = null;
async function anonSession() {
  anonPending ??= (async () => {
    const r = await fetch(`${CONTROL_URL}/v1/session`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(await idHeaders()) }, body: '{}',
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.token) throw new Error(j.error || `http_${r.status}`);
    // A sign-in that finished while this was on its way wins: do not put an anonymous session over it.
    const newer = await get('local', 'session');
    if (newer) return newer;
    await set('local', 'session', j.token);
    return j.token;
  })().finally(() => { anonPending = null; });
  return anonPending;
}
async function session() {
  return (await get('local', 'session')) || anonSession();
}
async function api(path, { method = 'GET', body } = {}, retried = false) {
  const token = path === '/v1/servers' || path.startsWith('/v1/ads?') || path === '/v1/pool' ? await get('local', 'session') : await session();
  const r = await fetch(`${CONTROL_URL}${path}`, {
    method, headers: { ...(token && { authorization: `Bearer ${token}` }), 'content-type': 'application/json', ...(await idHeaders()) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // The server no longer accepts this session: drop it and carry on with a fresh anonymous one.
  // A late answer about an older session must not drop the one that has replaced it.
  if (r.status === 401) {
    if (await get('local', 'session') === token) await forgetSignIn();
    if (!retried) return api(path, { method, body }, true);
    throw new Error('sign_in_required');
  }
  const j = await r.json().catch(() => ({}));
  // The server refuses the stored pass (another session's, or expired by its clock): forget it,
  // so the ad gate is offered again instead of the app believing it is still unlocked.
  if (j.error === 'pass_required') await S.local.remove('pass');
  if (!r.ok) throw new Error(j.error || `http_${r.status}`);
  return j;
}

// ---------- Cumulus ID sign-in ----------
// OAuth 2.0 code + PKCE against Cumulus ID (CID_ISSUER: id.cumuluscloud.app or a mirror). The popup
// cannot stay open while the person signs in, so this worker opens a tab, watches for the return page
// (CID_RETURN, on the VEIL VPN site) and trades the one-time code here. The CID access token is sent
// once to the control server, which ties this device's session to the person.
const CID_CLIENT = 'veil-vpn';
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomB64 = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function signIn({ create = false } = {}) {
  const verifier = randomB64(48);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomB64(16);
  const u = new URL('/api/id/authorize', CID_ISSUER);
  u.search = new URLSearchParams({ client_id: CID_CLIENT, redirect_uri: CID_RETURN, code_challenge: challenge, code_challenge_method: 'S256', state, ...(create && { prompt: 'create' }) }).toString();
  await set('local', 'cidPending', { verifier, state, at: Date.now() });
  await S.local.remove('cidError');
  const tab = await chrome.tabs.create({ url: u.toString() });
  await set('local', 'cidTab', tab.id);
  return { opened: true };
}
// The return URL can be reported twice (redirect, reload) before the first trade is done; both
// would read the same pending sign-in, and the second trade of the one-time code fails and shows an
// error over a sign-in that worked. One trade per state at a time.
const finishing = new Set();
async function finishSignIn(url, tabId) {
  const q = new URL(url).searchParams;
  const st = q.get('state');
  if (finishing.has(st)) return;
  finishing.add(st);
  try { await finishOnce(q, tabId); } finally { finishing.delete(st); }
}
async function finishOnce(q, tabId) {
  const pending = await get('local', 'cidPending');
  if (!pending || Date.now() - pending.at > 30 * 60_000) return;
  // Any page can send a tab to the return URL with a code. One that does not carry this sign-in's
  // state is not ours: leave it, and keep the pending sign-in so it cannot be cancelled that way.
  if (q.get('state') !== pending.state) return;
  await S.local.remove('cidPending');
  try {
    // Cumulus ID sends the person back with ?error= (and no code) when they cancel or it refuses.
    if (!q.get('code')) throw new Error('cid_failed');
    let tok;
    try {
      const r = await fetch(new URL('/api/id/token', CID_ISSUER), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: q.get('code'), code_verifier: pending.verifier, client_id: CID_CLIENT, redirect_uri: CID_RETURN }),
      });
      tok = await r.json().catch(() => ({}));
      if (!r.ok || !tok.access_token) throw new Error('cid_failed');
    } catch (e) { throw new Error(e.message === 'cid_failed' ? e.message : 'cid_unreachable'); }
    const r = await fetch(`${CONTROL_URL}/v1/session`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(await idHeaders()) }, body: JSON.stringify({ cid_token: tok.access_token }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.token) throw new Error(j.error || 'cid_failed');
    await S.local.remove('pass');   // earned on the session this one replaces
    await set('local', 'session', j.token);
    await set('local', 'cid', { profile: { username: tok.profile?.username || null, email: tok.profile?.email || null }, token: tok.access_token });
  } catch (e) {
    await set('local', 'cidError', e.message);
  }
  if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
}
// The ad pass is tied to the session, so a new session needs a new pass.
async function forgetSignIn() { await S.local.remove(['session', 'cid', 'pass']); }
// The 24-hour pass earned by watching a curated ad; sent with every connect.
async function currentPass() {
  const p = await get('local', 'pass');
  return p && p.exp > Date.now() + 60_000 ? p : null;
}
async function signOut() {
  const c = await get('session', 'conn');
  // Wait for the server to hear it while this session still exists.
  if (c && c.state !== 'off') await (await disconnect()).told;
  const cid = await get('local', 'cid');
  await forgetSignIn();
  // Ends the Cumulus ID session this extension started (best effort; the device is signed out either way).
  if (cid?.token) fetch(new URL('/api/id/signout', CID_ISSUER), { method: 'POST', headers: { authorization: `Bearer ${cid.token}` } }).catch(() => {});
  return { signedIn: false };
}
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url && info.url.startsWith(CID_RETURN.split('?')[0]) && ['code', 'error'].some((k) => new URL(info.url).searchParams.has(k))) finishSignIn(info.url, tabId);
});

// ---------- proxy control ----------
// Chrome / Edge: one browser-wide proxy setting. Firefox: proxy.onRequest decides per request
// (its proxy.settings needs private-browsing access and is meant for whole-browser settings).
const CONTROL_HOST = new URL(CONTROL_URL).hostname;
const FIREFOX = typeof chrome.proxy.onRequest !== 'undefined';
let route;   // Firefox: the current proxy, or null for direct. undefined = not loaded yet.
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
async function applyProxy(p) {
  if (FIREFOX) { route = { scheme: p.scheme, host: p.host, port: p.port }; return set('session', 'route', route); }
  await chrome.proxy.settings.set({
    scope: 'regular',
    value: { mode: 'fixed_servers', rules: { singleProxy: { scheme: p.scheme, host: p.host, port: p.port }, bypassList: ['<local>', CONTROL_HOST] } },
  });
}
const clearProxy = () => FIREFOX
  ? (route = null, S.session.remove('route'))
  : chrome.proxy.settings.clear({ scope: 'regular' });
if (FIREFOX) {
  chrome.proxy.onRequest.addListener(async (d) => {
    if (route === undefined) route = (await get('session', 'route')) || null;   // event page woke up
    const host = new URL(d.url).hostname;
    if (!route || host === CONTROL_HOST || LOCAL.test(host)) return { type: 'direct' };
    // The closing null matters: without it Firefox falls back to its own proxy settings (the system
    // proxy, say) when the node does not answer, and traffic leaves outside the kill switch.
    return [{ type: route.scheme === 'https' ? 'https' : 'http', host: route.host, port: route.port, failoverTimeout: 5 }, null];
  }, { urls: ['<all_urls>'] });
}

// Sends one request through the tunnel; the node answers it itself. Only a 204 from
// the node counts as protected.
async function probe() {
  try {
    const r = await fetch(`http://veil-check.invalid/?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    return r.status === 204 && r.headers.has('x-veil-node');
  } catch { return false; }
}

// Counts the person's own connect / disconnect clicks, so a connect or reconnect that was already
// on its way when they clicked (Cancel, say) does not undo what they asked for.
let clicks = 0;
async function connect(server, { reconnect = false } = {}) {
  if (!reconnect) clicks++;
  const asked = clicks;
  const overtaken = async () => {
    if (asked === clicks) return false;
    if ((await get('session', 'conn'))?.state === 'off') { await clearProxy(); await S.session.remove('creds'); }
    return true;
  };
  const prev = await get('session', 'conn');
  if (!reconnect) await set('session', 'conn', { state: 'connecting', server, since: 0 });
  try {
    const st = await settings();
    const r = await api('/v1/connect', { method: 'POST', body: { server, mode: 'proxy', tor: st.tor === true, block: st.block !== false, ...(st.geo === true && { geo: true }), pass: (await currentPass())?.pass } });
    if (await overtaken()) return get('session', 'conn');
    await rememberNode(r.proxy);
    await set('session', 'creds', { username: r.proxy.username, password: r.proxy.password, node: nodeAddress(r.proxy.host, r.proxy.port) });
    await applyProxy(r.proxy);
    const reached = await probe();
    if (await overtaken()) return get('session', 'conn');
    if (!reached) throw new Error('node_unreachable');
    const since = reconnect && prev?.since ? prev.since : Date.now();
    const conn = { state: 'on', server, since, exp: r.exp, region: r.server.region, tor: !!r.tor };
    await set('session', 'conn', conn);
    await set('local', 'lastServer', server);
    chrome.alarms.create('refresh', { when: r.exp - 120_000 });
    chrome.alarms.create('heartbeat', { periodInMinutes: 1 });
    badge(true);
    return conn;
  } catch (e) {
    if (reconnect) throw e;              // caller keeps the error state and kill switch
    if (await overtaken()) return get('session', 'conn');
    await clearProxy(); await S.session.remove('creds');
    await set('session', 'conn', { state: 'off', server, since: 0 });
    throw e;
  }
}
async function disconnect() {
  clicks++;
  chrome.alarms.clear('refresh'); chrome.alarms.clear('heartbeat');
  await clearProxy();
  await S.session.remove('creds');
  const c = (await get('session', 'conn')) || {};
  await set('session', 'conn', { state: 'off', server: c.server, since: 0 });
  const told = api('/v1/disconnect', { method: 'POST' }).catch(() => {});
  badge(false);
  return { ...(await get('session', 'conn')), told };
}
function badge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#333333' });
}

// The node answers 407; supply the current token. Give up after two tries per request.
// Only a VEIL node is answered. Any other proxy that asks (the person's own or a company one, used
// while VEIL is off or for the direct requests) is left to the browser: it must never be sent the
// token, and cancelling its request would stop it working while this extension is installed.
const nodeAddress = (host, port) => `${String(host).replace(/^\[|\]$/g, '').toLowerCase()}:${Number(port)}`;
// Nodes used since the browser started, so a late challenge from one of them asks nobody for a password.
async function rememberNode({ host, port }) {
  const known = (await get('session', 'nodes')) || [];
  const node = nodeAddress(host, port);
  if (!known.includes(node)) await set('session', 'nodes', [...known, node]);
}
const tries = new Map();
async function proxyAuth(details) {
  if (!details.isProxy || !details.challenger) return {};
  const from = nodeAddress(details.challenger.host, details.challenger.port);
  if (!((await get('session', 'nodes')) || []).includes(from)) return {};
  const n = (tries.get(details.requestId) || 0) + 1;
  tries.set(details.requestId, n);
  if (n > 2) { tries.delete(details.requestId); return { cancel: true }; }
  const c = await get('session', 'creds');
  return c?.node === from ? { authCredentials: { username: c.username, password: c.password } } : { cancel: true };
}
if (FIREFOX) chrome.webRequest.onAuthRequired.addListener(proxyAuth, { urls: ['<all_urls>'] }, ['blocking']);
else chrome.webRequest.onAuthRequired.addListener((d, done) => { proxyAuth(d).then(done); }, { urls: ['<all_urls>'] }, ['asyncBlocking']);
const forget = (d) => tries.delete(d.requestId);
chrome.webRequest.onCompleted.addListener(forget, { urls: ['<all_urls>'] });
chrome.webRequest.onErrorOccurred.addListener(forget, { urls: ['<all_urls>'] });

// Kill switch: on proxy failure, keep the proxy in place (traffic is blocked, not leaked)
// and try to reconnect; with the kill switch off, fall back to a direct connection.
let healing = false;
async function heal(server) {
  if (healing) return;
  healing = true;
  // Always let go of the flag: if anything here throws, a stuck flag would turn every later heal()
  // into a no-op, and the kill switch would block traffic with nothing left trying to reconnect.
  try {
    const c = await get('session', 'conn');
    // Only a connection that is still wanted: a late failure must not revive one the person ended.
    if ((c?.state !== 'on' && c?.state !== 'error') || c.server !== server) return;
    await set('session', 'conn', { ...c, state: 'error' });
    const kill = (await settings()).kill;
    if (!kill) await clearProxy();
    for (let wait = 3000; ; wait = Math.min(wait * 2, 60_000)) {
      await new Promise((r) => setTimeout(r, wait));
      const now = await get('session', 'conn');
      if (!now || now.state !== 'error') break;            // user disconnected meanwhile
      try { await connect(server, { reconnect: true }); break; }
      catch { if (!kill) await clearProxy(); }               // stay in error; kill switch keeps blocking
    }
  } finally { healing = false; }
}
const onProxyDown = async () => {
  const c = await get('session', 'conn');
  if (c?.state === 'on') heal(c.server);
};
if (FIREFOX) {
  // Firefox has no "proxy unreachable" event; a request failing at the proxy is the signal.
  chrome.webRequest.onErrorOccurred.addListener((d) => { if (/PROXY/i.test(d.error || '')) onProxyDown(); }, { urls: ['<all_urls>'] });
} else chrome.proxy.onProxyError.addListener(onProxyDown);

chrome.alarms.onAlarm.addListener(async (a) => {
  const c = await get('session', 'conn');
  // heal()'s retry loop dies when the browser stops this idle worker, with the kill switch still
  // blocking. The heartbeat alarm survives that, and starts the loop again.
  if (c?.state === 'error' && a.name === 'heartbeat') return heal(c.server);
  if (!c || c.state !== 'on') return;
  if (a.name === 'refresh') connect(c.server, { reconnect: true }).catch(() => heal(c.server));
  if (a.name === 'heartbeat') {
    if (!(await probe())) return heal(c.server);   // also catches a silently dead node
    if (!(await settings()).earn) return;
    const idle = await chrome.idle.queryState(60);
    api('/v1/heartbeat', { method: 'POST', body: { active: idle === 'active' } })
      .catch((e) => { if (e.message === 'not_connected') connect(c.server, { reconnect: true }).catch(() => heal(c.server)); });
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await clearProxy();
  const s = await settings();
  const last = await get('local', 'lastServer');
  if (s.auto && last && await get('local', 'session')) connect(last).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => { clearProxy(); badge(false); });

// ---------- messages from the popup ----------
export const handlers = {   // exported for tests; the popup reaches these by message
  account: async () => {
    const cid = await get('local', 'cid'); const session = await get('local', 'session');
    const error = await get('local', 'cidError');
    if (error) await S.local.remove('cidError');
    return { signedIn: !!(cid && session), profile: cid?.profile || null, ...(error && { error }) };
  },
  signIn: (m) => signIn({ create: m.create === true }),
  signOut: () => signOut(),
  state: async () => (await get('session', 'conn')) || { state: 'off', server: await get('local', 'lastServer'), since: 0 },
  servers: async () => (await api('/v1/servers')).servers,
  connect: (m) => connect(String(m.server)),
  disconnect: async () => { const { told, ...conn } = await disconnect(); return conn; },
  me: () => api('/v1/me'),
  pool: () => api('/v1/pool'),
  revenue: () => api('/v1/revenue'),
  blocked: () => api('/v1/blocked'),
  ad: (m) => api(`/v1/ads?region=${encodeURIComponent(m.region || 'global')}`),
  adEvent: (m) => api('/v1/ads/event', { method: 'POST', body: { ad: m.ad, kind: m.kind } }),
  // The free-access gate: watch one curated ad on start-up, get 24 hours of VEIL VPN.
  passStatus: async () => {
    const p = await currentPass();
    if (p) return { required: true, exp: p.exp };
    return api('/v1/pass/check', { method: 'POST', body: {} });
  },
  passStart: (m) => api('/v1/pass/start', { method: 'POST', body: { region: m.region || 'global' } }),
  passFinish: async (m) => {
    const r = await api('/v1/pass/finish', { method: 'POST', body: { ticket: String(m.ticket) } });
    await set('local', 'pass', { pass: r.pass, exp: r.exp });
    return { exp: r.exp };
  },
  wallet: (m) => api('/v1/wallet', { method: 'POST', body: { address: m.address } }),
  claim: () => api('/v1/claim', { method: 'POST' }),
  // A set-up for another device. For WireGuard the popup made the key pair and sends only the public key.
  // VLESS and Shadowsocks cannot follow one user into Tor, so that flag is not sent for them.
  manual: async (m) => {
    const s = await settings();
    const mode = String(m.mode);
    const proxyMode = mode === 'vless' || mode === 'vless-ws' || mode === 'shadowsocks' || mode === 'shadowsocks-ws';
    return api('/v1/connect', { method: 'POST', body: { server: String(m.server), mode, manual: true, publicKey: m.publicKey, tor: proxyMode ? false : s.tor, block: s.block, ...(s.geo === true && { geo: true }), pass: (await currentPass())?.pass } });
  },
  setting: async (m) => {
    const s = await settings(); s[m.key] = m.value; await set('local', 'settings', s);
    // Tor and tracker blocking are part of the proxy token, so switching them while connected reconnects.
    const c = await get('session', 'conn');
    if ((m.key === 'tor' || m.key === 'block' || m.key === 'geo') && c?.state === 'on') connect(c.server, { reconnect: true }).catch(() => heal(c.server));
    return s;
  },
};
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !handlers[m?.type]) return false;
  handlers[m.type](m).then(reply, (e) => reply({ error: e.message }));
  return true;
});
