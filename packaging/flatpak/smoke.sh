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

echo "== Shared config and data folders (sandbox XDG paths -> ~/.config and ~/.local/share)"
# What matters is that the backend (XDG paths inside the sandbox) and Electron (the host's
# ~/.config/rog-monitor) read the same files. Flatpak itself may bind the folder at the XDG
# path, or flatpak-env.sh links it: check the behaviour, not the mechanism.
"$FLATPAK" run --command=sh "$APP_ID" -c '
  set -e
  . /app/lib/rog-monitor/flatpak-env.sh
  echo smoke > "${XDG_CONFIG_HOME:-$HOME/.config}/rog-monitor/.flatpak-smoke"
  echo smoke > "${XDG_DATA_HOME:-$HOME/.local/share}/rog-monitor/.flatpak-smoke"
' || fail "could not write in the sandbox config/data folders"
for d in "$HOME/.config/rog-monitor" "$HOME/.local/share/rog-monitor"; do
  [ "$(cat "$d/.flatpak-smoke" 2>/dev/null)" = smoke ] || fail "$d does not see what the sandbox wrote"
  rm -f "$d/.flatpak-smoke"
done
echo "shared folders OK"

echo "== Permissions stay monitoring-only"
perms="$("$FLATPAK" info --show-permissions "$APP_ID")"
echo "$perms"
grep -q "org.freedesktop.Flatpak" <<<"$perms" && fail "can talk to org.freedesktop.Flatpak (sandbox escape)"
grep -Eq '^shared=(.*;)?network(;|$)' <<<"$perms" && fail "network is shared"
grep -Eq '^filesystems=(.*;)?(host|home)(;|$)' <<<"$perms" && fail "host or home filesystem is exposed"
grep -Eq '^devices=(.*;)?all(;|$)' <<<"$perms" && fail "all devices are exposed"
echo "permissions OK"

echo "ALL FLATPAK SMOKE CHECKS PASSED"
