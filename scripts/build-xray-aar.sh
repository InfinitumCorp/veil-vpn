#!/usr/bin/env bash
# Builds android/app/libs/veilxray.aar on Linux or macOS. Same output as scripts/build-xray-aar.ps1.
#
#   bash scripts/build-xray-aar.sh
#
# Needs Go, the Android SDK with an NDK (ANDROID_HOME / ANDROID_NDK_HOME), and gomobile. gomobile and
# gobind are installed at the version pinned in android/xray/go.mod when they are missing.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
src="$root/android/xray"
out="$root/android/app/libs/veilxray.aar"

: "${ANDROID_HOME:=${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
export ANDROID_HOME
if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "${ANDROID_NDK_HOME}" ]; then
  ndk="$(ls -d "$ANDROID_HOME"/ndk/*/ 2>/dev/null | sort -V | tail -1 || true)"
  [ -n "$ndk" ] || { echo "No NDK under $ANDROID_HOME/ndk (sdkmanager 'ndk;28.2.13676358')" >&2; exit 1; }
  ANDROID_NDK_HOME="${ndk%/}"
fi
export ANDROID_NDK_HOME

gobin="$(go env GOPATH)/bin"
export PATH="$gobin:$PATH"
if ! command -v gomobile >/dev/null || ! command -v gobind >/dev/null; then
  ver="$(awk '$1 == "golang.org/x/mobile" { print $2 }' "$src/go.mod")"
  go install "golang.org/x/mobile/cmd/gomobile@${ver:-latest}" "golang.org/x/mobile/cmd/gobind@${ver:-latest}"
fi

mkdir -p "$(dirname "$out")"
cd "$src"
# -checklinkname=0: Xray's network-interface helper (wlynxg/anet) links to a Go runtime internal, as in Xray's own builds.
gomobile bind -target 'android/arm64,android/arm' -androidapi 26 -javapkg com.infinitum.veilvpn.xray \
  -trimpath -ldflags '-checklinkname=0 -s -w -buildid=' -o "$out" .
ls -l "$out"
