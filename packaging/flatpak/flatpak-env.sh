# Shared environment for the Flatpak launchers (sourced with `.`; POSIX sh).
#
# The manifest exposes the host's ~/.config/rog-monitor and ~/.local/share/rog-monitor
# (--filesystem=xdg-config/rog-monitor:create and xdg-data/rog-monitor:create), the same
# directories a normal install uses. Electron (desktop/main.js) already writes there,
# but the Python backend follows XDG_CONFIG_HOME / XDG_DATA_HOME, which inside the sandbox
# point to ~/.var/app/<id>/. A symlink makes both read the same config.
rog_link_shared() {
    # $1 = path Python will use, $2 = directory shared with the host
    [ "$1" = "$2" ] && return 0
    [ -e "$1" ] || [ -L "$1" ] && return 0
    mkdir -p "$(dirname "$1")" && ln -s "$2" "$1"
}
rog_link_shared "${XDG_CONFIG_HOME:-$HOME/.config}/rog-monitor" "$HOME/.config/rog-monitor" || true
rog_link_shared "${XDG_DATA_HOME:-$HOME/.local/share}/rog-monitor" "$HOME/.local/share/rog-monitor" || true
export PYTHONPATH="/app/lib/rog-monitor/src${PYTHONPATH:+:$PYTHONPATH}"
