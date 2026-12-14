// IP address helpers shared by the control API and VPN nodes.

// The eight 16-bit groups of an IPv6 address, or null if it is not one.
export function ipv6Groups(ip) {
  let s = String(ip).toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const p = v4[1].split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s = s.slice(0, -v4[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (parts.length === 1 ? head.length !== 8 : missing < 1) return null;
  const raw = [...head, ...(parts.length === 2 ? Array(missing).fill('0') : []), ...tail];
  if (raw.length !== 8 || raw.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  return raw.map((h) => parseInt(h, 16));
}

// The network an address belongs to: the /24 of an IPv4 address, or the first `v6Groups` groups
// of an IPv6 one (3 = /48, 4 = /64), however it is written. IPv4-mapped addresses count as IPv4.
// Anything unrecognised is returned as it came.
export function networkOf(ip, v6Groups = 3) {
  const s = String(ip || '');
  if (!s.includes(':')) return s.split('.').slice(0, 3).join('.');
  const g = ipv6Groups(s);
  if (!g) return s;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}`;
  return g.slice(0, v6Groups).map((x) => x.toString(16)).join(':');
}

// The client address seen by a chain of `hops` proxies of our own. Each appends the address it was
// reached from to X-Forwarded-For, so only the last `hops` entries are theirs; anything before them is
// whatever the client sent. '' when hops is not a positive whole number or the header is shorter.
export function forwardedIp(header, hops) {
  if (!Number.isInteger(hops) || hops < 1) return '';
  return String(header || '').split(',').map((x) => x.trim()).at(-hops) || '';
}
