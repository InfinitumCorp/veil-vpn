plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

import java.util.Properties

val controlUrl = (findProperty("veilControlUrl") as String?) ?: "http://10.0.2.2:8787"
// Cumulus ID sign-in. -PveilCidIssuer=https://... points the app at a mirror (e.g. one reachable from
// Russia without a VPN). The return page must be on an origin registered for the "veil-vpn" client.
val cidIssuer = ((findProperty("veilCidIssuer") as String?) ?: "https://id.cumuluscloud.app").trimEnd('/')
val cidReturnBase = (findProperty("veilCidReturn") as String?) ?: "https://infinitumveilvpn.app/app-signin/"

// AdMob. The IDs are public (they ship inside the app). Until VEIL VPN's own IDs are passed with
// -PveilAdmobAppId=ca-app-pub-...~... -PveilAdmobBannerId=ca-app-pub-.../...
// -PveilAdmobInterstitialId=ca-app-pub-.../..., Google's official TEST IDs below are used, which serve
// test ads only. They are TEST IDs: replace them with VEIL VPN's production units, never another
// product's. A release build refuses the TEST app and banner IDs; without its own interstitial unit
// a release build simply shows no interstitial.
val admobTestAppId = "ca-app-pub-3940256099942544~3347511713"          // TEST
val admobTestBannerId = "ca-app-pub-3940256099942544/9214589741"       // TEST (banner)
val admobTestInterstitialId = "ca-app-pub-3940256099942544/1033173712" // TEST (interstitial)
val admobAppId = (findProperty("veilAdmobAppId") as String?) ?: admobTestAppId
val admobBannerId = (findProperty("veilAdmobBannerId") as String?) ?: admobTestBannerId
val admobInterstitialId = (findProperty("veilAdmobInterstitialId") as String?)?.trim()

// Release signing. Secrets never live in this file: they come from android/keystore.properties
// (kept out of version control) or, on a build server, from environment variables.
//   storeFile=keystore/veil-upload.jks  storePassword=...  keyAlias=veil-upload  keyPassword=...
//   VEIL_KEYSTORE, VEIL_KEYSTORE_PASSWORD, VEIL_KEY_ALIAS, VEIL_KEY_PASSWORD
val signing = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
    System.getenv("VEIL_KEYSTORE")?.let { setProperty("storeFile", it) }
    System.getenv("VEIL_KEYSTORE_PASSWORD")?.let { setProperty("storePassword", it) }
    System.getenv("VEIL_KEY_ALIAS")?.let { setProperty("keyAlias", it) }
    System.getenv("VEIL_KEY_PASSWORD")?.let { setProperty("keyPassword", it) }
}
val canSign = listOf("storeFile", "storePassword", "keyAlias", "keyPassword").all { !signing.getProperty(it).isNullOrBlank() }
// -PveilUnsignedRelease=true writes a release APK and AAB with no signature when the
// existing veil-upload keystore is not on this machine. Sign those files afterwards
// with that key. Do not generate a replacement key.
val allowUnsigned = findProperty("veilUnsignedRelease") == "true"

android {
    namespace = "com.infinitum.veilvpn"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "com.infinitum.veilvpn"
        minSdk = 26
        targetSdk = 36
        versionCode = (findProperty("veilVersionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("veilVersionName") as String?) ?: "0.1.0"
        buildConfigField("String", "CONTROL_URL", "\"$controlUrl\"")
        // Off in every default build. Vpn uses the server full tunnel unless a local build opts in.
        buildConfigField("boolean", "GEO_ROUTING", if ((findProperty("veilGeoRouting") as String?) == "true") "true" else "false")
        buildConfigField("String", "CID_ISSUER", "\"$cidIssuer\"")
        buildConfigField("String", "ADMOB_BANNER_ID", "\"$admobBannerId\"")
        buildConfigField("String", "ADMOB_INTERSTITIAL_ID", "\"${admobInterstitialId ?: admobTestInterstitialId}\"")
        manifestPlaceholders["admobAppId"] = admobAppId
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        if (canSign) create("release") {
            storeFile = rootProject.file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        // Debug builds install next to the release app (own package, own name).
        debug {
            applicationIdSuffix = ".debug"
            // Its own return link, so a debug build never catches the release app's sign-in.
            manifestPlaceholders["cidScheme"] = "veilvpn-debug"
            buildConfigField("String", "CID_SCHEME", "\"veilvpn-debug\"")
            buildConfigField("String", "CID_RETURN", "\"${cidReturnBase}?to=veilvpn-debug\"")
        }
        release {
            manifestPlaceholders["cidScheme"] = "veilvpn"
            buildConfigField("String", "CID_SCHEME", "\"veilvpn\"")
            buildConfigField("String", "CID_RETURN", "\"${cidReturnBase}?to=veilvpn\"")
            // No TEST interstitial in a store build: VEIL VPN's own unit, or none (-PveilAllowTestAds keeps the TEST one).
            val releaseInterstitial = admobInterstitialId
                ?: if (findProperty("veilAllowTestAds") == "true") admobTestInterstitialId else ""
            buildConfigField("String", "ADMOB_INTERSTITIAL_ID", "\"$releaseInterstitial\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (canSign) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

    // JVM unit tests (app/src/test) cover the pure logic: connect decisions, Xray configs.
    testOptions { unitTests.isReturnDefaultValues = true }
}

// A release build must talk to the control server over HTTPS and must be signed.
tasks.matching { it.name.matches(Regex("(assemble|bundle)Release")) }.configureEach {
    doFirst {
        check(controlUrl.startsWith("https://")) { "Release builds need -PveilControlUrl=https://... (got $controlUrl)" }
        check(canSign || allowUnsigned) { "Release builds need a signing key: see android/keystore.properties.example. Pass -PveilUnsignedRelease=true to build unsigned outputs and sign them with the existing veil-upload key." }
        // -PveilAllowTestAds=true: a release build for a test phone only, never for the store.
        check(findProperty("veilAllowTestAds") == "true" || (admobAppId != admobTestAppId && admobBannerId != admobTestBannerId)) { "Release builds need Infinitum's AdMob IDs: -PveilAdmobAppId=... -PveilAdmobBannerId=..." }
        check(findProperty("veilAllowTestAds") == "true" || admobInterstitialId != admobTestInterstitialId) { "Release builds cannot use the TEST interstitial ID" }
    }
}

// veilxray.aar (Xray-core through gomobile) is a gitignored build output made from android/xray. A clean
// checkout gets it here: the task runs scripts/build-xray-aar.(sh|ps1) when the AAR is missing or older
// than the Go sources. Needs Go, the Android NDK and network access once (see README, "Build").
// -PveilSkipXrayAar=true skips it (for a build that supplies its own AAR).
val xrayAar = layout.projectDirectory.file("libs/veilxray.aar").asFile
val xraySrc = rootProject.layout.projectDirectory.dir("xray").asFile
val buildXrayAar by tasks.registering(Exec::class) {
    group = "build"
    description = "Builds app/libs/veilxray.aar from android/xray with gomobile"
    val windows = org.gradle.internal.os.OperatingSystem.current().isWindows
    val script = rootProject.layout.projectDirectory.file("../scripts/build-xray-aar." + (if (windows) "ps1" else "sh")).asFile
    inputs.files(fileTree(xraySrc) { include("**/*.go", "go.mod", "go.sum") })
    inputs.file(script)
    outputs.file(xrayAar)
    onlyIf { findProperty("veilSkipXrayAar") != "true" }
    if (windows) commandLine("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.absolutePath)
    else commandLine("bash", script.absolutePath)
}
tasks.named("preBuild") { dependsOn(buildXrayAar) }

dependencies {
    implementation("com.wireguard.android:tunnel:1.0.20260102")
    // Xray-core for VLESS Reality and the HTTPS-proxy tunnel: built by the buildXrayAar task (scripts/build-xray-aar.*, gitignored).
    implementation(files("libs/veilxray.aar"))
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.browser:browser:1.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // AdMob pulls an old androidx.fragment; the ActivityResult APIs need 1.3.0 or later.
    implementation("androidx.fragment:fragment-ktx:1.8.8")
    implementation("com.google.android.gms:play-services-ads:24.4.0")
    implementation("com.google.android.ump:user-messaging-platform:3.2.0")
    // Amplitude: app opens and sessions only (see Analytics.kt).
    implementation("com.amplitude:analytics-android:1.37.1")

    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is a stub on the JVM; the real implementation runs the Xray config tests.
    testImplementation("org.json:json:20250517")
}
