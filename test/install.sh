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

echo "::group::Two at once wait for each other"
install & first=$!
install
wait $first
works
grep mine ~/.relay/data/keep
not test -L ~/.relay/installing
echo "::endgroup::"

echo "::group::The Update button brings a newer version, and Relay comes back by itself"
version() { curl -fs http://localhost:4820/api/state | "$HOME/.relay/tools/node" -p 'JSON.parse(require("fs").readFileSync(0)).version'; }
offered() { curl -fs http://localhost:4820/api/state | grep '"version":"99.0.0"' >/dev/null; }
mkdir "$work/new" && tar xzf "$work/relay.tar.gz" -C "$work/new"
sed -i.old 's/^  "version": ".*"/  "version": "99.0.0"/' "$work/new/relay/package.json"
tar czf "$work/new.tar.gz" -C "$work/new" relay
mkdir "$work/site" && sed 's/^  release=v.*/  release=v99.0.0/' "$here/install.sh" > "$work/site/install.sh"
python3 -m http.server 4890 --bind 127.0.0.1 --directory "$work/site" >"$work/site.log" 2>&1 & site=$!
for _ in $(seq 60); do curl -fs http://127.0.0.1:4890/install.sh >/dev/null && break; sleep 1; done # Python is slow to start on a Mac
printf 'RELAY_INSTALLER=http://127.0.0.1:4890/install.sh\nRELAY_SOURCE=file://%s\n' "$work/new.tar.gz" > ~/.relay/settings.env
$relay start
for _ in $(seq 20); do offered && break; sleep 1; done
offered || { curl -s http://localhost:4820/api/state; cat "$work/site.log"; $relay log; exit 1; }
test "$(version)" != 99.0.0
curl -fs -X POST -H "x-relay: 1" http://localhost:4820/api/update >/dev/null
for _ in $(seq 90); do [ "$(version 2>/dev/null)" = 99.0.0 ] && break; sleep 1; done
test "$(version)" = 99.0.0 || { cat ~/.relay/data/update.log; $relay log; exit 1; }
grep mine ~/.relay/data/keep
kill $site
rm ~/.relay/settings.env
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
