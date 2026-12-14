#!/usr/bin/bash
# Launch the ROG Monitor desktop app.
#
# Shell choice: the Tauri shell when it has been built (src-tauri/target/release/rog-monitor)
# and the build is not older than the checkout (VERSION, anything in renderer/ or the Tauri
# sources in src-tauri/ changed after it, e.g. after an update), Electron otherwise.
# ROG_SHELL=electron forces Electron; ROG_SHELL=tauri requires the Tauri build and also runs an
# outdated one.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Directorios del usuario AL FINAL: un ~/.local/bin plantado no debe ganar a /usr/bin.
export PATH="/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin:/sbin:${PATH:-}:$HOME/.local/bin:$HOME/.linuxbrew/bin:$HOME/.linuxbrew/sbin:/home/linuxbrew/.linuxbrew/bin:/home/linuxbrew/.linuxbrew/sbin"

ROG_SHELL="${ROG_SHELL:-}"
TAURI_BIN="$DIR/src-tauri/target/release/rog-monitor"
if [[ "$ROG_SHELL" != "electron" ]]; then
    stale=""
    if [[ -f "$TAURI_BIN" && -x "$TAURI_BIN" && "$ROG_SHELL" != "tauri" ]]; then
        # The release binary embeds renderer/ and is built from src-tauri/ (sources, Cargo.toml,
        # Cargo.lock, tauri.conf.json, capabilities…): after a git pull it would show the old UI
        # or run the old Rust code. Build outputs (target/) and generated schemas (gen/) are not inputs.
        if [[ "$(dirname "$DIR")/VERSION" -nt "$TAURI_BIN" ]] \
            || [[ -n "$(find "$DIR/renderer" -newer "$TAURI_BIN" -print -quit 2>/dev/null)" ]] \
            || [[ -n "$(find "$DIR/src-tauri" -mindepth 1 \( -path "$DIR/src-tauri/target" -o -path "$DIR/src-tauri/gen" \) -prune \
                -o -newer "$TAURI_BIN" -print -quit 2>/dev/null)" ]]; then
            stale=1
            printf 'The Tauri build is older than this checkout; using Electron. Rebuild it with: cd %s/src-tauri && cargo build --release\n' "$DIR" >&2
        fi
    fi
    if [[ -z "$stale" && -f "$TAURI_BIN" && -x "$TAURI_BIN" ]]; then
        # Point the binary at this checkout (otherwise it uses the source path baked in at build time).
        ROG_REPO="${ROG_REPO:-$(dirname "$DIR")}"
        export ROG_REPO
        exec "$TAURI_BIN" "$@"
    fi
    if [[ "$ROG_SHELL" == "tauri" ]]; then
        printf 'ROG_SHELL=tauri but the Tauri shell is not built (no %s); build it with: cd %s/src-tauri && cargo build --release (see desktop/src-tauri/README.md)\n' \
            "$TAURI_BIN" "$DIR" >&2
        exit 1
    fi
fi

if [[ ! -d "$DIR/node_modules" ]]; then
    printf 'Installing desktop dependencies (first run)...\n'
    (cd "$DIR" && npm install --no-audit --no-fund)
fi

# --class/--name make the window match rog-monitor.desktop (taskbar icon/name)
# ponytail: exec the real electron binary, not the node .bin shim — the shim is a node
# process that just spawns electron and idles holding ~45MB. The packaged AppImage already
# launches the binary directly; this makes dev match it. Falls back to the shim if the
# electron layout ever changes.
BIN="$DIR/node_modules/electron/dist/electron"
[[ -x "$BIN" ]] || BIN="$DIR/node_modules/.bin/electron"
exec "$BIN" "$DIR" --class=rog-monitor --name=rog-monitor "$@"
