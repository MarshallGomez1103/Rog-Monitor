#!/usr/bin/bash
# Installs the desktop app: npm deps, the Tauri shell when it can be built, and the
# application menu entry.
# Run WITHOUT sudo:  bash scripts/install-desktop.sh [--electron]
#   --electron  skip the Tauri build (desktop/start.sh then launches Electron)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPS_DIR="$HOME/.local/share/applications"
BUILD_TAURI=1
for arg in "$@"; do
    case "$arg" in
        --electron) BUILD_TAURI=0 ;;
        *) printf 'Unknown option: %s\n' "$arg" >&2; exit 2 ;;
    esac
done

if ! command -v npm >/dev/null; then
    printf 'npm is required for the desktop app.\n' >&2
    exit 1
fi

(cd "$REPO/desktop" && npm install --no-audit --no-fund)
# Electron no longer downloads its program in npm install; without it the menu entry needs node in PATH.
node "$REPO/desktop/node_modules/electron/install.js"
chmod +x "$REPO/desktop/start.sh"

# Tauri shell (default when built; lighter than Electron). Never fails the install:
# without a toolchain or WebKitGTK, start.sh keeps using Electron.
TAURI_BIN="$REPO/desktop/src-tauri/target/release/rog-monitor"
tauri_skipped() {
    if [[ -x "$TAURI_BIN" ]]; then
        printf 'Tauri shell not rebuilt (%s); an older build is still at %s and start.sh will use it\n' "$1" "$TAURI_BIN"
        printf '  (delete it or set ROG_SHELL=electron to use Electron).\n'
    else
        printf 'Tauri shell not built (%s); the desktop app will use Electron.\n' "$1"
    fi
    printf '  To build it later, install Rust (cargo) and the WebKitGTK 4.1 headers:\n'
    printf '    Fedora:  sudo dnf install webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel\n'
    printf '    Arch:    sudo pacman -S webkit2gtk-4.1 libayatana-appindicator librsvg\n'
    printf '    Ubuntu:  sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev\n'
    printf '  On Fedora Atomic / Bazzite, run the build inside a Fedora toolbox or distrobox.\n'
    printf '  Then: cd %s/desktop/src-tauri && cargo build --release\n' "$REPO"
}
CARGO="$(command -v cargo || true)"
[[ -z "$CARGO" && -x "$HOME/.cargo/bin/cargo" ]] && CARGO="$HOME/.cargo/bin/cargo"   # rustup, not on PATH yet
if (( ! BUILD_TAURI )); then
    if [[ -x "$TAURI_BIN" ]]; then
        printf 'Skipping the Tauri build (--electron); an older build at %s is still used unless you delete it or set ROG_SHELL=electron.\n' "$TAURI_BIN"
    else
        printf 'Skipping the Tauri shell (--electron); the desktop app will use Electron.\n'
    fi
elif [[ -z "$CARGO" ]]; then
    tauri_skipped "cargo not found"
elif ! command -v pkg-config >/dev/null 2>&1 || ! pkg-config --exists webkit2gtk-4.1; then
    tauri_skipped "webkit2gtk-4.1 development files not found"
else
    printf 'Building the Tauri shell (cargo build --release, can take a few minutes)...\n'
    if (cd "$REPO/desktop/src-tauri" && "$CARGO" build --release); then
        printf 'Tauri shell built; the desktop app will use it (ROG_SHELL=electron forces Electron).\n'
    else
        tauri_skipped "cargo build failed, see the output above"
    fi
fi

mkdir -p "$APPS_DIR"
cat > "$APPS_DIR/rog-monitor.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=ROG Monitor
Comment=Real-time hardware monitor for ASUS ROG laptops
Exec=$REPO/desktop/start.sh
Icon=$REPO/desktop/assets/icon.png
Terminal=false
Categories=System;Monitor;
StartupWMClass=rog-monitor
EOF

update-desktop-database "$APPS_DIR" 2>/dev/null || true
printf 'Desktop app installed. Find "ROG Monitor" in your application menu,\n'
printf 'or run: %s/desktop/start.sh\n' "$REPO"
