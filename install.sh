#!/bin/sh
# Installs Relay, or updates it, and opens it. Everything goes into ~/.relay, and it uses your Node when that is 24 or newer:
#   curl -fsSL https://raw.githubusercontent.com/Tarekkharsa/relay-voice/main/install.sh | sh
# To remove it all again: relay uninstall
set -eu

main() {
  home="$HOME/.relay"
  release=v0.3.0
  source=${RELAY_SOURCE:-https://codeload.github.com/Tarekkharsa/relay-voice/tar.gz/refs/tags/$release}
  node=v24.24.0
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)  kind=linux-x64    sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    Linux-aarch64) kind=linux-arm64  sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Darwin-arm64)  kind=darwin-arm64 sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) echo "Relay runs on Linux and on Macs with Apple silicon. On Windows, use WSL." >&2; exit 1 ;;
  esac
  port=$(sed -n 's/^RELAY_PORT=//p' "$home/settings.env" 2>/dev/null | tail -1)
  if [ ! -e "$home/started" ] && curl -fs -o /dev/null --max-time 2 "http://localhost:${port:-4820}/api/state"; then
    echo "You already have Relay: http://localhost:${port:-4820}"
    echo "It may run on another computer that T3 Code or ssh connects you to. One is enough, so nothing was installed."
    exit 0
  fi
  mkdir -p "$home/data" "$home/vendor"
  chmod 700 "$home" "$home/data"
  work=$(mktemp -d "$home/new.XXXXXX")
  trap 'rm -rf "$work"' EXIT

  # The user's own Node, when it is new enough. Otherwise Relay gets one for itself.
  tools="$home/tools"
  before=$PATH
  mkdir -p "$tools"
  own=$(node -p 'Number(process.versions.node.split(".")[0]) >= 24 ? process.execPath : ""' 2>/dev/null || true)
  # Homebrew deletes that exact folder at its next update. Its link stays.
  case "$own" in */Cellar/*) own=$(command -v node) ;; esac
  if [ -n "$own" ]; then
    echo "1/3 Using your Node $("$own" --version)"
  else
    own="$home/node-$node/bin/node"
    if [ ! -x "$own" ]; then
      echo "1/3 Getting Node, because Relay needs 24 or newer…"
      curl -fsSL "https://nodejs.org/dist/$node/node-$node-$kind.tar.gz" -o "$work/node.tar.gz"
      if [ "$(uname -s)" = Darwin ]; then check="shasum -a 256 -c -"; else check="sha256sum -c -"; fi
      echo "$sum  $work/node.tar.gz" | $check >/dev/null || { echo "The download is damaged. Try again." >&2; exit 1; }
      mkdir "$work/node"
      tar -xzf "$work/node.tar.gz" -C "$work/node" --strip-components 1
      mv "$work/node" "$home/node-$node"
    fi
    PATH="$home/node-$node/bin:$PATH"
  fi
  ln -sfn "$own" "$tools/node"
  PATH="$tools:$PATH"
  case "$(pnpm --version 2>/dev/null || true)" in
    12.*) ;;
    *)
      npm install --silent --no-audit --no-fund --prefix "$work/pnpm" pnpm@12.30.1
      PATH="$work/pnpm/node_modules/.bin:$PATH" ;;
  esac

  echo "2/3 Getting Relay…"
  mkdir "$work/app"
  curl -fsSL "$source" -o "$work/app.tar.gz"
  tar -xzf "$work/app.tar.gz" -C "$work/app" --strip-components 1
  # These two outlive an update: what Relay remembers, and the speech models.
  ln -s ../data "$work/app/data"
  ln -s ../vendor "$work/app/vendor"
  # setup.sh writes through the links, so the new app must stand where the old one does: directly in ~/.relay.
  rm -rf "$home/app.new"
  mv "$work/app" "$home/app.new"
  (cd "$home/app.new" && XDG_CACHE_HOME="$home/cache" ./setup.sh --prod --store-dir "$home/store" >"$home/data/install.log" 2>&1) || {
    tail -20 "$home/data/install.log" >&2
    echo "Relay could not be installed. The lines above say why." >&2
    exit 1
  }

  # Only now that the new one is complete.
  echo "3/3 Starting…"
  rm -rf "$home/app.old"
  if [ -e "$home/app" ]; then mv "$home/app" "$home/app.old"; fi
  mv "$home/app.new" "$home/app"
  relay="$HOME/.local/bin/relay"
  mkdir -p "$HOME/.local/bin"
  if [ ! -e "$relay" ] || [ -L "$relay" ]; then ln -sfn "$home/app/bin/relay" "$relay"; else relay="$home/app/bin/relay"; fi
  PATH=$before
  if ! "$relay" start; then
    if [ -e "$home/app.old" ]; then
      rm -rf "$home/app.failed"
      mv "$home/app" "$home/app.failed"
      mv "$home/app.old" "$home/app"
      "$relay" start && echo "The new version did not start, so the one you had is back." >&2
    fi
    exit 1
  fi
  rm -rf "$home/app.old" "$home/app.failed"
  # Without the first check, macOS opens a window that offers to install the build tools.
  if [ "$(uname -s)" = Darwin ] && xcode-select -p >/dev/null 2>&1 && xcrun --find swiftc >/dev/null 2>&1 && [ "${CI:-}" = "" ]; then
    "$relay" app || echo "The Mac app could not be built. The page in your browser does the same."
  else
    "$relay" open
  fi
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) relay_note=" (in $HOME/.local/bin)" ;; esac
  echo
  echo "Relay is ready at $("$relay" address). It runs in the background, so you can close this window."
  echo "More: relay help${relay_note:-}"
}

main "$@"
