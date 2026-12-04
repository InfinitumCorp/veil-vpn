# VEIL VPN: release notes and ship checklist

Branch: `feat/veil-vpn-12h-claude-build`. Not merged, not deployed. William does merges and deploys.
Version in code: `0.1.0`. No signed release APK or AAB has been produced (that needs William's keystore).

## What this build contains

- **Control API** (`control/`, `deploy/api/`): anonymous sessions, server list, VPN credentials, reward minutes,
  ads, daily pool payouts. Node + SQLite and the Cloudflare Worker on Supabase Postgres.
- **VPN node** (`node/`): HTTPS proxy, WireGuard, IKEv2 and OpenVPN; optional VLESS and Shadowsocks.
- **Browser extension** (`extension/`): Chrome, Edge and Firefox (Manifest V3).
- **Android app** (`android/`): WireGuard or IKEv2 for every app, WebView interface, Google UMP before ads,
  in-app account deletion, HRVST usage collection through HRVST's official collector.
- **Apple targets** (`apps/apple/`): macOS 14 and iOS 17 app plus Network Extension. Privacy manifests for both
  targets, Delete account and data, App Tracking Transparency prompt before AdMob personalised ads.
- **Site** (`site/`): landing page, privacy policy (section 04 covers HRVST), public deletion page at
  `/account/delete`.

## Store launch rules (William, 3 Dec 2026)

| Rule | State in this branch |
|---|---|
| 0. Amazon Cognito removed | Done. `test/store-rules.test.js` fails if Cognito, Amplify or `COGNITO_*` appears in any tracked file. |
| 1. Sign in with Cumulus ID; Google and Apple inside it | Not in this repo. The app has no sign-in screen today, so the Google/Apple copy and the direct buttons wait on the Cumulus ID `provider=` hint (infinitum-nexus) and William's OK for any new UI. |
| 2. In-app account deletion, public deletion URL | Done on Android, iOS and macOS, and on the web at `site/account/delete.html`. |
| 3. Privacy disclosures | `PrivacyInfo.xcprivacy` for both Apple targets; `docs/play-data-safety.md`; UMP before ads on Android. |
| 4. Platform requirements | Android `targetSdk` 36 (guard test requires at least 35); permissions limited (guard test). `ITSAppUsesNonExemptEncryption` is **not set**. It needs William's answer, so it is not guessed. |
| 5. HRVST always-on collection | Unchanged, as the rules require. Store builds need a consent gate or a decision to ship without it. See the queue. |

## Verified in this round (3 Dec 2026)

- `npm test`: 96 tests, 95 pass, 1 skipped on Windows (the Xray smoke test needs Linux or `XRAY_BIN`). 0 fail.
- Android gate: `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. `veilxray.aar` is built by the `preBuild` task (`buildXrayAar`), so a clean checkout builds without copying files by hand.
- Device `14840705AJ005129`: `com.infinitum.veilvpn.debug` is running (versionName 0.1.0); logcat shows 0 `FATAL EXCEPTION` lines. The new debug APK has **not** been installed on the phone: `adb install -r` is refused (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`) because the phone's debug build was signed with a different debug key. The phone was not uninstalled because that wipes app data.
- `veil-vpn/hrvst-usage.js` matches HRVST's collector `src/collector/hrvst-usage.js` (line endings aside).
- CI (`.github/workflows/ci.yml`): Linux jobs use `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}`, cancel superseded runs, and the Android job runs the same gate as above.

## Ship checklist

### Done and verified
- [x] Cognito absent from tracked code (guard test)
- [x] Android debug build, unit tests and lint green from a clean Gradle run
- [x] Node tests green (96; 1 Linux-only skip)
- [x] In-app account deletion on Android, iOS and macOS, plus the public deletion page
- [x] Privacy manifests and Play data-safety answers exist and match the code
- [x] Clean-checkout Xray AAR build step (Gradle `preBuild`, script `scripts/build-xray-aar.sh` / `.ps1`)

### Needs William (none of these can be done from the repo)
- [ ] **Merge and deploy decision** for this branch. Nothing has been merged or deployed by this session.
- [ ] **HRVST consent gate or no-HRVST store build.** App Store 5.1.1/5.1.2 and Play User Data policy require disclosure, consent and ATT for tracking. Decide before store builds.
- [ ] **`ITSAppUsesNonExemptEncryption`** value for `apps/apple/Config/App-Info.plist`.
- [ ] **Production AdMob app and ad unit IDs** for VEIL VPN (Android and iOS). Google TEST IDs remain until then; no other product's units are used.
- [ ] **Cumulus ID `provider=google|apple` hint** in infinitum-nexus, then the direct Google and Apple buttons in the app. Also the ID-server redeploy (the live server still runs an older build with Amazon Cognito code removed in source).
- [ ] **HRVST production host** (`HRVST_URL`) and `HRVST_USAGE_ORIGINS` on the HRVST server. Collection stays idle until both are set.
- [ ] **Signing**: Android upload keystore and Google Play Console account; Apple Team ID `WBD4HHG5RP` is enrolled, signing certificates and provisioning still needed for TestFlight and the App Store.
- [ ] **Control API deploy** of the Columbus removal (`veil-vpn` PR #37), and merge approvals for the open PRs.
- [ ] **Signed release** APK/AAB, only when William provides the keystore. This session did not create or sign one.

### Known limits
- The Android app on the test phone is still the 29 Nov debug build (0.1.0). Reinstalling needs the matching debug key or a manual uninstall, which wipes app data.
- The Android VEIL VPN screen has no sign-in screen, so the VPN works signed out. The Cumulus ID token (`cid-token`, Keychain on Apple, `CidSignIn` on Android) is used only for HRVST, and HRVST collects nothing while signed out.

## Unreleased (4 Dec 2026)
- Server latency ranking logic (`shared/server-rank.js`): fastest measured server first, and a default for Connect (last connected, else fastest). Tested, not yet shown in the UI.
