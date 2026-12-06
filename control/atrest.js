// inf512-v1 encryption of values the control API persists (512-bit key material:
// AES-256-GCM envelopes, HKDF-SHA-512 subkeys). See SECURITY-ENCRYPTION.md.
//
// What is encrypted here, and how:
//
//   sessions.wallet / payouts.wallet   (Solana payout addresses)
//     AES-256-GCM envelopes from third_party/inf512-v1, base64 text in the same column as
//     before. Each envelope's HKDF info binds the record it belongs to
//     (`inf512-v1|veil-vpn|wallet|<sid>` for a session row, `...|payout-wallet|<scope>` for a
//     claim batch), so moving an envelope to another row fails authentication.
//
//   wallet_tag (new sessions column)
//     An indexed, keyed hash of the address so SQL can still find and de-duplicate wallets
//     (daily earning limits, one-wallet-per-N-sessions) without decrypting or scanning. It is
//     a hex HMAC-SHA-512 of the address under a key derived from the master key -- the same
//     keyed-hash pattern sessions.device_hash and sessions.account already use.
//
// Master key: INF512_MASTER_KEY, 64 bytes as hex (128 chars) or base64/base64url. One per
// environment. It is never logged and never committed. Without the variable NOTHING changes:
// wallets are stored as plaintext exactly as before, and one warning is logged at start-up.
import { sealGcm, openGcm, hkdfSha512, hmacSha512 } from '../third_party/inf512-v1/dist/index.js';

const MAGIC_B64 = Buffer.from([0x49, 0x4e, 0x46, 0x35]).toString('base64').slice(0, 4); // "SU5G"

// Reads INF512_MASTER_KEY from the environment. Returns the 64-byte key, or null when the
// variable is unset (plaintext fallback). An invalid value is an error, not a fallback:
// a silently ignored misconfiguration would look like encryption while storing plaintext.
export function parseMasterKey(raw) {
  if (raw == null || raw === '') return null;
  let k;
  if (/^[0-9a-fA-F]{128}$/.test(raw)) {
    k = Buffer.from(raw, 'hex');
  } else {
    const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
    k = /^[A-Za-z0-9+/]+={0,2}$/.test(norm) ? Buffer.from(norm, 'base64') : null;
  }
  if (!k || k.length !== 64) {
    throw new Error('INF512_MASTER_KEY must be 64 bytes as hex (128 chars) or base64');
  }
  return new Uint8Array(k);
}

const looksEnvelope = (s) => {
  if (typeof s !== 'string' || s.length < 24) return false;
  try {
    const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return b.length >= 8 && b[0] === 0x49 && b[1] === 0x4e && b[2] === 0x46 && b[3] === 0x35;
  } catch { return false; }
};

export function createAtRest({ env, product = 'veil-vpn', log = console }) {
  let warned = false;
  const warnOnce = () => {
    if (!warned) { warned = true; log.warn?.('INF512_MASTER_KEY is not set: records are stored as plaintext'); }
  };
  const MASTER = (() => {
    const k = parseMasterKey(env('INF512_MASTER_KEY', ''));
    if (!k) warnOnce();
    return k;
  })();
  // Purpose subkeys straight from the master (HKDF-SHA-512, no re-use across purposes).
  const subkey = (purpose) => MASTER ? hkdfSha512(MASTER, new Uint8Array(32), `${product}|${purpose}`, 64) : null;

  const WALLET_K = () => subkey('wallet');
  const PAYOUT_K = () => subkey('payout-wallet');
  const TAG_K = () => subkey('wallet-tag');

  return {
    masterConfigured: !!MASTER,

    /** Address -> base64 GCM envelope for this session row (identity when no master key). */
    sealWallet(sid, address) {
      if (!MASTER) { warnOnce(); return address; }
      return Buffer.from(sealGcm(MASTER, `inf512-v1|${product}|wallet|${sid}`, Buffer.from(String(address), 'utf8'))).toString('base64');
    },
    /** Stored value -> address. Legacy plaintext rows pass through unchanged. */
    openWallet(sid, stored) {
      if (stored == null || stored === '') return null;
      if (!MASTER || !looksEnvelope(stored)) return String(stored);
      return Buffer.from(openGcm(MASTER, `inf512-v1|${product}|wallet|${sid}`, new Uint8Array(Buffer.from(stored, 'base64')))).toString();
    },
    /** Whether this raw string is one of our envelopes (used to tell legacy rows apart). */
    isEnvelope: looksEnvelope,
    B64_PREFIX: MAGIC_B64,

    /**
     * Keyed, stable lookup tag for equality in SQL: hex HMAC-SHA-512(wallet-tag subkey, address).
     * Without a master key the tag IS the address, so matching behaves exactly as before.
     */
    walletTag(address) {
      if (!MASTER) { warnOnce(); return String(address); }
      return Buffer.from(hmacSha512(TAG_K(), Buffer.from(String(address), 'utf8'))).toString('hex');
    },

    /** One envelope shared by every payout row a single claim creates (equal => GROUP BY works). */
    sealPayoutBatch(scopeId, address) {
      if (!MASTER) { warnOnce(); return address; }
      return Buffer.from(sealGcm(MASTER, `inf512-v1|${product}|payout-wallet|${scopeId}`, Buffer.from(String(address), 'utf8'))).toString('base64');
    },
    /** scopeId is the control scope the claim ran under (session id, or the account hash). */
    openPayout(scopeId, stored) {
      if (stored == null || stored === '') return null;
      if (!MASTER || !looksEnvelope(stored)) return String(stored);
      return Buffer.from(openGcm(MASTER, `inf512-v1|${product}|payout-wallet|${scopeId}`, new Uint8Array(Buffer.from(stored, 'base64')))).toString();
    },
  };
}
