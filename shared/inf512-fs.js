// Sealed files on disk for the Node parts of VEIL (node agent state, xray state).
// With VEIL_MASTER_KEY set, files are written as inf512-v1 XTS + HMAC-SHA-512 envelopes and
// plaintext files from older versions are read and rewritten sealed. Without a key, behaviour is unchanged.
import { readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { masterFromEnv, openOrLegacy, sealFile } from './inf512.js';

const ctxFor = (purpose, id) => ({ product: 'veil-vpn', purpose, id });

// Returns the file's bytes (decrypted if sealed). Throws ENOENT if missing; throws if a sealed file
// cannot be opened (wrong key / tampered), never returning ciphertext as data.
export function readSealed(file, purpose, id = '', env = process.env) {
  const raw = readFileSync(file);
  const master = masterFromEnv(env);
  if (raw.subarray(0, 4).toString() === 'INF5') {
    if (!master) throw new Error(`inf512: ${file} is encrypted but VEIL_MASTER_KEY is not set`);
    return openOrLegacy(master, raw, ctxFor(purpose, id)).data;
  }
  return raw;
}

// Atomic write (tmp + rename), sealed when a master key is configured.
export function writeSealed(file, data, purpose, id = '', { mode = 0o600, env = process.env } = {}) {
  const master = masterFromEnv(env);
  const bytes = master ? sealFile(master, Buffer.from(data), ctxFor(purpose, id)) : Buffer.from(data);
  writeFileSync(`${file}.tmp`, bytes, { mode });
  renameSync(`${file}.tmp`, file);
  chmodSync(file, mode);
}
