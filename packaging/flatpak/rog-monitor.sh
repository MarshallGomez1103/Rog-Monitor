#!/bin/sh
# TUI / CLI dentro del Flatpak:
#   flatpak run --command=rog-monitor io.github.marshallgomez1103.RogMonitor [--json-summary ...]
set -e
. /app/lib/rog-monitor/flatpak-env.sh
exec python3 -m rog_monitor "$@"
