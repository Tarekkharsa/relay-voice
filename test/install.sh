#!/usr/bin/env bash
# Installs, updates, breaks, stops and uninstalls Relay for real. It removes ~/.relay, so it runs only in CI.
# Usage: test/install.sh own|given    own: Relay must get its own Node. given: it must use the one that is there.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "Only for CI: this removes ~/.relay"; exit 1; }
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
git -C "$here" archive --prefix=relay/ -o "$work/relay.tar.gz" HEAD
export RELAY_SOURCE="file://$work/relay.tar.gz"
relay=~/.local/bin/relay
install() { sh < "$here/install.sh"; }
works() { curl -fs http://localhost:4820/api/state >/dev/null; }
not() { if "$@"; then echo "This should not work: $*"; exit 1; fi; }

echo "::group::When its port is taken, it uses the next one"
mkdir -p "$work/other/api" && echo '{}' > "$work/other/api/state"
python3 -m http.server 4820 --directory "$work/other" >"$work/other.log" 2>&1 & other=$!
for _ in $(seq 30); do works && break; sleep 1; done
works || { cat "$work/other.log"; exit 1; }
install
curl -fs http://localhost:4821/api/state | grep contacts >/dev/null
install
test "$(cat ~/.relay/settings.env)" = RELAY_PORT=4821
$relay uninstall
works
kill $other
echo "::endgroup::"

echo "::group::Install"
install
works
if [ "$1" = given ]; then not ls -d ~/.relay/node-*; else ls -d ~/.relay/node-*; fi
~/.relay/tools/node --version
echo "::endgroup::"

echo "::group::An update keeps what it saved"
echo mine > ~/.relay/data/keep
install
works
grep mine ~/.relay/data/keep
echo "::endgroup::"

echo "::group::Another user of this computer gets nothing"
test "$(sudo -u nobody curl -s -o /dev/null -w '%{http_code}' http://localhost:4820/api/state)" = 403
works
echo "::endgroup::"

echo "::group::A version that cannot start is taken back"
mkdir "$work/bad" && tar xzf "$work/relay.tar.gz" -C "$work/bad"
echo 'throw new Error("broken")' > "$work/bad/relay/src/main.ts"
tar czf "$work/bad.tar.gz" -C "$work/bad" relay
RELAY_SOURCE="file://$work/bad.tar.gz" not install
works
not grep broken ~/.relay/app/src/main.ts
echo "::endgroup::"

echo "::group::Stop and start"
$relay stop
sleep 2
not works
$relay start
works
echo "::endgroup::"

echo "::group::Uninstall leaves nothing"
$relay uninstall
sleep 2
not works
for left in ~/.relay $relay ~/Library/LaunchAgents/app.relay.server.plist ~/.config/systemd/user/relay.service; do not test -e "$left"; done
echo "::endgroup::"
