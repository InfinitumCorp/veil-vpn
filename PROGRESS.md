# VEIL VPN progress

Branch `feat/veil-vpn-12h-claude-build`. Newest first.

## 2 December 2026

- **iOS / macOS HRVST usage collection** (`apps/apple`): `VeilVPNKit/HRVSTUsage.swift` is a port of HRVST's
  official collector onto the same HRVST HTTP API (`POST /v1/usage/consents`, `POST /v1/usage/events`) with
  the collector's rules (name pattern, 8 props, blocked identity/location keys, 100 waiting, flush at 20 or
  15 s, retry 30 s, 400/413 dropped). `VeilUsage.swift` carries the same per-event allowlist as
  `veil-vpn/hrvst.js`. Hooked in `VeilModel`: app_open, connect, connect_failed, disconnect (minutes),
  setting; flush when the app leaves the foreground. Server from `VEIL_HRVST_URL` (empty: off, https only);
  token from the Keychain (`cid-token`), which the native app only gets once it has Cumulus ID sign-in, so
  it stays dormant until then. Privacy manifest declares Product Interaction (linked, not tracking).
  Package tests in `HRVSTUsageTests`; not compiled here (no Swift toolchain on Windows).
- **iOS AdMob** (`apps/apple`): Google Mobile Ads 12.x and UMP 3.x through Swift Package Manager, iOS only.
  Banner under the Sponsored line on Connect, interstitial after the person turns VEIL off (not in the
  first 2 minutes, at most once per 30), none for VEIL Premium. Google's official iOS **TEST** ids in
  `Config/Shared.xcconfig`; replace with VEIL VPN's own AdMob app and units before a store build. Rules in
  `AdMobPolicy` with package tests. Not built here (needs Xcode on a Mac).
- **Android AdMob**: unchanged, still Google's official Android **TEST** ids in `android/app/build.gradle.kts`.
  No production VEIL VPN units exist in this repo.
- **HRVST usage collection** in the Android app and the Chrome / Edge / Firefox extensions, through HRVST's
  official collector (`veil-vpn/hrvst-usage.js`, copied unchanged) and `veil-vpn/hrvst.js` (per-event
  allowlist). Token from the extension worker (`hrvstToken`) or the Android bridge (`CidSignIn.accessToken`,
  stored at sign-in, cleared at sign-out). Off until `HRVST_URL` is set at build time; no host invented.
  Disclosed in the privacy policy (new section 04), the in-app note and the Play data-safety answers.
  Tests: `test/hrvst.test.js` (real collector against a stand-in HRVST) and `test/extension-cid.test.js`.
- `npm test`: 75 tests, 74 pass, 1 skipped on Windows (Linux Xray smoke test).

## Open

- HRVST host for production builds (`HRVST_URL`) and `HRVST_USAGE_ORIGINS` on the HRVST server.
- Cumulus ID sign-in on iOS / macOS (stores `cid-token`; HRVST collection starts then).
- VEIL VPN's own AdMob app and ad units (Android and iOS) before store builds.
- `site/privacy.html` was edited by hand to match `site/privacy-body.html`; regenerate with
  `node scripts/product-site.mjs` to confirm.
