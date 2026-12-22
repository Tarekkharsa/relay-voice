#!/bin/sh
# Installs Relay, or updates it, and opens it. Everything goes into ~/.relay, and it uses your Node when that is 24 or newer:
#   curl -fsSL https://raw.githubusercontent.com/Tarekkharsa/relay-voice/main/install.sh | sh
# To remove it all again: relay uninstall
set -eu

main() {
  home="$HOME/.relay"
  release=v0.6.1
  source=${RELAY_SOURCE:-https://codeload.github.com/Tarekkharsa/relay-voice/tar.gz/refs/tags/$release}
  node=v24.24.0
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)  kind=linux-x64    sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    Linux-aarch64) kind=linux-arm64  sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Darwin-arm64)  kind=darwin-arm64 sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) echo "Relay runs on Linux and on Macs with Apple silicon. On Windows, use WSL." >&2; exit 1 ;;
  esac
  mkdir -p "$home/data" "$home/vendor"
  chmod 700 "$home" "$home/data"
  if [ ! -e "$home/started" ]; then
    # The usual port can be taken, also by a Relay on another computer that T3 Code or ssh connects to this one.
    free() {
      code=0
      curl -s -o /dev/null --max-time 2 "http://localhost:$1/" || code=$?
      [ "$code" = 7 ] # Nobody listens there.
    }
    port=$(sed -n 's/^RELAY_PORT=//p' "$home/settings.env" 2>/dev/null | tail -1)
    port=${port:-4820}
    first=$port
    until free "$port"; do port=$((port + 1)); done
    [ "$port" = "$first" ] || echo "RELAY_PORT=$port" >>"$home/settings.env"
  fi
  # One at a time: the Update button and `relay update` can come together, and both move the same folders.
  lock="$home/installing"
  until ln -s $$ "$lock" 2>/dev/null; do
    if kill -0 "$(readlink "$lock")" 2>/dev/null; then sleep 1; else rm -f "$lock"; fi
  done
  trap 'rm -f "$lock"' EXIT
  work=$(mktemp -d "$home/new.XXXXXX")
  trap 'rm -rf "$work" "$lock"' EXIT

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
  # A new Mac does not look in ~/.local/bin. Homebrew's folders work without a change to the user's settings.
  case ":$before:" in *":$HOME/.local/bin:"*) ;; *)
    for dir in /opt/homebrew/bin /usr/local/bin; do
      case ":$before:" in *":$dir:"*) if [ -w "$dir" ] && { [ ! -e "$dir/relay" ] || [ -L "$dir/relay" ]; }; then ln -sfn "$home/app/bin/relay" "$dir/relay"; break; fi ;; esac
    done ;;
  esac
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
    "$relay" app --if-changed || echo "The Mac app could not be built. The page in your browser does the same."
  elif [ "${RELAY_QUIET:-}" = "" ]; then # The Update button has a page open already.
    "$relay" open
  fi
  command -v relay >/dev/null 2>&1 || relay_note=" (in $HOME/.local/bin)"
  echo
  echo "Relay is ready at $("$relay" address). It runs in the background, so you can close this window."
  echo "More: relay help${relay_note:-}"
}

main "$@"
