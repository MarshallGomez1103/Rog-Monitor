"""Profundidad de discos sin root: temperatura de TODOS los discos, TRIM y autopruebas SMART.

- Temperatura: NVMe por hwmon (controlador), SATA por el módulo drivetemp (hwmon bajo el
  dispositivo SCSI) y, si no hay sensor, la temperatura de la caché SMART con su edad.
- TRIM: `systemctl show fstrim.timer` (sin root) para el último/próximo TRIM periódico y la
  opción de montaje `discard` para el TRIM continuo. Cacheado 10 min.
- Autoprueba SMART: se normaliza lo que la app de escritorio guardó en la caché SMART
  (desktop/smart.js selfTest); lanzar una autoprueba exige root y NO se hace aquí.
"""

import glob
import os
import re
import shutil
import subprocess
import time

TRIM_TTL_S = 600         # TRIM como mucho cada 10 minutos (systemctl + /proc/mounts)
HWMON_RESCAN_S = 60      # rutas hwmon por disco: se redescubren cada minuto (hotplug)
_MAX_TOOL_OUTPUT = 65536
_MAX_STR = 80

TRIM_PROPS = ("LastTriggerUSec", "NextElapseUSecRealtime", "ActiveState", "LoadState",
              "UnitFileState")
TRIM_SOURCE = ("systemctl show fstrim.timer -p LastTriggerUSec -p NextElapseUSecRealtime "
               "-p ActiveState")


def run_tool(argv: list[str], timeout: float = 3.0) -> str | None:
    """stdout de una herramienta del sistema (sin shell, sin stdin, LC_ALL=C) o None si
    falta, falla, tarda demasiado o devuelve código distinto de 0."""
    if not shutil.which(argv[0]):
        return None
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL, env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout[:_MAX_TOOL_OUTPUT]


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _short(v):
    return v.strip()[:_MAX_STR] or None if isinstance(v, str) else None


# ---------------------------------------------------------------------------
# Autoprueba SMART (caché escrita por desktop/smart.js)
# ---------------------------------------------------------------------------
def normalize_self_test(raw, power_on_hours=None) -> dict | None:
    """Valida la clave `self_test` de una entrada de la caché SMART.

    None = el JSON de smartctl no traía registro de autopruebas (desconocido, p. ej. caché
    vieja o smartctl sin soporte). {"count": 0, "last": None} = registro vacío (ninguna).
    hours_ago son horas ENCENDIDO desde la prueba (no horas de reloj: el disco no cuenta
    el tiempo apagado), calculadas con las horas actuales de la misma lectura."""
    if not isinstance(raw, dict):
        return None
    count = raw.get("count")
    out = {
        "count": count if type(count) is int and count >= 0 else None,
        "in_progress": raw.get("in_progress") is True,
        "remaining_percent": _num(raw.get("remaining_percent")),
        "last": None,
    }
    last = raw.get("last")
    if isinstance(last, dict):
        passed = last.get("passed")
        hours = _num(last.get("power_on_hours"))
        ago = None
        if hours is not None and _num(power_on_hours) is not None and power_on_hours >= hours:
            ago = power_on_hours - hours
        out["last"] = {
            "type": _short(last.get("type")),
            "result": _short(last.get("result")),
            "passed": passed if isinstance(passed, bool) else None,
            "power_on_hours": hours,
            "hours_ago": ago,
        }
    return out


# ---------------------------------------------------------------------------
# Temperatura por disco
# ---------------------------------------------------------------------------
def _read_milli(path: str) -> float | None:
    try:
        with open(path) as fh:
            raw = int(fh.read().strip())
    except (OSError, ValueError):
        return None
    c = raw / 1000
    return c if -40 <= c <= 150 else None  # fuera de rango = sensor roto, no un dato


def _hwmon_for(dev: str, sys_root: str) -> tuple[str, str] | None:
    """(ruta temp1_input, nombre del chip) bajo el dispositivo del disco, o None.
    NVMe: block/nvme0n1/device (controlador) /hwmonN. SATA con drivetemp:
    block/sda/device (SCSI) /hwmon/hwmonN."""
    base = f"{sys_root}/block/{dev}/device"
    for pattern in (f"{base}/hwmon*/temp1_input", f"{base}/hwmon/hwmon*/temp1_input"):
        for path in sorted(glob.glob(pattern)):
            try:
                with open(os.path.join(os.path.dirname(path), "name")) as fh:
                    name = fh.read().strip()
            except OSError:
                name = ""
            return path, name or "hwmon"
    return None


class DiskTemps:
    """Temperatura de cada disco completo con su fuente. Las rutas hwmon se cachean
    HWMON_RESCAN_S; el valor se lee en cada llamada (un archivo pequeño por disco)."""

    def __init__(self, sys_root: str = "/sys", clock=time.monotonic):
        self.sys = sys_root
        self.clock = clock
        self._paths: dict[str, tuple | None] = {}
        self._scan_at = -1e9

    def _path(self, dev: str):
        now = self.clock()
        if now - self._scan_at > HWMON_RESCAN_S:
            self._paths, self._scan_at = {}, now
        if dev not in self._paths:
            self._paths[dev] = _hwmon_for(dev, self.sys)
        return self._paths[dev]

    def info(self, dev: str, ctrl_temps: dict | None = None, smart_cached: dict | None = None) -> dict:
        """{c, source, path, age_s}. source: "hwmon" (NVMe), "drivetemp" (SATA),
        "smart_cache" (último SMART leído por la app, con su edad) o None (sin dato)."""
        found = self._path(dev)
        if found:
            c = _read_milli(found[0])
            if c is not None:
                source = "drivetemp" if found[1] == "drivetemp" else "hwmon"
                return {"c": round(c, 1), "source": source, "path": found[0], "age_s": None}
        m = re.match(r"(nvme\d+)n\d+$", dev)
        if m and ctrl_temps and ctrl_temps.get(m.group(1)) is not None:
            # NVMe multipath: el hwmon cuelga del controlador, ya leído por hwmon.scan()
            return {"c": ctrl_temps[m.group(1)], "source": "hwmon",
                    "path": f"/sys/class/nvme/{m.group(1)}/hwmon*/temp1_input", "age_s": None}
        if isinstance(smart_cached, dict) and smart_cached.get("temp_c") is not None:
            return {"c": smart_cached["temp_c"], "source": "smart_cache",
                    "path": None, "age_s": smart_cached.get("age_s")}
        return {"c": None, "source": None, "path": None, "age_s": None}


# ---------------------------------------------------------------------------
# TRIM
# ---------------------------------------------------------------------------
def _parse_show(text: str) -> dict[str, str]:
    out = {}
    for line in (text or "").splitlines():
        key, sep, value = line.partition("=")
        if sep and key in TRIM_PROPS:
            out[key] = value.strip()
    return out


def _stamp(raw: str | None) -> tuple[int | None, str | None]:
    """(epoch, texto). `--timestamp=unix` da "@1765090801"; systemd viejo da texto
    localizado (se conserva tal cual, sin adivinar la zona). Vacío/"n/a"/0 = nunca."""
    if not raw or raw in ("n/a", "0"):
        return None, None
    m = re.fullmatch(r"@(\d+)", raw)
    if m:
        value = int(m.group(1))
        return (value or None), None
    return None, raw[:_MAX_STR]


def _has_systemd(root: str = "/") -> bool:
    return os.path.isdir(os.path.join(root, "run/systemd/system")) and shutil.which("systemctl") is not None


def read_trim_timer(runner=run_tool, has_systemd=None) -> dict:
    """Estado de fstrim.timer sin root. reason: None | no_systemd | not_found | error."""
    base = {"available": False, "reason": None, "active_state": None, "unit_file_state": None,
            "last_epoch": None, "next_epoch": None, "last_raw": None, "next_raw": None,
            "source": TRIM_SOURCE}
    if has_systemd is None:
        has_systemd = _has_systemd
    if not (has_systemd() if callable(has_systemd) else has_systemd):
        return {**base, "reason": "no_systemd"}
    props = [arg for p in TRIM_PROPS for arg in ("-p", p)]
    out = runner(["systemctl", "show", "fstrim.timer", "--timestamp=unix", *props])
    if out is None:  # systemd < 248 no conoce --timestamp: repetir sin él
        out = runner(["systemctl", "show", "fstrim.timer", *props])
    values = _parse_show(out)
    if not values:
        return {**base, "reason": "error"}
    if values.get("LoadState") == "not-found":
        return {**base, "reason": "not_found"}
    last, last_raw = _stamp(values.get("LastTriggerUSec"))
    nxt, next_raw = _stamp(values.get("NextElapseUSecRealtime"))
    return {**base, "available": True,
            "active_state": _short(values.get("ActiveState")),
            "unit_file_state": _short(values.get("UnitFileState")),
            "last_epoch": last, "next_epoch": nxt, "last_raw": last_raw, "next_raw": next_raw}


_DISCARD = re.compile(r"(?:^|,)(discard(?:=[a-z]+)?)(?:,|$)")


def continuous_trim(proc_root: str = "/proc", sys_root: str = "/sys",
                    real_fs=None, resolve=None) -> list[dict]:
    """Montajes reales con TRIM continuo (opción discard o discard=async de btrfs)."""
    from .sysinfo import SysReader, _block_device_for_mount, _unescape_mount
    real_fs = real_fs or SysReader.REAL_FS
    resolve = resolve or _block_device_for_mount
    out, seen = [], set()
    try:
        with open(f"{proc_root}/mounts") as fh:
            lines = fh.readlines()
    except OSError:
        return out
    for line in lines:
        parts = line.split()
        if len(parts) < 4 or parts[2] not in real_fs or not parts[0].startswith("/dev/"):
            continue
        m = _DISCARD.search(parts[3])
        if not m:
            continue
        dev = resolve(parts[0], sys_root)
        mount = _unescape_mount(parts[1])
        if (dev, mount) in seen:
            continue
        seen.add((dev, mount))
        out.append({"mount": mount, "device": dev, "option": m.group(1)})
    return out[:16]


class TrimReader:
    """TRIM periódico + continuo con TTL (TRIM_TTL_S). El reloj y el lanzador se
    inyectan en los tests."""

    def __init__(self, proc_root="/proc", sys_root="/sys", runner=run_tool, has_systemd=None,
                 clock=time.monotonic, wall=time.time, ttl=TRIM_TTL_S):
        self.proc, self.sys = proc_root, sys_root
        self.runner, self.has_systemd = runner, has_systemd
        self.clock, self.wall, self.ttl = clock, wall, ttl
        self._value, self._at = None, None

    def read(self) -> dict:
        now = self.clock()
        if self._value is None or now - self._at >= self.ttl:
            self._value = {
                "timer": read_trim_timer(self.runner, self.has_systemd),
                "continuous": continuous_trim(self.proc, self.sys),
                "ts_epoch": int(self.wall()),
            }
            self._at = now
        return self._value
