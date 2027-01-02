#!/usr/bin/env bash
set -euo pipefail

# Build a portable x86_64 AppImage for Steam Deck (SteamOS) and general Linux desktops.
# Prerequisites on Ubuntu / Debian:
#   sudo apt-get update && sudo apt-get install -y \
#     libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev \
#     libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config fuse

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${APP_DIR}"
npm ci
# Avoid strip issues inside newer Linux/SteamOS environments when linuxdeploy runs
export NO_STRIP=1
npx tauri build --bundles appimage -- --locked

echo ""
echo "AppImage built under:"
ls -lh "${APP_DIR}/src-tauri/target/release/bundle/appimage/"*.AppImage
