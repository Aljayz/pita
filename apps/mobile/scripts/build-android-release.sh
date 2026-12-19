#!/usr/bin/env bash
set -euo pipefail

# Local Android release build. Generates the native project from app.json and
# config plugins if needed, then runs Gradle with R8 and SQLCipher enabled.
# Usage: build-android-release.sh [apk|aab]
MODE="${1:-apk}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

if [[ "$MODE" != "apk" && "$MODE" != "aab" ]]; then
  echo "Usage: $0 [apk|aab]" >&2
  exit 1
fi

if [[ ! -x android/gradlew ]]; then
  pnpm exec expo prebuild --platform android --no-install
fi

cd android
if [[ "$MODE" == "aab" ]]; then
  ./gradlew :app:bundleRelease
  echo "AAB: $APP_DIR/android/app/build/outputs/bundle/release/app-release.aab"
else
  ./gradlew :app:assembleRelease
  echo "APK: $APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
fi
