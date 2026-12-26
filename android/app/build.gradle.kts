import java.util.Properties

plugins {
    id("com.android.application")
}

// Release signing. keystore.properties (gitignored) sits next to this project and points at the .jks outside the
// repo (~/.android-keys/recomp-release.jks); without it, release builds are unsigned and won't install.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

// Optional TWA overrides in android/twa.properties (gitignored) or -PappId=... -PappHost=...
// Defaults point at Open Recomp; self-hosters set their own appId and host here.
val twaProps = Properties().apply {
    val f = rootProject.file("twa.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val appId: String = (findProperty("appId") as String?) ?: twaProps.getProperty("appId") ?: "com.openrecomp.app"
val appHost: String = (findProperty("appHost") as String?) ?: twaProps.getProperty("appHost") ?: "openrecomp.com"
val appName: String = (findProperty("appName") as String?) ?: twaProps.getProperty("appName") ?: "Recomp"

android {
    namespace = "com.openrecomp.app"
    compileSdk = 36

    defaultConfig {
        applicationId = appId
        minSdk = 24
        targetSdk = 36
        // Bump both for every APK you publish: Android only installs an update with a higher versionCode, and
        // versionName becomes the file name (recomp-<versionName>.apk) on <appHost>/download.
        versionCode = 2
        versionName = "1.0.1"

        resValue("string", "appName", appName)
        resValue("string", "hostName", appHost)
        resValue("string", "launchUrl", "https://$appHost/?source=twa")
        resValue("string", "webManifestUrl", "https://$appHost/manifest.webmanifest")
        resValue(
            "string",
            "assetStatements",
            """[{\"relation\": [\"delegate_permission/common.handle_all_urls\"], \"target\": {\"namespace\": \"web\", \"site\": \"https://$appHost\"}}]"""
        )
    }

    signingConfigs {
        if (keystoreProps.getProperty("storeFile") != null) {
            create("release") {
                storeFile = file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Trusted Web Activity: opens https://<appHost> full screen in Chrome, verified by Digital Asset Links
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
