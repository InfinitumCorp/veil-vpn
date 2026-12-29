// Tracker blocking for VEIL</>™ nodes.
// A DNS filter for WireGuard users (answers "no such domain" for blocked names and forwards the
// rest to the node's private resolver) and a lookup the browser proxy uses for the same list.
// Privacy: only a number is kept per user (blocked today), in memory. Names are never stored or logged.
import dgram from 'node:dgram';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';

// Reads hosts-file or plain-domain lists ("0.0.0.0 ads.example.com" or "ads.example.com").
export function loadBlocklist(paths) {
  const set = new Set();
  for (const p of paths) {
    if (!p || !existsSync(p)) continue;
    for (let line of readFileSync(p, 'utf8').split('\n')) {
      line = line.replace(/#.*/, '').trim().toLowerCase();
      if (!line) continue;
      const parts = line.split(/\s+/);
      const d = parts.length > 1 ? parts[1] : parts[0];
      // The last label is letters, or punycode (xn--p1ai is .рф). Never digits, so addresses are skipped.
      if (/^[a-z0-9_.-]+\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(d) && d !== 'localhost') set.add(d);
    }
  }
  return set;
}

// A name is blocked when it or any parent domain is listed (ads.tracker.com matches tracker.com).
export function isBlocked(set, name) {
  let d = String(name).toLowerCase().replace(/\.$/, '');
  while (d.includes('.')) {
    if (set.has(d)) return true;
    d = d.slice(d.indexOf('.') + 1);
  }
  return false;
}

// Hosts-list match, then an optional extra check. With no extra function this is isBlocked.
export function nameBlocked(list, name, extra) {
  if (isBlocked(list, name)) return true;
  return typeof extra === 'function' && extra(name) === true;
}

// Per-user counts for the current UTC day, keyed by tunnel IP or token id. Memory only.
export function createCounter() {
  let day = new Date().toISOString().slice(0, 10);
  const counts = new Map();
  const roll = () => { const d = new Date().toISOString().slice(0, 10); if (d !== day) { day = d; counts.clear(); } };
  return {
    add: (key) => { roll(); counts.set(key, (counts.get(key) || 0) + 1); },
    get: (key) => { roll(); return counts.get(key) || 0; },
    total: () => { roll(); let t = 0; for (const v of counts.values()) t += v; return t; },
  };
}

// The question name of a DNS query, or null if the packet is malformed.
export function queryName(msg) {
  if (msg.length < 17) return null;
  if (msg[2] & 0x78) return null;                     // only standard queries (opcode 0) are blocked; NXDOMAIN to NOTIFY/UPDATE would be wrong
  if (msg.readUInt16BE(4) !== 1) return null;         // the NXDOMAIN carries exactly one question
  const labels = []; let i = 12;
  while (i < msg.length) {
    const len = msg[i];
    if (len === 0) return i + 5 <= msg.length ? labels.join('.') : null;   // QTYPE and QCLASS must follow, or the reply would be a malformed NXDOMAIN
    if (len > 63 || i + 1 + len > msg.length) return null;
    labels.push(msg.subarray(i + 1, i + 1 + len).toString('latin1'));
    i += 1 + len;
  }
  return null;
}

// NXDOMAIN reply to the given query: same id and question, no answers.
export function nxdomain(msg) {
  let end = 12; while (end < msg.length && msg[end] !== 0) end += msg[end] + 1;
  end += 5;                                              // zero byte + QTYPE + QCLASS
  const r = Buffer.from(msg.subarray(0, Math.min(end, msg.length)));
  r[2] = 0x80 | (msg[2] & 0x79) | 0x04;                  // QR, keep opcode and RD, set AA
  r[3] = 0x80 | 0x03;                                    // RA, RCODE 3 (no such name)
  r.writeUInt16BE(1, 4); r.writeUInt16BE(0, 6); r.writeUInt16BE(0, 8); r.writeUInt16BE(0, 10);
  return r;
}

// Every forwarded query holds a socket to the resolver until it is answered (4 s at most). Without a
// limit one tunnel client can flood the filter and use up the node's ports and memory for everyone.
export const DNS_LIMITS = {
  perClient: 100,      // queries one tunnel address may have waiting, UDP and TCP together
  // The same for queries from the filter's own address: Xray on the node asks for all its VLESS and
  // Shadowsocks users from there. Below `total`, so tunnel clients keep the rest. A tunnel client
  // cannot claim this address: Linux drops packets that arrive with a local source.
  own: 500,
  total: 1000,         // the same for all clients
  tcpPerClient: 32,    // open DNS-over-TCP connections from one tunnel address
};

// Counts what each key holds, up to limit(key). take() returns the function that gives the place back (safe to call
// twice), or null when the key or the whole table is full.
function slots(limit, total = Infinity) {
  const held = new Map();
  let all = 0;
  return (key) => {
    const n = held.get(key) || 0;
    if (n >= limit(key) || all >= total) return null;
    held.set(key, n + 1); all++;
    let mine = true;
    return () => {
      if (!mine) return;
      mine = false; all--;
      const left = held.get(key) - 1;
      if (left > 0) held.set(key, left); else held.delete(key);
    };
  };
}

// DNS filter for tunnel clients. `allows(ip)` says whether that client turned blocking off.
export function startDnsFilter({ listen, upstream, list, counter, allows, geoMatch, limits }) {
  const max = { ...DNS_LIMITS, ...limits };
  const blockedName = (name, ip) => nameBlocked(list(), name, geoMatch ? (n) => geoMatch(n, ip) : undefined);
  const [lh, lp] = [listen.slice(0, listen.lastIndexOf(':')), Number(listen.slice(listen.lastIndexOf(':') + 1))];
  const [uh, up] = [upstream.slice(0, upstream.lastIndexOf(':')), Number(upstream.slice(upstream.lastIndexOf(':') + 1))];
  const query = slots((ip) => (ip === lh ? max.own : max.perClient), max.total);
  const connection = slots(() => max.tcpPerClient);
  const sock = dgram.createSocket('udp4');
  sock.on('message', (msg, rinfo) => {
    if (!rinfo.port) return;   // send() throws on port 0, and a tunnel client can forge it
    if (msg.length < 12) return;   // too short to be DNS: not worth a socket and a slot at the resolver (TCP does the same)
    if (msg[2] & 0x80) return;   // a response, not a query: answering it could ping-pong between two filters
    const name = queryName(msg);
    if (name && !allows(rinfo.address) && blockedName(name, rinfo.address)) {
      counter.add(rinfo.address);
      return sock.send(nxdomain(msg), rinfo.port, rinfo.address);
    }
    const release = query(rinfo.address);
    if (!release) return;      // over the limit: dropped, and the client's resolver asks again
    const fwd = dgram.createSocket('udp4');
    let open = true;
    const done = () => { if (open) { open = false; clearTimeout(t); release(); fwd.close(); } };  // close() twice throws
    const t = setTimeout(done, 4000);
    fwd.on('message', (reply, from) => {
      // Only the resolver's answer to this very query counts: a forged packet to the forward socket's port
      // must not reach the client (same source port and address as the resolver, same id, response bit set).
      if (!open || from.port !== up || (net.isIP(uh) && from.address !== uh)) return;
      if (reply.length < 12 || !(reply[2] & 0x80) || reply[0] !== msg[0] || reply[1] !== msg[1]) return;
      done(); sock.send(reply, rinfo.port, rinfo.address);
    });
    fwd.on('error', done);
    fwd.send(msg, up, uh);
  });
  // DNS over TCP (used for large answers): same rules, messages carry a 2-byte length prefix.
  // Each message opens its own upstream connection, so a client gets at most TCP_INFLIGHT at once
  // and messages too short to be DNS (a run of zero-length frames) open none.
  const TCP_INFLIGHT = 16;
  const tcp = net.createServer((c) => {
    const ip = String(c.remoteAddress || '').replace(/^::ffff:/, '');
    const leave = connection(ip);
    if (!leave) return c.destroy();
    c.once('close', leave);
    let buf = Buffer.alloc(0);
    let inflight = 0;
    c.setTimeout(10_000, () => c.destroy());
    c.on('error', () => {});
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
        const msg = buf.subarray(2, 2 + buf.readUInt16BE(0)); buf = buf.subarray(2 + msg.length);
        if (msg.length < 12 || msg[2] & 0x80) continue;   // too short, or a response rather than a query
        if (inflight >= TCP_INFLIGHT) { c.destroy(); return; }
        const name = queryName(msg);
        if (name && !allows(ip) && blockedName(name, ip)) { counter.add(ip); c.write(framed(nxdomain(msg))); continue; }
        const release = query(ip);
        if (!release) { c.destroy(); return; }
        const up = net.connect(uport, uh, () => up.write(framed(msg)));
        inflight++; up.once('close', () => { inflight--; release(); });
        let ub = Buffer.alloc(0);
        up.setTimeout(4000, () => up.destroy());
        up.on('error', () => {});
        up.on('data', (x) => {
          ub = Buffer.concat([ub, x]);
          if (ub.length >= 2 && ub.length >= 2 + ub.readUInt16BE(0)) {
            // Same rule as UDP: only a response carrying this query's id goes back to the client.
            const reply = ub.subarray(2, 2 + ub.readUInt16BE(0));
            if (reply.length >= 12 && (reply[2] & 0x80) && reply[0] === msg[0] && reply[1] === msg[1]) c.write(ub.subarray(0, 2 + reply.length));
            up.end();
          }
        });
      }
      // Replies the client has not taken stay in the node's memory. Until it takes them, read nothing
      // more from it; a client that never does runs into the idle timeout.
      if (c.writableNeedDrain) { c.pause(); c.once('drain', () => c.resume()); }
    });
  });
  const uport = up;
  const framed = (m) => Buffer.concat([Buffer.from([m.length >> 8, m.length & 255]), m]);
  const udpReady = new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(lp, lh, resolve); });
  const tcpReady = new Promise((resolve, reject) => { tcp.once('error', reject); tcp.listen(lp, lh, resolve); });
  return Promise.all([udpReady, tcpReady]).then(() => {
    // A socket error with no listener stops the whole node, and the one above is used up by the bind.
    for (const s of [sock, tcp]) s.removeAllListeners('error').on('error', (e) => console.error(`dns filter: ${e.message}`));
    console.log(`dns filter on ${listen} -> ${upstream}`);
    return { close: () => { sock.close(); tcp.close(); } };
  });
}
