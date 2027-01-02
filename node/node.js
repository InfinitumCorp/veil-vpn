// VEIL</>™ node: an authenticated forward proxy for browser extensions, plus a small
// agent API the control server uses to add and remove WireGuard peers, IKEv2 / OpenVPN logins, and read load.
// When provisioned with VLESS or Shadowsocks, the same HTTPS server forwards two secret WebSocket
// paths to a local Xray process (TLS stays here, including behind a CDN). The agent probes those
// listeners for /health. Nothing about a destination is logged.
// IKEv2 (strongSwan) and OpenVPN call a hook server on 127.0.0.1 to check logins and to report which
// tunnel address a login got, so Tor and tracker blocking follow the user on every protocol.
// Tor over VPN: when the user's token asks for Tor, proxied connections go out through the
// node's local Tor client (SOCKS), and WireGuard peers are put in an nftables set whose traffic
// the firewall redirects into Tor (see provision.sh).
// No destination, URL or client IP is ever logged.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import os from 'node:os';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { sealXts, openXts } from '../third_party/inf512-v1/dist/index.js';
import { execFile } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { verify } from '../shared/token.js';
import { ipv6Groups } from '../shared/ip.js';
import { loadBlocklist, isBlocked, createCounter, startDnsFilter } from './blocker.js';
import { openGeo } from './geo.js';

const env = (k, d) => process.env[k] ?? d;
const NODE_ID = env('NODE_ID', 'local-dev');
const PROXY_PORT = Number(env('PROXY_PORT', 9100));
const AGENT_PORT = Number(env('AGENT_PORT', 9101));
const AGENT_HOST = env('AGENT_HOST', '127.0.0.1');
const TOKEN_SECRET = env('TOKEN_SECRET', '');
const AGENT_SECRET = env('AGENT_SECRET', '');
const CAPACITY = Number(env('CAPACITY', 2000));            // concurrent tunnels at 100% load
const PER_TOKEN = Number(env('MAX_CONNS_PER_TOKEN', 256));
const IDLE_MS = Number(env('TUNNEL_IDLE_MS', 300_000));     // a tunnel with no traffic this long is closed
const LINGER_MS = Number(env('CLOSE_LINGER_MS', 5000));    // how long a finished connection waits for the client to close
const ALLOW_PRIVATE = env('ALLOW_PRIVATE', '') === '1';   // tests only
const WG_IFACE = env('WG_IFACE', 'wg0');
const AWG_IFACE = env('AWG_IFACE', 'awg0');   // AmneziaWG: peers in 10.70.0.0/16
const WG_DRY_RUN = env('WG_DRY_RUN', process.platform === 'linux' ? '' : '1') === '1';
const BLOCKED_PORTS = new Set([25, 465, 587]);              // no outbound mail relaying
// Ports of the UDP inbounds, only so `/net` can report whether they answer. They are opened by
// provision.sh (wg0 ListenPort, OpenVPN), never by this process.
const WG_PORT = Number(env('WG_PORT', 51820));
const AWG_PORT = Number(env('AWG_PORT', 51821));
const OVPN_PORT = Number(env('OPENVPN_PORT', 1194));
const PROBE_HOST = 'veil-check.invalid';                    // reserved TLD, never resolves
const TOR_SOCKS = env('TOR_SOCKS', '');                     // e.g. 127.0.0.1:9050; empty = no Tor on this node
const NFT_DRY_RUN = env('NFT_DRY_RUN', WG_DRY_RUN ? '1' : '') === '1';
// Tracker blocking: on by default for every user; a user can switch it off in Settings.
const BLOCKLISTS = env('BLOCKLIST', fileURLToPath(new URL('./blocklist.txt', import.meta.url))).split(',');
const DNS_LISTEN = env('DNS_LISTEN', '');                    // e.g. 10.66.0.1:53 on a real node
const DNS_UPSTREAM = env('DNS_UPSTREAM', '127.0.0.1:5335');  // the node's private resolver (unbound)
let blocklist = loadBlocklist(BLOCKLISTS);
let geo = null;
try { geo = openGeo(); }
catch (e) { console.error(`geo: ${e.message}`); process.exit(1); }
const geoPeers = new Set();   // tunnel IPs whose user turned geo routing on; unused while geo is off
setInterval(() => {
  blocklist = loadBlocklist(BLOCKLISTS);
  if (geo) { try { geo = openGeo(); } catch (e) { console.error(`geo: ${e.message}`); } }
}, 3_600_000).unref();   // picks up list refreshes
const blockedCount = createCounter();
const unblocked = new Set();                                  // tunnel IPs of users who turned blocking off
const ACCOUNTS_FILE = env('ACCOUNTS_FILE', '');              // e.g. /var/lib/veil/accounts.json; empty = memory only
const SWAN_SECRETS = env('SWAN_SECRETS', '');                // e.g. /etc/swanctl/conf.d/veil-secrets.conf; empty = no IKEv2
const SWAN_DRY_RUN = env('SWAN_DRY_RUN', WG_DRY_RUN ? '1' : '') === '1';
const HOOK_PORT = Number(env('HOOK_PORT', 9102));            // 127.0.0.1 only: OpenVPN and strongSwan scripts
// inf512-v1 at-rest encryption for ACCOUNTS_FILE (IKEv2 / OpenVPN login passwords): with
// INF512_MASTER_KEY set the file is one AES-256-XTS + HMAC-SHA-512 envelope instead of JSON
// (see SECURITY-ENCRYPTION.md). Without it nothing changes: plaintext JSON, as before.
const INF512_MASTER = (() => {
  const raw = env('INF512_MASTER_KEY', '');
  if (!raw) return null;
  const buf = /^[0-9a-fA-F]{128}$/.test(raw) ? Buffer.from(raw, 'hex')
    : Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (buf.length !== 64) { console.error('INF512_MASTER_KEY must be 64 bytes as hex or base64'); process.exit(1); }
  return new Uint8Array(buf);
})();
const ACCOUNTS_INFO = `inf512-v1|veil-vpn|node-accounts|${env('NODE_ID', 'local-dev')}`;
for (const [k, v] of Object.entries({ TOKEN_SECRET, AGENT_SECRET })) {
  if (v.length < 24) { console.error(`${k} must be set to at least 24 characters`); process.exit(1); }
}

// ---------- destination safety ----------
const v4 = (ip) => ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
const inV4 = (ip, base, bits) => (v4(ip) >>> (32 - bits)) === (v4(base) >>> (32 - bits));
const PRIVATE_V4 = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]];
const embeddedV4 = (g, i) => `${g[i] >> 8}.${g[i] & 255}.${g[i + 1] >> 8}.${g[i + 1] & 255}`;
const isPrivate = (ip) => {
  if (net.isIPv4(ip)) return PRIVATE_V4.some(([b, n]) => inV4(ip, b, n));
  if (!net.isIPv6(ip)) return false;
  const g = ipv6Groups(ip);
  if (!g) return true;
  const zeros = (n) => g.slice(0, n).every((x) => x === 0);
  // IPv4-mapped, well-known NAT64 and 6to4 all carry an IPv4 address. Judge that address.
  if (zeros(5) && g[5] === 0xffff) return isPrivate(embeddedV4(g, 6));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivate(embeddedV4(g, 6));
  if (g[0] === 0x2002) return isPrivate(embeddedV4(g, 1));
  if (zeros(6)) return true;
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;
  const l = ip.toLowerCase();
  return l === '::' || /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('ff');
};
// The node's own addresses are public, so isPrivate() lets them through. But a connection from the node
// to itself goes over loopback, which the firewall accepts: a proxy user could reach the agent port
// (meant for the control server only) and anything else listening on every interface. Only the ports
// the whole internet may reach anyway are allowed. SELF_ADDRESSES names addresses of this node that
// are not on an interface (comma list).
const SELF_PORTS = new Set([80, 443]);
const SELF_ADDRESSES = env('SELF_ADDRESSES', '').split(',').map((x) => x.trim()).filter(Boolean);
// One spelling per address: IPv6 can be written many ways, and ::ffff:a.b.c.d is a.b.c.d.
const addressKey = (ip) => {
  const g = net.isIPv6(ip) && ipv6Groups(ip);
  if (!g) return ip;
  return g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff ? embeddedV4(g, 6) : g.join(':');
};
const isOwnAddress = (ip, interfaces = os.networkInterfaces()) => {
  const key = addressKey(ip);
  return [...SELF_ADDRESSES, ...Object.values(interfaces).flat().map((i) => i.address)].some((a) => addressKey(a) === key);
};
// The target of a CONNECT is split by hand, so it is checked here: net.connect() throws on a port that
// is not a whole number (which would stop the node), and connects to localhost when given no address.
const allowedPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535 && !BLOCKED_PORTS.has(port);
async function resolveSafe(host, port) {
  if (!allowedPort(port)) throw new Error('blocked_port');
  const h = host.replace(/^\[|\]$/g, '');
  // dns.lookup('') answers with no address instead of failing.
  const ip = net.isIP(h) ? h : h && (await dns.lookup(h)).address;
  if (!ip) throw new Error('blocked_destination');
  if (!ALLOW_PRIVATE && (isPrivate(ip) || (!SELF_PORTS.has(port) && isOwnAddress(ip)))) throw new Error('blocked_destination');
  return ip;
}

// ---------- auth ----------
const active = new Map(); // token -> open tunnel count
let tunnels = 0;
function authorize(req) {
  const m = /^Basic (.+)$/.exec(req.headers['proxy-authorization'] || '');
  if (!m) return null;
  const [user, ...rest] = Buffer.from(m[1], 'base64').toString().split(':');
  const token = rest.join(':');
  const p = user === 'veil' && verify(token, TOKEN_SECRET);
  if (!(p && p.node === NODE_ID)) return null;
  const a = { token, tor: p.tor === true, block: p.block !== false, sid: String(p.sid || '') };
  if (geo && p.geo === true) a.geo = true;
  return a;
}

// A blocked tracker gets a 403 and adds one to this user's count; the name itself is not kept.
const geoHit = (a, host) => {
  if (!a.geo || !geo) return false;
  const h = String(host).replace(/^\[|\]$/g, '');
  if (geo.blocksDomain(h)) return true;
  return net.isIP(h) && geo.blocksIp(h);
};
const blockedHost = (a, host) => {
  const h = host.replace(/^\[|\]$/g, '');
  if (!a.block || !(isBlocked(blocklist, h) || geoHit(a, h))) return false;
  blockedCount.add(`t:${a.sid}`); return true;
};
const BLOCKED_RESPONSE = 'HTTP/1.1 403 Forbidden\r\nX-Veil-Blocked: tracker\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';

// ---------- Tor (SOCKS5 to the local Tor client; Tor resolves names, so no DNS leaves the node) ----------
function torConnect(host, port) {
  return new Promise((resolve, reject) => {
    const at = TOR_SOCKS.lastIndexOf(':');
    const s = net.connect(Number(TOR_SOCKS.slice(at + 1)), TOR_SOCKS.slice(0, at));
    let buf = Buffer.alloc(0), step = 0;
    const done = (e) => { s.removeAllListeners('data'); clearTimeout(t); if (e) { s.destroy(); reject(e); } else resolve(s); };
    const t = setTimeout(() => done(new Error('tor_timeout')), 30_000);
    s.once('error', done);
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));               // SOCKS5, no auth
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === 0 && buf.length >= 2) {
        if (buf[0] !== 5 || buf[1] !== 0) return done(new Error('tor_refused'));
        buf = buf.subarray(2); step = 1;
        const name = Buffer.from(host);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
      }
      if (step === 1 && buf.length >= 5) {
        const len = buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : 1 + buf[4];
        if (buf.length < 4 + len + 2) return;
        if (buf[1] !== 0) return done(new Error('tor_unreachable'));
        const rest = buf.subarray(4 + len + 2);
        done();
        if (rest.length) s.unshift(rest);
      }
    });
  });
}
// Destinations for Tor: names are passed to Tor unresolved; private IP literals are refused.
function torTarget(host, port) {
  if (!TOR_SOCKS) throw new Error('tor_unavailable');
  if (!allowedPort(port)) throw new Error('blocked_port');
  const h = host.replace(/^\[|\]$/g, '');
  if (!h || h.length > 255 || (net.isIP(h) && isPrivate(h) && !ALLOW_PRIVATE)) throw new Error('blocked_destination');
  return h;
}
// `conn` is whatever lives as long as the tunnel: the client socket for CONNECT, the response for a
// plain request (a keep-alive socket carries many requests, so it must not be counted once each).
const track = (token, conn) => {
  tunnels++; active.set(token, (active.get(token) || 0) + 1);
  conn.once('close', () => { tunnels--; const n = active.get(token) - 1; n > 0 ? active.set(token, n) : active.delete(token); });
};
// Call once nothing more will be sent to a client. The sockets of an HTTP server stay half-open after
// end(): without this, a client that never closes its side keeps one for as long as it likes, with or
// without a token, until the node has no file descriptors left.
function release(sock) {
  const drop = () => sock.destroy();
  sock.setTimeout(IDLE_MS, drop);   // a client that stops reading never takes the last bytes
  const wait = () => { const t = setTimeout(drop, LINGER_MS); sock.once('close', () => clearTimeout(t)); };
  if (sock.writableFinished) wait(); else sock.once('finish', wait);
}
// A final answer to a CONNECT. resume() reads (and discards) what the client sends, so its own close is seen.
const refuse = (sock, response) => { sock.resume(); sock.end(response); release(sock); };
const TOO_MANY = 'HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n';
const deny407 = (sock) => refuse(sock, 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="VEIL"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');

// ---------- Xray (VLESS / Shadowsocks), optional ----------
function splitHostPort(addr) {
  const i = String(addr).lastIndexOf(':');
  if (i < 1) return null;
  const port = Number(addr.slice(i + 1));
  const host = addr.slice(0, i).replace(/^\[|\]$/g, '');
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}
const probeAddr = (addr, kind = 'tcp') => new Promise((resolve) => {
  const hp = splitHostPort(addr);
  if (!hp) return resolve(false);
  const s = kind === 'udp' ? dgram.createSocket('udp4') : net.connect({ host: hp.host, port: hp.port });
  let done = false;
  const fin = (ok) => { if (done) return; done = true; if (kind === 'udp') { try { s.close(); } catch { /* closed */ } } else s.destroy(); resolve(ok); };
  s.setTimeout?.(400);
  s.once('connect', () => fin(true));
  s.once('timeout', () => fin(false));
  s.once('error', () => fin(false));
  if (kind === 'udp') { setTimeout(() => fin(false), 500); s.connect(hp.port, hp.host); }
});

// A WireGuard-shaped packet: the node answers any peer with a cookie reply (type 3) once the
// peers index is loaded, so a reply proves the inbound is live and not just the port filtered.
const udpProbe = (port) => new Promise((resolve) => {
  const s = dgram.createSocket('udp4');
  let done = false;
  const fin = (ok) => { if (done) return; done = true; try { s.close(); } catch { /* closed */ } resolve(ok); };
  s.once('message', () => fin(true));
  s.once('error', () => fin(false));
  s.send(Buffer.concat([Buffer.from([3, 0, 0, 0]), Buffer.alloc(60)]), port, '127.0.0.1', () => {});
  setTimeout(() => fin(false), 500);
});

// Interface name of a link, or null. `wg show interfaces` prints one per line.
const ifaceLink = (iface) => run(['show', iface]).then((out) => (out.trim() ? iface : null), () => null);
const DRIVE = () => (WG_DRY_RUN ? 'dry-run' : 'wg');
// Addresses come from provision.sh. Unset means this node does not offer that inbound.
export async function xrayServices() {
  const map = [
    ['vless', process.env.XRAY_REALITY_ADDR || ''],
    ['shadowsocks', process.env.XRAY_SS_ADDR || ''],
    ['vlessWs', process.env.XRAY_VLESS_WS_ADDR || ''],
    ['shadowsocksWs', process.env.XRAY_SS_WS_ADDR || ''],
  ].filter(([, a]) => a);
  if (!map.length) return null;
  const entries = await Promise.all(map.map(async ([k, a]) => [k, await probeAddr(a)]));
  return { ...Object.fromEntries(entries), xray: entries.every(([, ok]) => ok) };
}
function wsUpstream(urlPath) {
  const path = String(urlPath || '').split('?')[0];
  for (const [p, up] of [[process.env.VLESS_WS_PATH, process.env.VLESS_WS_UPSTREAM], [process.env.SS_WS_PATH, process.env.SS_WS_UPSTREAM]]) {
    if (p && up && p.startsWith('/') && p.length > 16 && p === path) return up;
  }
  return '';
}
// The browser proxy stays the TLS terminator. A matching WebSocket path is piped to local Xray,
// which speaks cleartext WS only on 127.0.0.1. Any other upgrade is dropped and not logged.
function bridgeUpgrade(req, socket, head) {
  socket.on('error', () => {});
  const up = wsUpstream(req.url);
  const hp = up && splitHostPort(up);
  if (!hp) return socket.destroy();
  const upstream = net.connect(hp.port, hp.host, () => {
    const lines = [`${req.method || 'GET'} ${req.url} HTTP/1.1`];
    for (const [k, v] of Object.entries(req.headers)) {
      for (const one of (Array.isArray(v) ? v : [v])) if (one != null) lines.push(`${k}: ${one}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket); socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
}

// ---------- proxy ----------
const onConnect = async (req, client, head) => {
  client.on('error', () => {});
  const a = authorize(req);
  if (!a) return deny407(client);
  const { token } = a;
  if ((active.get(token) || 0) >= PER_TOKEN) return refuse(client, TOO_MANY);
  // Counted from here, before any await: tunnels opened in parallel would otherwise all pass the
  // check above while each is still resolving its destination. The client's close releases it.
  track(token, client);
  const i = req.url.lastIndexOf(':');
  const host = req.url.slice(0, i), port = Number(req.url.slice(i + 1));
  if (blockedHost(a, host)) return refuse(client, BLOCKED_RESPONSE);
  if (a.tor) {
    let up;
    try { up = await torConnect(torTarget(host, port), port); }
    catch (e) { return refuse(client, `HTTP/1.1 ${/^blocked_/.test(e.message) ? '403 Forbidden' : '502 Bad Gateway'}\r\nContent-Length: 0\r\n\r\n`); }
    // The client may have gone while Tor was connecting; its 'close' has already fired.
    if (client.destroyed) return up.destroy();
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(client); client.pipe(up);
    // Both ends: destroying only the far one would leave the browser's side open, and counted, for ever.
    up.setTimeout(IDLE_MS, () => { up.destroy(); client.destroy(); });
    up.on('error', () => client.destroy());
    up.on('close', () => release(client));
    client.on('close', () => up.destroy());
    return;
  }
  let ip;
  try { ip = await resolveSafe(host, port); } catch { return refuse(client, 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); }
  if (a.geo && geo && geo.blocksIp(ip)) { blockedCount.add(`t:${a.sid}`); return refuse(client, BLOCKED_RESPONSE); }
  if (client.destroyed) return;
  const upstream = net.connect(port, ip, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) upstream.write(head);
    upstream.pipe(client); client.pipe(upstream);
  });
  upstream.setTimeout(IDLE_MS, () => { upstream.destroy(); client.destroy(); });
  upstream.on('error', () => client.destroy());
  upstream.on('close', () => release(client));
  client.on('close', () => upstream.destroy());
};

const onRequest = async (req, res) => {
  const a = authorize(req);
  if (!a) { res.writeHead(407, { 'proxy-authenticate': 'Basic realm="VEIL"', 'content-length': 0 }); return res.end(); }
  const { token } = a;
  if ((active.get(token) || 0) >= PER_TOKEN) { res.writeHead(429, { 'content-length': 0 }); return res.end(); }
  track(token, res);   // before any await, as for CONNECT; the response's close releases it
  let target;
  try { target = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
  if (target.protocol !== 'http:') { res.writeHead(400); return res.end(); }
  // Tunnel self-check used by clients: proves the proxy is reachable and the token works.
  if (target.hostname === PROBE_HOST) { res.writeHead(204, { 'x-veil-node': NODE_ID, 'x-veil-tor': a.tor && TOR_SOCKS ? '1' : '0', 'cache-control': 'no-store' }); return res.end(); }
  const port = Number(target.port || 80);
  if (blockedHost(a, target.hostname)) { res.writeHead(403, { 'x-veil-blocked': 'tracker', 'content-length': 0 }); return res.end(); }
  let ip, torHost;
  try { if (a.tor) torHost = torTarget(target.hostname, port); else ip = await resolveSafe(target.hostname, port); } catch { res.writeHead(403); return res.end(); }
  if (ip && a.geo && geo && geo.blocksIp(ip)) { blockedCount.add(`t:${a.sid}`); res.writeHead(403, { 'x-veil-blocked': 'tracker', 'content-length': 0 }); return res.end(); }
  const headers = { ...req.headers };
  delete headers['proxy-authorization']; delete headers['proxy-connection'];
  const via = a.tor ? { createConnection: (o, cb) => { torConnect(torHost, port).then((sk) => cb(null, sk), cb); } } : {};
  if (res.destroyed) return;
  const bad = () => { if (!res.headersSent) res.writeHead(502); res.end(); };
  let up;
  // Both calls throw on headers or status codes Node refuses to send. Either side controls those,
  // and an exception here would take the whole node down.
  try {
    up = http.request({ host: ip || torHost, port, method: req.method, path: target.pathname + target.search, headers, ...via }, (r) => {
      r.on('error', () => res.destroy());
      try { res.writeHead(r.statusCode, r.headers); } catch { r.destroy(); return bad(); }
      r.pipe(res);
    });
  } catch { return bad(); }
  up.setTimeout(IDLE_MS, () => up.destroy(new Error('idle')));
  up.on('error', bad);
  res.once('close', () => up.destroy());
  req.pipe(up);
};

// ---------- IKEv2 / OpenVPN logins ----------
// One login per session (made by the control server). `live` is the app's 15-minute lease, `manual`
// the 7-day set-up for another device; the login works while either is in the future.
const USER_RE = /^v[0-9a-f]{15}$/;
const PASS_RE = /^[A-Za-z0-9_-]{24}$/;
const TUN_RE = /^10\.(66|67|68|69|70)\.\d{1,3}\.\d{1,3}$/;
const accounts = new Map();   // user -> { pass, live, manual, tor, block }
const bound = new Map();      // tunnel IP -> user (IKEv2 / OpenVPN clients that are up now)
const validAcct = (a, now = Date.now()) => !!a && typeof a.pass === 'string' && PASS_RE.test(a.pass) && Math.max(a.live, a.manual) > now;
// The accounts file: either one inf512-v1 XTS+HMAC envelope (base64) holding the JSON, or —
// written before a master key was configured — legacy plaintext JSON. Both read back fine.
const loadAccountsFile = () => {
  const text = readFileSync(ACCOUNTS_FILE, 'utf8');
  let json = text;
  try {
    const raw = Buffer.from(text.trim(), 'base64');
    const head = raw.subarray(0, 4);
    if (head.length === 4 && head[0] === 0x49 && head[1] === 0x4e && head[2] === 0x46 && head[3] === 0x35 && INF512_MASTER) {
      json = Buffer.from(openXts(INF512_MASTER, ACCOUNTS_INFO, new Uint8Array(raw))).toString();
    }
  } catch { /* not an envelope: fall through to plaintext JSON */ }
  return JSON.parse(json);
};
if (ACCOUNTS_FILE) {
  try {
    for (const [u, a] of Object.entries(loadAccountsFile())) if (USER_RE.test(u) && validAcct(a)) accounts.set(u, a);
  } catch { /* first start */ }
}
const swanctl = (args) => new Promise((resolve) => {
  if (SWAN_DRY_RUN) { console.log('[dry-run] swanctl', args.join(' ')); return resolve(); }
  execFile('swanctl', args, { timeout: 10_000 }, () => resolve());
});
let saving = null, again = false;
// ACCOUNTS_FILE content. With a master key: one base64 XTS+HMAC envelope of the JSON
// (tweak 0 -- the file is rewritten whole, never in place). Without: plain JSON, unchanged.
function accountsJson(obj) {
  const json = JSON.stringify(obj);
  if (!INF512_MASTER) return json;
  const tweak = new Uint8Array(16);
  return Buffer.from(sealXts(INF512_MASTER, ACCOUNTS_INFO, new Uint8Array(Buffer.from(json)), tweak)).toString('base64') + '\n';
}
// Writes the login list (so a node restart keeps it) and the strongSwan EAP secrets, then reloads them.
function persist() {
  if (saving) { again = true; return saving; }
  saving = (async () => {
    do {
      again = false;
      const atomic = (file, text) => { writeFileSync(`${file}.tmp`, text, { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
      if (ACCOUNTS_FILE) atomic(ACCOUNTS_FILE, accountsJson(Object.fromEntries(accounts)));
      if (SWAN_SECRETS) {
        const lines = [...accounts].filter(([, a]) => validAcct(a)).map(([u, a]) => `  eap-${u} {\n    id = ${u}\n    secret = "${a.pass}"\n  }`);
        atomic(SWAN_SECRETS, `# Written by the VEIL node agent. Do not edit.\nsecrets {\n${lines.join('\n')}\n}\n`);
        await swanctl(['--load-creds', '--clear', '--noprompt']);
      }
    } while (again);
  })().catch((e) => console.error(`accounts: ${e.message}`)).finally(() => { saving = null; });
  return saving;
}
// On start, rewrite both files so logins that ran out (or were removed) while the agent was down stop working.
if (ACCOUNTS_FILE || SWAN_SECRETS) persist();
setInterval(() => {
  let changed = false;
  for (const [u, a] of accounts) if (!validAcct(a)) { accounts.delete(u); changed = true; }
  if (changed) persist();
}, 60_000).unref();
// Tor and blocking for a tunnel address, from its login's settings.
const applyTunnel = (ip, a) => {
  nft(a?.tor ? 'add' : 'delete', ip);
  if (a && a.block === false) unblocked.add(ip); else unblocked.delete(ip);
  if (geo) { if (a?.geo === true) geoPeers.add(ip); else geoPeers.delete(ip); }
};
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

// Reads a request body up to `max` characters. Past that it answers 413 and returns null, so the caller
// stops: destroying the request alone left the handler waiting for an 'end' that never came.
const readBody = (req, res, max) => new Promise((resolve) => {
  let s = '', over = false;
  req.on('data', (c) => {
    if (over) return;
    s += c;
    if (s.length > max) { over = true; res.writeHead(413, { 'content-length': 0, connection: 'close' }); res.end(); resolve(null); }
  });
  req.on('end', () => { if (!over) resolve(s); });
  req.on('error', () => { if (!over) { over = true; resolve(null); } });
  req.on('close', () => { if (!over) { over = true; resolve(null); } });
});

// Local hook API for the VPN daemons. Listens on 127.0.0.1 only and never sees traffic.
const hookHandler = async (req, res) => {
  const text = await readBody(req, res, 1024);
  if (text === null) return;
  // OpenVPN auth-user-pass-verify (via-file): "username\npassword\n".
  if (req.method === 'POST' && req.url === '/auth') {
    const [user = '', pass = ''] = text.split(/\r?\n/);
    const a = accounts.get(user);
    const ok = USER_RE.test(user) && PASS_RE.test(pass) && validAcct(a) && sameText(a.pass, pass);
    res.writeHead(ok ? 204 : 403); return res.end();
  }
  // strongSwan updown / OpenVPN client-connect and client-disconnect: { user, ip, up }.
  if (req.method === 'POST' && req.url === '/bind') {
    let b = {}; try { b = JSON.parse(text) || {}; } catch { /* bad input */ }
    // Only strings are identifiers: String(['10.8.0.2']) would otherwise pass the checks below.
    if (b === null || typeof b !== 'object' || Array.isArray(b) || (b.ip !== undefined && typeof b.ip !== 'string') || (b.user !== undefined && typeof b.user !== 'string')) { res.writeHead(400); return res.end(); }
    const ip = String(b.ip || '').replace(/\/\d+$/, '');
    if (!TUN_RE.test(ip) || ip.startsWith('10.66.') || ip.startsWith('10.70.')) { res.writeHead(400); return res.end(); }
    const user = String(b.user || '');
    if (b.up === true && USER_RE.test(user) && validAcct(accounts.get(user))) { bound.set(ip, user); applyTunnel(ip, accounts.get(user)); }
    else { bound.delete(ip); applyTunnel(ip, null); }
    res.writeHead(204); return res.end();
  }
  res.writeHead(404); res.end();
};

// ---------- WireGuard agent ----------
const run = (args, tool = 'wg') => new Promise((resolve, reject) => {
  if (WG_DRY_RUN) { console.log(`[dry-run] ${tool}`, args.join(' ')); return resolve(''); }
  execFile(tool, args, { timeout: 5000 }, (e, out) => (e ? reject(e) : resolve(out)));
});
// WireGuard peers live on wg0 (10.66.x), AmneziaWG peers on awg0 (10.70.x), set with the awg tool.
const peerIface = (ip) => (String(ip).startsWith('10.70.') ? [AWG_IFACE, 'awg'] : [WG_IFACE, 'wg']);
// Tor over VPN for WireGuard: peers in the nftables set tor_peers have their traffic redirected
// into Tor by the firewall rules from provision.sh.
const nft = (op, ip) => new Promise((resolve) => {
  const args = [op, 'element', 'inet', 'veil', 'tor_peers', `{ ${ip} }`];
  if (NFT_DRY_RUN) { console.log('[dry-run] nft', args.join(' ')); return resolve(); }
  execFile('nft', args, { timeout: 5000 }, () => resolve());     // deleting a missing element is fine
});
const MAX_LEASE_MS = 366 * 86_400_000;   // no lease or login runs longer than a year; a huge exp would be a key that never expires
const validExp = (e) => Number.isFinite(e) && e >= 0 && e <= Date.now() + MAX_LEASE_MS;
const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const IP_RE = /^10\.(66|70)\.\d{1,3}\.\d{1,3}$/;
// WireGuard / AmneziaWG peers added by the control server, each until its lease runs out: 15 minutes
// for an app (renewed every 10), 7 days for a set-up file. Without this a key would work for ever.
// PEERS_FILE lets a restarted agent keep expiring them; on a node it lives in /run, which is cleared
// on reboot together with the interfaces' peers.
const PEERS_FILE = env('PEERS_FILE', '');
const PEER_GRACE_MS = Number(env('PEER_GRACE_MS', 30 * 60_000)); // a phone that slept through a renewal
const peers = new Map();   // public key -> { ip, exp (0: no expiry given), block, geo }
const applyPeer = ({ ip, block, geo: wantsGeo }) => {
  if (block === false) unblocked.add(ip); else unblocked.delete(ip);
  if (geo) { if (wantsGeo === true) geoPeers.add(ip); else geoPeers.delete(ip); }
};
if (PEERS_FILE) {
  try {
    for (const [key, p] of Object.entries(JSON.parse(readFileSync(PEERS_FILE, 'utf8')))) {
      if (KEY_RE.test(key) && IP_RE.test(p?.ip || '')) { peers.set(key, p); applyPeer(p); }
    }
  } catch { /* first start */ }
}
function savePeers() {
  if (!PEERS_FILE) return;
  try {
    writeFileSync(`${PEERS_FILE}.tmp`, JSON.stringify(Object.fromEntries(peers)), { mode: 0o600 });
    renameSync(`${PEERS_FILE}.tmp`, PEERS_FILE);
  } catch (e) { console.error(`peers: ${e.message}`); }
}
// A tunnel address now belongs to someone else: forget its previous key's settings.
const forgetPeer = async (ip) => { await nft('delete', ip); unblocked.delete(ip); if (geo) geoPeers.delete(ip); };
async function removePeer(key, ip) {
  const [iface, tool] = peerIface(ip);
  await run(['set', iface, 'peer', key, 'remove'], tool);
  peers.delete(key);
  // The address may already have been handed to a newer key, whose settings must stay.
  if (IP_RE.test(ip || '') && ![...peers.values()].some((p) => p.ip === ip)) await forgetPeer(ip);
}
export async function expirePeers(now = Date.now()) {
  let removed = 0;
  for (const [key, p] of peers) {
    if (!p.exp || p.exp + PEER_GRACE_MS > now) continue;
    try { await removePeer(key, p.ip); removed++; } catch (e) { console.error(`peer expiry: ${e.message}`); } // tried again next minute
  }
  if (removed) savePeers();
  return removed;
}
setInterval(expirePeers, 60_000).unref();
const agentJson = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const agentHandler = async (req, res) => {
  if (!sameText(req.headers.authorization || '', `Bearer ${AGENT_SECRET}`)) return agentJson(res, 401, { error: 'unauthorized' });
  const raw = await readBody(req, res, 4096);
  if (raw === null) return;
  let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { /* bad input: handlers answer bad_input */ }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) body = {};   // `null`, a number or a list is bad input too, not a crash
  // A regex coerces ['10.66.0.2'] to a matching string; the handlers then break on the array. Only strings are identifiers.
  for (const k of ['publicKey', 'ip', 'user', 'pass']) if (k in body && typeof body[k] !== 'string') body[k] = '';
  try {
    if (req.method === 'GET' && req.url === '/health') {
      const services = await xrayServices();
      const health = { node: NODE_ID, tunnels, peers: peers.size, logins: bound.size, tor: !!TOR_SOCKS, blocklist: blocklist.size, blockedToday: blockedCount.total(), load: ((tunnels + (peers.size + bound.size) * 8) / CAPACITY) * 100, ...(services ? { services } : {}) };
      if (geo) health.geo = { categories: geo.categories, domains: geo.domainRules, cidrs: geo.cidrRules };
      return agentJson(res, 200, health);
    }
    if (req.method === 'POST' && req.url === '/peers') {
      if (!KEY_RE.test(body.publicKey || '') || !IP_RE.test(body.ip || '')) return agentJson(res, 400, { error: 'bad_input' });
      // An absent exp is an older control server (no expiry); a present but malformed one must not silently become a peer that never expires.
      if (body.exp !== undefined && !validExp(body.exp)) return agentJson(res, 400, { error: 'bad_input' });
      if (body.tor === true && !TOR_SOCKS) return agentJson(res, 400, { error: 'tor_unavailable' });
      const [iface, tool] = peerIface(body.ip);
      await run(['set', iface, 'peer', body.publicKey, 'allowed-ips', `${body.ip}/32`], tool);
      await nft(body.tor === true ? 'add' : 'delete', body.ip);
      // WireGuard moves an allowed address to the newest key, so older keys on it are dead.
      for (const [key, p] of peers) if (p.ip === body.ip && key !== body.publicKey) peers.delete(key);
      const peer = { ip: body.ip, exp: Number.isFinite(body.exp) ? body.exp : 0, block: body.block !== false, geo: body.geo === true };
      peers.set(body.publicKey, peer);
      applyPeer(peer);
      savePeers();
      return agentJson(res, 200, { ok: true, tor: body.tor === true });
    }
    if (req.method === 'POST' && req.url === '/peers/remove') {
      if (!KEY_RE.test(body.publicKey || '')) return agentJson(res, 400, { error: 'bad_input' });
      await removePeer(body.publicKey, IP_RE.test(body.ip || '') ? body.ip : peers.get(body.publicKey)?.ip);
      savePeers();
      return agentJson(res, 200, { ok: true });
    }
    // IKEv2 / OpenVPN login for one session. Settings changes apply at once to tunnels already up.
    if (req.method === 'POST' && req.url === '/accounts') {
      if (!USER_RE.test(body.user || '') || !PASS_RE.test(body.pass || '') || !validExp(body.exp)) return agentJson(res, 400, { error: 'bad_input' });
      if (body.tor === true && !TOR_SOCKS) return agentJson(res, 400, { error: 'tor_unavailable' });
      const old = accounts.get(body.user) || { live: 0, manual: 0 };
      const a = { pass: body.pass, tor: body.tor === true, block: body.block !== false,
        live: body.manual === true ? old.live : body.exp, manual: body.manual === true ? Math.max(old.manual, body.exp) : old.manual };
      if (geo && body.geo === true) a.geo = true;
      accounts.set(body.user, a);
      for (const [ip, u] of bound) if (u === body.user) applyTunnel(ip, a);
      await persist();
      return agentJson(res, 200, { ok: true, tor: a.tor });
    }
    if (req.method === 'POST' && req.url === '/accounts/remove') {
      const a = accounts.get(body.user || '');
      if (a) { a.live = 0; if (!validAcct(a)) accounts.delete(body.user); await persist(); }
      return agentJson(res, 200, { ok: true });
    }
    // What the node can prove about itself, for fleet diagnosis. Each UDP entry says whether the
    // port is open *and* whether a WireGuard-shaped probe sent to it came back: an open port that
    // stays silent is the signature of a firewall that drops rather than a missing daemon.
    if (req.method === 'GET' && req.url === '/net') {
      const udp = await Promise.all([['wireguard', WG_PORT], ['amneziawg', AWG_PORT], ['openvpn', OVPN_PORT]].map(async ([name, port]) => {
        const open = await probeAddr(`127.0.0.1:${port}`, 'udp');
        return { name, port, open, answered: open ? await udpProbe(port) : false };
      }));
      return agentJson(res, 200, {
        node: NODE_ID, wg: WG_IFACE, awg: AWG_IFACE, dryRun: WG_DRY_RUN,
        agents: await Promise.all([WG_IFACE, AWG_IFACE].map(async (i) => ({ iface: i, up: (await ifaceLink(i)) !== null }))),
        udp, drive: DRIVE(),
      });
    }
    // How many trackers this user had blocked today (tunnel IP for WireGuard, token id for browsers).
    if (req.method === 'GET' && /^\/blocked(\?|$)/.test(req.url)) {
      const u = new URL(req.url, 'http://x');
      const ip = u.searchParams.get('ip'), sid = u.searchParams.get('sid'), acct = u.searchParams.get('acct');
      let n = (ip && IP_RE.test(ip) ? blockedCount.get(ip) : 0) + (sid ? blockedCount.get(`t:${sid}`) : 0);
      if (acct) for (const [tip, user] of bound) if (user === acct) n += blockedCount.get(tip);
      return agentJson(res, 200, { blocked: n });
    }
    agentJson(res, 404, { error: 'not_found' });
  } catch (e) { console.error('agent: ' + e.message); agentJson(res, 500, { error: 'wg_failed' }); }
};

export function start() {
  const tls = env('TLS_CERT', '') && { cert: readFileSync(env('TLS_CERT')), key: readFileSync(env('TLS_KEY')) };
  const proxy = tls ? https.createServer(tls, onRequest) : http.createServer(onRequest);
  proxy.on('connect', onConnect);
  proxy.on('upgrade', bridgeUpgrade);
  proxy.on('clientError', (e, s) => s.destroy());
  proxy.headersTimeout = 20_000; proxy.requestTimeout = 0;
  const agentServer = tls ? https.createServer(tls, agentHandler) : http.createServer(agentHandler);
  if (DNS_LISTEN) startDnsFilter({
    listen: DNS_LISTEN, upstream: DNS_UPSTREAM, list: () => blocklist, counter: blockedCount, allows: (ip) => unblocked.has(ip),
    ...(geo ? { geoMatch: (name, ip) => !!(geo && geoPeers.has(ip) && geo.blocksDomain(name)) } : {}),
  })
    .catch((e) => console.error(`dns filter: ${e.message}`));
  // Control-plane bodies are under 4 KB: a client that dribbles one in for minutes is holding a socket, not talking.
  for (const srv of [agentServer]) { srv.headersTimeout = 10_000; srv.requestTimeout = 15_000; }
  const hook = http.createServer(hookHandler);
  hook.headersTimeout = 10_000; hook.requestTimeout = 15_000;
  // Only the control server and the local hook talk to these; cap sockets and header count so a flood can't exhaust fds.
  for (const srv of [agentServer, hook]) { srv.maxConnections = 256; srv.maxHeadersCount = 50; }
  return Promise.all([
    new Promise((r) => hook.listen(HOOK_PORT, '127.0.0.1', () => r(hook))),
    new Promise((r) => proxy.listen(PROXY_PORT, () => { console.log(`node ${NODE_ID} proxy on :${PROXY_PORT} (${tls ? 'https' : 'http'})`); r(proxy); })),
    new Promise((r) => agentServer.listen(AGENT_PORT, AGENT_HOST, () => { console.log(`agent on ${AGENT_HOST}:${AGENT_PORT}${WG_DRY_RUN ? ' (wg dry-run)' : ''}`); r(agentServer); })),
  ]);
}
export { isPrivate, isOwnAddress };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) start();
