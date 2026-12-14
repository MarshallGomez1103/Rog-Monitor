#!/usr/bin/env bash
# Smoke checks for an installed Rog-Monitor Flatpak (run by .github/workflows/flatpak.yml).
# Usage: smoke.sh <app-id> <expected-version>
# FLATPAK (default "flatpak") and PY (default "python3") can be overridden for tests.
set -euo pipefail

APP_ID="$1"
WANT="$2"
FLATPAK="${FLATPAK:-flatpak}"
PY="${PY:-python3}"

run() { "$FLATPAK" run --command=rog-monitor "$APP_ID" "$@"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== JSON snapshot from inside the sandbox"
run --json > snapshot.json
"$PY" - "$WANT" <<'PY'
import json, sys
d = json.load(open("snapshot.json"))
want = sys.argv[1]
assert d.get("version") == want, f"version {d.get('version')!r} != {want!r}"
assert "power_control" in d, "missing power_control"
print("snapshot OK, version", d["version"])
PY

echo "== JSON summary"
run --json-summary > summary.json
"$PY" -c "import json; json.load(open('summary.json')); print('summary OK')"

echo "== One TUI frame"
run --once > once.txt
grep -q "ROG MONITOR v$WANT" once.txt || { head -20 once.txt; fail "TUI header not found"; }
echo "TUI OK"

echo "== Installed files"
"$FLATPAK" run --command=sh "$APP_ID" -c '
  set -e
  test -x /app/bin/rog-monitor
  test -x /app/bin/rog-monitor-desktop
  test -x /app/lib/rog-monitor/electron/electron
  test -f /app/lib/rog-monitor/desktop/main.js
  test -f /app/lib/rog-monitor/desktop/renderer/index.html
  test -f /app/lib/rog-monitor/src/rog_monitor/native/vec_fma.c
  . /app/lib/rog-monitor/flatpak-env.sh
  python3 -c "import rich, rog_monitor"
' || fail "a file is missing from /app"
echo "files OK"

echo "== Shared config folder (sandbox XDG path -> ~/.config/rog-monitor)"
link="$HOME/.var/app/$APP_ID/config/rog-monitor"
[ -L "$link" ] || fail "$link is not a symlink"
[ "$(readlink "$link")" = "$HOME/.config/rog-monitor" ] || fail "$link points to $(readlink "$link")"
echo "config link OK"

echo "== Permissions stay monitoring-only"
perms="$("$FLATPAK" info --show-permissions "$APP_ID")"
echo "$perms"
grep -q "org.freedesktop.Flatpak" <<<"$perms" && fail "can talk to org.freedesktop.Flatpak (sandbox escape)"
grep -Eq '^shared=(.*;)?network(;|$)' <<<"$perms" && fail "network is shared"
grep -Eq '^filesystems=(.*;)?(host|home)(;|$)' <<<"$perms" && fail "host or home filesystem is exposed"
grep -Eq '^devices=(.*;)?all(;|$)' <<<"$perms" && fail "all devices are exposed"
echo "permissions OK"

echo "ALL FLATPAK SMOKE CHECKS PASSED"
