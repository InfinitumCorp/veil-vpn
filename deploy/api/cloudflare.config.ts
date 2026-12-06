// VEIL</>™ control API: Cloudflare Worker on Supabase Postgres (schema veil_vpn, project "Infinitum Corp").
// Tests: `npm test`. Deploy: `cf deploy` here, after setting the secrets (see README "Control API on Cloudflare").
import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "veil-vpn-api",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2026-11-04",
    // Global users run on US servers (Ashburn, Virginia); Russia is served by the ru.* copies on Yandex Cloud.
    placement: { region: "gcp:us-east4" },
    compatibilityFlags: ["nodejs_compat"],
    domains: ["api.infinitumveilvpn.app"],
    env: {
      NODE_ENV: bindings.text("production"),
      // No sign-in: anyone may use VEIL VPN without a Cumulus ID (William, 2026-11-13).
      CID_REQUIRED: bindings.text("0"),
      // Public token for the agent relay (/agent/<id>/<path>?public=…), so a machine that cannot
      // reach the nodes' agent port (9101, open to Cloudflare's ranges only) can still verify a
      // server. Not a secret: the relay only forwards to an agent and adds the agent secret.
      PUBLIC_AGENT: bindings.text("local"),
      // Temporary: surface the cause of an upstream_error in the response body (tail/logs need
      // account access the runner may not have). Remove once a database is bound again.
      DEBUG_ERRORS: bindings.text("1"),
      // VPN servers: deploy/api/nodes.json is bundled into the Worker by src/worker.js (a text var
      // is capped at 5.1 kB, too small for more than two servers). Each entry is what
      // node/provision.sh prints; the OpenVPN CA and tls-crypt key are public client material.
      TOKEN_SECRET: bindings.secret(),
      AGENT_SECRET: bindings.secret(),
      ADMIN_KEY: bindings.secret(),
      // Database: Hyperdrive config "veil-vpn-db" -> Supabase session pooler (5432) as the
      // least-privilege role veil_api (supabase/migrations/20261108_veil_api_role.sql). The
      // password lives only in Hyperdrive. DATABASE_URL remains as a fallback secret.
      HYPERDRIVE: bindings.hyperdrive({ id: "44e2e63656244048be98f4cdd87b11c9" }),
    },
    // Hourly purge of network tags older than 3 days.
    triggers: [triggers.scheduled({ schedule: "17 * * * *" })],
    observability: { enabled: true },
  },
});
