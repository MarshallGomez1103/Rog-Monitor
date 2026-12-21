"""Direct sysfs hwmon access: fast, silent, no external processes."""

import os
from pathlib import Path

_DEFAULT_HWMON_ROOT = Path("/sys/class/hwmon")
HWMON_ROOT = _DEFAULT_HWMON_ROOT
MIN_PLAUSIBLE_TEMP_C = -40.0
MAX_PLAUSIBLE_TEMP_C = 150.0
# Chip name prefix -> sensor kind; anything else is "other". Every graphics driver must be
# listed: only "gpu" chips are checked for sleep before they are read.
_SENSOR_KINDS = {
    "cpu": ("coretemp", "k10temp", "zenpower", "x86_pkg_temp", "cpu_thermal", "soc_thermal"),
    "gpu": ("amdgpu", "nouveau", "radeon", "i915", "xe"),
    "disk": ("nvme", "drivetemp"),
    "wifi": ("iwlwifi", "mt7", "ath1"),
    "board": ("acpitz",),
}


def _hwmon_root() -> Path:
    if HWMON_ROOT != _DEFAULT_HWMON_ROOT:
        return HWMON_ROOT
    sysfs_root = os.environ.get("ROG_SYSFS_ROOT", "").strip()
    if sysfs_root:
        return Path(sysfs_root) / "sys/class/hwmon"
    return HWMON_ROOT


def read_str(path: Path) -> str | None:
    try:
        return path.read_text().strip()
    except (OSError, ValueError):
        return None


def read_int(path: Path) -> int | None:
    raw = read_str(path)
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def scan() -> dict[str, list[Path]]:
    """Map hwmon chip name -> list of device paths."""
    chips: dict[str, list[Path]] = {}
    root = _hwmon_root()
    if not root.is_dir():
        return chips
    try:
        devs = sorted(root.iterdir())
    except OSError:
        return chips
    for dev in devs:
        name = read_str(dev / "name")
        if name:
            chips.setdefault(name, []).append(dev)
    return chips


def find(chips: dict[str, list[Path]], *names: str) -> Path | None:
    for name in names:
        if chips.get(name):
            return chips[name][0]
    return None


def temps(dev: Path) -> dict[str, float]:
    """All temp sensors of a chip as {label_or_index: celsius}."""
    out: dict[str, float] = {}
    try:
        entries = sorted(dev.glob("temp*_input"))
    except OSError:
        return out
    for inp in entries:
        value = read_int(inp)
        if value is None:
            continue
        celsius = value / 1000.0
        if not (MIN_PLAUSIBLE_TEMP_C <= celsius <= MAX_PLAUSIBLE_TEMP_C):
            continue
        label = read_str(dev / inp.name.replace("_input", "_label")) or inp.name[: -len("_input")]
        out[label] = celsius
    return out


def fans(dev: Path) -> dict[str, int]:
    """All fan sensors of a chip as {label_or_index: rpm}."""
    out: dict[str, int] = {}
    try:
        entries = sorted(dev.glob("fan*_input"))
    except OSError:
        return out
    for inp in entries:
        rpm = read_int(inp)
        if rpm is None:
            continue
        label = read_str(dev / inp.name.replace("_input", "_label")) or inp.name[: -len("_input")]
        out[label] = rpm
    return out


def _sensor_kind(chip: str) -> str:
    return next((kind for kind, names in _SENSOR_KINDS.items() if chip.startswith(names)), "other")


class SensorReader:
    """Every temperature of the hwmon tree, one row per input, rebuilt on each read."""

    def read(self) -> list[dict]:
        rows = []
        for chip, devs in scan().items():
            kind = _sensor_kind(chip)
            for dev in devs:
                # Reading a suspended graphics chip would wake it: its state is checked first.
                if kind == "gpu" and read_str(dev / "device/power/runtime_status") in (
                        "suspended", "suspending"):
                    continue
                rows += [{"chip": chip, "label": label, "temp_c": celsius, "kind": kind}
                         for label, celsius in temps(dev).items()]
        return rows
