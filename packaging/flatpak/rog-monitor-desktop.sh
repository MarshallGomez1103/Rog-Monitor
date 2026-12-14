#!/bin/sh
# Desktop app (Electron) inside the Flatpak. zypak (from Electron2.BaseApp) replaces
# Chromium's SUID sandbox, which does not work inside Flatpak.
set -e
. /app/lib/rog-monitor/flatpak-env.sh
export TMPDIR="${XDG_RUNTIME_DIR}/app/${FLATPAK_ID}"
# --class/--name like desktop/start.sh (StartupWMClass=rog-monitor in the .desktop file).
exec zypak-wrapper /app/lib/rog-monitor/electron/electron /app/lib/rog-monitor/desktop \
    --class=rog-monitor --name=rog-monitor "$@"
