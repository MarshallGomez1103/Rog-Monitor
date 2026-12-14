"""Disk depth without root: temperature of EVERY disk, TRIM and SMART self-tests.

- Temperature: NVMe through hwmon (controller), SATA through the drivetemp module (hwmon under the
  SCSI device) and, if there is no sensor, the SMART-cache temperature with its age.
- TRIM: `systemctl show fstrim.timer` (no root) for the last/next periodic TRIM and the
  `discard` mount option for continuous TRIM. Cached 10 min.
- SMART self-test: normalizes what the desktop app saved in the SMART cache
  (desktop/smart.js selfTest); starting a self-test needs root and is NOT done here.
- Predictive failure: smart_risk() reads the same cached SMART values (no root) and says
  whether the disk shows the early signs that usually come before a failure.
"""

import glob
import os
import re
import shutil
import subprocess
import time

TRIM_TTL_S = 600         # TRIM at most every 10 minutes (systemctl + /proc/mounts)
HWMON_RESCAN_S = 60      # per-disk hwmon paths: rediscovered every minute (hotplug)
_MAX_TOOL_OUTPUT = 65536
_MAX_STR = 80

TRIM_PROPS = ("LastTriggerUSec", "NextElapseUSecRealtime", "ActiveState", "LoadState",
              "UnitFileState")
TRIM_SOURCE = ("systemctl show fstrim.timer -p LastTriggerUSec -p NextElapseUSecRealtime "
               "-p ActiveState")


def run_tool(argv: list[str], timeout: float = 3.0) -> str | None:
    """stdout of a system tool (no shell, no stdin, LC_ALL=C), or None if it is
    missing, fails, takes too long or returns a non-zero code."""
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
# SMART self-test (cache written by desktop/smart.js)
# ---------------------------------------------------------------------------
def normalize_self_test(raw, power_on_hours=None) -> dict | None:
    """Validates the `self_test` key of a SMART cache entry.

    None = the smartctl JSON had no self-test log (unknown, e.g. an old cache
    or smartctl without support). {"count": 0, "last": None} = empty log (none).
    hours_ago are POWER-ON hours since the test (not wall-clock hours: the disk does not count
    the time it is off), computed with the current hours of the same read."""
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
# Per-disk temperature
# ---------------------------------------------------------------------------
def _read_milli(path: str) -> float | None:
    try:
        with open(path) as fh:
            raw = int(fh.read().strip())
    except (OSError, ValueError):
        return None
    c = raw / 1000
    return c if -40 <= c <= 150 else None  # out of range = broken sensor, not a reading


def _hwmon_for(dev: str, sys_root: str) -> tuple[str, str] | None:
    """(temp1_input path, chip name) under the disk's device, or None.
    NVMe: block/nvme0n1/device (controller) /hwmonN. SATA with drivetemp:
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
    """Temperature of each whole disk with its source. The hwmon paths are cached
    HWMON_RESCAN_S; the value is read on every call (one small file per disk)."""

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
        "smart_cache" (last SMART read by the app, with its age) or None (no data)."""
        found = self._path(dev)
        if found:
            c = _read_milli(found[0])
            if c is not None:
                source = "drivetemp" if found[1] == "drivetemp" else "hwmon"
                return {"c": round(c, 1), "source": source, "path": found[0], "age_s": None}
        m = re.match(r"(nvme\d+)n\d+$", dev)
        if m and ctrl_temps and ctrl_temps.get(m.group(1)) is not None:
            # NVMe multipath: the hwmon hangs off the controller, already read by hwmon.scan()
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
    """(epoch, text). `--timestamp=unix` gives "@1765090801"; old systemd gives localized
    text (kept as is, without guessing the time zone). Empty/"n/a"/0 = never."""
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
    """fstrim.timer state without root. reason: None | no_systemd | not_found | error."""
    base = {"available": False, "reason": None, "active_state": None, "unit_file_state": None,
            "last_epoch": None, "next_epoch": None, "last_raw": None, "next_raw": None,
            "source": TRIM_SOURCE}
    if has_systemd is None:
        has_systemd = _has_systemd
    if not (has_systemd() if callable(has_systemd) else has_systemd):
        return {**base, "reason": "no_systemd"}
    props = [arg for p in TRIM_PROPS for arg in ("-p", p)]
    out = runner(["systemctl", "show", "fstrim.timer", "--timestamp=unix", *props])
    if out is None:  # systemd < 248 does not know --timestamp: retry without it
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
    """Real mounts with continuous TRIM (discard option or btrfs discard=async)."""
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
    """Periodic + continuous TRIM with a TTL (TRIM_TTL_S). The clock and the runner are
    injected in the tests."""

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


# ---------------------------------------------------------------------------
# Predictive failure (from the cached SMART values, no root)
# ---------------------------------------------------------------------------
# NVMe critical_warning bits (NVMe base spec, SMART / Health log, byte 0).
_NVME_WARN_BITS = (
    (0, "spare_low", "crit"),      # available spare below its threshold
    (1, "nvme_temp", "warn"),      # temperature above or below its thresholds
    (2, "degraded", "crit"),       # reliability degraded by media or internal errors
    (3, "read_only", "crit"),      # the drive put itself in read-only mode
    (4, "backup_failed", "warn"),  # volatile memory backup device failed
)
WEAR_WARN_PCT = 90
# Reason codes, worst first, as shown to the user.
RISK_REASONS = ("health_failed", "read_only", "degraded", "spare_low", "worn_out", "uncorrectable",
                "pending", "reallocated", "media_errors", "wear_high", "nvme_temp", "backup_failed")


def smart_risk(cached) -> dict | None:
    """{level: "ok" | "warn" | "crit", reasons: [codes], stale, age_s} from a normalized
    smart_cached entry (sysinfo.smart_cached), or None when there is no SMART reading.

    crit: the disk reports it is failing, worn out, read-only or out of spare blocks, or has
    sectors it could not read back (uncorrectable). warn: early signs worth a backup now
    (reallocated or pending sectors, media errors, 90 % of its rated wear, a temperature
    warning). It never guesses: missing values are simply not counted."""
    if not isinstance(cached, dict):
        return None
    reasons: dict[str, str] = {}

    def add(code, level):
        if reasons.get(code) != "crit":
            reasons[code] = level

    def count(key):
        v = cached.get(key)
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v else None

    if cached.get("health_passed") is False:
        add("health_failed", "crit")
    cw = count("critical_warning")
    if cw is not None and cw > 0:
        for bit, code, level in _NVME_WARN_BITS:
            if int(cw) >> bit & 1:
                add(code, level)
    spare, spare_min = count("available_spare"), count("available_spare_threshold")
    if spare is not None and spare_min is not None and spare_min > 0 and spare <= spare_min:
        add("spare_low", "crit")
    used = count("percentage_used")
    if used is not None:
        if used >= 100:
            add("worn_out", "crit")
        elif used >= WEAR_WARN_PCT:
            add("wear_high", "warn")
    for key, code, level in (("uncorrectable", "uncorrectable", "crit"),
                             ("pending_sectors", "pending", "warn"),
                             ("reallocated", "reallocated", "warn"),
                             ("media_errors", "media_errors", "warn")):
        v = count(key)
        if v is not None and v > 0:
            add(code, level)
    order = {code: i for i, code in enumerate(RISK_REASONS)}
    codes = sorted(reasons, key=lambda c: order.get(c, len(order)))
    level = "crit" if "crit" in reasons.values() else ("warn" if reasons else "ok")
    return {"level": level, "reasons": codes, "stale": bool(cached.get("stale")),
            "age_s": count("age_s")}
