#!/usr/bin/bash
# rog-amdgpu.sh — AMD GPU controls (CoreCtrl-style) through the kernel's amdgpu sysfs.
#
# Runs as root ONLY through rog-ctl.sh (pkexec), never on its own:
#
#   rog-amdgpu.sh power-cap <cardN> <watts>     power limit, inside the card's own min..max
#   rog-amdgpu.sh power-cap-reset <cardN>       back to the card's default limit
#   rog-amdgpu.sh perf-level <cardN> auto|low|high
#
# Nothing is kept across a reboot: the kernel resets both on boot, which is the safe side.
# Every value is checked against what the card itself reports; nothing is clamped silently.
# On success it prints key=value lines read back from sysfs.
#
# Tests: ROG_DRM_DIR=<fake /sys/class/drm> (rog-ctl.sh clears it before calling).
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

DRM="${ROG_DRM_DIR:-/sys/class/drm}"
PERF_LEVELS=(auto low high)

die() { printf 'rog-amdgpu: %s\n' "$*" >&2; exit 2; }

read_int() { # read_int <file> -> integer or die
    local raw
    raw=$(cat "$1" 2>/dev/null) || die "no se puede leer / cannot read $1"
    [[ "$raw" =~ ^[0-9]+$ ]] || die "valor no entero en / not an integer in $1: $raw"
    printf '%s' "$((10#$raw))"
}

device_of() { # device_of <cardN> -> the card's PCI device dir, only for amdgpu
    local card="$1" dev driver
    [[ "$card" =~ ^card[0-9]{1,3}$ ]] || die "tarjeta no válida / invalid card: $card"
    dev="$DRM/$card/device"
    [[ -d "$dev" && -e "$dev/driver" ]] || die "no existe / not found: $card"
    driver=$(basename "$(readlink -f "$dev/driver")")
    [[ "$driver" == amdgpu ]] || die "$card no usa amdgpu / does not use amdgpu ($driver)"
    printf '%s' "$dev"
}

hwmon_of() { # hwmon_of <device dir> -> the amdgpu hwmon dir that has power1_cap
    local h
    for h in "$1"/hwmon/hwmon*; do
        [[ -f "$h/power1_cap" ]] && { printf '%s' "$h"; return 0; }
    done
    die "esta tarjeta no expone un límite de potencia / this card has no power limit (power1_cap)"
}

cmd="${1:-}"
[[ $# -gt 0 ]] && shift

case "$cmd" in
    power-cap)
        [[ $# -eq 2 ]] || die "uso / usage: power-cap <cardN> <watts>"
        dev=$(device_of "$1")
        watts="$2"
        [[ "$watts" =~ ^[0-9]{1,4}$ ]] || die "vatios no válidos / invalid watts: $watts"
        watts=$((10#$watts))
        h=$(hwmon_of "$dev")
        max=$(read_int "$h/power1_cap_max")
        min=0
        [[ -f "$h/power1_cap_min" ]] && min=$(read_int "$h/power1_cap_min")
        uw=$((watts * 1000000))
        (( uw >= min && uw <= max )) ||
            die "fuera de rango / out of range: ${watts} W (tarjeta / card: $((min / 1000000))..$((max / 1000000)) W)"
        printf '%s\n' "$uw" > "$h/power1_cap"
        printf 'power_cap_w=%s\n' "$(( $(read_int "$h/power1_cap") / 1000000 ))"
        ;;

    power-cap-reset)
        [[ $# -eq 1 ]] || die "uso / usage: power-cap-reset <cardN>"
        dev=$(device_of "$1")
        h=$(hwmon_of "$dev")
        [[ -f "$h/power1_cap_default" ]] || die "la tarjeta no dice su límite por defecto / no power1_cap_default"
        def=$(read_int "$h/power1_cap_default")
        printf '%s\n' "$def" > "$h/power1_cap"
        printf 'power_cap_w=%s\n' "$(( $(read_int "$h/power1_cap") / 1000000 ))"
        ;;

    perf-level)
        [[ $# -eq 2 ]] || die "uso / usage: perf-level <cardN> auto|low|high"
        dev=$(device_of "$1")
        level="$2"
        ok=0
        for l in "${PERF_LEVELS[@]}"; do [[ "$l" == "$level" ]] && ok=1; done
        (( ok )) || die "nivel no permitido / level not allowed: $level (auto|low|high)"
        f="$dev/power_dpm_force_performance_level"
        [[ -f "$f" ]] || die "esta tarjeta no expone / this card has no power_dpm_force_performance_level"
        printf '%s\n' "$level" > "$f"
        printf 'perf_level=%s\n' "$(cat "$f")"
        ;;

    *)
        die "uso / usage: rog-amdgpu.sh {power-cap CARD W|power-cap-reset CARD|perf-level CARD auto|low|high}"
        ;;
esac
