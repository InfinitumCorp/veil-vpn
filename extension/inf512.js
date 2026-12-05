// inf512-v1 for the extension (WebCrypto): AES-256-GCM, 512-bit master -> HKDF-SHA-512 subkeys.
// WebCrypto has no XTS, so records use GCM (never a faked XTS). Same envelope as shared/inf512.js:
// "INF5" | 1 | 1 (GCM) | salt16 | nonce12 | ciphertext | tag16, base64 in chrome.storage.
// The 512-bit master is a non-extractable CryptoKey kept in IndexedDB, so a copy of chrome.storage alone
// does not reveal it.
const H = new TextEncoder().encode('INF5');
const PREFIX = 'SU5GN'; // base64 of "INF5"
const info = (purpose) => new TextEncoder().encode(`inf512-v1|veil-vpn-extension|${purpose}|`);
const b64 = (u) => btoa(String.fromCharCode(...u));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const idb = (fn) => new Promise((resolve, reject) => {
  const r = indexedDB.open('inf512', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('k');
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
    const tx = r.result.transaction('k', 'readwrite');
    const out = fn(tx.objectStore('k'));
    tx.oncomplete = () => resolve(out.result);
    tx.onerror = () => reject(tx.error);
  };
});
let master;
async function masterKey() {
  master ??= (async () => {
    let k = await idb((s) => s.get('master'));
    if (!k) {
      k = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(64)), 'HKDF', false, ['deriveKey']);
      await idb((s) => s.put(k, 'master'));
    }
    return k;
  })();
  return master;
}
const subkey = async (salt, purpose) => crypto.subtle.deriveKey(
  { name: 'HKDF', hash: 'SHA-512', salt, info: info(purpose) }, await masterKey(),
  { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

export const isSealed = (v) => typeof v === 'string' && v.startsWith(PREFIX);

export async function seal(value, purpose) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), nonce = crypto.getRandomValues(new Uint8Array(12));
  const head = Uint8Array.from([...H, 1, 1, ...salt, ...nonce]);
  const aad = Uint8Array.from([...head, ...info(purpose)]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad },
    await subkey(salt, purpose), new TextEncoder().encode(JSON.stringify(value))));
  return b64(Uint8Array.from([...head, ...ct]));
}

export async function open(sealed, purpose) {
  const u = unb64(sealed), head = u.slice(0, 34);
  if (u.length < 50 || head[4] !== 1 || head[5] !== 1) throw new Error('inf512: bad envelope');
  const aad = Uint8Array.from([...head, ...info(purpose)]);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: head.slice(22), additionalData: aad },
    await subkey(head.slice(6, 22), purpose), u.slice(34));
  return JSON.parse(new TextDecoder().decode(pt));
}
