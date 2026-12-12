# Entorno común de los lanzadores del Flatpak (se carga con `.`; sh POSIX).
#
# El manifiesto expone ~/.config/rog-monitor y ~/.local/share/rog-monitor del host
# (--filesystem=xdg-config/rog-monitor:create y xdg-data/rog-monitor:create), los mismos
# directorios que usa una instalación normal. Electron (desktop/main.js) ya escribe ahí,
# pero el backend Python sigue XDG_CONFIG_HOME / XDG_DATA_HOME, que dentro del sandbox
# apuntan a ~/.var/app/<id>/. Un enlace simbólico hace que los dos lean la misma config.
rog_link_shared() {
    # $1 = ruta que usará Python, $2 = directorio compartido con el host
    [ "$1" = "$2" ] && return 0
    [ -e "$1" ] || [ -L "$1" ] && return 0
    mkdir -p "$(dirname "$1")" && ln -s "$2" "$1"
}
rog_link_shared "${XDG_CONFIG_HOME:-$HOME/.config}/rog-monitor" "$HOME/.config/rog-monitor" || true
rog_link_shared "${XDG_DATA_HOME:-$HOME/.local/share}/rog-monitor" "$HOME/.local/share/rog-monitor" || true
export PYTHONPATH="/app/lib/rog-monitor/src${PYTHONPATH:+:$PYTHONPATH}"
