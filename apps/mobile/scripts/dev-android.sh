#!/usr/bin/env bash
# Build the Android development build and start Metro for it.
# The same debug APK works over USB, local network, and Tailscale.
#
# Usage: ./scripts/dev-android.sh [auto|usb|lan|tailscale] [abi]
#
#   auto       Use usb when a phone is connected over USB, else lan (default).
#   usb        Install over USB and connect Metro through adb reverse.
#   lan        Connect Metro over the local network (Wi-Fi).
#   tailscale  Connect Metro over Tailscale.
#   abi        ABI to build: arm64-v8a (default, most phones) or x86_64 (emulator).
#
# Rebuilds the APK with Gradle (incremental after the first build), installs it
# on a USB device when one is attached, then starts Metro in the chosen mode.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mode="${1:-auto}"
abi="${2:-arm64-v8a}"

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
adb="$sdk/platform-tools/adb"
if [ ! -x "$adb" ]; then
  adb="$(command -v adb || true)"
fi

if [ "$mode" = "auto" ]; then
  if [ -n "$adb" ] && [ -x "$adb" ] && [ -n "$("$adb" devices | awk 'NR>1 && $2=="device" {print $1}')" ]; then
    mode="usb"
  else
    mode="lan"
  fi
fi

case "$mode" in
  usb|lan|tailscale) ;;
  *)
    echo "Usage: $0 [auto|usb|lan|tailscale] [abi]" >&2
    exit 1
    ;;
esac

bash "$SCRIPT_DIR/build-android-dev.sh" "$abi"
exec bash "$SCRIPT_DIR/start-metro.sh" "$mode"
