// When Connect may leave "connecting". The Android supervisor (ConnectWatch.kt) follows this.
// A WireGuard tunnel is "on" only after a handshake, and the Xray fallback used to run only once
// that handshake had already succeeded and then the data stalled. If the handshake never arrives
// (UDP blocked, and the phone is on Wi-Fi so the SIM country read is empty), Connect hung.

export const HANDSHAKE_WAIT_MS = 20_000;
export const PROBE_WAIT_MS = 20_000;
export const TUNNEL_GRACE_MS = 5_000;

// Same default as the control server's OBFUSCATE_COUNTRIES.
export const OBFUSCATE_ISO = ['RU', 'BY', 'IR', 'CN', 'TM'];
// Mobile country codes for those countries. configuration.mcc still works on Wi-Fi when the ISO read is empty.
export const OBFUSCATE_MCC = [250, 257, 432, 460, 438];

const XRAY = new Set(['vless', 'proxy']);

/** Start on Xray instead of WireGuard. A fresh "wireguard" recommendation wins over a stale SIM country. */
export function wantsStealth({ until = 0, now = 0, recommend = null, countries = [], mcc = 0 } = {}) {
  if (until > now) return true;
  if (recommend === 'amneziawg') return true;
  if (recommend === 'wireguard') return false;
  for (const c of countries) {
    if (OBFUSCATE_ISO.includes(String(c || '').trim().toUpperCase())) return true;
  }
  return OBFUSCATE_MCC.includes(Number(mcc));
}

/** What to remember from GET /v1/servers `network`. Unknown and Cloudflare's XX/T1 are ignored. */
export function networkHint(recommend, country) {
  const rec = recommend === 'amneziawg' || recommend === 'wireguard' ? recommend : null;
  const raw = String(country || '').trim().toUpperCase();
  const cc = /^[A-Z]{2}$/.test(raw) && raw !== 'XX' && raw !== 'T1' ? raw : null;
  return { recommend: rec, country: cc };
}

/**
 * wait: keep the tunnel and check again.
 * fall_back: WireGuard is not completing; switch to VLESS / the node's HTTPS proxy.
 * fail: tear the tunnel down and surface handshake_timeout.
 */
export function decide({ protocol, state, waitedMs = 0, tunnelUp = true, triedFallback = false, everOn = false } = {}) {
  const waited = Math.max(0, Number(waitedMs) || 0);
  const xray = XRAY.has(protocol);
  const firstAttempt = state === 'connecting' || (state === 'error' && !everOn);
  if (!firstAttempt) return 'wait';
  if (xray && !tunnelUp && waited >= TUNNEL_GRACE_MS) return 'fail';
  if (protocol === 'wireguard' && !triedFallback && !tunnelUp && waited >= TUNNEL_GRACE_MS) return 'fall_back';
  if (state === 'error' && protocol === 'wireguard' && !triedFallback) return 'fall_back';
  if (state !== 'connecting') return 'wait';
  const limit = xray || triedFallback ? PROBE_WAIT_MS : HANDSHAKE_WAIT_MS;
  if (waited < limit) return 'wait';
  if (protocol === 'wireguard' && !triedFallback) return 'fall_back';
  return 'fail';
}
