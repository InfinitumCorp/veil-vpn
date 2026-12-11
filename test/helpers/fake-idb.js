// Minimal in-memory IndexedDB stand-in for the one object store the extension uses (CryptoKeys by name).
export function installFakeIdb() {
  const store = new Map();
  const req = (run) => {
    const r = { result: undefined, onsuccess: null, onerror: null };
    queueMicrotask(() => { r.result = run(); r.onsuccess?.(); });
    return r;
  };
  globalThis.indexedDB = {
    open() {
      const tx = () => {
        const t = { oncomplete: null, onerror: null };
        const os = {
          get: (k) => { const r = req(() => store.get(k)); queueMicrotask(() => queueMicrotask(() => t.oncomplete?.())); return r; },
          put: (v, k) => { const r = req(() => { store.set(k, v); }); queueMicrotask(() => queueMicrotask(() => t.oncomplete?.())); return r; },
        };
        t.objectStore = () => os;
        return t;
      };
      const r = { result: { createObjectStore() {}, transaction: tx }, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => { r.onupgradeneeded?.(); r.onsuccess?.(); });
      return r;
    },
  };
  return store;
}
