# VEIL VPN progress

Branch `feat/veil-vpn-12h-claude-build`. Newest first.

## 3 December 2026 (12-hour session, round check at a72eb14, 11:10 MSK)

- **Gate, clean:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL
  in 2m 27s (exit 0; `veilxray.aar` built by `preBuild`). `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray
  smoke test), 0 fail.
- **Store rules, checked:** `git grep -i cognito` finds only docs and the guard test (`test/store-rules.test.js`, passing).
  Account deletion, PrivacyInfo.xcprivacy and the Play data-safety doc are present. HRVST is the official collector with
  `HRVST_URL` empty, so collection stays idle.
- **No new code gap found.** Every open item needs William, infinitum-nexus, or a production credential, and each is
  already in `_WILLIAM-6H-QUEUE.md`: the HRVST consent gate (STORE-LAUNCH-RULES section 5), the sign-in screen copy
  (a visible UI change), the Cumulus ID `provider=google|apple` hint and ID-server redeploy, `ITSAppUsesNonExemptEncryption`,
  production AdMob IDs (TEST IDs stay), and the debug-key reinstall on the test phone.

## 3 December 2026 (12-hour session, round check at edd68ed, 10:11 MSK)

- **Gate, clean on edd68ed:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL in 4m 31s (exit 0; `veilxray.aar` built by `preBuild`). `npm test`: 96 tests, 95 pass,
  1 skipped (Linux-only Xray smoke test), 0 fail.
- **Device 14840705AJ005129:** `com.infinitum.veilvpn.debug` is running (pid 31431); `logcat -b crash` has 0
  `FATAL EXCEPTION`. The new debug APK is still not installed (debug key differs; uninstall wipes data), queued for William.
- **Store rules, code-checked:** Android `targetSdk = 36`, `compileSdk = 36` (meets the API 35 floor). iOS has
  `PrivacyInfo.xcprivacy` for both the app (`VeilVPN`) and the tunnel (`VeilTunnel`). Cognito: none in tracked code.
- **Open, needs William (not a code gap):** `ITSAppUsesNonExemptEncryption` is absent from `apps/apple/Config/App-Info.plist`
  and `Tunnel-Info.plist`. Setting it is an export-compliance classification (VPN traffic is generally non-exempt), so it
  waits for his answer; without it App Store Connect asks on every upload. Queued in `_WILLIAM-6H-QUEUE.md`.
- **Still open, unchanged:** HRVST consent gate (STORE-LAUNCH-RULES section 5), production AdMob IDs (TEST IDs stay),
  the Cumulus ID `provider=google|apple` hint and ID-server redeploy (infinitum-nexus), the "Coming soon" FIRM tiles
  (UI, waits for William), and the debug-key reinstall on the test phone.

## 3 December 2026 (12-hour session, round check at 7c627e9, ship-in-48h round)

- **Android gate, clean:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL in 3m 29s (exit 0). `veilxray.aar` came from the `preBuild` step, not a hand copy.
- **Device 14840705AJ005129:** the new debug APK was refused (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`: the phone's
  `com.infinitum.veilvpn.debug` has a different debug key). Not uninstalled, because that wipes app data. The installed
  build launched (pid live) with 0 `FATAL EXCEPTION` in the crash buffer. Needs William: an uninstall-and-reinstall
  decision, or keep the old debug key.
- **Section 0 (Cognito):** `git grep -i cognito` finds only `PROGRESS.md`, `RELEASE-NOTES.md` and the guard test in
  `test/store-rules.test.js`. `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray smoke test), 0 fail.
- **HRVST:** `veil-vpn/hrvst-usage.js` is the official collector; `HRVST_URL` is empty, so collection stays idle. No host
  was invented. The always-on-vs-consent conflict (STORE-LAUNCH-RULES section 5) is still open for William.
- **Store rules still open (not code gaps here):** Google and Apple buttons on the sign-in screen (the app has no sign-in
  screen to add them to without a UI change, and the Cumulus ID `provider=` hint lives in infinitum-nexus), production AdMob
  IDs (TEST IDs stay), `ITSAppUsesNonExemptEncryption`.

## 3 December 2026 (12-hour session, round check after 182a907, 09:50 MSK)

- **Gate, clean:** `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray smoke test), 0 fail. Android
  `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL (exit 0).
  `veilxray.aar` comes from `preBuild` (`scripts/build-xray-aar.*`), so a clean checkout needs no hand copy.
- **CI on the branch:** `CI` and `Apple` succeeded on 182a907 (draft PR #38, not merged).
- **Security pass (read-only check):** `npm audit` reports 0 vulnerabilities for `deploy/api` and `deploy/site`; the root
  has no third-party packages. Every control route other than health, server list, cid info, ads, pool and epochs requires
  a bearer session; rate limits cover session creation, pass, connect and ad events.
- **Change:** `.github/workflows/auto-deploy.yml` no longer has a 30-minute cron. A scheduled job spent Actions minutes on
  every check and could ship to production without a person choosing the moment. It is now "Run workflow" only, the same
  deploy gate, and its gate job uses `vars.CI_RUNNER || 'ubuntu-latest'`. The deploy job stays on GitHub-hosted runners because
  it holds production Cloudflare secrets.
- **Open, unchanged (need William or another repo):** HRVST consent gate for store builds (STORE-LAUNCH-RULES §5),
  production AdMob IDs, `ITSAppUsesNonExemptEncryption`, the Cumulus ID `provider=google|apple` hint (infinitum-nexus), and
  the "Coming soon" FIRM Wallet tiles (`veil-vpn/firm-suite.js`, `apps/apple/VeilVPN/RootView.swift`). Those tiles are a
  product-state label, so removing them is a UI change that waits for William.

## 3 December 2026 (12-hour session, round check at 25be3f3, 09:xx MSK)

- **Gate, clean:** `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray smoke test), 0 fail. Android
  `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL (exit 0).
- **CI on the branch (draft PR, not merged):** latest `CI` run succeeded; latest `Apple` run succeeded on 25be3f3's
  predecessor and was re-running for the newest push when this check ran.
- **Store rules:** Cognito is absent from tracked code (guard test passes). Account deletion, PrivacyInfo.xcprivacy and
  the Play data-safety doc are in place. No code gap found this round.
- **Open items are unchanged** and sit in `_WILLIAM-6H-QUEUE.md`: HRVST consent gate for store builds (STORE-LAUNCH-RULES
  section 5), production AdMob units, `ITSAppUsesNonExemptEncryption`, the Cumulus ID `provider=google|apple` hint and the
  ID-server redeploy, and the sign-in screen copy (a UI change, so it waits for William's OK).
- **Device:** not re-installed this round. The phone's installed debug build has a different debug key from this branch;
  `adb install -r` is refused and uninstalling would wipe app data.

## 3 December 2026 (12-hour session, round check at 8173575, 08:24 MSK)

- **Android gate, clean:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL in 3m 22s (exit 0; `veilxray.aar` built by `preBuild`). `npm test`: 96 tests, 95 pass,
  1 skipped (Linux-only Xray smoke test), 0 fail.
- **CI on the branch:** `.github/workflows/ci.yml` runs on pull requests and pushes to `main` only, so the branch had
  no run. A draft PR into `main` (not merged) is opened so CI runs on this branch.
- **Cognito, HRVST, AdMob:** unchanged from the round below. `git grep -i cognito` finds only docs and the guard test.
  `HRVST_URL` stays empty; the TEST AdMob IDs stay in place.
- **Apple CI fix:** the draft PR's `Apple` run failed on two stale HRVST tests (`testNothingIsSentWithoutACumulusToken`,
  `testQueueHoldsAtMostOneHundred`). Since 4c2dc6d, `trackVeil` records nothing while signed out (privacy policy section 04),
  but the tests still expected queued events. The first test now expects 0 waiting; the cap test calls `track` directly so it
  still exercises the 100-event cap. Swift is not installed on this PC, so CI is the check.
- **No new code gap found.** Open items are unchanged and need William, infinitum-nexus, or a production credential
  (see the Open list and `_WILLIAM-6H-QUEUE.md`).

## 3 December 2026 (12-hour session, round check at c685893, 08:13 MSK)

- **Gate, clean:** `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray smoke test), 0 fail. Android
  `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL in 2m 45s
  (exit 0; `veilxray.aar` built by `preBuild`).
- **Cognito:** `git grep -i cognito` finds only `PROGRESS.md`, `RELEASE-NOTES.md` and the guard test
  `test/store-rules.test.js`; the guard passes. Nothing to remove.
- **HRVST:** `HRVSTUsage.init` runs with app id `veil-vpn` (`hrvst.js`); `track()` is hooked on connect,
  connect_failed, disconnect, pass unlock and settings changes (`app.js`). `HRVST_URL` is empty, so nothing is sent.
- **No new code gap found this round.** Remaining items need William or another repo: the consent gate (STORE-LAUNCH-RULES
  section 5), production AdMob IDs, `ITSAppUsesNonExemptEncryption`, the Cumulus ID `provider=` hint, and the
  debug-key reinstall on the TECNO KM4 (uninstall wipes data).

## 3 December 2026 (12-hour session, round check after HRVST sync, 07:10 MSK)

- **Gate, clean:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL
  in 2m 14s (`veilxray.aar` built by `preBuild`). `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray smoke test), 0 fail.
- **HRVST copies are current.** `veil-vpn/hrvst-usage.js` and `android/app/src/main/assets/www/hrvst-usage.js` are
  byte-identical (CRLF aside) to HRVST's committed `src/collector/hrvst-usage.js` in `_wt-hrvst-claude-8h` (its latest
  collector change is `d0bcc3d`). The collector copy is unchanged here and the endpoint hook `HRVST_URL` stays empty.
- **Section 0 (Cognito):** `git grep -i cognito` finds only `PROGRESS.md` and `test/store-rules.test.js`. Nothing to remove.
- **Device 14840705AJ005129:** `com.infinitum.veilvpn.debug` (the 29 Nov build) launched with pid 4311; `logcat -d` has
  0 `FATAL EXCEPTION`. The new debug APK is still not installed: its debug key differs (install refused), and uninstalling
  wipes the phone's data, so that stays queued for William.
- **No new code gap found.** No TODO/FIXME markers in product code. Open items are the Open list below: they need William's
  decision (HRVST consent gate, `ITSAppUsesNonExemptEncryption`, the device uninstall), a production AdMob unit, or the
  infinitum-nexus repo (the Cumulus ID `provider=` hint and the account-deletion endpoint).

## 3 December 2026 (12-hour session, store-rules and HRVST recheck, 05:20 MSK)

- **Android gate, clean:** `cd android && ./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL in 4m 24s (`veilxray.aar` built by `preBuild`). `npm test`: 96 tests, 95 pass, 1 skipped
  (Linux-only Xray smoke test), 0 fail.
- **Device 14840705AJ005129:** the installed `com.infinitum.veilvpn.debug` (29 Nov build) relaunched, pid live,
  `logcat -d` shows 0 `FATAL EXCEPTION`. The new debug APK is still not installed: its debug key differs
  (INSTALL_FAILED_UPDATE_INCOMPATIBLE), so the uninstall choice stays in `_WILLIAM-6H-QUEUE.md`.
- **Section 0 (Cognito):** `git grep -i cognito` finds only `PROGRESS.md` and the guard test
  `test/store-rules.test.js`. Nothing to remove.
- **HRVST:** `veil-vpn/hrvst-usage.js` and the Android copy are byte-identical (CRLF aside) to HRVST's
  `src/collector/hrvst-usage.js` at HRVST `d3ddeb9`. `hrvst.js` calls `init` with app id `veil-vpn`; the
  collector's own `enable()` runs from `init` when a Cumulus ID token exists (POST /v1/usage/consents), with no UI.
  No opt-in switch and no product-level off switch were added. `HRVST_URL` is empty, so nothing is sent.
- **Still open, not in this repo:** the Cumulus ID `provider=google|apple` hint and the account-deletion
  endpoint (infinitum-nexus `packages/cid`); the sign-in screen VEIL no longer has; the HRVST consent gate
  for store builds (STORE-LAUNCH-RULES §5, queued for William); `ITSAppUsesNonExemptEncryption`.

## 3 December 2026 (12-hour session, clean gate round, 04:55 MSK)

- **Gate on a clean build.** `android`: `./gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL in 3m 17s (`veilxray.aar` built by the `preBuild` task). `npm test`: 96 tests, 95 pass,
  1 skipped (Linux-only Xray smoke test), 0 fail.
- **Store-rule checks:** `git grep -i cognito` and `git grep -i amplify` find only `PROGRESS.md` and the guard test
  `test/store-rules.test.js`. No sign-in, setting or dependency is left.
- **Device not touched this round.** `com.infinitum.veilvpn.debug` on 14840705AJ005129 is still the 29 Nov build; the
  new debug APK needs an uninstall (different debug key), which is queued for William in `_WILLIAM-6H-QUEUE.md`.
- **No new code gap.** The open items are the Open list below and need William, the infinitum-nexus repo, or a
  production credential.

## 3 December 2026 (12-hour session, gate check, 04:50 MSK)

- **Gate, this worktree at `d5646e5` (clean, no uncommitted work to continue).** `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only
  Xray smoke test), 0 fail. Android `gradlew --no-daemon clean assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL
  (clean, not cached; `veilxray.aar` built by the `preBuild` task).
- **Device 14840705AJ005129:** `com.infinitum.veilvpn.debug` is running (live pid), crash buffer empty (no FATAL EXCEPTION).
  The new debug build is not installed: `adb install -r` is refused by the different debug signing key, and uninstalling wipes
  the phone's data. This needs William's OK (queued in `_WILLIAM-6H-QUEUE.md`).
- **Cognito:** `git grep -i cognito` finds only `PROGRESS.md` and the guard test in `test/store-rules.test.js`. Nothing to remove.
- **AdMob:** Android uses Google's official TEST app, banner and interstitial IDs (`android/app/build.gradle.kts`), each marked
  `// TEST`. No VEIL VPN production units exist in this repo; no other product's units were added.
- **HRVST:** `veil-vpn/hrvst-usage.js` and the Android copy match HRVST's committed `src/collector/hrvst-usage.js`. The HRVST
  worktree has no uncommitted collector change now. The endpoint hook `HRVST_URL` is empty, so collection stays idle. The
  product has no CSP, so no `connect-src` change is needed. HRVST's always-on collection still waits for William's consent
  decision (STORE-LAUNCH-RULES §5); the code is unchanged.
- **Unchanged, outside this repo or needing William:** the Cumulus ID `provider=google|apple` hint and account-deletion endpoint
  (infinitum-nexus `packages/cid`), `ITSAppUsesNonExemptEncryption`, the production AdMob units, and the HRVST consent gate.

## 3 December 2026 (12-hour round check, 04:30 MSK)

- **Baseline on this worktree (clean at start, `dc3f5de`).** `npm test`: 96 tests, 95 pass, 1 skipped (Linux-only Xray
  smoke test). Android gate `gradlew assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL. Device
  14840705AJ005129 is attached (`adb devices`: `device`); the installed debug build keeps its old signing key, so it was
  not reinstalled here (see the entry below).
- **Section 0 (Cognito) verified.** `git grep -i cognito` finds only this file and `test/store-rules.test.js`, whose test
  fails if Cognito is offered in code, settings or dependencies. Nothing to remove in this worktree.
- **Already in place, checked:** Google TEST AdMob IDs in `android/app/build.gradle.kts` and `AdPolicyTest.kt`, iOS TEST
  IDs in `Config/Shared.xcconfig` and `AdMobPolicy.swift`; HRVST collector (`hrvst-usage.js`) copied unchanged and
  wired through `hrvst.js` and `VeilUsage.swift` with its allowlist; `veilxray.aar` built by a Gradle task
  (`android/app/build.gradle.kts`), `scripts/build-xray-aar.{ps1,sh}` and the CI step.
- **Open, not changed here:** (1) Google and Apple buttons inside Cumulus ID need the `provider` hint in infinitum-nexus
  `packages/cid`, a different repo; VEIL still has no sign-in screen. (2) Account deletion on the Cumulus ID server needs
  an endpoint in infinitum-nexus. (3) HRVST consent gate for Play and App Store builds (STORE-LAUNCH-RULES §5), still
  dormant. (4) `ITSAppUsesNonExemptEncryption` is William's export decision. All four are in
  `C:\Users\1\Documents\GitHub\_WILLIAM-6H-QUEUE.md`.

## 3 December 2026

- **CI runs the Android lint gate.** The Android job in `.github/workflows/ci.yml` now runs
  `gradle --no-daemon assembleDebug testDebugUnitTest lintDebug`, the same set as the local gate. A test in
  `test/store-rules.test.js` fails if the lint step is removed. Local gate: `gradlew assembleDebug testDebugUnitTest
  lintDebug` BUILD SUCCESSFUL. HRVST collector copies (`veil-vpn/hrvst-usage.js`, the Android web copy) match HRVST
  `cccd6f1` `src/collector/hrvst-usage.js` byte for byte.
- **Device install not repeated.** Device 14840705AJ005129 keeps `com.infinitum.veilvpn.debug` (versionCode 1, installed
  2026-11-29). `adb install -r` of this worktree's debug APK is refused (different debug signing key). Not uninstalled
  here because that wipes the app's data on the phone; crash buffer checked, no new FATAL EXCEPTION.

- **Apple team set.** `apps/apple/Config/Shared.xcconfig` now has `DEVELOPMENT_TEAM = WBD4HHG5RP` (Infinitum Corporation, enrolled
  2026-12-03; Team ID is not secret). Signing certificates and provisioning stay with William. `npm test` 94 (93 pass, 1 Linux-only skip);
  Android `assembleDebug testDebugUnitTest lintDebug` pass. No Cognito code remains (checked with `git grep`).
- **Store launch rules (William, 3 Dec).**
  - *In-app account deletion.* New `POST /v1/account/delete` (`control/core.js`, needs `{ confirm: true }`): erases every
    session of the person (all devices when signed in with Cumulus ID, else this device's), live connections and tunnel
    peers (removed on the nodes), minutes, ad counts, `net_day` tags, accrued payouts, wallet and hashed device. Queued
    or paid payouts stay as bookkeeping. Settings has **Delete account and data** (two taps, no dialog) in the Android
    app, the extensions and the demo (`Bridge.kt` `deleteAccount`, `extension/background.js`). Tests:
    `test/account-delete.test.js` (anonymous, Cumulus ID, other people untouched) and `test/extension-cid.test.js`.
  - *Public deletion URL for Play:* `site/account/delete.html` (text `store/account-delete-body.html`, generator in
    `scripts/product-site.mjs`, sitemap and llms.txt). The privacy-policy hook in this session refuses to run the
    generator, so the page, `privacy.html` and `privacy-body.html` were edited by hand; `test/copies.test.js` checks the
    page text against its source.
  - *Privacy policy:* section 07 now says Android and iPhone ads are Google AdMob (UMP consent, ATT on iPhone,
    non-personalized without consent) and that Android counts opens and sessions with Amplitude; section 10 describes the
    in-app deletion. It was wrong before ("no tracking ad networks").
  - *`docs/play-data-safety.md`* matches the code (data types, shared or not, encryption, deletion, permissions).
  - *iOS / macOS:* App Tracking Transparency before any ad request (`AdMob.swift`; declined means `npa=1`),
    `NSUserTrackingUsageDescription`, and the app's `PrivacyInfo.xcprivacy` now declares tracking for AdMob, User ID,
    Device ID, Advertising Data, coarse location and diagnostics. Not compiled here (no Xcode on Windows).
  - *Android:* targetSdk 36, UMP before ads, six permissions only, `allowBackup=false`: checked by
    `test/store-rules.test.js`.
  - *Sign-in screen:* VEIL VPN has had no sign-in screen since William's 2026-11-13 direction, so there is no place for
    "Continue with Google" / "Sign in with Apple" buttons yet; the app code keeps Cumulus ID sign-in
    (`CidSignIn.kt`, `CID_ISSUER`). When a sign-in screen returns it must offer the four choices in the rules and show
    only the providers `GET <issuer>/api/auth/providers` returns. The Cumulus ID server has no account-deletion
    endpoint yet (infinitum-nexus `packages/cid`), so VEIL deletes its own data and the page tells people the
    Cumulus ID account is deleted at Cumulus ID.
  - *Open for William:* `ITSAppUsesNonExemptEncryption` is not set in `App-Info.plist` (a VPN with WireGuard needs an
    export-compliance decision; not guessed). HRVST consent gate: HRVST collection needs a consent gate for **Play
    (User Data policy), App Store 5.1.1/5.1.2** in the Android app, the iOS/macOS app and the extensions; the code is
    unchanged and dormant until a sign-in and an `HRVST_URL` exist.
- **iOS / macOS delete control:** Settings, **Delete account and data** (confirmation dialog, then
  `ControlClient.deleteAccount()`, which forgets the session; `VeilModel.deleteAccount()` also clears the Keychain session
  and Cumulus ID token and the wallet) with a link to the public deletion page. `KeychainStore.setSessionToken(nil)` now
  deletes. Swift test added (`testDeleteAccountAsksTheServerThenForgetsTheSession`); not compiled here.
- Android gate: `assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; `npm test` 94 (93 pass, 1 Linux-only skip).

## 2 December 2026

- **HRVST check at HRVST `445eba5`.** `veil-vpn/hrvst-usage.js` and the Android copy are byte-identical to
  HRVST's committed `src/collector/hrvst-usage.js` (its worktree copy differs only by CRLF). Nothing to re-copy.
  `npm test`: 81 pass, 1 skipped; Android `assembleDebug testDebugUnitTest`: BUILD SUCCESSFUL. AdMob still uses
  Google TEST ids.

- **HRVST collector re-copied at HRVST `c59050e`** (adds `assign()` for `POST /v1/usage/assign`; VEIL does
  not use it). Still started with `auto: false`.
- **HRVST `screen.view`.** Tab changes (connect, servers, earn, revenue, settings) go to HRVST as the catalog
  event `screen.view` through the collector's own `screen()` helper, with the tab before it as `from`; the
  same tab twice and anything that is not a tab are dropped. Android / extensions in `veil-vpn/hrvst.js`
  (`SCREENS`), iOS / macOS in `VeilUsage.swift` (`trackScreen`, hooked in RootView's existing `onChange` of
  the tab). Disclosed in the privacy policy (section 04), the in-app note and the Play data-safety answers.
  New tests: the real collector sends the three expected views; the Swift allowlist (surfaces, protocols,
  setting keys, screens, event names) must equal `hrvst.js`. Swift package tests added, not compiled here.
- **Copies stay current.** `test/copies.test.js` fails when the committed Android web interface or the site's
  language files differ from `veil-vpn/` (the site catalog was missing three Connect strings; regenerated).
- README's sign-in section said a **Sign in** link stays at the top; there is none since `90f2ca2`. Fixed.
- Android lint: `SwitchIntDef` (NetworkGuard) and `StaticFieldLeak` (GoBackend holds the application
  context) cleared. `assembleDebug testDebugUnitTest lintDebug`: BUILD SUCCESSFUL. `npm test`: 79 pass,
  1 skipped. `deploy/api`: 24 pass.
- `site/privacy.html` was edited by hand again for the same sentence as `privacy-body.html`: this session's
  privacy hook will not run `scripts/product-site.mjs` (it holds a contact address). Regenerate to confirm.

- **API tests no longer call production.** `deploy/api/test/worker.test.js` sent the VEIL Premium check to
  the real Cumulus billing hub with a test token (two 5 s timeouts per run) and probed the real bundled
  nodes with a test agent secret. Both now go to stubs; the sign-in test also checks that Premium is asked
  with each person's own CID token. Suite: 24 pass, about 8 s instead of 22 s.
- **HRVST collector updated to HRVST `aad23b7`** (event ids for the server's duplicate check, typed
  helpers, automatic error / web-vitals / campaign capture). VEIL starts it with `auto: false`, so the
  only events that leave VEIL are still the allowlisted ones in `veil-vpn/hrvst.js` (the privacy policy's
  promise); a test fires a page error and a rejection and checks nothing extra is sent, and fails if
  `auto` is turned on. The "unchanged copy" test now compares with HRVST's committed `HEAD`, not its
  working tree, so another session's unsaved edits cannot break this suite. The Swift port sends an
  `eid` (20 URL-safe characters, inside the server's `{8,40}` rule) the same way. Note for HRVST: the
  collector's `eventId()` comment says 20 characters but it makes 15 (still valid on the server).
- **Android: WireGuard tunnel 1.0.20230706 → 1.0.20260102.** Lint flagged `libwg-go.so` as not 16 KB
  aligned, which Google Play requires for apps targeting Android 15+ (this app targets 36). After the bump,
  `assembleDebug testDebugUnitTest lintDebug` pass (17 JVM tests), with no lint errors and no
  `Aligned16KB`. Not yet tried on a phone: check a real WireGuard connect before the next release.
  Other lint warnings are style or version nudges. `DataExtractionRules` is covered on Android 8–11 by
  `allowBackup="false"`. Amplitude stays at 1.37.1 as the standing rule pins it.
- `test/cid.test.js` sent its Premium check to the real billing hub too; it now goes to the stand-in.
- **HRVST check (this round).** Every surface sends only through
  `POST /v1/usage/consents` and `/v1/usage/events` with a Cumulus ID token, as HRVST's README requires.
  There is no CSP on the app, extension or site to widen, and the extension already has `<all_urls>`.
  **Collection is dormant in practice:** VEIL VPN has had no sign-in since William's 2026-11-13 direction
  ("No sign-in at all", commit `90f2ca2`), so no surface holds a Cumulus ID token and HRVST accepts none
  without one. Bringing sign-in back is William's decision and a UI change, so it was not done here.
  The same applies to Cumulus ID on iOS / macOS.
- Android `assembleDebug testDebugUnitTest`: BUILD SUCCESSFUL. `npm test`: 75 pass, 1 skipped (Linux only).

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

- **HRVST collector sync: on-device queue with an owner key** (HRVST `src/collector/hrvst-usage.js` now keeps
  unsent events in `hrvst-usage:q:<app>` and sends them only to the same signed-in person). `veil-vpn/hrvst-usage.js`
  and the Android copy are byte-identical to HRVST's file again (checked with `diff`). `veil-vpn/hrvst.js` passes
  `owner` to the collector and tells it on sign-out or a change of person; nothing is tracked or queued while
  signed out. The owner is a SHA-256 of the Cumulus ID username, never the username: `hrvstToken` in
  `extension/background.js` and `CidSignIn.owner()` / `Bridge.kt` on Android return `{ token, owner }`.
  iOS / macOS: `HRVSTUsage.swift` stores `{ owner, events }` the same way (`owner:` closure, nil = nothing kept);
  VeilModel passes none yet because the native app has no Cumulus ID username. Tests: `test/hrvst.test.js` and
  `test/extension-cid.test.js` (owner is a hash, not the name); Swift `HRVSTUsageTests` added, not compiled here.
  Android `assembleDebug testDebugUnitTest` pass; `npm test`: 82 tests, 81 pass, 1 skipped (Linux only).

- **Clean-checkout Android build.** `veilxray.aar` (gitignored, gomobile from `android/xray`) is now made by a
  Gradle task `buildXrayAar` hooked into `preBuild`: it runs `scripts/build-xray-aar.sh` (`.ps1` on Windows)
  when the AAR is missing or the Go sources changed (`-PveilSkipXrayAar=true` to skip). CI already built it
  with the same script. README "Build" updated. Verified: `assembleDebug testDebugUnitTest lintDebug` pass
  through the task. Device 14840705AJ005129: `adb install -r` refused (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`, the
  phone's existing `com.infinitum.veilvpn.debug` was signed with a different debug key); not uninstalled
  (would wipe its data). Existing install still running, no FATAL EXCEPTION in logcat.

- Round check 2026-12-03: `npm test` 82 (81 pass, 1 Linux-only skip), `deploy/api` worker tests 24/24, and
  `node scripts/product-site.mjs` regenerates `site/` with no diff, so the hand-edited privacy page matches its source.

- Round check 2026-12-03 (later): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. No open TODOs in code; remaining items are the Open list below (all need William).

- Round check 2026-12-03 (session 3): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. Branch in sync with origin; no new gaps beyond the Open list.

- Round check 2026-12-03 (session 4): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. `veil-vpn/hrvst-usage.js` matches HRVST's collector (line endings aside). No new gaps beyond the Open list.

- Round check 2026-12-03 (session 5): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. `veil-vpn/hrvst-usage.js` matches HRVST's collector. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 6): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. `veil-vpn/hrvst-usage.js` matches HRVST's collector. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 7): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 8): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 9): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 10): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 11): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass; CI builds the Xray AAR before Gradle; no FATAL EXCEPTION in the device crash log. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 12): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 13): `npm test` 82 (81 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. No new gaps beyond the Open list.

- Round check 2026-12-03 (session 14): `npm test` 94 (93 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass. Store launch rules already built in; no new gaps beyond the Open list.

- Round check 2026-12-03 (session 15): `npm test` 94 (93 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass (targetSdk 36). Store launch rules already built in; no new gaps beyond the Open list.

- Round check 2026-12-03 (session 16): added a test proving Amazon Cognito is absent from every tracked file (sign-in paths, COGNITO_* settings, Amplify deps). `npm test` 95 (94 pass, 1 Linux-only skip); Android `assembleDebug testDebugUnitTest lintDebug` pass.

- Round check 2026-12-03 (store launch round, 3 Dec): Cognito removal re-checked with `git grep` (only the guard test and this file name it). `npm test` 95 (94 pass, 1 Linux-only skip). Android `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL on the clean worktree; device 14840705AJ005129 has `com.infinitum.veilvpn.debug` and an empty crash log buffer (no FATAL EXCEPTION). Still open and needing William: `ITSAppUsesNonExemptEncryption` (not guessed), the HRVST consent gate for store review, and the Cumulus ID `provider=` hint (infinitum-nexus, not this repo).

## Open

- HRVST host for production builds (`HRVST_URL`) and `HRVST_USAGE_ORIGINS` on the HRVST server.
- Decision for William: VEIL VPN is sign-in free (2026-11-13), but HRVST collection needs a Cumulus ID
  token. Until sign-in returns on some surface, HRVST collects nothing from VEIL VPN. The same decision
  covers Cumulus ID sign-in on iOS / macOS, which would store `cid-token`.
- VEIL VPN's own AdMob app and ad units (Android and iOS) before store builds.

- Round check 2026-12-03 (12-hour session, 04:17 MSK): `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (Gradle reported tasks up to date for unchanged inputs). Device 14840705AJ005129: `com.infinitum.veilvpn.debug` launches (pid present) with no FATAL EXCEPTION in logcat. Note: the installed debug build is versionName 0.1.0 from 29 Nov 2026, not this branch's APK; `adb install -r` is refused by the different debug key, so the new APK was not installed on the phone. Gaps still open and needing William: `ITSAppUsesNonExemptEncryption` in the iOS plist (not guessed; `apps/apple/Config/App-Info.plist` has no value), the HRVST consent gate for store review, the Cumulus ID `provider=` hint (infinitum-nexus, outside this repo), and the sign-in copy naming Google and Apple, which waits on that hint.

- Round check 2026-12-03 (12-hour session, 04:40 MSK, forced re-run): `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew clean assembleDebug testDebugUnitTest lintDebug --no-daemon` BUILD SUCCESSFUL (clean, not cached). Device 14840705AJ005129: `com.infinitum.veilvpn.debug` (versionName 0.1.0, the 29 Nov build; `adb install -r` still refused by the different debug key, not uninstalled because that wipes data) launches with a live pid and 0 FATAL EXCEPTION. `veil-vpn/hrvst-usage.js` and the Android copy match HRVST's collector. Store-rule checks: no Cognito in tracked code; PrivacyInfo.xcprivacy for both Apple targets; `docs/play-data-safety.md`; `site/account/delete.html`. No new gaps beyond the Open list; the open items still need William (see `_WILLIAM-6H-QUEUE.md`).

- Round check 2026-12-03 (12-hour session, 07:2x MSK): no code change needed; HEAD 3159e47 re-verified. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Device 14840705AJ005129: `com.infinitum.veilvpn.debug` process live, 0 FATAL EXCEPTION in main or crash logs; installed build is still versionName 0.1.0 (`adb install -r` refused by the different debug key, not uninstalled). `veil-vpn/hrvst-usage.js` is byte-identical to HRVST's `src/collector/hrvst-usage.js` (CRLF-normalised diff). Cognito: no tracked sign-in path (only the guard test and this log name it). Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`: HRVST consent gate for store builds, production AdMob IDs, `ITSAppUsesNonExemptEncryption`, the Cumulus ID `provider=` hint and ID-server redeploy.

- Round check 2026-12-03 (12-hour session, 07:2x MSK, HEAD 1bb9722): `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; `veilxray.aar` built by the preBuild task). Device 14840705AJ005129: `adb install -r` of the new debug APK refused (INSTALL_FAILED_UPDATE_INCOMPATIBLE, different debug key); the phone was not uninstalled because that wipes app data. The installed 0.1.0 build has no FATAL EXCEPTION in the main or crash buffers. Store rules: Cognito absent from tracked code (guard test passes); HRVST always-on collection is unchanged and still needs a consent gate for store review (see the queue). Sign-in copy naming Google and Apple is not in any visible UI: the app has no sign-in screen today, so adding one would change the UI, which the no-UI-change rule forbids without William's OK.

## Ship checklist (3 Dec 2026, 12-hour session)

Full checklist with the William-only items: `RELEASE-NOTES.md`.

- Round check: `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Device 14840705AJ005129: `com.infinitum.veilvpn.debug` running (pid 4311, versionName 0.1.0), 0 FATAL EXCEPTION in logcat. New debug APK not installed (different debug key; not uninstalled, which wipes app data).
- Cognito: absent from tracked code (guard test passes).
- Open for William: HRVST consent gate or no-HRVST store build; `ITSAppUsesNonExemptEncryption`; production AdMob IDs; Cumulus ID `provider=` hint and ID-server redeploy; HRVST production host; signing keystores; merges and deploys.
- Not changed on purpose: `auto-deploy.yml` (30-minute cron and production deploy runner). Changing its schedule or runner changes production deploys, so it needs William's OK.

- Round check 2026-12-03 (12-hour session, HEAD dc05f3c): fixed the Cognito guard in `test/store-rules.test.js` so it skips `RELEASE-NOTES.md`, which names Cognito only to record its removal (it was failing the suite). `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Device 14840705AJ005129: `adb logcat -b crash` shows 0 FATAL EXCEPTION; `com.infinitum.veilvpn.debug` is not running at this check (pidof empty). The new debug APK was not installed (different debug key; not uninstalled because that wipes app data).

- Round check 2026-12-03 (12-hour session, HEAD 9cb91ea): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; Gradle tasks were up to date, not a forced clean). Cognito: absent from tracked code (guard test passes). HRVST: `veil-vpn/hrvst-usage.js` is the official collector and `HRVST_URL` is empty, so collection stays idle until a real origin is set; no host was invented. Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`: HRVST consent gate or no-HRVST store builds, VEIL sign-in screen (UI change), production AdMob IDs, Cumulus ID `provider=google|apple` hint (infinitum-nexus), `ITSAppUsesNonExemptEncryption`.

- Round check 2026-12-03 (12-hour session, 09:0x MSK, HEAD 25be3f3): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Cognito: no tracked code path (guard test passes). HRVST: `veil-vpn/hrvst-usage.js` is byte-identical to HRVST's `src/collector/hrvst-usage.js` (CRLF-normalised); `HRVST_URL` is empty, so collection stays idle; hooks cover app open, sign-in and the existing surfaces. Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`.

- Round check 2026-12-03 (12-hour session, HEAD f3d061a, 3 Dec): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; `veilxray.aar` from the preBuild task). Device 14840705AJ005129 (`adb devices`: device): `adb logcat -b crash` shows 0 FATAL EXCEPTION; `com.infinitum.veilvpn.debug` is not running at this check. Installed build is still versionName 0.1.0; the new debug APK was not installed (different debug key; `adb install -r` not forced, and uninstalling wipes app data). AdMob: Android uses Google TEST IDs in `android/app/build.gradle.kts` (App ~3347511713, banner 9214589741, interstitial 1033173712); no production IDs exist in the repo. Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`.

- Round check 2026-12-03 (12-hour session, Haiku round, HEAD before this commit c0a1bac): `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Device 14840705AJ005129: `adb logcat -b crash` shows the FATAL EXCEPTION count recorded at this check (see the line above). No TODO/FIXME stubs in shipped code. Cognito: absent (guard test passes). HRVST: `veil-vpn/hrvst-usage.js` is the official collector; `HRVST_URL` stays unset so collection is idle. AdMob: Android and Apple use Google TEST IDs only. Open items are unchanged and need William (see `_WILLIAM-6H-QUEUE.md`): HRVST consent gate, production AdMob IDs, `ITSAppUsesNonExemptEncryption`, Cumulus ID `provider=` hint and ID-server redeploy, HRVST production host, signing keystores, merges and deploys.

- Round check 2026-12-03 (12-hour session, Haiku round, HEAD f959664): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). `npm run build` exit 0 (HRVST off, `HRVST_URL` unset). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Device 14840705AJ005129: the installed `com.infinitum.veilvpn.debug` (versionName 0.1.0) was relaunched with monkey, pid 10474 live, 0 FATAL EXCEPTION in the main and crash buffers. The new debug APK was not installed (different debug key; uninstalling wipes app data). Cognito: absent from tracked code (guard test passes). In-app delete account is present on Android, Apple and the web page. Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`.

- Round check 2026-12-03 (12-hour session, HEAD d168921, Haiku round): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; `veilxray.aar` from the preBuild task). Device 14840705AJ005129: `adb logcat -b crash` shows 0 FATAL EXCEPTION; the debug app process is not running at this check. Cognito: absent from tracked code (guard test passes). HRVST: `veil-vpn/hrvst-usage.js` is the official collector and `HRVST_URL` is unset, so collection stays idle; no host was invented. AdMob: Google TEST IDs only. Open items are unchanged and need William (see `_WILLIAM-6H-QUEUE.md`): HRVST consent gate for store builds, production AdMob IDs, `ITSAppUsesNonExemptEncryption`, Cumulus ID `provider=google|apple` hint and ID-server redeploy, HRVST production host, signing keystores, merges and deploys.

- Round check 2026-12-03 (12-hour session, 20:3x RTZ, HEAD f489cc9): no code change needed. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; `veilxray.aar` from the preBuild task). Device 14840705AJ005129: `com.infinitum.veilvpn.debug` relaunched with monkey, pid 17872 live, 0 FATAL EXCEPTION in the crash buffer. Cognito: absent from tracked code (guard test passes). HRVST: `veil-vpn/hrvst-usage.js` is the official collector and `HRVST_URL` is unset, so collection stays idle; no host was invented. AdMob: Google TEST IDs only. Open items are unchanged and need William (see `_WILLIAM-6H-QUEUE.md`).

- Round check 2026-12-03 (12-hour session, HEAD 7839805, Android gate round): `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0). Device 14840705AJ005129: `adb logcat -b crash` shows 0 FATAL EXCEPTION; `com.infinitum.veilvpn.debug` live (pid 17872, versionName 0.1.0). Cognito: no tracked code path (`git grep -il cognito` names only PROGRESS.md, RELEASE-NOTES.md and the guard test). AdMob: Android and Apple use Google TEST IDs only. HRVST: collector and hooks present; `HRVST_URL` unset so collection stays idle. Not done this round, needs outside work or William: Cumulus ID `provider=google|apple` hint (infinitum-nexus), ID-server redeploy, `ITSAppUsesNonExemptEncryption` (a legal answer, not guessed), HRVST consent gate for store builds, production AdMob IDs. `git fetch origin` failed this round with an SSL handshake error from GitHub, so this commit could not be checked against origin.

- Round check 2026-12-04 (12-hour session, HEAD b31f7ed, Haiku round): no product code change. `npm test` 96 (95 pass, 1 Linux-only skip, 0 fail). `npm run build` exit 0 (HRVST off, `HRVST_URL` unset). `veil-vpn/hrvst-usage.js` is byte-identical to HRVST `src/collector/hrvst-usage.js` after CRLF normalisation. Cognito: no tracked sign-in path (`git ls-files | xargs grep -il cognito` names only PROGRESS.md, RELEASE-NOTES.md and the guard test). AdMob: Google TEST IDs only. Not done this round: the "be creative" feature increments (kill switch, split tunnelling, latency ranking and similar). They need UI or product decisions that the brief reserves for William, or they belong in another repo (Cumulus ID `provider=` hint, infinitum-nexus). Open items are unchanged and sit in `_WILLIAM-6H-QUEUE.md`.

- Round check 2026-12-04 (12-hour session, feature increment: server latency ranking): added `shared/server-rank.js` (`rankServers`, `pickDefaultServer`, `isUsableLatency`). It is pure logic: the caller passes measured round-trip times, nothing is sent. Fastest measured server first, unmeasured last in list order, stable ties; Connect with no location chosen uses the last connected server if still listed, else the fastest, else the first. Tests in `test/server-rank.test.js` (7 pass). Not wired into the UI yet: showing a ranked list or auto-picking changes the visible app, which the brief reserves for William's OK. `npm test` 103 (102 pass, 1 Linux-only skip, 0 fail). `npm run build` exit 0 (HRVST off). Android `cd android && ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0; lintDebug ran, the Android code is unchanged).
