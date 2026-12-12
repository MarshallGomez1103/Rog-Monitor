#!/bin/sh
# App de escritorio (Electron) dentro del Flatpak. zypak (de Electron2.BaseApp) reemplaza
# el sandbox SUID de Chromium, que no funciona dentro de Flatpak.
set -e
. /app/lib/rog-monitor/flatpak-env.sh
export TMPDIR="${XDG_RUNTIME_DIR}/app/${FLATPAK_ID}"
# --class/--name como desktop/start.sh (StartupWMClass=rog-monitor en el .desktop).
exec zypak-wrapper /app/lib/rog-monitor/electron/electron /app/lib/rog-monitor/desktop \
    --class=rog-monitor --name=rog-monitor "$@"
