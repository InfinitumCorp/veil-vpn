# Security: inf512-v1 encryption in veil-vpn

**There is no "AES-512".** inf512-v1 means *512-bit key material*: a 512-bit master key, AES-256-GCM,
AES-256-XTS (which consumes a 512-bit key as two 256-bit halves), and SHA-512-based HKDF/HMAC. The
reference implementation is vendored **unmodified** at `third_party/inf512-v1/` (upstream commit and
build notes in `third_party/UPSTREAM.md`); the frozen envelope spec lives there too.

## What is covered, and where

| Data | Where it lives | Protection |
|---|---|---|
| Payout wallet addresses | `sessions.wallet`, `payouts.wallet` (SQLite `veil.db` **and** Supabase Postgres — the same `control/core.js` path) | AES-256-GCM envelope, base64 text in the column; HKDF info binds each record id (`inf512-v1\|veil-vpn\|wallet\|<sid>`, `...payout-wallet\|<scope>`). Verified tamper-evident: a flipped byte fails the open. |
| Wallet equality lookups | new `wallet_tag` columns (`sessions`, `payouts`) | Hex HMAC-SHA-512 of the address under a purpose subkey. Lets SQL still do de-duplication, daily earning caps and settlement grouping without decrypting or scanning. Not the address, not reversible without the master key. |
| Node agent login file | `ACCOUNTS_FILE` (e.g. `/var/lib/veil/accounts.json`: IKEv2 / OpenVPN per-session passwords), `node/node.js` | Whole file as one AES-256-XTS + HMAC-SHA-512 envelope (base64); HMAC verified before decryption. Legacy plaintext JSON still reads back and is rewritten encrypted on the next save. |

Both runtime modes are covered by one code path because `control/core.js` runs on the Node/SQLite
server (`control/server.js`) and the Cloudflare Worker (`deploy/api/src/worker.js`, Postgres through
`deploy/api/src/pg.js`). Envelopes are created before a value reaches any SQL driver, so ciphertext —
not plaintext — lands in both databases.

The Android app already wraps its WireGuard private key with an Android Keystore AES-256-GCM key
(`android/.../KeyVault.kt`); no change was needed there for this phase.

## Master key storage

- One 64-byte master key per environment, `INF512_MASTER_KEY` env var, hex (128 chars) or
  base64/base64url. Generate with `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`.
- Never committed: it is read from the environment on both the control server and Worker
  (set with `npx cf secret put INF512_MASTER_KEY`), and from `/etc/veil-node.env` style process env
  on nodes.
- Purpose subkeys come from HKDF-SHA-512 over the master (`veil-vpn|wallet`,
  `veil-vpn|payout-wallet`, `veil-vpn|wallet-tag`, `veil-vpn|node-accounts|<node id>`); every GCM
  envelope also derives its record key from a fresh random 32-byte salt, so no two envelopes share a
  subkey.
- Rotation: re-sealing happens naturally on write (a member saving their wallet again, a claim, the
  node rewriting its accounts file). To rotate, set the new key, then trigger the natural rewrite of
  stored values; reads of not-yet-re-sealed rows fail under the new key until each row is rewritten —
  so rotation is a maintenance window task, run after backups. Old-key data should be archived with
  its old key if recovery matters.
- **Fallback:** when `INF512_MASTER_KEY` is unset, behaviour is byte-for-byte what it was before this
  change (plaintext wallets, JSON accounts file) plus exactly one warning log at start-up. A value
  that fails to parse as 64 bytes is a hard error instead of a silent fallback: a misconfiguration
  must never look like encryption.

## Migration

Reads accept both forms forever: a stored value starting with the INF5 magic decodes as an envelope,
anything else passes through as legacy plaintext. Writes always produce envelopes when a master key
is configured, so pre-existing rows convert lazily as members touch them: a session's wallet that is
still plain text, or has no `wallet_tag` yet, is rewritten on that session's next signed request, and
whole-file stores convert instantly (the node accounts file is rewritten on load). No
batch migration job is required; there is nothing to run during deploy besides the schema migration
(`supabase/migrations/20261206_veil_inf512_wallet_tag.sql`; SQLite columns ALTER themselves on boot).

## What is deliberately NOT covered

- **Transport**: TLS between apps ↔ control ↔ nodes, and protocol-level VPN crypto itself
  (WireGuard/AmneziaWG, IPsec/IKEv2, OpenVPN, Xray/VLESS/Shadowsocks). Those are channel protections,
  not at-rest, and they already have their own designs.
- **Searchable fields kept plaintext by design**: session ids, day keys, epoch days, ad ids,
  WireGuard peer keys and RFC1918 tunnel leases, counters (`usage`, `ad_stats`, `revenue`). They are
  operational facts, not personal data; the privacy rules about never storing IPs or browsing data
  live in fraud.js and are unchanged.
- **strongSwan EAP secrets file and OpenVPN client configs**: those files are consumed directly by
  third-party daemons that cannot read INF5 envelopes; they stay secret-strengthened files on the node
  (mode 0600) rather than envelopes.
- **Browser extension storage** (`chrome.storage.local`: session token, CID token): the extension has
  no OS keystore available to MV3 background workers; wrapping them with a key that lives beside them
  would be obfuscation, not protection. Chromium/Firefox profile encryption (DPAPI etc.) is the
  platform's job.
- **Apple apps**: macOS/iOS Keychain usage belongs to the signed device builds; nothing here persists
  to disk today.
- **Supabase-side infrastructure** (replication mechanics, Hyperdrive caching), Worker secrets store,
  CI runners: trusted components outside this repo's envelope boundary.
- Per-envelope MAC does not stop rollback (an attacker who can replace a whole envelope with an older
  valid one); database-level history protections are out of scope here.

## Tests

`test/inf512.test.js` (root suite) and the inf512 test in `deploy/api/test/worker.test.js` cover:
known-answer vectors from the frozen `vectors/inf512-v1.json` (SHA-512, HMAC-SHA-512, HKDF, GCM and
XTS envelopes byte-for-byte, Argon2id), Node-vs-WebCrypto parity, master-key parsing, round-trips
through the real control API on both SQLite and Postgres, tamper flips, wrong key / wrong info /
cross-record opens, legacy-plaintext migration, envelope-per-record separation, and the plaintext
fallback warning. Run with `npm test` (root) and `cd deploy/api && npm test`.

Not FIPS validated.
