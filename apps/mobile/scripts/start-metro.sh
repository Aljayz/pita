#!/usr/bin/env bash
# Start Metro for a development build over USB, local network, or Tailscale.
#
# Usage:
#   ./scripts/start-metro.sh [usb|lan|tailscale|<host>] [extra expo start flags...]
#
#   usb        Forward port 8081 over USB with adb reverse; use localhost.
#   lan        Use the local network address (default).
#   tailscale  Use this machine's Tailscale IPv4 address.
#   <host>     Use the given IPv4 address or hostname.

set -euo pipefail

cd "$(dirname "$0")/.."

mode="${1:-lan}"
if [ "$#" -gt 0 ]; then
  shift
fi

port=8081
prev=""
for arg in "$@"; do
  case "$arg" in
    --port=*)
      port="${arg#--port=}"
      ;;
  esac
  if [ "$prev" = "--port" ] || [ "$prev" = "-p" ]; then
    port="$arg"
  fi
  prev="$arg"
done

host_flag="lan"

case "$mode" in
  usb)
    sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
    adb="$sdk/platform-tools/adb"
    if [ ! -x "$adb" ]; then
      adb="$(command -v adb || true)"
    fi
    if [ -z "$adb" ] || [ ! -x "$adb" ]; then
      echo "adb not found. Install Android platform-tools or set ANDROID_HOME." >&2
      exit 1
    fi
    if ! "$adb" reverse "tcp:$port" "tcp:$port" >/dev/null; then
      echo "adb reverse failed. Connect the phone over USB and enable USB debugging." >&2
      exit 1
    fi
    unset REACT_NATIVE_PACKAGER_HOSTNAME || true
    host_flag="localhost"
    echo "Metro host: localhost over USB (adb reverse tcp:$port tcp:$port)"
    echo "Connect the phone to http://localhost:$port"
    ;;
  lan|local)
    unset REACT_NATIVE_PACKAGER_HOSTNAME || true
    echo "Metro host: local network address (shown by Expo)"
    ;;
  tailscale)
    if ! command -v tailscale >/dev/null 2>&1; then
      echo "Tailscale is not installed or not in PATH." >&2
      exit 1
    fi
    host="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
    if [ -z "$host" ]; then
      echo "No Tailscale IPv4 address found. Connect Tailscale and try again." >&2
      exit 1
    fi
    export REACT_NATIVE_PACKAGER_HOSTNAME="$host"
    echo "Metro host: $host (Tailscale)"
    echo "Connect the phone to http://$host:$port"
    ;;
  *)
    export REACT_NATIVE_PACKAGER_HOSTNAME="$mode"
    echo "Metro host: $mode"
    echo "Connect the phone to http://$mode:$port"
    ;;
esac

exec pnpm exec expo start --dev-client --host "$host_flag" "$@"
