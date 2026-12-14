"""Fan caps from the TUI, written exactly like the desktop app writes them.

The desktop app (desktop/main.js) owns ~/.config/rog-monitor/fan-curves.json and writes
it with ``JSON.stringify(store, null, 2) + "\\n"``. The TUI only changes two things there,
through the same steps as the app's handlers:

- the per-fan RPM cap of one profile (``set-fan-config-multi``: the profile entry becomes
  its saved curves, in fan order, plus ``cap_rpm``; the global ``cap_rpm`` is dropped),
  followed by ONE ``pkexec rog-ctl.sh fans-restart``;
- the Gaming cap (``set-gaming-cap``: ``gaming_cap_rpm``).

The TUI never writes curves: a profile whose curves are not saved yet (the app would
fill in the defaults) is refused, and so is a store the app would not read back the same
way (unreadable JSON, not an object, unexpected cap values). Everything else in the file
is kept byte for byte, including key order, number spelling and non-ASCII text, which is
why this module has its own JSON writer that follows ECMAScript ``JSON.stringify``.
"""

from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path

from .config import CONFIG_DIR, write_atomic

FAN_CURVES_FILE = CONFIG_DIR / "fan-curves.json"
HWMON_ROOT = Path("/sys/class/hwmon")
CAP_MIN = 2000          # the app ignores (drops) any cap below this, per fan and for Gaming
CAP_STEP = 100
CAP_MAX_DEFAULT = 8000  # max of the app's per-fan cap input
GAMING_MAX_DEFAULT = 9000
FAN_PROFILES = ("quiet", "balanced", "performance")
DEFAULT_FAN_KEYS = ("cpu", "gpu", "mid")

# desktop/priv.js validateFanCurve: the same rule, so the TUI refuses what the app refuses
FAN_POINTS, FAN_TEMP_MIN, FAN_TEMP_MAX, FAN_PWM_MAX = 8, 20, 105, 255
FAN_HOT_C, FAN_PWM_FLOOR = 90, 150
_FAN_KEY_RE = re.compile(r"^(cpu|gpu|mid|fan[1-6])$")
_INDEX_KEY_RE = re.compile(r"^(0|[1-9][0-9]*)$")


class StoreError(Exception):
    """The change cannot be made like the app would make it; `code` names why."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


# ---------------------------------------------------------------------------
# ECMAScript JSON.stringify(value, null, 2)
# ---------------------------------------------------------------------------
def js_number(value) -> str:
    """Number::toString of the double JSON.parse would give for `value`."""
    x = float(value)
    if math.isnan(x) or math.isinf(x):
        return "null"
    if x == 0:
        return "0"
    mantissa, _, exp = repr(abs(x)).partition("e")
    whole, _, frac = mantissa.partition(".")
    digits = (whole + frac).lstrip("0")
    point = len(whole) + (int(exp) if exp else 0) - (len(whole + frac) - len(digits))
    digits = digits.rstrip("0")
    k, n = len(digits), point
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        text = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        text = digits[0] + ("." + digits[1:] if k > 1 else "") + ("e+" if e >= 0 else "e-") + str(abs(e))
    return ("-" if x < 0 else "") + text


_ESCAPES = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def js_string(text: str) -> str:
    out = ['"']
    for ch in text:
        code = ord(ch)
        if ch in _ESCAPES:
            out.append(_ESCAPES[ch])
        elif code < 0x20 or 0xD800 <= code <= 0xDFFF:  # lone surrogates: well-formed stringify
            out.append(f"\\u{code:04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _js_keys(obj: dict) -> list:
    """Own-property order of a JS object: array-index keys ascending, then the rest in
    insertion order (JSON.parse inserts in document order; a repeated key keeps its first
    place and its last value, like a Python dict)."""
    index = [k for k in obj if _INDEX_KEY_RE.match(k) and int(k) < 2 ** 32 - 1]
    index.sort(key=int)
    return index + [k for k in obj if k not in set(index)]


def js_stringify(value, indent: str = "  ", _level: int = 0) -> str:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float)):
        return js_number(value)
    if isinstance(value, str):
        return js_string(value)
    pad, inner = indent * _level, indent * (_level + 1)
    if isinstance(value, list):
        if not value:
            return "[]"
        items = [inner + js_stringify(v, indent, _level + 1) for v in value]
        return "[\n" + ",\n".join(items) + "\n" + pad + "]"
    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f"{inner}{js_string(k)}: {js_stringify(value[k], indent, _level + 1)}"
                 for k in _js_keys(value)]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    raise TypeError(f"not JSON: {type(value).__name__}")


def store_text(store: dict) -> str:
    """What the app writes: JSON.stringify(store, null, 2) + "\\n"."""
    return js_stringify(store) + "\n"


# ---------------------------------------------------------------------------
# Reading the store and the machine's fan keys
# ---------------------------------------------------------------------------
def _reject_constant(name):
    raise ValueError(f"not JSON: {name}")


def load_store(path: Path | None = None, missing_ok: bool = False) -> dict:
    """The store as the app's readCurvesStore() sees it. A missing file is {} only when
    `missing_ok`; unreadable or non-object content raises StoreError (the app would
    replace it with {} and lose it, the TUI refuses instead)."""
    path = Path(path or FAN_CURVES_FILE)
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        if missing_ok:
            return {}
        raise StoreError("missing", str(path)) from None
    except OSError as exc:
        raise StoreError("unreadable", str(exc)) from None
    try:
        data = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError) as exc:
        raise StoreError("unreadable", str(exc)) from None
    if data is None and missing_ok:
        return {}
    if not isinstance(data, dict):
        raise StoreError("not_object", type(data).__name__)
    return data


def fan_keys(hwmon_root: Path | None = None) -> list[str]:
    """main.js detectFanKeys(): fans of the asus_custom_fan_curve chip (cpu, gpu, mid,
    fan4...); the classic trio when it cannot be read."""
    found = curve_chip(hwmon_root)
    if found is None:
        return list(DEFAULT_FAN_KEYS)
    keys = [(["cpu", "gpu", "mid"][i - 1] if i <= 3 else f"fan{i}")
            for i in range(1, 7) if (found / f"pwm{i}_auto_point1_pwm").exists()]
    return keys or list(DEFAULT_FAN_KEYS)


def curve_chip(hwmon_root: Path | None = None) -> Path | None:
    """The asus_custom_fan_curve hwmon chip (ASUS fan-curve control), or None."""
    root = Path(hwmon_root or HWMON_ROOT)
    try:
        entries = sorted(os.listdir(root))
    except OSError:
        return None
    for entry in entries:
        try:
            name = (root / entry / "name").read_text().strip()
        except OSError:
            continue
        if name == "asus_custom_fan_curve":
            return root / entry
    return None


# ---------------------------------------------------------------------------
# The app's rules
# ---------------------------------------------------------------------------
def _js_is_int(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) \
        and float(v).is_integer()


def validate_curve(curve) -> str | None:
    """None if `curve` passes desktop/priv.js validateFanCurve, else a short reason."""
    if not isinstance(curve, dict) or not isinstance(curve.get("temps"), list) \
            or not isinstance(curve.get("pwms"), list):
        return "temps/pwms missing"
    temps, pwms = curve["temps"], curve["pwms"]
    if len(temps) != FAN_POINTS or len(pwms) != FAN_POINTS:
        return f"needs {FAN_POINTS} points"
    if not all(_js_is_int(v) for v in temps + pwms):
        return "integers only"
    for i, (t, p) in enumerate(zip(temps, pwms)):
        if t < FAN_TEMP_MIN or t > FAN_TEMP_MAX:
            return f"temperature {js_number(t)} outside {FAN_TEMP_MIN}..{FAN_TEMP_MAX}"
        if i and t <= temps[i - 1]:
            return "temperatures must increase"
        if p < 0 or p > FAN_PWM_MAX:
            return f"PWM {js_number(p)} outside 0..{FAN_PWM_MAX}"
        if (i == FAN_POINTS - 1 or t >= FAN_HOT_C) and p < FAN_PWM_FLOOR:
            return f"PWM at {js_number(t)} C must be >= {FAN_PWM_FLOOR}"
    return None


def js_round(x: float) -> int:
    """Math.round: halves go up (toward +infinity)."""
    return math.floor(x + 0.5)


def _cap_value(raw) -> int | None:
    """Math.round(+raw) >= CAP_MIN for the number types the app writes; None = no cap.
    Anything else in the file (text, lists...) raises: the TUI would not read it the
    same way JavaScript coerces it."""
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise StoreError("bad_cap", repr(raw)[:40])
    if not math.isfinite(raw):
        return None
    value = js_round(raw)
    return value if value >= CAP_MIN else None


def profile_view(store: dict, profile: str, keys: list[str]) -> dict:
    """What get-fan-config shows for `profile`: saved curves of every fan, caps, and
    `missing` (fans without a saved curve: the app would fill in default curves)."""
    profiles = store.get("profiles")
    saved = profiles.get(profile) if isinstance(profiles, dict) else None
    saved = saved if isinstance(saved, dict) else {}
    curves = {k: saved[k] for k in keys if saved.get(k)}
    caps_raw = saved.get("cap_rpm")
    caps = {}
    if isinstance(caps_raw, dict):
        for k in keys:
            value = _cap_value(caps_raw.get(k))
            if value is not None:
                caps[k] = value
    elif caps_raw:
        raise StoreError("bad_cap", "cap_rpm")
    max_rpm = store.get("max_rpm") if isinstance(store.get("max_rpm"), dict) else {}
    return {"curves": curves, "caps": caps, "missing": [k for k in keys if k not in curves],
            "max_rpm": {k: v for k, v in max_rpm.items() if _js_is_int(v)},
            "calibration": store.get("calibration") if isinstance(store.get("calibration"), dict) else {}}


def with_profile_cap(store: dict, profile: str, keys: list[str], fan: str, cap: int | None) -> dict:
    """The store after the app's set-fan-config-multi for ONE profile where only `fan`'s
    cap changed (None = no cap). Raises StoreError when the app would write curves or
    reject the change."""
    if profile not in FAN_PROFILES:
        raise StoreError("bad_profile", profile)
    if fan not in keys:
        raise StoreError("bad_fan", fan)
    if cap is not None and (not isinstance(cap, int) or cap < CAP_MIN):
        raise StoreError("cap_low", str(cap))
    view = profile_view(store, profile, keys)
    if view["missing"]:
        raise StoreError("no_curves", ", ".join(view["missing"]))
    for k, curve in view["curves"].items():
        if not _FAN_KEY_RE.match(k):
            raise StoreError("bad_fan", k)
        reason = validate_curve(curve)
        if reason:
            raise StoreError("bad_curve", f"{k}: {reason}")
    caps = dict(view["caps"])
    if cap is None:
        caps.pop(fan, None)
    else:
        caps[fan] = cap
    out = dict(store)
    profiles = out.get("profiles")
    profiles = dict(profiles) if isinstance(profiles, dict) else {}
    entry = {k: view["curves"][k] for k in keys}
    ordered = {k: caps[k] for k in keys if k in caps}
    if ordered:
        entry["cap_rpm"] = ordered
    profiles[profile] = entry
    out["profiles"] = profiles
    out.pop("cap_rpm", None)  # the cap is per profile only (main.js set-fan-config-multi)
    return out


def with_gaming_cap(store: dict, cap: int | None) -> dict:
    """The store after the app's set-gaming-cap(cap); None or < CAP_MIN removes it."""
    out = dict(store)
    if cap is not None and isinstance(cap, int) and cap >= CAP_MIN:
        out["gaming_cap_rpm"] = cap
    else:
        out.pop("gaming_cap_rpm", None)
    return out


def write_store(store: dict, path: Path | None = None) -> None:
    write_atomic(Path(path or FAN_CURVES_FILE), store_text(store))


# ---------------------------------------------------------------------------
# Risk check of desktop/renderer/app.js (confirm.fan_risk), for the confirmation text
# ---------------------------------------------------------------------------
FAN_MAX_FALLBACK = {"cpu": 7000, "gpu": 6900, "mid": 7500}


def cap_to_pwm(view: dict, cap: int, fan: str) -> int:
    """desktop/renderer/fan-curve-model.js capToPwm: PWM limit a cap means on this fan."""
    target = cap * 0.985
    points = sorted(([p, r] for p, r in (view.get("calibration") or {}).get(fan) or []
                     if isinstance(r, (int, float)) and r > 0), key=lambda pr: pr[0])
    if len(points) >= 2:
        if target >= points[-1][1]:
            return 255
        prev = [0, 0]
        for p, r in points:
            if r >= target:
                if r == prev[1]:
                    return p
                return js_round(prev[0] + ((target - prev[1]) / (r - prev[1])) * (p - prev[0]))
            prev = [p, r]
    top = (view.get("max_rpm") or {}).get(fan) or FAN_MAX_FALLBACK.get(fan) or 6000
    return min(255, js_round(target * 255 / top))


def cap_is_risky(view: dict, fan: str, cap: int | None) -> bool:
    """True when the cap keeps the fan under PWM 150 (~60 %) at the two hottest points,
    the case the app asks the person to confirm."""
    curve = (view.get("curves") or {}).get(fan)
    if cap is None or not isinstance(curve, dict):
        return False
    limit = cap_to_pwm(view, cap, fan)
    pwms = curve.get("pwms") or []
    return len(pwms) == FAN_POINTS and (min(pwms[6], limit) < FAN_PWM_FLOOR
                                        or min(pwms[7], limit) < FAN_PWM_FLOOR)
