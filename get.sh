#!/bin/sh
# One-line installer for Linux:
#   curl -fsSL https://raw.githubusercontent.com/MarshallGomez1103/Rog-Monitor/master/get.sh | sh
# Installs what is missing (Python with the system's package manager, a private copy of Node.js
# for the desktop app), downloads the app to ~/.local/share/rog-monitor/app and installs it.
# Run it again to update or to repair. Everything is inside main(), so a download cut in half runs nothing.
set -eu

REPO_URL="https://github.com/MarshallGomez1103/Rog-Monitor/archive/refs/heads/master.tar.gz"
NODE_DIST="https://nodejs.org/dist/latest-v22.x"

say() { printf '%s\n' "$*"; }
die() { printf '\nROG Monitor was not installed: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

fetch() { # url file
    if have curl; then curl -fsSL --retry 3 --connect-timeout 20 -o "$2" "$1"
    else wget -q --tries=3 --timeout=20 -O "$2" "$1"; fi
}

# Python 3.10 or newer that can create an environment with pip
python_ok() { have python3 && python3 -c 'import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; }

install_packages() {
    [ ! -e /run/ostree-booted ] || die "this system cannot add packages by itself. Run: rpm-ostree install python3, restart, and run this line again."
    if have apt-get; then set -- sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y python3 python3-venv tar gzip ca-certificates'
    elif have dnf; then set -- dnf install -y python3 tar gzip
    elif have pacman; then set -- pacman -S --needed --noconfirm python tar gzip
    elif have zypper; then set -- zypper --non-interactive install python3 tar gzip
    else die "Python 3.10 or newer is missing and this system's package manager is not known. Install Python and run this line again."; fi
    say "Python is missing or incomplete: installing it. Your password may be asked."
    have sudo || die "sudo is missing. Install Python 3 and its venv module as administrator and run this line again."
    "sudo" "$@" || die "Python could not be installed. Check the internet connection and the message above, then run this line again."
}

install_node() { # leaves npm in PATH; no administrator rights
    if have npm && have node && node -e 'process.exit(process.versions.node.split(".")[0] < 22 ? 1 : 0)' 2>/dev/null; then return 0; fi
    if [ ! -x "$BASE/node/bin/npm" ]; then
        case "$(uname -m)" in
            x86_64) arch=x64 ;;
            aarch64|arm64) arch=arm64 ;;
            *) return 1 ;;
        esac
        say "Downloading Node.js for the desktop app..."
        fetch "$NODE_DIST/SHASUMS256.txt" "$TMP/sums" || return 1
        file="$(sed -n "s/^[0-9a-f]\{64\}  \(node-v[0-9.]*-linux-$arch\.tar\.gz\)\$/\1/p" "$TMP/sums")"
        [ -n "$file" ] || return 1
        fetch "$NODE_DIST/$file" "$TMP/$file" || return 1
        grep "  $file\$" "$TMP/sums" > "$TMP/sum" && (cd "$TMP" && sha256sum -c sum >/dev/null 2>&1) || return 1
        mkdir -p "$TMP/node" && tar -xzf "$TMP/$file" -C "$TMP/node" --strip-components=1 || return 1
        mv "$TMP/node" "$BASE/node" || return 1
    fi
    PATH="$BASE/node/bin:$PATH"; export PATH
}

# an update that did not finish gets its previous version back before the temporary folder goes
cleanup() {
    trap '' INT TERM HUP
    if [ -z "$INSTALLED" ] && [ -d "$TMP/old" ]; then
        if [ -e "$BASE/app" ]; then mv "$BASE/app" "$TMP/failed" || { say "Your previous version is in $TMP/old" >&2; return; }; fi
        mv "$TMP/old" "$BASE/app" || { say "Your previous version is in $TMP/old" >&2; return; }
    fi
    rm -rf -- "${TMP:?}"
}

main() {
    [ "$(uname -s)" = Linux ] || die "this line is for Linux. See the README for Windows and macOS."
    [ "$(id -u)" -ne 0 ] || die "run it as your normal user, without sudo. It asks for the password only when it needs it."
    have curl || have wget || die "curl or wget is needed to download the app."
    { python_ok && have tar && have gzip; } || install_packages
    python_ok || die "Python 3.10 or newer is needed and this system offers an older one."

    BASE="${XDG_DATA_HOME:-$HOME/.local/share}/rog-monitor"
    mkdir -p "$BASE"
    TMP="$(mktemp -d "$BASE/.install.XXXXXX")"
    INSTALLED=""
    trap cleanup EXIT
    trap 'exit 130' INT TERM HUP

    say "Downloading ROG Monitor..."
    fetch "${ROG_SOURCE_URL:-$REPO_URL}" "$TMP/app.tar.gz" || die "the download failed. Check the internet connection and run this line again."
    mkdir "$TMP/new"
    tar -xzf "$TMP/app.tar.gz" -C "$TMP/new" --strip-components=1 || die "the download is damaged. Run this line again."
    [ -f "$TMP/new/install.sh" ] || die "the download is not complete. Run this line again."

    # the previous version comes back if the new one cannot be installed
    if [ -d "$BASE/app" ]; then mv "$BASE/app" "$TMP/old"; fi
    mv "$TMP/new" "$BASE/app"
    install_node || say "Node.js could not be downloaded: only the terminal app is installed. Run this line again to add the desktop app."
    if ! bash "$BASE/app/install.sh"; then
        [ ! -d "$TMP/old" ] || die "the new version failed, see the message above. Your previous version is kept."
        die "see the message above, then run this line again."
    fi
    INSTALLED=1
}

main "$@"
