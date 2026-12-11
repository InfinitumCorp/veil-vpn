// Short-lived, stateless access tokens shared by the control server and VPN nodes.
// Format: base64url(JSON payload) + "." + base64url(HMAC-SHA-512). No user data inside.
// Tokens signed with HMAC-SHA-256 before inf512-v1 still verify until they expire (they live minutes).
import { createHmac, timingSafeEqual } from 'node:crypto';

const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function sign(payload, secret) {
  const body = b64(JSON.stringify(payload));
  const mac = createHmac('sha512', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verify(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  // Exactly "body.mac". Per-token limits (node tunnels, one ad view per ticket) key on the token
  // string, so "token.1", "token.2"... must not pass as new tokens.
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  if (!body || !mac) return null;
  const alg = mac.length === 43 ? 'sha256' : 'sha512'; // 43 = legacy HMAC-SHA-256
  const want = Buffer.from(createHmac(alg, secret).update(body).digest('base64url'));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return typeof p.exp === 'number' && p.exp > now ? p : null;
  } catch { return null; }
}
