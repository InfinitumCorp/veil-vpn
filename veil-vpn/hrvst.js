// HRVST usage collection for VEIL VPN (Infinitum user file).
//
// Uses only Infinitum HRVST's official collector, `hrvst-usage.js` (window.HRVSTUsage), copied
// unchanged from the HRVST repo (src/collector/hrvst-usage.js), and its API (README, "Usage
// collection"): init({ app, endpoint, token, owner }), track(name, props), screen(route), and the
// "cumulus-id" event.
//
// What VEIL VPN sends is deliberately thinner than what the collector allows. Each event has an
// allowlist of properties below; anything else is dropped here before the collector sees it.
// Never sent: websites, hosts, DNS, IP addresses (the person's or a server's), the VPN location,
// Wi-Fi names, wallet addresses, Cumulus ID profile fields, ad ids or anything typed by the person.
//
// The HRVST server is set at build time (HRVST_URL, see scripts/build.mjs). With no server set,
// nothing is collected. The demo web page (no sign-in) never collects.

export const APP = 'veil-vpn';

const CODE = /^[a-z0-9_-]{1,40}$/;
const SURFACES = new Set(['android', 'extension', 'ios', 'macos']);
const PROTOCOLS = new Set(['wireguard', 'ikev2', 'openvpn', 'proxy']);
const SETTINGS = new Set(['block', 'geo', 'alerts', 'kill', 'tor', 'auto', 'earn', 'proto', 'vless', 'shadowsocks', 'ws']);

const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const oneOf = (set) => (v) => (set.has(v) ? v : undefined);
const code = (v) => (typeof v === 'string' && CODE.test(v) ? v : undefined);
// Whole minutes, capped at a day, so a session length never becomes a fingerprint.
const minutes = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(1440, Math.round(v)) : undefined);
// A setting's new value: on / off, or a protocol name. Never free text.
const settingValue = (v) => (typeof v === 'boolean' ? v : PROTOCOLS.has(v) ? v : undefined);

/** Events VEIL VPN records, and the only properties each may carry. */
export const EVENTS = {
  app_open: { surface: oneOf(SURFACES) },
  connect: { protocol: oneOf(PROTOCOLS), tor: bool, block: bool },
  connect_failed: { reason: code },
  disconnect: { minutes },
  setting: { key: oneOf(SETTINGS), value: settingValue },
  pass_unlocked: {},
  sign_in: {},
};

/**
 * The interface's tabs. A tab change goes to HRVST as the catalog event `screen.view` through the
 * collector's own `screen()` helper, with only the tab and the tab before it (never a hash or query).
 */
export const SCREENS = new Set(['connect', 'servers', 'earn', 'revenue', 'settings']);

/** The allowed, cleaned properties for one event, or null when VEIL VPN does not record that event. */
export function usageProps(name, props = {}) {
  const spec = EVENTS[name];
  if (!spec) return null;
  const out = {};
  for (const [key, check] of Object.entries(spec)) {
    const v = check(props?.[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

const OWNER = /^[a-f0-9]{64}$/;

/**
 * Start collection. `fetchToken` asks the app's backend (extension worker or Android bridge) for the
 * person's Cumulus ID access token and owner key: `{ token, owner }`, or `{ token: null }` when signed
 * out. `owner` is a SHA-256 (hex) of the Cumulus ID username, never the username itself; the collector
 * keeps unsent events on the device under it and sends them later only to that same person. Without an
 * owner nothing is kept on the device. The collector reads both synchronously, so the latest answer is
 * kept here and refreshed by `refresh()`.
 */
export function startUsage({ endpoint, fetchToken, surface, collector = globalThis.HRVSTUsage, target = globalThis }) {
  const off = { track() {}, screen() {}, refresh: async () => null, active: false };
  if (!endpoint || !collector?.init || typeof fetchToken !== 'function') return off;
  let token = null;
  let owner = null;
  let first = true;
  // auto: false — no automatic error, web-vitals or campaign capture. Everything VEIL sends goes through
  // track() below and its allowlist; the HRVST collector would otherwise add events of its own.
  const usage = collector.init({ app: APP, endpoint: `${String(endpoint).replace(/\/+$/, '')}/v1/usage`, token: () => token, owner: () => (token ? owner : null), auto: false });

  async function refresh() {
    let next = null;
    let who = null;
    try {
      const answer = await fetchToken();
      next = answer?.token || null;
      who = next && OWNER.test(String(answer?.owner)) ? answer.owner : null;
    } catch { /* backend busy: keep the last answer */ return token; }
    // A different person signed in without a sign-out seen here: what waits belongs to the one before.
    const switched = token && next && owner !== who;
    const signedIn = !token && next;
    const signedOut = token && !next;
    token = next;
    owner = who;
    // A sign-in while the interface was open (not the token found at launch).
    if (signedIn && !first) track('sign_in');
    first = false;
    // The collector listens for "cumulus-id": on sign-in it creates the collection record and sends what
    // is queued; on sign-out it drops what waits on this device, so nothing goes out later under the next
    // person's sign-in.
    if ((signedIn || signedOut || switched) && typeof target.dispatchEvent === 'function') target.dispatchEvent(new Event('cumulus-id'));
    return token;
  }

  // Signed out, nothing is recorded (privacy policy, section 04): an event is not even queued, so nothing
  // waits on the device to go out under a later sign-in.
  function track(name, props) {
    if (!token) return;
    const p = usageProps(name, props);
    if (p) usage.track(name, Object.keys(p).length ? p : undefined);
  }

  // Only a change of tab is recorded, and only between known tabs.
  let shown = null;
  function screen(view) {
    if (!token || !SCREENS.has(view) || view === shown || typeof usage.screen !== 'function') return;
    const from = shown;
    shown = view;
    usage.screen(`/${view}`, from ? `/${from}` : undefined);
  }

  refresh().then(() => track('app_open', { surface }));
  return { track, screen, refresh, active: true };
}
