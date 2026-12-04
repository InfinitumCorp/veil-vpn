// Store launch rules that can be checked by machine (Google Play and the App Store). The longer answers
// live in docs/play-data-safety.md; this keeps the code, the manifests and those answers from drifting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

test('android: targets API 35 or higher and does not change the application id', () => {
  const g = read('android/app/build.gradle.kts');
  assert.ok(Number(/targetSdk = (\d+)/.exec(g)[1]) >= 35);
  assert.match(g, /applicationId = "com\.infinitum\.veilvpn"/);
});

test('android: declares only the permissions the app uses, and no backup of secrets', () => {
  const m = read('android/app/src/main/AndroidManifest.xml');
  const perms = [...m.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((x) => x[1].replace('android.permission.', '')).sort();
  assert.deepEqual(perms, ['ACCESS_NETWORK_STATE', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'INTERNET', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED']);
  assert.match(m, /android:allowBackup="false"/);
  assert.match(m, /android:dataExtractionRules=/);
  assert.match(read('android/app/src/main/res/xml/network_security_config.xml'), /cleartextTrafficPermitted="false"/);
});

test('android: ads ask through Google UMP before the SDK starts', () => {
  const ads = read('android/app/src/main/java/com/infinitum/veilvpn/Ads.kt');
  assert.match(ads, /UserMessagingPlatform/);
  assert.match(ads, /loadAndShowConsentFormIfRequired/);
  assert.match(ads, /canRequestAds/);
});

test('play data safety answers exist and name the deletion page', () => {
  const doc = read('docs/play-data-safety.md');
  for (const need of ['Device or other IDs', 'AdMob', 'Amplitude', 'HRVST', 'Account deletion', 'https://infinitumveilvpn.app/account/delete']) assert.ok(doc.includes(need), need);
  assert.ok(existsSync(path.join(root, 'site/account/delete.html')));
});

test('the public deletion page and the privacy policy describe the in-app control', () => {
  const page = read('site/account/delete.html');
  assert.match(page, /Delete account and data/);
  assert.match(page, /rel="canonical" href="https:\/\/infinitumveilvpn\.app\/account\/delete"/);
  assert.match(read('site/privacy.html'), /Delete account and data/);
  assert.match(read('site/sitemap.xml'), /\/account\/delete/);
});

test('the Settings screen has the delete control, wired in every backend', () => {
  assert.match(read('veil-vpn/index.html'), /id="delete-account"/);
  const app = read('veil-vpn/app.js');
  assert.match(app, /deleteAccount: \(\) => raw\('deleteAccount'\)/);
  assert.match(read('android/app/src/main/java/com/infinitum/veilvpn/Bridge.kt'), /"deleteAccount" ->/);
  assert.match(read('extension/background.js'), /deleteAccount: async/);
});

test('apple: privacy manifest, tracking prompt and encryption answer', () => {
  const m = read('apps/apple/VeilVPN/PrivacyInfo.xcprivacy');
  assert.match(m, /NSPrivacyTracking<\/key>\s*<true\/>/);
  assert.match(m, /NSPrivacyAccessedAPICategoryUserDefaults/);
  for (const type of ['UserID', 'DeviceID', 'AdvertisingData', 'ProductInteraction']) assert.ok(m.includes(`NSPrivacyCollectedDataType${type}<`), type);
  // The tunnel extension tracks nothing.
  assert.match(read('apps/apple/VeilTunnel/PrivacyInfo.xcprivacy'), /NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(read('apps/apple/Config/App-Info.plist'), /NSUserTrackingUsageDescription/);
  assert.match(read('apps/apple/VeilVPN/AdMob.swift'), /ATTrackingManager\.requestTrackingAuthorization/);
});

test('apple: Settings has Delete account and data, wired to the server and the Keychain', () => {
  assert.match(read('apps/apple/VeilVPN/RootView.swift'), /Delete account and data/);
  assert.match(read('apps/apple/VeilVPN/VeilModel.swift'), /func deleteAccount\(\)/);
  assert.match(read('apps/apple/VeilVPNKit/Sources/VeilVPNKit/ControlAPI.swift'), /\/v1\/account\/delete/);
  assert.match(read('apps/apple/VeilVPN/KeychainStore.swift'), /SecItemDelete\(base\("session"\)/);
  assert.match(read('apps/apple/VeilVPNKit/Sources/VeilVPNKit/Brand.swift'), /infinitumveilvpn\.app\/account\/delete/);
});

test('amazon cognito is not offered anywhere: no sign-in path, setting or dependency', async () => {
  const { execFileSync } = await import('node:child_process');
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const offenders = [];
  for (const f of files) {
    // The ship log and release notes name Cognito only to record its removal.
    if (f === 'PROGRESS.md' || f === 'RELEASE-NOTES.md' || f === 'test/store-rules.test.js') continue;
    if (/\.(png|jpg|jpeg|gif|ico|webp|aar|jar|woff2?|zip|keystore)$/i.test(f)) continue;
    const p = path.join(root, f);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    if (/cognito|aws-amplify|COGNITO_/i.test(text)) offenders.push(f);
  }
  assert.deepEqual(offenders, []);
});

test('ci: the Android job runs debug build, unit tests and lint, as the Android gate does', () => {
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  const androidJob = ci.slice(ci.indexOf('\n  android:'));
  assert.match(androidJob, /gradle --no-daemon assembleDebug testDebugUnitTest lintDebug/);
});
