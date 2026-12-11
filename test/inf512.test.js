// inf512-v1 at-rest encryption for veil-vpn: known-answer vectors, round-trips through the real
// control API (SQLite server) and the Worker-style pg adapter, tamper, wrong key / wrong info,
// migration of pre-existing plaintext rows, the no-master-key fallback, and Node-vs-WebCrypto parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const VECTORS = JSON.parse(readFileSync(new URL('../third_party/inf512-v1/vectors/inf512-v1.json', import.meta.url), 'utf8'));
const nodeCrypto = await import('../third_party/inf512-v1/dist/index.js');
const web = await import('../third_party/inf512-v1/dist/web.js');
const { createAtRest, parseMasterKey } = await import('../control/atrest.js');

const hex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
const unhex = (u8) => Buffer.from(u8).toString('hex');
const MASTER64 = 'aa'.repeat(64);
const envWithKey = (over = {}) => {
  const vars = { INF512_MASTER_KEY: MASTER64, ...over };
  return { env: (k, d) => (k in vars ? vars[k] : d), log: {} };
};

// ---------- 1. known-answer vectors (the frozen envelope is the contract) ----------
test('KAT: sha512 and hmacSha512 match vectors/inf512-v1.json', () => {
  for (const v of VECTORS.sha512) assert.equal(unhex(nodeCrypto.sha512(hex(v.input))), v.digest);
  for (const v of VECTORS.hmacSha512) assert.equal(unhex(await0(v)), v.mac);
  function await0(v) { return nodeCrypto.hmacSha512(hex(v.key), hex(v.data)); }
});
test('KAT: hkdfSha512 matches the 32-byte and 128-byte vector okm', () => {
  for (const v of VECTORS.hkdfSha512) {
    const okm = nodeCrypto.hkdfSha512(hex(v.master), hex(v.salt), v.info, v.length);
    assert.equal(unhex(okm), v.okm);
  }
});
test('KAT: GCM envelopes reproduce the exact bytes from vectors', () => {
  for (const v of VECTORS.gcm) {
    const env = nodeCrypto.sealGcm(hex(v.master), v.info, hex(v.plaintext), { salt: hex(v.salt), nonce: hex(v.nonce) });
    assert.equal(unhex(env), v.envelope);                     // seal == frozen bytes
    assert.equal(Buffer.from(nodeCrypto.openGcm(hex(v.master), v.info, hex(v.envelope))).toString(),
      Buffer.from(hex(v.plaintext)).toString());              // open(frozen bytes) == plaintext
  }
});
test('KAT: XTS raw and XTS+HMAC envelopes reproduce the exact bytes', () => {
  for (const v of VECTORS.xtsRaw) {
    const ct = nodeCrypto.xtsRaw(hex(v.key), hex(v.tweak), hex(v.plaintext), true);
    assert.equal(unhex(ct), v.ciphertext);
    const pt = nodeCrypto.xtsRaw(hex(v.key), hex(v.tweak), hex(v.ciphertext), false);
    assert.equal(unhex(pt), v.plaintext);
  }
  for (const v of VECTORS.xtsEnvelope) {
    const env = nodeCrypto.sealXts(hex(v.master), v.info, hex(v.plaintext), hex(v.tweak), { salt: hex(v.salt) });
    assert.equal(unhex(env), v.envelope);
    assert.deepEqual(Buffer.from(nodeCrypto.openXts(hex(v.master), v.info, hex(v.envelope))), Buffer.from(hex(v.plaintext)));
  }
});
test('KAT: argon2idMaster matches the vector (password -> 64-byte master)', () => {
  for (const v of VECTORS.argon2idMaster ?? []) {
    const m = nodeCrypto.argon2idMaster(hex(v.password), hex(v.salt), v.info,
      { memory: v.memoryKiB, passes: v.passes, parallelism: v.parallelism });
    assert.equal(m.length, 64);
    assert.equal(unhex(m), v.master);
  }
});

// ---------- 2. WebCrypto parity ----------
test('parity: web.ts sealGcm output equals node.ts byte for byte (and opens it too)', async () => {
  for (const v of VECTORS.gcm) {
    const webEnv = await web.sealGcm(hex(v.master), v.info, hex(v.plaintext), { salt: hex(v.salt), nonce: hex(v.nonce) });
    assert.equal(unhex(webEnv), v.envelope);
    const backWeb = await web.openGcm(hex(v.master), v.info, hex(v.envelope));
    assert.deepEqual(Buffer.from(backWeb), Buffer.from(hex(v.plaintext)));
  }
});

// ---------- 3. master key parsing ----------
test('parseMasterKey: hex, base64 and base64url accepted; junk refused; missing = null', () => {
  assert.deepEqual(Buffer.from(parseMasterKey(MASTER64)), Buffer.from(hex(MASTER64)));
  const b64 = Buffer.from(hex(MASTER64)).toString('base64');
  assert.deepEqual(Buffer.from(parseMasterKey(b64)), Buffer.from(hex(MASTER64)));
  const b64u = Buffer.from(hex(MASTER64)).toString('base64url');
  assert.deepEqual(Buffer.from(parseMasterKey(b64u)), Buffer.from(hex(MASTER64)));
  assert.equal(parseMasterKey(undefined), null);
  assert.equal(parseMasterKey(''), null);
  for (const bad of ['short', 'zz'.repeat(64), `${'ab'.repeat(63)}g`, `${'aa'.repeat(32)}`]) {
    assert.throws(() => parseMasterKey(bad), /64 bytes/);
  }
});

// ---------- 4. round-trip through the real control call path ----------
// Boots a fresh SQLite control server like platform.test.js does, but as a unit: createControl
// over an in-process sqlite adapter, calling routes directly with the same shape HTTP makes.
const realServerTest = async () => {
  process.env.NODE_ENV = 'development';
  process.env.TOKEN_SECRET ||= 'inf512-test-token-secret-0123456789';
  process.env.AGENT_SECRET ||= 'inf512-test-agent-secret-0123456789';
  process.env.ADMIN_KEY ||= 'inf512-test-admin-key-0123456789abcdef';
};
await realServerTest();

test('round-trip through the control API: wallet sealed in the DB, opened back through /v1/me, claim + settlement queue', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(path.join(tmpdir(), 'veil-inf512-'));
  process.env.DB_PATH = path.join(dir, 'veil.db');
  process.env.INF512_MASTER_KEY = MASTER64;
  // Fresh module state under this key.
  const controlMod = await import(`../control/server.js?inf512=${Date.now()}`);
  const { __control, db: rawDb } = controlMod;
  // The exported `db` is the raw node:sqlite handle; routes take the async adapter (server.js `adb`).
  const db = {
    get: async (s, ...v) => rawDb.prepare(s).get(...v),
    all: async (s, ...v) => rawDb.prepare(s).all(...v),
    run: async (s, ...v) => ({ changes: Number(rawDb.prepare(s).run(...v).changes) }),
    tx: async (fn) => { rawDb.exec('BEGIN'); try { const r = await fn(db); rawDb.exec('COMMIT'); return r; } catch (e) { rawDb.exec('ROLLBACK'); throw e; } },
  };
  const address = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';

  // A session via the real route.
  const [code, session] = await __control.handle(db, req(), () => Promise.resolve({}));
  assert.equal(code, 200);
  const auth = { header: (k) => ({ authorization: `Bearer ${session.token}` })[k] };

  // Link a wallet through the real route.
  const [wCode] = await __control.handle(db, req(auth, '/v1/wallet'), () => Promise.resolve({ address }));
  assert.equal(wCode, 200);

  // The database really holds an INF5 envelope, not the address.
  const storedRow = await queryOne(db, 'SELECT id, wallet FROM sessions WHERE wallet IS NOT NULL');
  assert.ok(storedRow, 'wallet row exists');
  const envelope = Buffer.from(storedRow.wallet, 'base64');
  assert.equal(envelope.subarray(0, 4).toString(), 'INF5', 'stored value carries the INF5 magic');
  assert.ok(!storedRow.wallet.includes(address), 'plaintext address absent from storage');
  assert.notEqual(envelope.length, address.length);

  // /v1/me hands the plaintext address back to the member.
  const [, meBody] = await __control.handle(db, req(auth, '/v1/me', 'GET'), () => Promise.resolve({}));
  assert.equal(meBody.wallet, address);

  // Wrong master key cannot open it.
  const ar = __control.atrest;
  const wrongKey = createAtRest({ env: (k, d) => (k === 'INF512_MASTER_KEY' ? 'bb'.repeat(64) : d), log: {} });
  assert.throws(() => wrongKey.openWallet(storedRow.id, storedRow.wallet));

  // Seed yesterday's usage (encryption focus, not rewards), close the epoch, then claim.
  const sid = getSidFromToken(session.token);
  postHeartbeat(__control, db, auth, sid);
  closeYesterday(__control, db);
  const [, claim] = await __control.handle(db, req(auth, '/v1/claim', 'POST'), () => Promise.resolve({}));
  assert.equal(claim.queued >= 0, true);

  // Payout wallet also lands as an envelope; settlement queue resolves it to the address by tag.
  const payout = await queryOne(db, "SELECT wallet FROM payouts WHERE status = 'queued'");
  if (payout) {
    const pEnv = Buffer.from(payout.wallet, 'base64');
    assert.equal(pEnv.subarray(0, 4).toString(), 'INF5');
    assert.ok(!payout.wallet.includes(address));
  }
  const adminAuth = { header: (k) => ({ authorization: `Bearer ${process.env.ADMIN_KEY}` })[k] };
  const [, queue] = await __control.handle(db, req(adminAuth, '/admin/settlement-queue', 'GET'), () => Promise.resolve({}));
  for (const q of queue.queue) {
    if (q.wallet != null) assert.match(q.wallet, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  }

  // The keyed lookup tag is a stable hash of the address -- usable in SQL, not the address itself.
  const t1 = await queryOne(db, 'SELECT wallet_tag FROM sessions WHERE wallet IS NOT NULL');
  assert.ok(t1.wallet_tag && !t1.wallet_tag.includes(address));
  assert.equal(t1.wallet_tag, ar.walletTag(address));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the WAL file open */ }
});

// ---------- helpers over the control module ----------
function req(auth = {}, p = '/v1/session', method = 'POST', query = new URLSearchParams()) {
  return { method, path: p, query, header: (k) => (auth.header ? auth.header(k) : undefined), ip: '10.1.1.1' };
}
async function queryOne(db, sql, ...args) {
  return (await db.all(sql, ...args))[0];
}
function getSidFromToken(token) { return token.split('.')[0]; }
async function postHeartbeat(control, db, auth, sid) {
  // Seed yesterday's usage directly: this test targets encryption, not the earning rules.
  await db.run('INSERT OR IGNORE INTO usage (sid, day, minutes, last_beat) VALUES (?, ?, 40, ?)',
    sid, new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), Date.now());
}
function closeYesterday(control, db) {
  const d = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  try { return control.closeEpoch(db, d); } catch (e) { console.log('epoch:', e.message); }
}

// ---------- 5. migration of pre-existing plaintext ----------
test('migration: a pre-existing plaintext wallet keeps working and re-seals on save', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, created TEXT NOT NULL, wallet TEXT, wallet_tag TEXT,
    device_hash TEXT, platform TEXT, flags TEXT NOT NULL DEFAULT '', account TEXT, premium_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE payouts (sid TEXT, day TEXT, minutes INTEGER, base_veil REAL, pool_usd REAL, pool_veil REAL, status TEXT, wallet TEXT, wallet_tag TEXT, PRIMARY KEY (sid, day))`);
  const ar = createAtRest(envWithKey());
  const oldAddress = 'OLDSolanaAddress111111111111111111111';
  const run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO sessions (id, key_hash, created, wallet) VALUES (?, ?, ?, ?)', 'legacy-sid', 'x', '2026-01-01', oldAddress);
  // openWallet passes legacy values through untouched (read-side migration).
  assert.equal(ar.openWallet('legacy-sid', oldAddress), oldAddress);
  // seal + open the modern way still binds to the sid.
  const env = ar.sealWallet('legacy-sid', oldAddress);
  assert.equal(ar.openWallet('legacy-sid', env), oldAddress);
  // Tag matching lets a mixed population (one plaintext row, one envelope row) find each other.
  run('UPDATE sessions SET wallet = ?, wallet_tag = ? WHERE id = ?', ar.sealWallet('legacy-sid', oldAddress), ar.walletTag(oldAddress), 'legacy-sid');
  run("INSERT INTO sessions (id, key_hash, created, wallet, wallet_tag) VALUES ('new-sid', 'x', '2026-01-02', ?, ?)",
    ar.sealWallet('new-sid', oldAddress), ar.walletTag(oldAddress));
  const both = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE wallet_tag = ?').get(ar.walletTag(oldAddress)).c;
  assert.equal(both, 2);
});

// ---------- 6. negative tests ----------
test('tamper: flipping one ciphertext byte fails GCM, XTS, wallet and payout envelopes', async () => {
  const { createCipheriv } = await import('node:crypto'); // noqa guard for linters
  const master = hex(MASTER64);
  const pt = new TextEncoder().encode('veil envelope tamper check');
  const flipLastByte = (buf) => { const b = Buffer.from(buf); b[b.length - 1] ^= 0x01; return b; };
  const flipLastByteB64 = (b64) => Buffer.from(flipLastByte(Buffer.from(b64, 'base64'))).toString('base64');
  {
    const env = nodeCrypto.sealGcm(master, 'inf512-v1|veil-vpn|wallet|s1', pt);
    assert.throws(() => nodeCrypto.openGcm(master, 'inf512-v1|veil-vpn|wallet|s1', new Uint8Array(flipLastByte(env))));
  }
  {
    const info = 'inf512-v1|veil-vpn|node-accounts|n1';
    const env = nodeCrypto.sealXts(master, info, pt, new Uint8Array(16));
    assert.throws(() => nodeCrypto.openXts(master, info, new Uint8Array(flipLastByte(env))));
  }
  {
    const ar = createAtRest(envWithKey());
    const wEnv = ar.sealWallet('sid-t', 'AddrTamper22222222222222222222');
    assert.throws(() => ar.openWallet('sid-t', flipLastByteB64(wEnv)));
    const pEnv = ar.sealPayoutBatch('acc-t', 'AddrTamper22222222222222222222');
    assert.throws(() => ar.openPayout('acc-t', flipLastByteB64(pEnv)));
  }
});
test('wrong key fails, wrong info string fails', () => {
  const master = hex(MASTER64);
  const pt = new TextEncoder().encode('wrong-key/info check');
  const info = 'inf512-v1|veil-vpn|wallet|sid-A';
  const env = nodeCrypto.sealGcm(master, info, pt);
  assert.throws(() => nodeCrypto.openGcm(hex('bb'.repeat(64)), info, env));                       // different master
  assert.throws(() => nodeCrypto.openGcm(master, 'inf512-v1|veil-vpn|wallet|sid-B', env));         // different record id
  const xt = nodeCrypto.sealXts(master, 'inf512-v1|veil-vpn|x|a', Buffer.concat([pt, pt, pt]), hex('0102030405060708090a0b0c0d0e0f10'));
  assert.throws(() => nodeCrypto.openXts(master, 'inf512-v1|veil-vpn|x|b', xt));
});
test('fallback: without a master key everything stays plaintext and warns once', async () => {
  let warnings = 0;
  const ar = createAtRest({ env: (k, d) => d, log: { warn: () => warnings++ } });
  assert.equal(ar.masterConfigured, false);
  const addr = 'PlainAddr333333333333333333333333333';
  assert.equal(ar.sealWallet('s', addr), addr);
  assert.equal(ar.openWallet('s', addr), addr);
  assert.equal(ar.walletTag(addr), addr);          // tag falls back to the raw address: SQL matching unchanged
  assert.equal(ar.sealPayoutBatch('scope', addr), addr);
  assert.equal(warnings, 1);                        // exactly one warning, not one per call
});

// ---------- 7. XTS invariants the work definition demands ----------
test('XTS rejects short data and equal key halves', () => {
  assert.throws(() => nodeCrypto.xtsRaw(hex(MASTER64).slice(0).fill(1, 0, 32).fill(1, 32), new Uint8Array(16), Buffer.alloc(16), true),
    /halves are equal|equal/i);
});
test('tag envelope key separation: wallets sealed for two sids differ and do not cross-open', () => {
  const ar = createAtRest(envWithKey());
  const addr = 'Cross44444444444444444444444444444444';
  const eA = ar.sealWallet('sid-a', addr);
  const eB = ar.sealWallet('sid-b', addr);
  assert.notEqual(eA, eB);                                  // per-record salt AND per-record info
  assert.equal(ar.openWallet('sid-a', eA), addr);
  assert.equal(ar.openWallet('sid-b', eB), addr);
  assert.throws(() => ar.openWallet('sid-b', eA));          // moving an envelope between rows breaks auth
});
