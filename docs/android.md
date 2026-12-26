# Android app

`android/` is a **Trusted Web Activity** (TWA): a small native shell
that opens your Recomp instance (`https://<appHost>/?source=twa`) full screen in Chrome, without a browser bar. The app is the web
app; there is no second codebase. Default package **`com.openrecomp.app`** (overridable via `android/twa.properties`), `minSdk` 24, `targetSdk` 36,
androidbrowserhelper 2.8.0. Phones without a TWA-capable browser get a WebView instead.

- Launcher icon: adaptive (dark background, green trend line) plus a monochrome themed icon. Sources in
  `android/art/*.svg`, rendered to `app/src/main/res/mipmap-*` with `rsvg-convert`.
- Status/navigation bar and splash use the web app's background `#0B0E13`.
- `https://<appHost>/*` links open in the app (`autoVerify`).

## Download

**`https://<your-domain>/download/recomp.apk`** — always the newest build. It is **signed-in only**: the link
is shown in the app under **Settings → Android App** (from `GET /api/app`), not on the login page. Signed out,
`/download` and `/download/*` redirect to `/login?next=…`, which sends you back to the APK after signing in.
Responses carry `Cache-Control: private, no-store`, so Cloudflare never caches the file. Signing in inside the
installed app uses the same password; the session cookie lives in Chrome (or the WebView).

Install: sign in on the phone's browser, open the link → allow "Install unknown apps" for the browser when asked → open the APK.
Updates install over the old version as long as `versionCode` went up and the same key signed it.

Where files come from (newest version wins):
1. `/data/apk/recomp-<version>.apk` on the data volume (recommended so signed binaries stay out of git);
2. `downloads/recomp-<version>.apk` next to the app, if baked into a custom image (`downloads/*.apk` is gitignored).

## Configuring for your own host

Create `android/twa.properties` (gitignored) or pass `-PappId=... -PappHost=...` to Gradle:

```properties
appId=com.example.recomp
appHost=recomp.example.com
appName=Recomp
```

## Building

```sh
# bump versionCode and versionName in android/app/build.gradle.kts first
scripts/build-apk.sh        # builds, verifies the signature, copies to downloads/recomp-<versionName>.apk
```

The script sources `~/Android/android-env.sh` (JDK 17 + Android SDK). By hand: `cd android && ./gradlew assembleRelease`
→ `app/build/outputs/apk/release/app-release.apk`.

## Signing key

- `~/.android-keys/recomp-release.jks` (PKCS12, alias `recomp`, RSA 4096, valid 100 years). Its passwords are in
  `~/.android-keys/recomp-keystore.properties`, symlinked as `android/keystore.properties` (gitignored, like the
  `.jks`). Without it, release builds are unsigned and won't install.
- **Back both files up** (password manager). Losing the key means the next APK can't update the installed app
  (uninstall + reinstall needed), and `assetlinks.json` must list the new key.
- Print the SHA-256 fingerprint with `keytool -list -v -keystore ~/.android-keys/recomp-release.jks` and set it as `RECOMP_ANDROID_CERT_SHA256` (along with `RECOMP_ANDROID_PACKAGE` if you changed `appId`).

## Digital Asset Links

`GET /.well-known/assetlinks.json` (public) tells Chrome the site trusts the app signed with that key; without it
the app still works but shows a browser address bar. Fingerprints come from `RECOMP_ANDROID_CERT_SHA256`
(comma-separated) and the package name from `RECOMP_ANDROID_PACKAGE`. Check it after a deploy:

```sh
curl -s https://recomp.example.com/.well-known/assetlinks.json
# or Google's checker:
curl -s 'https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://recomp.example.com&relation=delegate_permission/common.handle_all_urls'
```

Cloudflare: make sure no rule (bot fight, challenge, access) blocks `/.well-known/assetlinks.json`; it stays
public because Chrome fetches it without cookies. `/download/*` needs the session cookie and is sent
`private, no-store`, so no cache rule should override that.
