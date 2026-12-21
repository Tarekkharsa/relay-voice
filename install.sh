#!/bin/sh
# Installs Relay, or updates it, and opens it. Everything goes into ~/.relay, with its own copy of Node:
#   curl -fsSL https://raw.githubusercontent.com/Tarekkharsa/relay-voice/main/install.sh | sh
# To remove it all again: relay uninstall
set -eu

main() {
  home="$HOME/.relay"
  source=${RELAY_SOURCE:-https://codeload.github.com/Tarekkharsa/relay-voice/tar.gz/refs/heads/main}
  node=v24.24.0
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)  kind=linux-x64    sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    Linux-aarch64) kind=linux-arm64  sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Darwin-arm64)  kind=darwin-arm64 sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) echo "Relay runs on Linux and on Macs with Apple silicon. On Windows, use WSL." >&2; exit 1 ;;
  esac
  mkdir -p "$home/data" "$home/vendor"
  chmod 700 "$home" "$home/data"
  work=$(mktemp -d "$home/new.XXXXXX")
  trap 'rm -rf "$work"' EXIT

  if [ ! -x "$home/node-$node/bin/pnpm" ]; then
    echo "1/3 Getting Node…"
    curl -fsSL "https://nodejs.org/dist/$node/node-$node-$kind.tar.gz" -o "$work/node.tar.gz"
    if [ "$(uname -s)" = Darwin ]; then check="shasum -a 256 -c -"; else check="sha256sum -c -"; fi
    echo "$sum  $work/node.tar.gz" | $check >/dev/null || { echo "The download is damaged. Try again." >&2; exit 1; }
    mkdir "$work/node"
    tar -xzf "$work/node.tar.gz" -C "$work/node" --strip-components 1
    PATH="$work/node/bin:$PATH" npm install --global --silent --prefix "$work/node" pnpm@12.30.1
    rm -rf "$home/node-$node"
    mv "$work/node" "$home/node-$node"
  fi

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
  (cd "$home/app.new" && PATH="$home/node-$node/bin:$PATH" ./setup.sh --prod >"$home/data/install.log" 2>&1) || {
    tail -20 "$home/data/install.log" >&2
    echo "Relay could not be installed. The lines above say why." >&2
    exit 1
  }

  # Only now that the new one is complete.
  echo "3/3 Starting…"
  ln -sfn "node-$node" "$home/node"
  rm -rf "$home/app.old"
  if [ -e "$home/app" ]; then mv "$home/app" "$home/app.old"; fi
  mv "$home/app.new" "$home/app"
  rm -rf "$home/app.old"
  relay="$HOME/.local/bin/relay"
  mkdir -p "$HOME/.local/bin"
  if [ ! -e "$relay" ] || [ -L "$relay" ]; then ln -sfn "$home/app/bin/relay" "$relay"; else relay="$home/app/bin/relay"; fi
  code=0
  "$relay" start || code=$?
  if [ "$code" = 3 ]; then exit 0; elif [ "$code" != 0 ]; then exit "$code"; fi
  if [ "$(uname -s)" = Darwin ] && xcrun --find swiftc >/dev/null 2>&1 && [ "${CI:-}" = "" ]; then
    "$relay" app || echo "The Mac app could not be built. The page in your browser does the same."
  else
    "$relay" open
  fi
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) relay_note=" (in $HOME/.local/bin)" ;; esac
  echo
  echo "Relay is ready at $("$relay" address). It starts by itself when you log in."
  echo "More: relay help${relay_note:-}"
}

main "$@"
