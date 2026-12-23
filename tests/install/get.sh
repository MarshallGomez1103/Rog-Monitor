#!/usr/bin/env bash
# Installs this checkout with get.sh in clean containers that have no Python, twice (install, then update).
#   bash tests/install/get.sh [image ...]      needs podman or docker, and internet
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENGINE="$(command -v podman || command -v docker)"
WORK="$(mktemp -d)"
trap 'rm -f "$WORK/src.tar.gz" "$WORK/get.sh"; rmdir "$WORK"' EXIT
git -C "$ROOT" archive --format=tar.gz --prefix=app/ -o "$WORK/src.tar.gz" HEAD
cp "$ROOT/get.sh" "$WORK/get.sh"
chmod -R a+rX "$WORK"
[ "$#" -gt 0 ] || set -- docker.io/library/ubuntu:24.04 docker.io/library/debian:12 docker.io/library/fedora:latest docker.io/library/archlinux:latest
failed=0
for image in "$@"; do
    printf '== %s\n' "$image"
    "$ENGINE" run --rm --memory 3g --security-opt label=disable -v "$WORK:/src:ro" "$image" sh -ec '
        if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq curl sudo ca-certificates >/dev/null 2>&1
        elif command -v dnf >/dev/null; then dnf install -y -q curl sudo util-linux >/dev/null 2>&1
        else pacman -Sy --noconfirm --needed curl sudo >/dev/null 2>&1; fi
        useradd -m someone; echo "someone ALL=(ALL) NOPASSWD: ALL" > /etc/sudoers.d/someone
        command -v python3 >/dev/null && echo "note: this image already has Python" || echo "no Python here"
        for turn in install update; do
            su someone -c "cd && cat /src/get.sh | ROG_SOURCE_URL=file:///src/src.tar.gz sh" > /tmp/log 2>&1 || { tail -25 /tmp/log; echo "FAILED: $turn"; exit 1; }
            su someone -c "\$HOME/.local/bin/monitor --json" | grep -q "\"cpu\"" || { echo "FAILED: monitor does not run after $turn"; exit 1; }
            test -x /home/someone/.local/share/rog-monitor/app/desktop/node_modules/electron/dist/electron || { tail -25 /tmp/log; echo "FAILED: no desktop app after $turn"; exit 1; }
            test -z "$(ls -d /home/someone/.local/share/rog-monitor/.install.* 2>/dev/null)" || { echo "FAILED: leftovers after $turn"; exit 1; }
            echo "ok: $turn"
        done' || failed=1
done
exit "$failed"
