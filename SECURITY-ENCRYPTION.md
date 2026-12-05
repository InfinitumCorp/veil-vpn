# VEIL VPN: 512-bit key material (inf512-v1)

This describes what VEIL actually does. **There is no "AES-512".** The ciphers are AES-256 (GCM or XTS);
the 512 bits are the size of the key material: a 512-bit master key, HKDF-SHA-512 subkeys, SHA-512 and
HMAC-SHA-512. AES-256-XTS takes a 512-bit key (two 256-bit halves).

## Design

- **Master key:** 512 bits (64 random bytes) per install or per node. Never in the repo.
- **Subkeys:** HKDF-SHA-512, `info = "inf512-v1|<product>|<purpose>|<id>"`, with a random 16-byte salt per object.
- **Records** (tokens, stored secrets): AES-256-GCM, fresh random 96-bit nonce, AAD = header + product|purpose|id.
- **Files:** AES-256-XTS (512-bit key, halves must differ, 16-byte tweak = sector number, 4096-byte sectors) **plus**
  HMAC-SHA-512 over the whole file, checked before decrypting. XTS alone gives no integrity.
- **Where WebCrypto has no XTS** (browser extension) records use AES-256-GCM under a 512-bit master. XTS is not faked.
- **Envelope:** `"INF5" | version 1 | alg (1 GCM, 2 XTS) | salt16 | nonce12 or length8 | ciphertext | tag (16, or 64 for XTS)`.
- **Tokens:** HMAC-SHA-512 (`shared/token.js`). Tokens signed with HMAC-SHA-256 by older versions still verify until they expire.
- Primitives are Node `crypto`, WebCrypto, Android `javax.crypto` and swift-crypto only. Nothing hand-rolled
  (the Android HKDF is RFC 5869 over `HmacSHA512`).

## What is covered

| Place | How |
|---|---|
| Node agent login list (`ACCOUNTS_FILE`) | XTS + HMAC-SHA-512 when `VEIL_MASTER_KEY` is set. Plaintext files are read and rewritten sealed. A sealed file with the wrong key stops the agent rather than being overwritten. |
| Xray state file (`XRAY_STATE`, holds Reality/Shadowsocks keys) | Same. |
| Access tokens (control server to node and clients) | HMAC-SHA-512. |
| Extension: session token, Cumulus ID token, ad pass in `chrome.storage.local` | AES-256-GCM, 512-bit master held as a non-extractable CryptoKey in IndexedDB. Plain values from older versions are sealed on next write. |
| Android: session token, ad pass, Cumulus ID profile, WireGuard private key | AES-256-GCM; the 512-bit master is wrapped by the Android Keystore. Older plain or Keystore-only values are migrated on first read. |
| Apple: Keychain entries (session token, WireGuard key, device ID) | AES-256-GCM under a 512-bit master kept in the Keychain. Older plain values are sealed on first read. |

## What is NOT covered

- **Key setup:** `VEIL_MASTER_KEY` (128 hex characters) must be provided by the operator for the node. Without it the node files stay as before (no silent half-encryption). Generate with `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` and keep it in the host's secret store, not in the repo.
- **The control server database** (SQLite / Supabase Postgres) is not field-encrypted. It stores only keyed hashes (no IPs, raw device IDs or visited sites) and relies on the database's own at-rest encryption and access control. Wallet and account columns are looked up by equality, so encrypting them would need blind indexes: not done.
- **strongSwan EAP secrets file** (`SWAN_SECRETS`) must stay readable by strongSwan, so it is plaintext (mode 600).
- **Traffic in transit** is protected by the VPN protocols (WireGuard, IKEv2, TLS, Reality, Shadowsocks-2022) and HTTPS. inf512 is not an extra layer on the network payload.
- **Derived credentials** (`HMAC-SHA-256` for per-session proxy and IKEv2 passwords in `control/core.js` and `control/fraud.js`) are unchanged: nodes hold copies, so changing the algorithm would invalidate live logins. Move them in a coordinated rollout.
- **IKEv2 password in the Apple Keychain** stays raw because the system VPN reads it directly.
- Android and Apple code could not be built or run in the authoring environment; the Apple package tests run in CI on Linux, Android needs a Gradle build.

## Threat model

Protects against: a copy of device storage, a leaked disk image or backup, and tampering with sealed files or records.
Does not protect against: malware running as the app, a compromised host with the master key in its environment, or loss of the key (sealed data is then unrecoverable by design).

## Tests

`npm test`: `test/inf512.test.js` (round trip, tamper, wrong key, equal XTS halves, nonce uniqueness, migration, IEEE 1619
vector 10 for AES-256-XTS with a 512-bit key, token tests), `test/inf512-fs.test.js`, `test/extension-inf512.test.js`,
plus the existing extension sign-in test asserting stored values are sealed. Apple: `Inf512Tests.swift`.
