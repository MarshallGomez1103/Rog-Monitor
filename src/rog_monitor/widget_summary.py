"""Small, stable summary of a snapshot for widgets (Plasma, panels, scripts).

`rog-monitor --json-summary` prints this dict instead of the full snapshot (~14 KB):
the packaging/plasma plasmoid reads it every few seconds and does not need to know the
internal shape of the snapshot. Pure function: does not read /sys, clocks or config.

Shape (schema 1; adding keys does not break it, removing/renaming does):
    {"schema": 1, "version": str|None, "ts": float|None,
     "cpu": {"temp": float|None, "usage": float|None, "level": LEVEL},
     "gpu": {"name": str|None, "temp": float|None, "usage": float|None, "level": LEVEL},
     "profile": str|None}
LEVEL is "na" (no data), "ok", "hot" (>= 2nd temp_colors threshold) or "crit" (>= 3rd),
the same scale the app uses to paint amber/red.
"""

import math

SUMMARY_SCHEMA = 1
_DEFAULT_LIMITS = {"cpu": (70, 85, 92), "gpu": (60, 75, 83)}


def _num(value):
    """Finite number or None (bool does not count as a number)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return round(float(value), 1) if math.isfinite(value) else None


def _limits(raw, key):
    vals = raw.get(key) if isinstance(raw, dict) else None
    if isinstance(vals, (list, tuple)) and len(vals) >= 3 and all(_num(v) is not None for v in vals[:3]):
        return tuple(float(v) for v in vals[:3])
    return _DEFAULT_LIMITS[key]


def level(temp, limits):
    """'na' | 'ok' | 'hot' | 'crit' according to the thresholds [green<, yellow<, orange<]."""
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
    # Same as the app's bar: power-profiles-daemon wins; 'quiet' = power-saver.
    # If ppd does not answer, the kernel platform_profile (asus_profile) as a fallback.
    for key in ("ppd_profile", "asus_profile"):
        value = snapshot.get(key)
        if isinstance(value, str) and value.strip():
            value = value.strip()
            return "power-saver" if value == "quiet" else value
    return None


def summarize(snapshot) -> dict:
    """Schema-1 snapshot (dict) -> summary for widgets. Tolerates missing or null keys."""
    snap = snapshot if isinstance(snapshot, dict) else {}
    cpu = snap.get("cpu") if isinstance(snap.get("cpu"), dict) else {}
    gpu = snap.get("gpu") if isinstance(snap.get("gpu"), dict) else {}
    active = gpu.get("active") if isinstance(gpu.get("active"), dict) else {}
    limits = snap.get("limits")

    # The app uses cpu.avg for the temperature; package as a fallback (some machines only expose that one).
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
