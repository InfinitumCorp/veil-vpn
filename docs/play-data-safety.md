# VEIL</> VPN: Google Play data safety answers

Package `com.infinitum.veilvpn`. These answers match the code on this branch (checked 3 December 2026). Change this file in the same commit as any change to what the app collects or shares. `test/store-rules.test.js` checks the parts that can be checked by machine (permissions, target SDK, deletion URL, backup rules).

## Data collected

| Data type (Play) | Collected | Shared | Optional | Purpose | Where it comes from in the code |
|---|---|---|---|---|---|
| Device or other IDs | Yes | No | No | Fraud prevention, app functionality | `DeviceCheck.id`: a hashed install ID; the server stores only a keyed hash. `ControlApi` header `x-veil-device`. |
| Device or other IDs (analytics) | Yes | No | No | Analytics | Amplitude's own random device ID (`Analytics.kt`; advertising ID off, IP address off, US region). |
| Device or other IDs (advertising ID) | Yes | **Yes**, with Google | Yes (consent form, Android settings) | Advertising, fraud prevention | Google AdMob (`Ads.kt`, free users only). Declared by `play-services-ads` (`AD_ID`). |
| App activity: app interactions | Yes | No (HRVST: own user file); AdMob: **Yes**, with Google | No (HRVST); Yes (AdMob) | App functionality, analytics, advertising | Connected minutes, ad views/clicks per session (`/v1/heartbeat`, `/v1/ads/event`); Amplitude app opens and sessions; HRVST events when signed in with a Cumulus ID (`veil-vpn/hrvst.js`); AdMob. |
| Personal info: user IDs | Yes | No | Yes (sign-in is optional) | App functionality | A keyed hash of the Cumulus ID on the session (`sessions.account`), never the name or email. |
| Financial info: other | Yes | No | Yes | App functionality | A Solana wallet address, only when the person links one to claim rewards. |
| Approximate location | **Shared with Google AdMob only** | Yes | Yes (consent form) | Advertising | AdMob derives it from the IP address. VEIL itself never reads location. |
| App info and performance: crash logs, diagnostics | **Shared with Google AdMob only** | Yes | No | Analytics | AdMob SDK diagnostics. VEIL has no crash reporter. |

Not collected by VEIL: name, email address, phone number, precise or coarse location, contacts, files, photos, messages, web browsing history, DNS queries, traffic, the IP address (the control server holds it in memory for at most an hour for rate limits and never writes it to disk), and the Wi-Fi network name (never read).

## Security practices

- **Encrypted in transit:** yes. The app talks to the control server over HTTPS (`network_security_config.xml` refuses cleartext), and traffic through the VPN is encrypted by WireGuard, IKEv2 or Xray.
- **Encrypted at rest on the device:** the WireGuard private key is kept with the Android Keystore. Backups and device transfer are switched off (`allowBackup="false"`, `data_extraction_rules.xml`).
- **Independent security review:** no.
- **Follows the Families Policy:** no. The app is not directed at children under 13.

## Account deletion (Play account-deletion policy)

- **In the app:** Settings, then **Delete account and data**, then tap again. It calls `POST /v1/account/delete` and signs the device out.
- **Public URL for the Play Console:** `https://infinitumveilvpn.app/account/delete` (`site/account/delete.html`, text in `store/account-delete-body.html`).
- **What is erased:** every session of the person (all devices when signed in with Cumulus ID, otherwise this device's), minutes, ad counts, accrued rewards, the linked wallet, tunnel keys and logins, the hashed device ID.
- **What is kept:** rewards already queued or paid for settlement, as bookkeeping with no session or account behind them. The Cumulus ID account and the HRVST user file are separate and are deleted or erased at Cumulus ID and in HRVST.

## Ads, VPN and other declarations

- **Contains ads:** yes (Google AdMob; Google's TEST ad units until VEIL VPN's own are supplied).
- **Consent:** Google's User Messaging Platform form runs before any ad request (`Ads.kt`); if Google's consent service is unreachable, ads are requested non-personalized.
- **VpnService declaration:** core functionality, no data collection through the VPN, no ad injection or traffic redirection.
- **Permissions declared** (`AndroidManifest.xml`): `INTERNET`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS` (unsafe-network alerts), `RECEIVE_BOOT_COMPLETED` (re-arm the alerts). The merged manifest adds `com.google.android.gms.permission.AD_ID` from the AdMob library.
- **Target SDK:** 36 (Play requires 35 or higher). Release artifact for Play: `bundleRelease` (an AAB), signed by the upload key kept outside git.

## Where a store review would need a consent gate

HRVST usage collection is built in and has no opt-in (William's standing direction). Google's User Data policy and Apple's 5.1.1 and 5.1.2 expect disclosure and consent for it. Until William decides, the code is unchanged. In VEIL VPN it is dormant: it sends nothing without a Cumulus ID token and an HRVST host (`HRVST_URL`), and no surface signs in today.
