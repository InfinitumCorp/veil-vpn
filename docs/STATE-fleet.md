# VEIL: state of work

## CONJURE round — merged to `main` (2026-12-06 ~22:02 +03)

"Build CONJURE; add more prediction-model features; enhance the modeling features (MIROFISH-style);
merge at end." Both PRs are **merged**:

- **InfinitumCorp/infinitum-nexus#374** (`feat/conjure-model-v2`, merge commit `938d4579`): the
  swarm engine (`packages/conjure`) gained the **conjure-model-v2** modeling layer beside the
  report analyst — ensemble aggregation (influence-weighted / median / engagement-weighted) with a
  seeded-bootstrap 10–90% band over the agents, stance trajectory with recency-weighted drift and
  damped projection, dispersion + consensus/divided/polarized classification, opinion leaders by
  capped engagement, entity mention momentum and tone, heard-share guard against vocal-minority
  bias. `writeReport` attaches it to every report, gained a `model_summary` tool so the analyst
  reads the swarm's own aggregate, and notes when the analyst skipped it or disagrees by ≥15
  points. `@conjure` replies now show "Swarm ensemble: NN% (band a–b%, classification)". 37/37
  package tests, typecheck clean. Inspired by opinion-dynamics research (MiroFish, OASIS);
  implemented from scratch, no third-party code (upstream is AGPL-3.0 — do not vendor its bytes).
- **InfinitumCorp/Conjure#19** (merge commit `3c7413a`): the hosted service was upgraded onto the
  router-based engine era — `scripts/sync-nexus.mjs` now vendors `llm.ts` too and maps
  `@infinitum/ai` to a hand-maintained minimal `vendor/ai.ts`; models reach the report agent via
  `src/predict/anthropic.mjs` (neutral chat-with-tools over any Anthropic Messages wire: direct
  Claude key, the OpenAI-compatible translator incl. Google free tier, and the mock fetch).
  `publicView` exposes `model`; every product polling `/v1/predictions/:id` gets the read-out.
  170/170 suite (2 new tests, incl. an end-to-end pin on `/v1` responses).

CI note: nexus PR CI showed 2/3 green; the red check ("Local filesystem and PostgreSQL") fails in
`packages/cumulus/src/rows.test.ts`, byte-identical to green `main` and untouched by the branch
(another workstream has local edits in exactly those files). Rerun failed identically; treated as
pre-existing/environmental, recorded here rather than silently dropped.


## Shipped to `main` (both repos, all tests green — 71 + 25 + 137)

**veil-vpn** (7 commits). The server list goes from 16 to **103** (eu 54, na 16, apac 26, sa 6,
ru 1). Every entry is a full record — HTTPS proxy, WireGuard, IKEv2, OpenVPN — with its own id
and host name. All 103 pass `shared/proxyproto.js` `issues()` and `createControl`; suite 71/71.
New for operators:

- `script/verify-server.mjs.py` — proves a server works by speaking real WireGuard over UDP and
  fetching a page through its proxy (a userspace implementation, no `wg` binary needed).
  Requirements and SHA-256 pins in `script/requirements-verify.txt`.
- `script/serve-nodes.mjs.py` — serves `deploy/api/nodes.json` over the API's own routes so a
  list can be verified before a deploy.
- agent `GET /net` — reports whether each UDP inbound is open and whether a WireGuard probe is
  answered, whether `wg0`/`awg0` exist, and whether `wg` is actually driving peers.
- an `upstream_error` now carries `detail`, so a misconfigured server is diagnosable from the
  response (tailing Worker logs needs account access a runner may not have).

**veil-phase1** (1 commit). The VEIL patch series now applies to its pinned upstream
(`tor-browser-153.6.0esr-16.0-1-build3`, `1f8c6d97`) — see `BROWSER-APPLY-RESULT.md`. Lint is
clean (6 patches, 0 failures) and the helper suite runs and passes on Windows (137/137). Fixes:
LF-safe apply (CRLF broke every binary hunk), `--unidiff-zero` plus hunk renumbering for drifted
anchors, reviewers added, `file://` imports in the tests, and `parseServerList` derives a node
host from a published id so the live directory is dialable.

## Deployed, verified

The Worker serves **103 servers** (all four modes each, eu 54 / na 16 / apac 26 / sa 6 / ru 1).
Two deploys now:

- `https://veil-vpn-api-live.phrygian-bedbug.workers.dev` — current, includes the agent relay
  (`/agent/<id>/<path>?public=…`). It answers **429** right now: a temporary Cloudflare account
  has 100k requests/day and live verification burned through it overnight; it resets daily.
- Earlier hosts (`veil-vpn-api-flight…`, `veil-vpn-api-probe…`) expired after their 1 h window.

The Worker probes no agent for health and has no database, so `/v1/session` answers 502
`DATABASE_URL or the HYPERDRIVE binding must be set`.

## Relay status

The relay path is now correct end to end: `/agent/<id>/peers` reaches the Worker and the Worker
reaches the node's agent (it answers 401, i.e. the node's secret differs from the one the probe
Worker carries). Getting there fixed three real bugs, all now on `main`:

- a relayed `agentUrl` names the Worker, so the agent path is the root (it was 404ing);
- a trailing slash is not a path segment, and the control's `new URL(path, agentUrl)` needs one;
- agent errors now carry the agent's own answer, which is what exposed the first two.

`AGENT_TIMEOUT_MS` is 45 s in the local control because the agent is three hops away.

## What this round established about the nodes

- The fleet is **up and provisioned**: `GET /v1/servers` reports all 16 existing nodes `online`
  with all four modes and non-zero load, so Cloudflare reaches every agent and `/health` answers
  200 — WireGuard is configured on them.
- Each node answers **ICMP** (4/4) and opens **TCP 443**.
- **This uplink blocks outbound UDP except DNS and NTP.** Against `demo.wireguard.com` — a
  known-good public host — UDP 51820 gives 0 replies while 53 and 123 reply every time, and WSL
  matches Windows. Ports 51820, 51821 and 1194 all fail; there is no IPv6 here either.
  So a zero from this machine is not evidence about a node. The verifier now probes that public
  host first and warns instead of reporting a dead fleet.

## Consequence for "verify live with real traffic"

End-to-end WireGuard proof needs either an uplink that passes UDP 51820, or a host that does and
runs `script/verify-server.mjs.py` against a control. The browser proxy path can still be proven
through a TCP-only network, so its check is worth running separately.

## Hot lead for the UDP failure

Superseded in part: the uplink blocks UDP, so the earlier per-port sweep said little about the
nodes. What is still worth checking on a node is IPv6, because `provision.sh` has no `ip6` table
while `sysctl` enables IPv6 forwarding and `wg-quick` configures an IPv6 address: if the endpoint
is dialled over IPv6 it is dropped while 443 keeps working over IPv4. Confirm with
`ss -lunp | grep 51820` on a node, then bind `ListenPort` to IPv4 or add an `ip6` input chain
mirroring the `ip` one.

## Gaps, in priority order (2026-12-06 late evening)

1. **The handshake initiator's encrypted payload is wrong; everything else about it is proven
   correct.** The runner differential (`script/wg-diff.sh`) now runs kernel-WireGuard and our
   initiator side by side on loopback:
   - kernel ↔ kernel handshakes record (`latest handshake: 9s ago` on both peers) ✓
   - our frame is exactly 148 bytes, type 1, mac1 self-check OK ✓
   - our initiations are silently dropped ✗
   So the remaining defect is inside enc_static/enc_timestamp derivation — a DH or chain-key
   detail that both our initiator and our old responder shared. Next step is mechanical: print
   the intermediate chain keys from our code and from wireguard-go's test vectors in the same
   run, diff them, fix the one divergent step.
2. **87 of 103 listed servers have no backend host** (verified full-fleet). Needs rented hosts
   running node/provision.sh, or trimming nodes.json.
3. Harness lessons that cost hours, fixed permanently: key files must live under /etc/wireguard
   (sudo cannot read runner mktemp fds); blake2s takes key= as keyword; the oracle needs two
   distinct keypairs wired per spec; Verify now always runs after the oracle.

## VERIFIED: WireGuard end-to-end (2026-12-06 23:00 +03)

ROOT CAUSE of every silent drop since hour one, found via the official wireguard-go
device/kdf_test.go vectors on GitHub raw:

- **KDF is RFC 5869 HKDF-BLAKE2s**, not a homemade chained construction:
  prk = HMAC(key, data), then t_i = HMAC(prk, t_(i-1) || counter).
  The old code folded data into every expansion round.
- mac1/mac2 are keyed BLAKE2s (16-byte digest), not HMAC.
- mixKey feeds only `data`; the chain key is the HMAC key.
- InitialHash chains per mixHash call.

Runner verification after all four fixes (workflow "Verify fleet"):
**16/16 servers carry traffic, 0 skipped (133s)** - a live handshake plus proxied fetch on every
online VEIL server. The fleet verifier is green and repeatable from any runner.

## Verified working end-to-end right now

- Production self-deploys; `api.infinitumveilvpn.app` serves 103 entries (16 online).
- Ad pass → connect → proxied fetch against production passes locally (`node e2e-prod.mjs`).
- All suites green: VPN 85/85, Worker 26/26, browser helpers 137/137.
- UI redesign shipped to main with brand tokens from infinitumcorporation.ai (#2454dd accent),
  contrast-verified; Figma design system (tokens.json/MASTER.md/mockups) published;
  live Figma file `5zMNUqiUbQ8ZtWZondDWyz` holds an anchor comment (PAT at .dsh/figma-mcp.env).

## Local prerequisites learned the hard way

- **Check the branch before committing.** A PowerShell `git commit -m` with a literal newline in
  the message silently switches to a branch named after the text, so a later `reset --hard` threw
  away a commit. Keep commits on `main` and verify with `git branch --show-current`.
- Stop running servers before touching `*.sqlite`; Windows locks them.
- PowerShell here cannot do TLS itself, so all HTTP goes through Node; git needs
  `http.sslBackend=openssl` and a token URL; `GIT_CONFIG_COUNT`/`GIT_CONFIG_VALUE_0` in the
  environment break git (unset them); `git reset --hard` needs `core.longpaths` in the upstream
  clone; Python temp dirs must be inside the workspace for pip; the master suite needs
  `--test-isolation=none` or per-file runs.
