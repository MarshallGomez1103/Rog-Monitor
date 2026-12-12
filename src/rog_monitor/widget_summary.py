"""Resumen pequeño y estable de un snapshot para widgets (Plasma, paneles, scripts).

`rog-monitor --json-summary` imprime este dict en vez del snapshot completo (~14 KB):
el plasmoide de packaging/plasma lo lee cada pocos segundos y no tiene que conocer la
forma interna del snapshot. Función pura: no lee /sys, relojes ni configuración.

Forma (schema 1; añadir claves no rompe, quitar/renombrar sí):
    {"schema": 1, "version": str|None, "ts": float|None,
     "cpu": {"temp": float|None, "usage": float|None, "level": LEVEL},
     "gpu": {"name": str|None, "temp": float|None, "usage": float|None, "level": LEVEL},
     "profile": str|None}
LEVEL es "na" (sin dato), "ok", "hot" (>= 2º umbral de temp_colors) o "crit" (>= 3º),
la misma escala que la app usa para pintar ámbar/rojo.
"""

import math

SUMMARY_SCHEMA = 1
_DEFAULT_LIMITS = {"cpu": (70, 85, 92), "gpu": (60, 75, 83)}


def _num(value):
    """Número finito o None (bool no cuenta como número)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return round(float(value), 1) if math.isfinite(value) else None


def _limits(raw, key):
    vals = raw.get(key) if isinstance(raw, dict) else None
    if isinstance(vals, (list, tuple)) and len(vals) >= 3 and all(_num(v) is not None for v in vals[:3]):
        return tuple(float(v) for v in vals[:3])
    return _DEFAULT_LIMITS[key]


def level(temp, limits):
    """'na' | 'ok' | 'hot' | 'crit' según los umbrales [verde<, amarillo<, naranja<]."""
    t = _num(temp)
    if t is None:
        return "na"
    _lo, mid, hi = limits
    if t >= hi:
        return "crit"
    if t >= mid:
        return "hot"
    return "ok"


def _profile(snapshot):
    # Igual que la barra de la app: power-profiles-daemon manda; 'quiet' = power-saver.
    # Si ppd no responde, platform_profile del kernel (asus_profile) como respaldo.
    for key in ("ppd_profile", "asus_profile"):
        value = snapshot.get(key)
        if isinstance(value, str) and value.strip():
            value = value.strip()
            return "power-saver" if value == "quiet" else value
    return None


def summarize(snapshot) -> dict:
    """Snapshot schema-1 (dict) -> resumen para widgets. Tolera claves ausentes o nulas."""
    snap = snapshot if isinstance(snapshot, dict) else {}
    cpu = snap.get("cpu") if isinstance(snap.get("cpu"), dict) else {}
    gpu = snap.get("gpu") if isinstance(snap.get("gpu"), dict) else {}
    active = gpu.get("active") if isinstance(gpu.get("active"), dict) else {}
    limits = snap.get("limits")

    # La app usa cpu.avg para la temperatura; package como respaldo (algunos equipos solo lo exponen).
    cpu_temp = _num(cpu.get("avg"))
    if cpu_temp is None:
        cpu_temp = _num(cpu.get("package"))
    gpu_temp = _num(active.get("temp"))
    name = active.get("name")
    version = snap.get("version")
    ts = _num(snap.get("ts"))
    return {
        "schema": SUMMARY_SCHEMA,
        "version": version if isinstance(version, str) else None,
        "ts": round(float(snap["ts"]), 3) if ts is not None else None,
        "cpu": {
            "temp": cpu_temp,
            "usage": _num(cpu.get("usage")),
            "level": level(cpu_temp, _limits(limits, "cpu")),
        },
        "gpu": {
            "name": name if isinstance(name, str) and name else None,
            "temp": gpu_temp,
            "usage": _num(active.get("util")),
            "level": level(gpu_temp, _limits(limits, "gpu")),
        },
        "profile": _profile(snap),
    }
