#!/usr/bin/env bash
# Build the signed Android app (a Trusted Web Activity for your Recomp host) and put it where the server offers it:
#   downloads/recomp-<versionName>.apk  →  https://<your-host>/download/recomp.apk (always the newest)
#
#   scripts/build-apk.sh
#
# Needs JDK 17 + the Android SDK (source ~/Android/android-env.sh) and the release key: android/keystore.properties
# → ~/.android-keys/recomp-keystore.properties (see docs/android.md). Bump versionCode/versionName in
# android/app/build.gradle.kts first, or phones won't take the update. Then commit downloads/ and deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck disable=SC1090
[ -f "$HOME/Android/android-env.sh" ] && source "$HOME/Android/android-env.sh"
[ -f android/keystore.properties ] || { echo "android/keystore.properties is missing (release key); see docs/android.md" >&2; exit 1; }

VERSION="$(sed -n 's/^ *versionName = "\(.*\)"/\1/p' android/app/build.gradle.kts)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "versionName must look like 1.2.3 (got '$VERSION')" >&2; exit 1; }
OUT="downloads/recomp-$VERSION.apk"
[ -e "$OUT" ] && [ "${OVERWRITE:-0}" != 1 ] && { echo "$OUT exists; bump versionName (or OVERWRITE=1)" >&2; exit 1; }

echo "▶ Building Recomp $VERSION"
(cd android && ./gradlew -q assembleRelease)
APK=android/app/build/outputs/apk/release/app-release.apk
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
"$BT/apksigner" verify "$APK"
mkdir -p downloads
cp "$APK" "$OUT"
echo "✓ $OUT ($(du -h "$OUT" | cut -f1)), signed with SHA-256:"
"$BT/apksigner" verify --print-certs "$APK" | sed -n 's/.*SHA-256 digest: //p' | tr 'a-f' 'A-F' | sed 's/../&:/g; s/:$//'
echo "  (must be listed in /.well-known/assetlinks.json: RECOMP_ANDROID_CERT_SHA256 or the default in src/android.ts)"
