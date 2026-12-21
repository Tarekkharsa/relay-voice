#!/usr/bin/env bash
# Installs Relay's parts inside this folder. Needs Node 24 or newer and pnpm. For Linux, and Macs with Apple silicon.
set -euo pipefail
cd "$(dirname "$0")"

version=3.9.1
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)  file=hex-$version-linux-x64       sum=c954afdfa9cc596fe56c4b8cd4f7c48a72544ff62c453c1ab85669a2d8a5889e ;;
  Linux-aarch64) file=hex-$version-linux-arm64     sum=9fafffd0b1da47dcc01deed822cfe00ee8a965f15560e1e282091ac8fbdb6ff1 ;;
  Darwin-arm64)  file=hex-$version-macos-arm64.zip sum=5ff121c1438710d85830904ccf0c7100b607acbdca07272166e6235ff250e277 ;;
  *) echo "Relay does not run on $(uname -s) $(uname -m) yet. On Windows, use WSL." >&2; exit 1 ;;
esac
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("Relay needs Node 24 or newer."); process.exit(1) }'
command -v pnpm >/dev/null || { echo "Relay needs pnpm: https://pnpm.io/installation" >&2; exit 1; }

pnpm install --frozen-lockfile "$@"
mkdir -p vendor
# An update of Relay can bring a newer Hex.
if [ "$(cat vendor/hex.version 2>/dev/null)" != "$version" ]; then
  curl -fL -o "vendor/$file.new" "https://github.com/anomalyco/hex/releases/download/v$version/$file"
  if [ "$(uname -s)" = Darwin ]; then check="shasum -a 256 -c -"; else check="sha256sum -c -"; fi
  echo "$sum  vendor/$file.new" | $check
  case "$file" in
    *.zip)
      ditto -x -k "vendor/$file.new" "vendor/hex-app-$version"
      app=$(find "vendor/hex-app-$version" -maxdepth 2 -name '*.app' | head -1)
      ln -sf "${app#vendor/}/Contents/MacOS/$(defaults read "$PWD/$app/Contents/Info" CFBundleExecutable)" vendor/hex ;;
    *) chmod +x "vendor/$file.new" && mv "vendor/$file.new" vendor/hex ;;
  esac
  echo "$version" > vendor/hex.version
fi
echo "Ready."
