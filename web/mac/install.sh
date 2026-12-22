#!/bin/sh
# Builds Relay's small Mac app on this Mac and puts it in ~/Applications. Run it again to update.
# To remove it: quit Relay from the menu bar and move ~/Applications/Relay.app to the Trash.
set -eu

# macOS refuses to open the app for a moment after the old one quit.
show() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if open "$app" 2>/dev/null; then return; fi
    sleep 0.5
  done
  echo "The Mac app is ready, but macOS did not open it. Open it yourself: $app"
  exit 0
}

install() {
  address=${1:-}
  case $address in
    *[!A-Za-z0-9.:/-]* | "") echo "Give Relay's address, such as https://my-computer.example.ts.net:8448"; exit 1 ;;
    https://* | http://localhost:*) ;;
    *) echo "The address must start with https://"; exit 1 ;;
  esac
  [ "$(uname)" = Darwin ] || { echo "This installer is for a Mac."; exit 1; }
  major=$(sw_vers -productVersion | cut -d. -f1)
  [ "$major" -ge 14 ] || { echo "Relay needs macOS 14 or newer."; exit 1; }
  xcrun --find swiftc >/dev/null 2>&1 || {
    echo "Apple's free build tools are missing. Run this, wait until it finishes, then try again:"
    echo "  xcode-select --install"
    exit 1
  }

  app="$HOME/Applications/Relay.app"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  new="$work/Relay.app"
  mkdir -p "$new/Contents/MacOS" "$new/Contents/Resources"
  source="$new/Contents/Resources/Relay.swift"
  curl -fsS "$address/mac/Relay.swift" -o "$source"
  # A new build can make macOS ask for the microphone again.
  if [ "${2:-}" = --if-changed ] && cmp -s "$source" "$app/Contents/Resources/Relay.swift" && [ "$(defaults read "$app/Contents/Info" RelayAddress 2>/dev/null)" = "$address" ]; then
    echo "The Mac app is up to date."
    show
    exit 0
  fi
  echo "Building Relay…"
  xcrun swiftc -O -swift-version 5 "$source" -o "$new/Contents/MacOS/Relay"
  curl -fsS "$address/icon-512.png" -o "$work/icon.png" && sips -s format icns "$work/icon.png" --out "$new/Contents/Resources/Relay.icns" >/dev/null 2>&1 || true
  cat >"$new/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Relay</string>
<key>CFBundleExecutable</key><string>Relay</string>
<key>CFBundleIdentifier</key><string>app.relay.pill</string>
<key>CFBundleIconFile</key><string>Relay</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
<key>NSMicrophoneUsageDescription</key><string>So your bots can hear you during a call.</string>
<key>RelayAddress</key><string>$address</string>
</dict></plist>
PLIST
  codesign --force --sign - "$new"

  # Replace the old one only now that the new one is complete.
  osascript -e 'if application id "app.relay.pill" is running then tell application id "app.relay.pill" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -xq Relay || break; sleep 0.3; done
  # A program in the background may not ask another app to quit. Then this ends the old one, and only that one.
  pkill -f "^$app/Contents/MacOS/Relay" 2>/dev/null || true
  mkdir -p "$HOME/Applications"
  rm -rf "$app"
  mv "$new" "$app"
  show
  echo "Relay is running ($(du -sh "$app" | cut -f1 | tr -d ' ')). Look for the pill at the top right and the phone in the menu bar."
}

install "$@"
