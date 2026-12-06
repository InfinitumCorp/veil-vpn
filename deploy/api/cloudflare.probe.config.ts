// Deploy probe: the real config minus what only exists on the Infinitum Cloudflare account.
//
// A temporary account (`cf deploy --temporary-account`) has neither the `infinitumveilvpn.app`
// zone nor the `veil-vpn-db` Hyperdrive config, and both are referenced by id. This config drops
// them so the Worker can be built and served on a workers.dev host to prove it works. It is not
// the shipping config: the real deploy keeps domains and Hyperdrive.
import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "veil-vpn-api-live",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2026-11-04",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      NODE_ENV: bindings.text("production"),
      CID_REQUIRED: bindings.text("0"),
      PUBLIC_AGENT: bindings.text("local"),
      TOKEN_SECRET: bindings.secret(),
      AGENT_SECRET: bindings.secret(),
      ADMIN_KEY: bindings.secret(),
    },
    observability: { enabled: true },
  },
});
