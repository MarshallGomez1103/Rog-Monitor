#!/usr/bin/bash
# -u + pipefail, pero NO -e: es un bucle de servicio y varias rutas dependen de
# códigos de retorno distintos de 0 (p. ej. `sync_once || true`, curvas ausentes);
# con -e un fallo puntual de sysfs mataría el servicio. Los errores se comprueban
# de forma explícita.
set -uo pipefail
# Root: PATH fijo del sistema (nunca el del usuario).
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# ROG platform-profile + fan-curve sync.
#
# Las curvas de ventilador se editan desde la app ROG Monitor y se guardan en
# un JSON del usuario (NO en este script):
#   ~/.config/rog-monitor/fan-curves.json
# Este servicio (root) lee ese JSON en cada cambio de perfil y aplica las
# curvas a /sys/class/hwmon/<asus_custom_fan_curve>. Si el JSON no existe o un
# perfil no es válido, cae a las curvas por defecto de abajo.
#
# El cap de RPM NO va horneado en la curva guardada: se aplica AQUÍ, en el
# momento de escribir al hardware. La curva del usuario queda prístina, así
# subir o quitar el cap desbloquea los ventiladores al instante. El cap en RPM
# se traduce a PWM con la tabla de calibración medida (calibrate-fans.sh);
# sin calibración cae a una regla de tres con max_rpm.
#
# No asume 3 ventiladores: aplica a todos los pwmN con curva editable
# (1=cpu, 2=gpu, 3=mid, 4+=fanN; los extra usan la curva de cpu por defecto).

# Calibración en curso (la escribe calibrate-fans.sh, root, en /run = tmpfs):
# mientras su PID viva este servicio NO toca las curvas; si el PID murió (p. ej.
# SIGKILL, que ningún trap atrapa) el marcador es huérfano y aquí se restauran
# las curvas en la siguiente vuelta (<= 30 s) o al arrancar.
CALIB_MARKER="/run/rog-monitor/calibrating"

PROFILE_FILE="/sys/firmware/acpi/platform_profile"
PPD_SERVICE="org.freedesktop.UPower.PowerProfiles"
PPD_PATH="/org/freedesktop/UPower/PowerProfiles"
PPD_INTERFACE="org.freedesktop.UPower.PowerProfiles"
MAX_FAN_ID=6

log() {
    printf '%s\n' "$*" >&2
}

get_ppd_profile() {
    busctl --system --timeout=2s get-property \
        "$PPD_SERVICE" \
        "$PPD_PATH" \
        "$PPD_INTERFACE" \
        ActiveProfile 2>/dev/null | awk -F'"' '{print $2}'
}

get_curve_hwmon() {
    local dir
    local name

    for dir in /sys/class/hwmon/hwmon*; do
        if [[ -r "$dir/name" ]]; then
            IFS= read -r name < "$dir/name"
        else
            continue
        fi
        if [[ "$name" == "asus_custom_fan_curve" ]]; then
            printf '%s\n' "$dir"
            return 0
        fi
    done

    return 1
}

# Localiza el fan-curves.json del usuario (corremos como root, así que $HOME
# no sirve). En Bazzite/ostree el home real es /var/home/<user>.
# Es un archivo que controla un usuario sin privilegios: solo se acepta un
# archivo REGULAR (no symlink, ni FIFO/dispositivo) de <= 256 KiB, en un
# directorio que tampoco sea symlink. El Python de abajo vuelve a comprobarlo
# al abrir (O_NOFOLLOW) para cerrar la carrera comprobar/usar.
MAX_JSON_BYTES=262144
find_curves_json() {
    local f size
    for f in /var/home/*/.config/rog-monitor/fan-curves.json \
             /home/*/.config/rog-monitor/fan-curves.json; do
        [[ -f "$f" && ! -L "$f" && ! -L "${f%/*}" && -r "$f" ]] || continue
        size="$(stat -c %s -- "$f" 2>/dev/null)" || continue
        if [[ "$size" =~ ^[0-9]+$ ]] && (( size <= MAX_JSON_BYTES )); then
            printf '%s\n' "$f"
            return 0
        fi
        log "Ignoring $f: larger than $MAX_JSON_BYTES bytes"
    done
    return 1
}

# ¿Hay una calibración viva? (marcador con PID de un calibrate-fans.sh en marcha)
calibration_running() {
    local pid
    [[ -f "$CALIB_MARKER" && ! -L "$CALIB_MARKER" ]] || return 1
    IFS= read -r pid < "$CALIB_MARKER" || return 1
    [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/cmdline" ]] || return 1
    tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q 'calibrate-fans'
}

# Límites de potencia por perfil: usa SOLO la copia de sistema del paquete
# (instalada por scripts/install-system.sh, root:root) vía el lanzador aislado.
# Nunca busca ni ejecuta código del repo/home del usuario.
ROG_PY=/usr/local/libexec/rog-monitor/rog-py.sh

apply_profile_power() {
    local profile="$1"
    local out

    if [[ ! -x "$ROG_PY" ]]; then
        log "Power limits skipped: $ROG_PY not installed (run scripts/install-system.sh)"
        return 0
    fi

    if out="$("$ROG_PY" rog_monitor.power_control apply-profile "$profile" 2>&1)"; then
        log "Applied $profile power limits"
    else
        log "Could not apply $profile power limits: $out"
        return 1
    fi
}

# Justo tras cambiar platform_profile el firmware responde EBUSY a ppt_* durante unos
# segundos: casi todas las aplicaciones fallaban y no se reintentaban hasta el siguiente
# cambio de perfil. Ahora se reintenta en cada vuelta (≤30 s) hasta POWER_MAX_TRIES.
POWER_MAX_TRIES=5
POWER_TRIES=0
sync_power() {
    local target="$1"
    [[ "${LAST_POWER_PROFILE:-}" != "$target" ]] || return 0
    local now="${POWER_NOW:-$(date +%s)}"
    (( now - ${POWER_LAST_TRY:-0} >= ${POWER_RETRY_S:-30} )) || return 0
    POWER_LAST_TRY="$now"
    if apply_profile_power "$target"; then
        LAST_POWER_PROFILE="$target"
        POWER_TRIES=0
        return 0
    fi
    POWER_TRIES=$((POWER_TRIES + 1))
    if (( POWER_TRIES >= POWER_MAX_TRIES )); then
        log "Giving up on $target power limits after $POWER_TRIES tries (until the next profile change)"
        LAST_POWER_PROFILE="$target"
        POWER_TRIES=0
    fi
}

# Clave JSON de cada índice de ventilador del hwmon.
fan_key() {
    case "$1" in
        1) printf 'cpu\n' ;;
        2) printf 'gpu\n' ;;
        3) printf 'mid\n' ;;
        *) printf 'fan%s\n' "$1" ;;
    esac
}

# Curvas por defecto (fallback). performance va casi al tope; balanced queda
# ~80% y quiet ~67%, para que cambiar de perfil SÍ baje las RPM. Formato
# "t1 .. t8|p1 .. p8". Ventiladores extra (fan4+) usan la curva de cpu.
default_curve_for() {
    local profile="$1"
    local key="$2"
    case "$profile:$key" in
        performance:gpu) printf '50 58 64 70 75 79 83 87|46 66 97 127 168 209 242 255\n' ;;
        performance:mid) printf '50 60 68 75 82 88 92 96|46 66 97 127 168 209 242 255\n' ;;
        performance:*)   printf '50 60 68 75 82 88 92 96|46 66 97 127 168 209 242 255\n' ;;
        balanced:gpu)    printf '50 58 64 70 75 79 83 87|33 51 76 107 143 178 209 224\n' ;;
        balanced:mid)    printf '50 60 68 75 82 88 92 96|33 51 76 107 143 178 209 224\n' ;;
        balanced:*)      printf '50 60 68 75 82 88 92 96|33 51 76 107 143 178 209 224\n' ;;
        quiet:gpu)       printf '50 58 64 70 75 79 83 87|20 36 56 82 112 143 168 184\n' ;;
        quiet:mid)       printf '50 60 68 75 82 88 92 96|20 36 56 82 112 143 168 184\n' ;;
        quiet:*)         printf '50 60 68 75 82 88 92 96|20 36 56 82 112 143 168 184\n' ;;
        *) return 1 ;;
    esac
}

# Imprime "t1 .. t8|p1 .. p8" para profile/fan: toma la curva del JSON (o la
# por defecto que recibe), valida y acota (temp 0-110, pwm 0-255) y le aplica
# el cap de RPM traducido a PWM con la calibración. Devuelve 1 si no hay dato
# usable (el caller usa entonces los defaults sin cap).
json_curve() {
    local profile="$1"
    local fan="$2"
    local file="$3"
    local def_temps="$4"
    local def_pwms="$5"

    [[ -n "$file" && -r "$file" ]] || return 1
    /usr/bin/python3 -I - "$file" "$profile" "$fan" "$def_temps" "$def_pwms" "${6:-}" "${7:-}" <<'PY'
import json, os, stat, sys
path, profile, fan = sys.argv[1], sys.argv[2], sys.argv[3]
temps = [int(x) for x in sys.argv[4].split()]
pwms = [int(x) for x in sys.argv[5].split()]

MAX_JSON = 256 * 1024

def read_user_json(p):
    """JSON de un usuario sin privilegios leído como root: nunca sigue un
    symlink (O_NOFOLLOW), no se cuelga con FIFOs (O_NONBLOCK), solo archivos
    regulares y como mucho 256 KiB."""
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as fh:
        st = os.fstat(fh.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_JSON:
            raise ValueError("not a regular file or too large")
        raw = fh.read(MAX_JSON + 1)
    if len(raw) > MAX_JSON:
        raise ValueError("too large")
    return json.loads(raw)

try:
    data = read_user_json(path)
    if not isinstance(data, dict):
        data = {}
except Exception as exc:
    print(f"fan-curves.json ignored: {exc}", file=sys.stderr)
    data = {}

# Misma regla que validateFanCurve() en desktop/priv.js (si cambias una, cambia
# la otra): 8 puntos, temps enteras estrictamente crecientes en 20..105 °C, PWM
# entero 0..255 y, con calor, nunca ventiladores (casi) parados: el último punto
# y cualquier punto >= 90 °C suben a >= 150. Una estructura inválida se
# DESCARTA (defaults); un PWM bajo el suelo se sube al suelo.
HOT_C, PWM_FLOOR = 90, 150

def num(x):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x != x:
        raise ValueError("not a number")
    return int(round(x))

def checked_curve(t, p):
    if not isinstance(t, list) or not isinstance(p, list) or len(t) != 8 or len(p) != 8:
        raise ValueError("need 8 points")
    t = [num(x) for x in t]
    p = [num(x) for x in p]
    if any(not 20 <= x <= 105 for x in t) or any(b <= a for a, b in zip(t, t[1:])):
        raise ValueError("temps must be strictly increasing within 20..105")
    if any(not 0 <= x <= 255 for x in p):
        raise ValueError("pwm out of 0..255")
    p = [max(v, PWM_FLOOR) if (i == 7 or t[i] >= HOT_C) else v for i, v in enumerate(p)]
    return t, p

try:
    c = data["profiles"][profile][fan]
    temps, pwms = checked_curve(c["temps"], c["pwms"])
except KeyError:
    pass  # sin curva guardada para este perfil/fan: defaults + cap
except Exception as exc:
    print(f"saved curve {profile}/{fan} rejected, using defaults: {exc}", file=sys.stderr)

def cap_to_pwm(cap, calib, max_rpm):
    """PWM máximo para no pasar de `cap` RPM. Margen 1.5% para quedar EN o
    BAJO el cap (las RPM oscilan ±50 y la interpolación no es exacta)."""
    target = cap * 0.985
    pts = sorted(
        (int(p), int(r))
        for p, r in (calib or [])
        if isinstance(p, (int, float)) and isinstance(r, (int, float)) and r > 0
    )
    if len(pts) >= 2:
        if target >= pts[-1][1]:
            return 255
        prev = (0, 0)
        for p, r in pts:
            if r >= target:
                if r == prev[1]:
                    return p
                frac = (target - prev[1]) / (r - prev[1])
                return int(prev[0] + frac * (p - prev[0]))
            prev = (p, r)
        return pts[-1][0]
    if isinstance(max_rpm, (int, float)) and max_rpm > 0:
        return int(target * 255 / max_rpm)
    return None

# Estimados de fábrica para portátiles ASUS gaming si aún no se corrió calibrate-fans.sh:
# mejor un cap aproximado que ignorarlo en silencio.
FALLBACK_MAX = {"cpu": 7000, "gpu": 6900, "mid": 7500}

# Override de Gaming: si el guardián térmico está en modo "gaming" y activo,
# permitir un tope más alto (data["gaming_cap_rpm"]) para refrigerar a tope sin
# recorte de potencia. Desacoplado: solo LEE el estado que el guardián publica.
gaming_cap = None
try:
    gc = data.get("gaming_cap_rpm")
    if gc and not isinstance(gc, bool) and float(gc) > 0:
        import glob, time
        for sp in (glob.glob("/var/home/*/.local/share/rog-monitor/thermal-guardian-state.json")
                   + glob.glob("/home/*/.local/share/rog-monitor/thermal-guardian-state.json")):
            try:
                st = read_user_json(sp)
            except Exception:
                continue
            if not isinstance(st, dict):
                continue
            if st.get("guardian_mode") == "gaming" and (time.time() - float(st.get("updated", 0)) < 30):
                gaming_cap = float(gc)
                break
except Exception:
    gaming_cap = None

limit = None
max_rpm = (data.get("max_rpm") or {}).get(fan) or FALLBACK_MAX.get(fan, 7000)
profile_cap = (((data.get("profiles") or {}).get(profile) or {}).get("cap_rpm") or {}).get(fan)
cap = gaming_cap or profile_cap or (data.get("cap_rpm") or {}).get(fan)
# a JSON bool is an int in Python; at most 5 digits so the shell side can bound them too
good_cap = isinstance(cap, (int, float)) and not isinstance(cap, bool) and 0 < cap < 100000
if good_cap:
    limit = cap_to_pwm(
        cap,
        (data.get("calibration") or {}).get(fan),
        max_rpm,
    )
    if limit is not None:
        limit = max(0, min(255, limit))
        pwms = [min(v, limit) for v in pwms]

if sys.argv[6:7] == ["boost"]:   # boost step: the pwm of the rpm in argv[7] through this fan's calibration, whatever the caps
    try:
        boost = cap_to_pwm(int(sys.argv[7]), (data.get("calibration") or {}).get(fan), max_rpm)
    except ValueError:
        boost = None
    print("" if boost is None else max(0, min(255, boost)))
elif sys.argv[6:7] == ["cap"]:   # interlock: just the cap as pwm (empty: no cap configured)
    print("" if limit is None else limit)
elif sys.argv[6:7] == ["caprpm"]:   # interlock: the cap in rpm, to tell a fan at its cap from a stuck one
    print(int(cap) if good_cap else "")
else:
    print(" ".join(map(str, temps)) + "|" + " ".join(map(str, pwms)))
PY
}

# PWM (or, with "caprpm", rpm) of the cap (profile, global or gaming override) for one fan; prints nothing without a cap.
# With "boost": the pwm of FAN_BOOST_RPM through the fan's calibration, ignoring every cap.
cap_pwm_for() {   # <profile> <fan index> <json|""> [cap|caprpm|boost]
    local key def
    key="$(fan_key "$2")"
    def="$(default_curve_for "$1" "$key" || default_curve_for "$1" cpu)"
    json_curve "$1" "$key" "$3" "${def%%|*}" "${def##*|}" "${4:-cap}" "$FAN_BOOST_RPM"
}

set_curve() {
    local hwmon="$1"
    local fan="$2"
    local temperatures="$3"
    local pwm_values="$4"
    local -a temps
    local -a pwms
    local index
    local point
    local current

    read -r -a temps <<< "$temperatures"
    read -r -a pwms <<< "$pwm_values"

    if [[ "${#temps[@]}" -ne 8 || "${#pwms[@]}" -ne 8 ]]; then
        log "Invalid fan curve for fan $fan"
        return 1
    fi

    for index in "${!temps[@]}"; do
        point=$((index + 1))
        printf '%s\n' "${temps[$index]}" \
            > "$hwmon/pwm${fan}_auto_point${point}_temp" || return 1
        printf '%s\n' "${pwms[$index]}" \
            > "$hwmon/pwm${fan}_auto_point${point}_pwm" || return 1
    done

    # ASUS custom curves use 1=enabled and 2=disabled. Un EINVAL aquí suele ser asusd
    # escribiendo la misma curva a la vez (cambio de perfil): se reintenta una vez.
    printf '1\n' > "$hwmon/pwm${fan}_enable" 2>/dev/null && return 0
    sleep "${CURVE_RETRY_S:-0.5}"
    printf '1\n' > "$hwmon/pwm${fan}_enable" || return 1
}

# ¿La curva aplicada en hardware coincide con la esperada? Compara los 8 puntos
# (temperatura exacta, pwm ±2 por el redondeo a % del driver). Antes solo miraba
# el punto 8 (donde vive el cap): un cambio en la parte baja de la curva —o asusd
# pisando solo esos puntos— pasaba desapercibido hasta el siguiente cambio de perfil.
curves_match() {
    local hwmon="$1"
    local fan="$2"
    local temp_values="$3"
    local pwm_values="$4"
    local -a temps pwms
    local i t p

    read -r -a temps <<< "$temp_values"
    read -r -a pwms <<< "$pwm_values"
    for i in 0 1 2 3 4 5 6 7; do
        IFS= read -r t < "$hwmon/pwm${fan}_auto_point$((i + 1))_temp" || return 1
        IFS= read -r p < "$hwmon/pwm${fan}_auto_point$((i + 1))_pwm" || return 1
        [[ "$t" == "${temps[$i]}" ]] || return 1
        (( p - pwms[i] <= 2 && pwms[i] - p <= 2 )) || return 1
    done
}

# One fan's user curve: profile defaults + the app's JSON + the rpm cap.
curve_for() {   # <profile> <fan index> <json|""> -> "temps|pwms" (0-255)
    local profile="$1" key def out
    key="$(fan_key "$2")"
    def="$(default_curve_for "$profile" "$key" || default_curve_for "$profile" cpu)"
    if [[ -n "$3" ]] && out="$(json_curve "$profile" "$key" "$3" "${def%%|*}" "${def##*|}")"; then
        def="$out"
    fi
    printf '%s\n' "$def"
}

# apply_curves <profile> <hwmon> [check-only]
# En modo check-only no escribe: devuelve 0 si el hardware ya tiene las
# curvas esperadas (tope del punto 8) y 1 si alguien las pisó.
apply_curves() {
    local profile="$1"
    local hwmon="$2"
    local mode="${3:-write}"
    local json fan def temps pwms
    local applied=0 failed=0

    case "$profile" in
        performance|balanced|quiet) ;;
        *)
            log "Unsupported platform profile: $profile"
            return 1
            ;;
    esac

    json="$(find_curves_json || true)"
    for fan in $(seq 1 "$MAX_FAN_ID"); do
        [[ -w "$hwmon/pwm${fan}_auto_point1_pwm" ]] || continue
        def="$(curve_for "$profile" "$fan" "$json")"
        temps="${def%%|*}"
        pwms="${def##*|}"
        if [[ "$mode" == "check-only" ]]; then
            curves_match "$hwmon" "$fan" "$temps" "$pwms" || return 1
            applied=$((applied + 1))
            continue
        fi
        if set_curve "$hwmon" "$fan" "$temps" "$pwms"; then
            applied=$((applied + 1))
        else
            failed=$((failed + 1))
        fi
    done

    [[ "$applied" -gt 0 && "$failed" -eq 0 ]] || return 1
    [[ "$mode" == "check-only" ]] ||
        log "Applied $profile fan curves to $applied fans${json:+ (override/cap: $json)}"
}

curves_enabled() {
    local hwmon="$1"
    local fan
    local state
    local checked=0

    for fan in $(seq 1 "$MAX_FAN_ID"); do
        [[ -r "$hwmon/pwm${fan}_enable" ]] || continue
        IFS= read -r state < "$hwmon/pwm${fan}_enable" || return 1
        [[ "$state" == "1" ]] || return 1
        checked=$((checked + 1))
    done

    [[ "$checked" -gt 0 ]]
}

# --- Ventiladores pegados arriba (bug reportado 2026-10-12) ---------------------
# El EC puede dejar ventiladores muy por encima de lo que pide la curva aplicada cuando
# la máquina se enfría (performance tras jugar: 6000 rpm con la CPU a 60-74 °C; al cambiar
# de perfil bajaban al instante porque se reescribía la curva). Regla del propietario:
# frío → bajan todos, caliente → suben todos. Cada vuelta (≤30 s) se compara cada
# ventilador con lo que pide SU curva a la temperatura más caliente (paquete CPU o la
# GPU, sin despertarla) pasado a rpm con la calibración medida. Si alguno va más de
# STUCK_MARGIN rpm (o un 25 %, lo mayor) por encima durante ≥60 s, se reescriben TODAS
# las curvas del perfil (enable=2 un segundo —el driver reescribe el modo térmico, igual
# que cambiar de perfil a mano— y otra vez la curva + enable=1). Tras re-aplicar, espera
# 3 min y deja en el journal si funcionó. Medido en este equipo: el EC sube/baja ~60 rpm/s,
# así que 60 s cubren de sobra la rampa normal tras una carga.
# Antes solo miraba ≥4500 rpm: en quiet (cap 4500) y balanced nunca saltaba.
STUCK_MARGIN=900
STUCK_MIN_RPM=3000
STUCK_HOLD_S=60
STUCK_COOLDOWN_S=180
STUCK_VERIFY=0   # 1 = la vuelta siguiente a un re-aplicado comprueba si bajaron
STUCK_SINCE=""   # vacío = sin atasco en curso
STUCK_LAST_FIX=0
GPU_TEMP_LOST=0  # 1 = nvidia-smi unreadable: logged once, not every loop

hwmon_by_name() {            # <nombre> [raíz sysfs] -> dir del hwmon
    local dir name
    for dir in "${2:-}"/sys/class/hwmon/hwmon*; do
        [[ -r "$dir/name" ]] || continue
        IFS= read -r name < "$dir/name"
        [[ "$name" == "$1" ]] && { printf '%s\n' "$dir"; return 0; }
    done
    return 1
}

gpu_smi_temp() {   # "<°C>, <utilization %>": one query for both
    timeout -k 1 3 nvidia-smi --query-gpu=temperature.gpu,utilization.gpu --format=csv,noheader,nounits 2>/dev/null | head -1
}

# NVIDIA dGPU without waking it: "<°C> <utilization %>"; suspended (runtime PM) = "0 0" (cold,
# idle). Unreadable utilization = "-" (temperature readable). No temperature: return 1.
gpu_temp_util() {
    local dev vendor class st raw t u
    for dev in "${ROG_SYSFS_ROOT:-}"/sys/bus/pci/devices/*; do
        IFS= read -r vendor < "$dev/vendor" 2>/dev/null || continue
        IFS= read -r class < "$dev/class" 2>/dev/null || continue
        [[ "$vendor" == 0x10de && "$class" == 0x03* ]] || continue
        IFS= read -r st < "$dev/power/runtime_status" 2>/dev/null || st=active
        [[ "$st" == suspended ]] && { printf '0 0\n'; return 0; }
        raw="$(gpu_smi_temp)"
        raw="${raw// /}"
        t="${raw%%,*}"; t="${t%%.*}"   # driver 620+ prints decimals ("48.82")
        u=""; [[ "$raw" == *,* ]] && u="${raw#*,}"; u="${u%%.*}"
        [[ "$t" =~ ^[0-9]+$ ]] || return 1
        [[ "$u" =~ ^[0-9]+$ ]] || u="-"
        printf '%s %s\n' "$t" "$u"
        return 0
    done
    printf '0 0\n'   # no NVIDIA dGPU: nothing to heat it
}

gpu_temp() {   # dGPU temperature in °C (see gpu_temp_util)
    local out
    out="$(gpu_temp_util)" || return 1
    printf '%s\n' "${out%% *}"
}

# PWM que pide la curva aplicada en <hwmon> para el ventilador <fan> a <temp> °C (interpolado).
curve_pwm_at() {
    local hwmon="$1" fan="$2" temp="$3" i t p pts=""
    for i in 1 2 3 4 5 6 7 8; do
        IFS= read -r t < "$hwmon/pwm${fan}_auto_point${i}_temp" || return 1
        IFS= read -r p < "$hwmon/pwm${fan}_auto_point${i}_pwm" || return 1
        pts+="$t $p "
    done
    interp_pwm "$pts" "$temp"
}

interp_pwm() {   # "<t1 p1 ... t8 p8>" <°C> -> pwm interpolated, clamped at both ends
    awk -v T="$2" -v pts="$1" 'BEGIN{n=split(pts,a," ");
        if (T<=a[1]) {print a[2]; exit} for(i=1;i<n-1;i+=2){t0=a[i];p0=a[i+1];t1=a[i+2];p1=a[i+3];
        if (T<=t1) {print int(p0+(p1-p0)*(T-t0)/(t1>t0?t1-t0:1)); exit}} print a[n]}'
}

# rpm esperadas para <fan_key> a <pwm> según la calibración de fan-curves.json
# (pares [pwm, rpm] medidos por calibrate-fans.sh); sin calibración, regla de tres con max_rpm.
expected_rpm() {
    local key="$1" pwm="$2" json="${3:-}"
    /usr/bin/python3 -I - "$key" "$pwm" "$json" <<'PY'
import json, os, stat, sys
key, pwm, path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
data = {}
if path:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, "rb") as fh:
            st = os.fstat(fh.fileno())
            if stat.S_ISREG(st.st_mode) and st.st_size <= 256 * 1024:
                data = json.loads(fh.read(256 * 1024 + 1)) or {}
    except Exception:
        data = {}
pts = sorted((int(p), int(r)) for p, r in ((data.get("calibration") or {}).get(key) or [])
             if isinstance(p, (int, float)) and isinstance(r, (int, float)))
if pts:
    if pwm <= pts[0][0]:
        print(int(pts[0][1] * pwm / max(pts[0][0], 1)))
    else:
        for (p0, r0), (p1, r1) in zip(pts, pts[1:]):
            if pwm <= p1:
                print(int(r0 + (r1 - r0) * (pwm - p0) / max(p1 - p0, 1)))
                break
        else:
            print(pts[-1][1])
else:
    mx = (data.get("max_rpm") or {}).get(key) or 7000
    print(int(pwm * mx / 255))
PY
}

# 0 si algún ventilador está pegado: <curve_hwmon> <asus_hwmon> <cpu °C> <gpu °C> [json]
fans_stuck_now() {
    local curve="$1" asus="$2" cpu_t="$3" gpu_t="$4" json="${5:-}" fan rpm want exp temp key margin
    for fan in 1 2 3; do
        [[ -r "$asus/fan${fan}_input" ]] || continue
        IFS= read -r rpm < "$asus/fan${fan}_input" || continue
        (( rpm >= STUCK_MIN_RPM )) || continue
        key="$(fan_key "$fan")"
        # Cada ventilador contra SU curva a la temperatura MÁS caliente (CPU o GPU): los
        # tres comparten disipador y el EC sube el de la GPU con la CPU caliente (medido).
        # Frío → todos bajan; caliente → todos suben. Conservador: nunca acusa a un
        # ventilador que gira lo que pide el componente caliente.
        temp=$(( cpu_t > gpu_t ? cpu_t : gpu_t ))
        want="$(curve_pwm_at "$curve" "$fan" "$temp")" || continue
        exp="$(expected_rpm "$key" "$want" "$json")" || continue
        margin=$(( exp / 4 > STUCK_MARGIN ? exp / 4 : STUCK_MARGIN ))
        if (( rpm > exp + margin )); then
            log "Fan $key stuck high: ${rpm} rpm at ${temp} °C (curve asks pwm $want ≈ ${exp} rpm)"
            return 0
        fi
    done
    return 1
}

# Llamado en cada vuelta: re-aplica las curvas si el atasco dura ≥ STUCK_HOLD_S.
check_stuck_fans() {
    local target="$1" now pkg asus fan cpu_t gpu_t
    now="${STUCK_NOW:-$(date +%s)}"
    pkg="$(hwmon_by_name coretemp "${ROG_SYSFS_ROOT:-}")" || return 0
    asus="$(hwmon_by_name asus "${ROG_SYSFS_ROOT:-}")" || return 0
    IFS= read -r cpu_t < "$pkg/temp1_input" 2>/dev/null || return 0
    cpu_t=$((cpu_t / 1000))
    if gpu_t="$(gpu_temp)"; then
        (( GPU_TEMP_LOST )) && log "GPU temperature readable again: stuck-fan check resumed"
        GPU_TEMP_LOST=0
    else
        gpu_t=100   # sin lectura de GPU: no acusar a su ventilador
        (( GPU_TEMP_LOST )) || log "GPU temperature unreadable: stuck-fan check paused"
        GPU_TEMP_LOST=1
    fi
    if ! fans_stuck_now "$CURVE_HWMON" "$asus" "$cpu_t" "$gpu_t" "$(find_curves_json || true)"; then
        (( STUCK_VERIFY )) && log "Fans back on their curve after re-apply"
        STUCK_VERIFY=0
        STUCK_SINCE=""
        return 0
    fi
    if (( STUCK_VERIFY )); then
        log "Fans still high right after re-apply (EC ramping down or ignoring the curve)"
        STUCK_VERIFY=0
    fi
    (( now - STUCK_LAST_FIX >= STUCK_COOLDOWN_S )) || return 0
    if [[ -z "$STUCK_SINCE" ]]; then
        STUCK_SINCE="$now"
        return 0
    fi
    (( now - STUCK_SINCE >= STUCK_HOLD_S )) || return 0
    log "Fans stuck high for $((now - STUCK_SINCE)) s (CPU ${cpu_t} °C, GPU ${gpu_t} °C): re-applying $target fan curves"
    for fan in $(seq 1 "$MAX_FAN_ID"); do
        [[ -w "$CURVE_HWMON/pwm${fan}_enable" ]] && printf '2\n' > "$CURVE_HWMON/pwm${fan}_enable"
    done
    sleep "${STUCK_TOGGLE_S:-1}"
    apply_curves "$target" "$CURVE_HWMON"
    STUCK_SINCE=""
    STUCK_LAST_FIX="$now"
    STUCK_VERIFY=1
}

# --- Software fan control (bug 2026-12-01) ---------------------------------------------
# The EC runs the shaped custom curve against a hotter internal temperature: with the CPU
# package at 75 °C it held 6,000 rpm where the curve asks ~4,300, and only a profile switch
# reset it. Flat curves are obeyed within ~4 s (flat 120/150/210 gave the calibrated rpm).
# So every FAN_TICK_S the service takes each fan's user curve at its own sensor (cpu fan:
# package, gpu fan: dGPU and also the CPU from 88 °C, mid and extra fans: the hotter) and
# writes it as a flat curve: up at once, down only after FAN_DOWN_HOLD_S. The curve is read
# at the mean of the last FAN_SMOOTH_SAMPLES readings, so the fans settle at a thermal
# balance instead of chasing the package sensor, which jumps 10 °C within seconds at idle.
# Every failure path hands the fans back to the shaped curve, which runs them high: loud,
# never too quiet.
# The constants below are the software equivalent of the EC fan hysteresis, which Linux
# cannot set: how fast the fans react, how long they stay up and when they must not wait.
FAN_TICK_S=2
FAN_DOWN_HOLD_S=12
FAN_SMOOTH_SAMPLES=8  # readings in the mean the curve is read at (16 s)
FAN_HOT_C=93          # interlock: a fan whose own sensor is this hot ...
FAN_HOT_MIN_RPM=5000  # ... while that fan stays below this (or 90 % of its rpm cap, if lower) ...
FAN_HOT_HOLD_S=20     # ... for this long (a fan needs ~16 s to ramp 3200 -> 5000 rpm) -> every fan up to its rpm cap
FAN_LATCH_FAST_S=30   # the latch is released when no hot fan has been slow for this long, or 5 °C below
FAN_LATCH_MIN_PWM=150 # interlock pwm when a cap's pwm is unusable (0); a usable cap, even below this, wins as in json_curve
# Policy (2026-12-05): 94-96 °C in a game is normal and the rpm cap (6000) holds there; above 96 °C
# 6500 rpm is accepted (boost); only about 99 °C gets the full 7000 rpm (emergency). Every release is NARROW
# (1 °C), so a spike never pins the fans for a session; FAN_TIER_MIN_S stops on/off flapping instead.
FAN_BOOST_C=97         # boost: the median of any fan's own sensor this hot ...
FAN_BOOST_HOLD_S=6     # ... for this long -> every fan at least at the pwm of FAN_BOOST_RPM, over the rpm cap
FAN_BOOST_RELEASE_C=96 # released below this, once FAN_TIER_MIN_S have passed
FAN_BOOST_RPM=6500
FAN_TIER_MIN_S=20      # a boost or emergency step lasts at least this long
FAN_EMERGENCY_C=99     # emergency: the median of any fan's sensor this hot ...
FAN_EMERGENCY_HOLD_S=6 # ... for this long -> every fan to 255, cap or not ...
FAN_EMERGENCY_RELEASE_C=98 # ... released below this, once FAN_TIER_MIN_S have passed
# Idle rule: while CPU and dGPU usage are both low the fans never go above a quiet pwm,
# unless their sensor is hot. Usage = mean of the last 5 ticks (~10 s).
FAN_IDLE_USAGE_PCT=20 # idle only below this CPU usage and dGPU utilization (20 logical CPUs: 4 busy threads are not idle)
FAN_IDLE_CAP_PWM=110  # idle pwm ceiling (~4100 rpm on this laptop)
FAN_IDLE_SAMPLES=5    # usage readings averaged (FAN_TICK_S apart)
FAN_IDLE_RELEASE_C=90 # the idle cap is also released when the mean temperature reaches this
FC_RELOAD_S=30        # re-read the user curves (app edits, gaming cap) like the old loop
FC_PROFILE=""         # profile whose user curves are cached in FC_CURVE
FC_LOADED_AT=0
FC_HOT_LATCH=0
FC_EMERGENCY=0        # 1 = emergency step latched (logged on and off)
FC_EMERGENCY_SINCE="" # instant the median first reached FAN_EMERGENCY_C
FC_EMERGENCY_ON_AT=0  # instant the emergency step latched
FC_BOOST=0            # 1 = boost step latched (logged on and off)
FC_BOOST_SINCE=""     # instant the median first reached FAN_BOOST_C
FC_BOOST_ON_AT=0      # instant the boost step latched
FC_GPU_LOST=0         # 1 = dGPU temperature unreadable (logged once)
FC_HANDBACK_FAILED=0  # 1 = shaped curves could not be written (logged once)
FC_FALLBACK=0         # 1 = handed back to firmware (logged once)
FC_HOT_SINCE=""
FC_FAST_SINCE=""      # instant no hot fan was slow any more while latched
FC_IDLE=0             # 1 = idle cap active (logged on every change)
FC_STAT_PREV=""       # "<total> <idle>" jiffies of the previous tick
FC_USAGE=()           # last CPU busy % readings
declare -A FC_CURVE=() FC_LAST=() FC_LOWER_SINCE=() FC_CAP=() FC_CAP_RPM=() FC_BOOST_PWM=()
# Last 3 readings per sensor: the emergency and boost steps use their median (one reading, an
# idle spike to 87-98 °C seen live, must not send every fan to 255). The interlock and the
# hot bypass of the idle cap use the instantaneous value.
FC_CPU_TEMPS=() FC_GPU_TEMPS=()
# Last FAN_SMOOTH_SAMPLES readings per own sensor: their integer mean is the control temperature.
FC_CPU_WIN=() FC_GPU_WIN=()
FC_MEAN=0

write_flat() {   # <fan> <pwm 0-255>: the same pwm on all 8 points, curve enabled
    local fan="$1" pwm="$2" point
    for point in 1 2 3 4 5 6 7 8; do
        printf '%s\n' "$pwm" > "$CURVE_HWMON/pwm${fan}_auto_point${point}_pwm" || return 1
    done
    printf '1\n' > "$CURVE_HWMON/pwm${fan}_enable" 2>/dev/null && return 0
    sleep "${CURVE_RETRY_S:-0.5}"
    printf '1\n' > "$CURVE_HWMON/pwm${fan}_enable"
}

load_fan_curves() {   # <profile> <now>: cache each fan's user curve as "t1 p1 ... t8 p8"
    local fan def i json
    local -a ts ps
    FC_CURVE=() FC_CAP=() FC_CAP_RPM=() FC_BOOST_PWM=()
    json="$(find_curves_json || true)"
    for fan in $(seq 1 "$MAX_FAN_ID"); do
        [[ -w "$CURVE_HWMON/pwm${fan}_auto_point1_pwm" ]] || continue
        def="$(curve_for "$1" "$fan" "$json")" || continue
        read -r -a ts <<< "${def%%|*}"
        read -r -a ps <<< "${def##*|}"
        (( ${#ts[@]} == 8 && ${#ps[@]} == 8 )) || continue
        FC_CURVE[$fan]=""
        for i in 0 1 2 3 4 5 6 7; do FC_CURVE[$fan]+="${ts[$i]} ${ps[$i]} "; done
        FC_CAP[$fan]="$(cap_pwm_for "$1" "$fan" "$json" || true)"   # "" = no cap: interlock uses 255
        FC_CAP_RPM[$fan]="$(cap_pwm_for "$1" "$fan" "$json" caprpm || true)"
        # shortcut: no readable fan-curves.json -> no boost pwm (the 99 °C emergency still covers it); one python call per fan every 30 s
        FC_BOOST_PWM[$fan]="$(cap_pwm_for "$1" "$fan" "$json" boost || true)"
    done
    FC_PROFILE="$1"
    FC_LOADED_AT="${2:-0}"
}

reset_fan_tiers() {   # a profile change or a lost sensor: both steps start over (a fresh hold is needed)
    FC_EMERGENCY=0 FC_EMERGENCY_SINCE="" FC_EMERGENCY_ON_AT=0 FC_BOOST=0 FC_BOOST_SINCE="" FC_BOOST_ON_AT=0
}

restore_firmware_curves() {   # <profile> <reason>: shaped curves back, logged once
    local fan
    # CPU sensor lost: the usage and temperature windows no longer describe the machine.
    FC_USAGE=() FC_STAT_PREV="" FC_CPU_WIN=() FC_GPU_WIN=()
    reset_fan_tiers
    (( FC_FALLBACK )) && return 0
    if apply_curves "$1" "$CURVE_HWMON"; then
        log "$2: shaped fan curves back to firmware control (fans run high)"
        FC_LAST=() FC_LOWER_SINCE=()
        FC_HANDBACK_FAILED=0
        FC_FALLBACK=1
        return 0
    fi
    (( FC_HANDBACK_FAILED )) || log "$2 and the shaped curves could not be written: fans to full speed (retrying)"
    FC_HANDBACK_FAILED=1
    for fan in "${!FC_CURVE[@]}"; do write_flat "$fan" 255 && FC_LAST[$fan]=255; done
}

# On exit (stop, restart, crash with a trap) the firmware gets the shaped curve back.
exit_to_firmware() {
    local profile
    IFS= read -r profile < "$PROFILE_FILE" 2>/dev/null || profile=performance
    apply_curves "$profile" "$CURVE_HWMON"
}

fan_sensor_temp() {   # <fan> <cpu °C> <gpu °C>: each fan follows its own sensor
    case "$(fan_key "$1")" in
        cpu) printf '%s\n' "$2" ;;
        # The gpu fan also helps a CPU near its limit (dGPU asleep, CPU-only load).
        gpu) if (( $2 >= FAN_HOT_C - 5 && $2 > $3 )); then printf '%s\n' "$2"; else printf '%s\n' "$3"; fi ;;
        *)   printf '%s\n' "$(( $2 > $3 ? $2 : $3 ))" ;;   # mid and extra fans: the hotter one
    esac
}

fan_usage_sample() {   # appends the CPU busy % since the previous tick; unreadable resets
    local line cpu u n s i io irq sirq st total idle
    if ! IFS= read -r line 2>/dev/null < "${ROG_SYSFS_ROOT:-}/proc/stat"; then
        FC_USAGE=() FC_STAT_PREV=""
        return 1
    fi
    read -r cpu u n s i io irq sirq st _ <<< "$line"
    if [[ "$cpu" != cpu || ! "$u$n$s$i$io$irq$sirq${st:-0}" =~ ^[0-9]+$ ]]; then
        FC_USAGE=() FC_STAT_PREV=""
        return 1
    fi
    total=$((u + n + s + i + io + irq + sirq + ${st:-0})) idle=$((i + io))
    if [[ -n "$FC_STAT_PREV" ]] && (( total > ${FC_STAT_PREV% *} )); then
        FC_USAGE+=("$(( 100 * ((total - ${FC_STAT_PREV% *}) - (idle - ${FC_STAT_PREV#* })) / (total - ${FC_STAT_PREV% *}) ))")
        (( ${#FC_USAGE[@]} <= FAN_IDLE_SAMPLES )) || FC_USAGE=("${FC_USAGE[@]: -FAN_IDLE_SAMPLES}")
    fi
    FC_STAT_PREV="$total $idle"
}

smooth_push() {   # <window array name> <reading>: keeps the last FAN_SMOOTH_SAMPLES, sets FC_MEAN
    local -n win="$1"
    local v sum=0
    win+=("$2")
    (( ${#win[@]} <= FAN_SMOOTH_SAMPLES )) || win=("${win[@]: -FAN_SMOOTH_SAMPLES}")
    for v in "${win[@]}"; do sum=$((sum + v)); done
    FC_MEAN=$((sum / ${#win[@]}))
}

latch_pwm() {   # <fan>: what the interlock writes: the rpm cap as pwm (255 without one; 0 is no cap pwm: the floor)
    local lim="${FC_CAP[$1]:-255}"
    [[ "$lim" =~ ^[0-9]{1,3}$ ]] && lim=$((10#$lim)) || lim=255
    (( lim > 0 )) || lim="$FAN_LATCH_MIN_PWM"
    printf '%s\n' "$lim"
}

slow_rpm_limit() {   # <fan>: below this rpm a hot fan counts as slow: 5000, or 90 % of its cap when that is lower
    local cap="${FC_CAP_RPM[$1]:-}" lim="$FAN_HOT_MIN_RPM"
    [[ "$cap" =~ ^[0-9]{1,5}$ ]] && cap=$((10#$cap)) && (( cap > 0 && cap * 9 / 10 < lim )) && lim=$(( cap * 9 / 10 ))
    printf '%s\n' "$lim"
}

fan_is_idle() {   # <dGPU utilization %|-> ; fail safe: any missing reading is not idle
    local sum=0 v
    [[ "$1" =~ ^[0-9]+$ ]] && (( $1 < FAN_IDLE_USAGE_PCT )) || return 1
    (( ${#FC_USAGE[@]} == FAN_IDLE_SAMPLES )) || return 1
    for v in "${FC_USAGE[@]}"; do sum=$((sum + v)); done
    (( sum < FAN_IDLE_USAGE_PCT * FAN_IDLE_SAMPLES ))
}

fan_tick() {   # <profile>: one control step
    local profile="${1:-}" now pkg asus cpu_t gpu_t gpu_u temp cpu_m gpu_m cpu_c gpu_c fan want last p1 p8 en rpm slow gpu_out was_idle
    local lim hot_m em_max hot_read bp released=0
    now="${FAN_NOW:-$(date +%s)}"
    # PPD not up yet, SIGHUP or calibration end: the firmware profile is still known.
    [[ -n "$profile" ]] || IFS= read -r profile < "$PROFILE_FILE" 2>/dev/null || profile=""
    case "$profile" in performance|balanced|quiet) ;; *) return 0 ;; esac
    if calibration_running; then
        FC_USAGE=() FC_STAT_PREV=""   # a long pause: the old window would be stale
        return 0
    fi
    if [[ "$FC_PROFILE" != "$profile" ]]; then
        FC_LAST=() FC_LOWER_SINCE=() FC_CPU_WIN=() FC_GPU_WIN=()
        reset_fan_tiers
        load_fan_curves "$profile" "$now"
    elif (( now - FC_LOADED_AT >= FC_RELOAD_S )); then
        load_fan_curves "$profile" "$now"
    fi
    if ! pkg="$(hwmon_by_name coretemp "${ROG_SYSFS_ROOT:-}")" \
        || ! IFS= read -r cpu_t < "$pkg/temp1_input" 2>/dev/null || [[ ! "$cpu_t" =~ ^[0-9]+$ ]] \
        || (( cpu_t < 20000 )); then
        restore_firmware_curves "$profile" "CPU temperature unreadable"
        return 1
    fi
    (( FC_FALLBACK )) && log "CPU temperature readable again: software fan control resumed"
    FC_FALLBACK=0
    cpu_t=$((cpu_t / 1000))
    if gpu_out="$(gpu_temp_util)"; then
        gpu_t="${gpu_out%% *}" gpu_u="${gpu_out##* }"
        (( FC_GPU_LOST )) && log "GPU temperature readable again"
        FC_GPU_LOST=0
    else
        gpu_t=100 gpu_u="-"   # dGPU unreadable: top of the curve (loud, never too quiet)
        (( FC_GPU_LOST )) || log "GPU temperature unreadable: fans follow the top of the curve"
        FC_GPU_LOST=1
    fi
    temp=$(( cpu_t > gpu_t ? cpu_t : gpu_t ))
    was_idle="$FC_IDLE"
    fan_usage_sample || true
    if fan_is_idle "$gpu_u"; then FC_IDLE=1; else FC_IDLE=0; fi
    if [[ "$was_idle" != "$FC_IDLE" ]]; then
        (( FC_IDLE )) && log "Idle fan cap on: CPU and GPU usage under ${FAN_IDLE_USAGE_PCT} %, fans limited to pwm ${FAN_IDLE_CAP_PWM} (until ${FAN_HOT_C} °C, or a mean of ${FAN_IDLE_RELEASE_C} °C)" \
            || log "Idle fan cap off: usage is no longer low, fans follow the full curve"
    fi
    FC_CPU_TEMPS+=("$cpu_t") FC_GPU_TEMPS+=("$gpu_t")
    (( ${#FC_CPU_TEMPS[@]} <= 3 )) || FC_CPU_TEMPS=("${FC_CPU_TEMPS[@]: -3}")
    (( ${#FC_GPU_TEMPS[@]} <= 3 )) || FC_GPU_TEMPS=("${FC_GPU_TEMPS[@]: -3}")
    smooth_push FC_CPU_WIN "$cpu_t"; cpu_c="$FC_MEAN"
    if (( FC_GPU_LOST )); then
        FC_GPU_WIN=() FC_GPU_TEMPS=() gpu_c=100   # no reading: the top of the curve at once; the 100 stand-in never reaches a median
    else
        smooth_push FC_GPU_WIN "$gpu_t"; gpu_c="$FC_MEAN"
    fi
    cpu_m="$(printf '%s\n' "${FC_CPU_TEMPS[@]}" | sort -n | awk '{a[NR]=$1} END{print a[int((NR+1)/2)]}')"
    gpu_m="$(printf '%s\n' "${FC_GPU_TEMPS[@]}" | sort -n | awk '{a[NR]=$1} END{print a[int((NR+1)/2)]}')"
    # Boost step: the median of any fan's own sensor at FAN_BOOST_C or more for FAN_BOOST_HOLD_S -> every fan
    # at least at the pwm of FAN_BOOST_RPM (over the rpm cap). Emergency step: FAN_EMERGENCY_C for
    # FAN_EMERGENCY_HOLD_S -> every fan to 255, cap or not. Each step lasts at least FAN_TIER_MIN_S and is
    # released by a narrow margin below its own threshold; the emergency also meets every boost condition.
    em_max=0
    for fan in "${!FC_CURVE[@]}"; do
        # an unreadable dGPU is reported as 100 °C (top of the curve): that is not an emergency
        hot_m="$(fan_sensor_temp "$fan" "$cpu_m" "$(( FC_GPU_LOST ? 0 : gpu_m ))")"
        (( hot_m > em_max )) && em_max="$hot_m"
    done
    if (( FC_EMERGENCY )); then
        if (( em_max < FAN_EMERGENCY_RELEASE_C && now - FC_EMERGENCY_ON_AT >= FAN_TIER_MIN_S )); then
            FC_EMERGENCY=0 FC_EMERGENCY_SINCE="" released=1
            log "Emergency fan step off: ${em_max} °C, fans follow the curve again"
        fi
    elif (( em_max >= FAN_EMERGENCY_C )); then
        [[ -n "$FC_EMERGENCY_SINCE" ]] || FC_EMERGENCY_SINCE="$now"
        if (( now - FC_EMERGENCY_SINCE >= FAN_EMERGENCY_HOLD_S )); then
            FC_EMERGENCY=1 FC_EMERGENCY_ON_AT="$now"
            log "Emergency fan step on: ${em_max} °C for ${FAN_EMERGENCY_HOLD_S} s, every fan to 255 (rpm cap ignored)"
        fi
    else
        FC_EMERGENCY_SINCE=""
    fi
    if (( FC_BOOST )); then
        if (( em_max < FAN_BOOST_RELEASE_C && now - FC_BOOST_ON_AT >= FAN_TIER_MIN_S )); then
            FC_BOOST=0 FC_BOOST_SINCE="" released=1
            log "Boost fan step off: ${em_max} °C, fans follow the curve again"
        fi
    elif (( em_max >= FAN_BOOST_C )); then
        [[ -n "$FC_BOOST_SINCE" ]] || FC_BOOST_SINCE="$now"
        if (( now - FC_BOOST_SINCE >= FAN_BOOST_HOLD_S )); then
            FC_BOOST=1 FC_BOOST_ON_AT="$now"
            log "Boost fan step on: ${em_max} °C for ${FAN_BOOST_HOLD_S} s, every fan at least at its ${FAN_BOOST_RPM} rpm pwm (rpm cap overridden)"
        fi
    else
        FC_BOOST_SINCE=""
    fi
    # Interlock against today's failure: a fan whose own sensor is hot stays slow (or its
    # rpm is unreadable) -> every fan up to its rpm cap, latched until 5 °C below the threshold
    # (readable sensors only) or until no hot fan has been slow for FAN_LATCH_FAST_S.
    rpm="" slow=""
    asus="$(hwmon_by_name asus "${ROG_SYSFS_ROOT:-}")" || asus=""
    for fan in "${!FC_CURVE[@]}"; do
        # latched: every fan counts, each is commanded its cap pwm, so a slow one is not responding
        (( FC_HOT_LATCH )) || (( $(fan_sensor_temp "$fan" "$cpu_t" "$gpu_t") >= FAN_HOT_C )) || continue
        rpm=""
        [[ -n "$asus" ]] && { IFS= read -r rpm < "$asus/fan${fan}_input"; } 2>/dev/null
        [[ "$rpm" =~ ^[0-9]+$ ]] && (( rpm >= $(slow_rpm_limit "$fan") )) && continue
        slow="$fan"
        break
    done
    if (( FC_HOT_LATCH )); then
        hot_read=$(( FC_GPU_LOST ? cpu_t : temp ))   # the 100 °C stand-in must not hold the latch
        if [[ -z "$slow" ]]; then [[ -n "$FC_FAST_SINCE" ]] || FC_FAST_SINCE="$now"; else FC_FAST_SINCE=""; fi
        if (( hot_read < FAN_HOT_C - 5 )) || { [[ -n "$FC_FAST_SINCE" ]] && (( now - FC_FAST_SINCE >= FAN_LATCH_FAST_S )); }; then
            FC_HOT_LATCH=0 FC_FAST_SINCE=""
            log "Interlock released at ${hot_read} °C: fans follow the curve again"
        fi
    elif [[ -n "$slow" ]]; then
        [[ -n "$FC_HOT_SINCE" ]] || FC_HOT_SINCE="$now"
        if (( now - FC_HOT_SINCE >= FAN_HOT_HOLD_S )); then
            FC_HOT_LATCH=1 FC_FAST_SINCE=""
            log "${temp} °C with the $(fan_key "$slow") fan at ${rpm:-?} rpm for ${FAN_HOT_HOLD_S} s: interlock: each fan raised to its cap pwm (this fan: pwm $(latch_pwm "$slow"), 255 without a cap) until $((FAN_HOT_C - 5)) °C or ${FAN_LATCH_FAST_S} s without a slow fan"
        fi
    else
        FC_HOT_SINCE=""
    fi
    (( FC_HOT_LATCH )) && FC_HOT_SINCE=""
    for fan in "${!FC_CURVE[@]}"; do
        want="$(interp_pwm "${FC_CURVE[$fan]}" "$(fan_sensor_temp "$fan" "$cpu_c" "$gpu_c")")" || continue
        # The idle cap yields to an instantaneous reading >= FAN_HOT_C or to a mean >= FAN_IDLE_RELEASE_C.
        if (( FC_IDLE && want > FAN_IDLE_CAP_PWM )) \
            && (( $(fan_sensor_temp "$fan" "$cpu_t" "$gpu_t") < FAN_HOT_C )) \
            && (( $(fan_sensor_temp "$fan" "$cpu_c" "$gpu_c") < FAN_IDLE_RELEASE_C )); then
            want="$FAN_IDLE_CAP_PWM"
        fi
        # Interlock: never below the curve value (see latch_pwm).
        if (( FC_HOT_LATCH )); then
            lim="$(latch_pwm "$fan")"
            (( want >= lim )) || want="$lim"
        fi
        # Boost only raises: the curve, the idle cap and the latch keep whatever is higher.
        if (( FC_BOOST )); then
            bp="${FC_BOOST_PWM[$fan]:-}"
            [[ "$bp" =~ ^[0-9]{1,3}$ ]] && (( 10#$bp > want && 10#$bp <= 255 )) && want=$((10#$bp))
        fi
        (( FC_EMERGENCY )) && want=255
        last="${FC_LAST[$fan]:-}"
        # A step that just ended already lasted FAN_TIER_MIN_S: the drop to the curve is not held again.
        if (( ! released )) && [[ -n "$last" ]] && (( want < last )); then
            [[ -n "${FC_LOWER_SINCE[$fan]:-}" ]] || FC_LOWER_SINCE[$fan]="$now"
            (( now - FC_LOWER_SINCE[$fan] >= FAN_DOWN_HOLD_S )) || want="$last"
        else
            unset 'FC_LOWER_SINCE[$fan]'
        fi
        # asusd rewrites the curves on profile changes: check what the hardware holds.
        IFS= read -r p1 < "$CURVE_HWMON/pwm${fan}_auto_point1_pwm" || p1=""
        IFS= read -r p8 < "$CURVE_HWMON/pwm${fan}_auto_point8_pwm" || p8=""
        IFS= read -r en < "$CURVE_HWMON/pwm${fan}_enable" || en=""
        [[ "$want" == "$last" && "$p1" == "$want" && "$p8" == "$want" && "$en" == 1 ]] && continue
        write_flat "$fan" "$want" || continue
        [[ "$want" == "$last" ]] || unset 'FC_LOWER_SINCE[$fan]'
        FC_LAST[$fan]="$want"
    done
}

sync_once() {
    local ppd_profile
    local target
    local current
    local profile_changed=0

    # Calibración en curso: no tocar las curvas (calibrate-fans.sh las fija).
    calibration_running && return 0
    if [[ -e "$CALIB_MARKER" || -L "$CALIB_MARKER" ]]; then
        # Marcador huérfano (calibrate-fans.sh murió sin limpiar, p. ej. SIGKILL):
        # los ventiladores pueden haber quedado a PWM fijo => forzar re-aplicar.
        rm -f -- "$CALIB_MARKER"
        LAST_PROFILE=""
        log "Stale calibration marker removed: restoring fan curves"
    fi

    ppd_profile="$(get_ppd_profile)"
    case "$ppd_profile" in
        power-saver) target="quiet" ;;
        balanced) target="balanced" ;;
        performance) target="performance" ;;
        *) return 1 ;;
    esac

    IFS= read -r current < "$PROFILE_FILE" || return 1
    if [[ "$current" != "$target" ]]; then
        printf '%s\n' "$target" > "$PROFILE_FILE"
        sleep 0.3
        profile_changed=1
        log "Mapped PPD $ppd_profile to ASUS $target"
    fi

    sync_power "$target"

    # Profile change, SIGHUP or calibration end: the next fan tick reloads this profile's
    # user curves and writes them (software control, see fan_tick).
    if [[ "$profile_changed" -eq 1 || "${LAST_PROFILE:-}" != "$target" ]]; then
        FC_PROFILE=""
        POWER_LAST_TRY=0
    fi

    LAST_PROFILE="$target"
}

# Importable desde tests (`source`): solo definiciones, sin bucle ni lecturas de /sys.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

# --defaults <perfil>: imprime las curvas por defecto como JSON (sin root).
# La app lo usa para mostrar la misma base que aplicaría el servicio.
if [[ "${1:-}" == "--defaults" ]]; then
    profile="${2:-performance}"
    out="{"
    sep=""
    for key in cpu gpu mid; do
        def="$(default_curve_for "$profile" "$key")" || continue
        temps="${def%%|*}"
        pwms="${def##*|}"
        out+="$sep\"$key\":{\"temps\":[${temps// /,}],\"pwms\":[${pwms// /,}]}"
        sep=","
    done
    printf '%s}\n' "$out"
    exit 0
fi

CURVE_HWMON="$(get_curve_hwmon)"

# --restore: shaped curves back to the firmware (ExecStopPost: also after a SIGKILL).
if [[ "${1:-}" == "--restore" ]]; then
    exit_to_firmware
    exit $?
fi

if [[ "${1:-}" == "--once" ]]; then
    sync_once
    exit $?
fi

# SIGHUP fuerza re-aplicar (la app lo manda tras guardar el JSON, sin reiniciar).
REAPPLY=0
trap 'REAPPLY=1' HUP

LAST_PROFILE=""
LAST_POWER_PROFILE=""
trap exit_to_firmware EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
while true; do
    if [[ "$REAPPLY" -eq 1 ]]; then
        LAST_PROFILE=""
        REAPPLY=0
    fi
    fan_tick "$LAST_PROFILE" || true   # first: a slow D-Bus or power call must not delay it
    sync_once || true
    sleep "$FAN_TICK_S"
done
