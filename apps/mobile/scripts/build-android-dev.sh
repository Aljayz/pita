#!/usr/bin/env bash
# Build a local Android development client (debug APK) with Gradle.
# The same APK works over USB, local network, and Tailscale.
# Usage: build-android-dev.sh [abi]
#   abi  ABI to build: arm64-v8a (default, most phones) or x86_64 (emulator).
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

ABI="${1:-arm64-v8a}"

SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
if [[ ! -d "$SDK_DIR" ]]; then
  echo "Android SDK not found at $SDK_DIR. Set ANDROID_HOME." >&2
  exit 1
fi
export ANDROID_HOME="$SDK_DIR"
export ANDROID_SDK_ROOT="$SDK_DIR"

java_major() {
  "$1/bin/java" -version 2>&1 | awk -F'"' '/version/ {split($2, v, "."); print v[1]}'
}

if [[ -z "${JAVA_HOME:-}" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]] || [[ "$(java_major "$JAVA_HOME")" -lt 17 ]]; then
  for candidate in "$HOME/.local/toolchain/jdk17" "$HOME"/.local/opt/jdk-17*; do
    if [[ -x "$candidate/bin/java" ]]; then
      export JAVA_HOME="$candidate"
      break
    fi
  done
fi

if [[ ! -x android/gradlew ]]; then
  pnpm exec expo prebuild --platform android --no-install
fi

cd android
./gradlew :app:assembleDebug -PreactNativeArchitectures="$ABI"

APK="$APP_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
echo "APK: $APK"

ADB="$SDK_DIR/platform-tools/adb"
if [[ -x "$ADB" ]]; then
  devices="$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1}')"
  if [[ -n "$devices" ]]; then
    "$ADB" install -r "$APK"
    echo "Installed on: $devices"
  else
    echo "No Android device connected over USB. Copy the APK to the phone and install it there."
  fi
fi
