"""Memory facts beyond usage: commit charge, zram and the modules the firmware lists.

All without root. Serial numbers are never read out of the firmware table."""

import os
import re
import subprocess
import time
from pathlib import Path

# the `sys` keys only some systems publish: every reader has them, None where there is no source
BLANK = dict.fromkeys((
    "processes", "threads", "fds", "committed_gb", "commit_limit_gb", "shared_gb",
    "zram_active", "zram_used_gb", "zram_ratio", "mem_speed_mts", "mem_speed_rated_mts",
    "mem_slots_used", "mem_slots_total", "mem_type", "mem_form_factor", "hw_reserved_mb",
    "mem_modules", "mem_dmi_failed"))

_NO_VALUE = frozenset(("", "unknown", "not specified", "not provided", "none", "<out of spec>"))


def run_text(argv: list[str], timeout: float = 2.0) -> str | None:
    """Output of a read-only command, or None when it is missing, fails or takes too long."""
    try:
        done = subprocess.run(argv, capture_output=True, text=True, errors="replace",
                              timeout=timeout, stdin=subprocess.DEVNULL, check=False,
                              env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout if done.returncode == 0 else None


def _number(raw: str | None) -> int | None:
    return int(raw) if raw and raw.isdigit() and int(raw) > 0 else None


def parse_modules(text: str) -> dict | None:
    """`udevadm info -q property` of the DMI device; None when it lists no memory table."""
    props = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep and value.strip().lower() not in _NO_VALUE:
            props[key] = value.strip()
    slots = sorted({int(m[1]) for key in props if (m := re.match(r"MEMORY_DEVICE_(\d+)_", key))})
    total = _number(props.get("MEMORY_ARRAY_NUM_DEVICES")) or len(slots)
    if not total:
        return None
    modules, configured, rated, kinds, shapes, installed = [], [], set(), [], [], 0
    for n in slots:
        def get(name, prefix=f"MEMORY_DEVICE_{n}_"):
            return props.get(prefix + name)

        size = _number(get("SIZE"))
        if not size:
            continue  # an empty slot
        installed += size
        speed = _number(get("SPEED_MTS"))
        modules.append({"size_gb": size / 1024 ** 3, "maker": get("MANUFACTURER"),
                        "part": get("PART_NUMBER"), "speed_mts": speed})
        if speed:
            rated.add(speed)
        if _number(get("CONFIGURED_SPEED_MTS")):
            configured.append(int(get("CONFIGURED_SPEED_MTS")))
        kinds.append(get("TYPE"))
        shapes.append(get("FORM_FACTOR"))

    def joined(values):
        return " / ".join(dict.fromkeys(v for v in values if v)) or None

    return {
        "mem_speed_mts": min(configured) if configured else None,
        "mem_speed_rated_mts": sorted(rated) or None,
        "mem_slots_used": len(modules),
        "mem_slots_total": total,
        "mem_type": joined(kinds),
        "mem_form_factor": joined(shapes),
        "mem_modules": modules,
        "installed_bytes": installed,
    }


def zram(sys_root: str = "/sys") -> dict:
    """The compressed swap in RAM: the RAM it takes and how much it packs."""
    active = False
    packed = compressed = taken = 0
    read = False
    for dev in Path(sys_root).glob("block/zram*"):
        try:
            active = active or int((dev / "disksize").read_text()) > 0
            stats = (dev / "mm_stat").read_text().split()
            packed, compressed, taken = (total + int(value) for total, value
                                         in zip((packed, compressed, taken), stats[:3], strict=True))
            read = True
        except (OSError, ValueError):
            continue
    used = read and active
    return {"zram_active": active,
            "zram_used_gb": taken / 1024 ** 3 if used else None,
            "zram_ratio": round(packed / compressed, 2) if used and compressed else None}


class MemoryInfoReader:
    RETRY_S = 60.0

    def __init__(self, sys_root: str = "/sys", run=None):
        self.sys, self.run = sys_root, run
        self._table: dict | None = None  # None = not read yet; {} = the firmware lists none
        self._retry_at = 0.0
        self._failed = False

    def _modules(self) -> dict:
        dmi = os.path.join(self.sys, "class", "dmi", "id")
        if self._table is None and self.run and os.path.isdir(dmi) \
                and time.monotonic() >= self._retry_at:
            out = self.run(["udevadm", "info", "-q", "property", "-p", dmi])
            self._failed = out is None
            if out is None:
                self._retry_at = time.monotonic() + self.RETRY_S
            else:
                self._table = parse_modules(out) or {}
        return self._table or {}

    def read(self, meminfo: dict[str, int]) -> dict:
        """The memory keys of BLANK; `meminfo` is /proc/meminfo in kB."""
        kb_per_gib = 1024 * 1024
        out = {key: BLANK[key] for key in BLANK if key not in ("processes", "threads", "fds")}
        for key, name in (("committed_gb", "Committed_AS"), ("commit_limit_gb", "CommitLimit"),
                          ("shared_gb", "Shmem")):
            if name in meminfo:
                out[key] = meminfo[name] / kb_per_gib
        out.update(zram(self.sys))
        table = dict(self._modules())
        installed = table.pop("installed_bytes", 0)
        total = meminfo.get("MemTotal")
        if total and installed > total * 1024:
            out["hw_reserved_mb"] = round((installed - total * 1024) / 1024 ** 2)
        out.update(table)
        out["mem_dmi_failed"] = self._failed
        return out
