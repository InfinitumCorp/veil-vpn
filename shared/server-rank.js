// Server latency ranking. Pure logic, no network: the caller measures round-trip times and passes them in.
// Used to order the server list ("fastest first") and to pick a default when Connect is pressed with
// no location chosen and no last connection remembered. Nothing here reaches a server or a user.

/** A usable measurement: a finite, non-negative number of milliseconds. */
export function isUsableLatency(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0;
}

/**
 * Sort servers fastest first.
 * servers: [{ id, ... }]; latencies: { [id]: ms } or a Map of id -> ms.
 * Servers without a usable measurement go last, in their original order.
 * Ties keep the original order (stable). Returns a new array; the input is not changed.
 */
export function rankServers(servers, latencies) {
  const lookup = latencies instanceof Map ? (id) => latencies.get(id) : (id) => (latencies || {})[id];
  const indexed = (Array.isArray(servers) ? servers : []).map((server, index) => {
    const ms = lookup(server?.id);
    return { server, index, ms: isUsableLatency(ms) ? ms : null };
  });
  indexed.sort((a, b) => {
    if (a.ms === null && b.ms === null) return a.index - b.index;
    if (a.ms === null) return 1;
    if (b.ms === null) return -1;
    return a.ms - b.ms || a.index - b.index;
  });
  return indexed.map((row) => row.server);
}

/**
 * Pick the default server for a Connect press with no location chosen.
 * Order of preference: the last connected server if it is still in the list, otherwise the fastest
 * measured server, otherwise the first server in the list. Returns null for an empty list.
 */
export function pickDefaultServer(servers, latencies, lastServerId = null) {
  const list = Array.isArray(servers) ? servers : [];
  if (list.length === 0) return null;
  if (lastServerId != null) {
    const last = list.find((server) => server?.id === lastServerId);
    if (last) return last;
  }
  const ranked = rankServers(list, latencies);
  return ranked[0];
}
