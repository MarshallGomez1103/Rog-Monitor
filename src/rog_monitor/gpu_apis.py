"""Facts about a graphics card that a sensor read does not give: graphics API versions, what the
person's programs use on an integrated Intel card, its execution units and the hours under load kept
in the history. Nothing here needs root, and a sleeping card is never woken."""

from __future__ import annotations

import ctypes
import json
import math
import os
import platform
import re
import shutil
import sqlite3
import struct
import subprocess
import time
from pathlib import Path

from . import config, hwmon

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

_ioctl = fcntl.ioctl if fcntl else None
_I915_GETPARAM = 0xC0106446  # DRM_IOCTL_I915_GETPARAM
_I915_PARAM_EU_TOTAL = 34

CACHE_FILE = config._base_dir("XDG_CACHE_HOME", Path.home() / ".cache", "LOCALAPPDATA") \
    / "rog-monitor" / "gpu-apis.json"
HISTORY_FILE = config.DATA_DIR / "history.sqlite"
LOAD_PERCENT = 20  # a minute averaging at least this use counts as "under load"
RESCAN_S = 10  # looking through the open files of every program is the expensive part
APIS = ("vulkan", "opengl")
_MAX_TOOL_OUTPUT = 262144


class DrmClients:
    """Memory and engine time of one integrated Intel card, from /proc/<pid>/fdinfo.

    Only the person's own programs can be read: the desktop itself may be left out.
    """

    def __init__(self, proc: Path):
        self._proc = proc
        self._files: list[Path] = []
        self._scanned: float | None = None
        self._last: tuple[float, dict] | None = None

    def _scan(self) -> list[Path]:
        files = []
        for pid in os.listdir(self._proc):
            if not pid.isdigit():
                continue
            fds = self._proc / pid / "fd"
            try:
                names = os.listdir(fds)
            except OSError:  # another user's program, or it just ended
                continue
            for name in names:
                try:
                    if os.readlink(fds / name).startswith("/dev/dri/"):
                        files.append(self._proc / pid / "fdinfo" / name)
                except OSError:
                    continue
        return files

    def read(self, pdev: str, now: float) -> dict:
        """{} where there is no /proc. The engine shares need a second read."""
        if not self._proc.is_dir():
            return {}
        if self._scanned is None or now - self._scanned >= RESCAN_S:
            self._files, self._scanned = self._scan(), now
        clients = {}  # one client can hold several open files
        for path in self._files:
            text = hwmon.read_str(path)
            if text is None:
                continue
            fields = {k: v.strip() for k, _, v in (line.partition(":") for line in text.splitlines())}
            if fields.get("drm-pdev") == pdev and "drm-client-id" in fields:
                clients[fields["drm-client-id"]] = fields
        last, self._last = self._last, (now, clients)
        out = {}
        if all("drm-resident-system0" in c for c in clients.values()):
            kib = sum(_kib(c["drm-resident-system0"]) for c in clients.values())
            out["shared_used_mib"] = round(kib / 1024)
        if last and now > last[0]:
            elapsed_ns = (now - last[0]) * 1e9
            out["engine_3d"] = _busy(clients, last[1], "render", elapsed_ns)
            out["engine_video"] = max(_busy(clients, last[1], engine, elapsed_ns)
                                      for engine in ("video", "video-enhance"))
        return out


def _number(text: str) -> float:
    """The number of "123 ns", "123 KiB" or "2"."""
    try:
        return float(text.partition(" ")[0])
    except ValueError:
        return 0.0


def _kib(text: str) -> float:
    """A memory value of fdinfo: KiB, MiB, or bytes when it has no unit."""
    unit = text.partition(" ")[2]
    return _number(text) * 1024 if unit == "MiB" else _number(text) if unit else _number(text) / 1024


def _busy(now: dict, before: dict, engine: str, elapsed_ns: float) -> int:
    """Share of the time one kind of engine worked, over the clients seen both times."""
    key = f"drm-engine-{engine}"
    total = 0.0
    for client, fields in now.items():
        old = before.get(client)
        if old and key in fields and key in old:
            count = _number(fields.get(f"drm-engine-capacity-{engine}", "1")) or 1
            total += max(0.0, _number(fields[key]) - _number(old[key])) / count
    return min(100, round(total / elapsed_ns * 100))


def eu_total(node: Path) -> int | None:
    """Execution units of an i915 card, asked to its render node."""
    if _ioctl is None:
        return None
    value = ctypes.c_int()
    try:
        fd = os.open(node, os.O_RDWR)
        try:
            _ioctl(fd, _I915_GETPARAM, struct.pack("iP", _I915_PARAM_EU_TOTAL, ctypes.addressof(value)))
        finally:
            os.close(fd)
    except OSError:
        return None
    return value.value or None


def arch_from_name(name: str | None) -> str | None:
    """Chip code name inside the PCI database name: "Raptor Lake-S ..." or "AD107M [...]"."""
    match = re.match(r"([A-Z]\w+ Lake(?:-[A-Z]+)?)|(.+?) \[", name or "")
    return (match.group(1) or match.group(2)) if match else None


def _driver_key() -> str:
    root = os.environ.get("ROG_SYSFS_ROOT", "").strip().rstrip("/")
    mesa = sorted({p.name for d in ("/usr/lib64", "/usr/lib/x86_64-linux-gnu", "/usr/lib")
                   for p in Path(d).glob("libgallium-*.so")})
    nvidia = hwmon.read_str(Path(f"{root}/sys/module/nvidia/version")) or "-"
    return " ".join([platform.release(), nvidia, *mesa])


def _asleep(cards: list[dict]) -> bool:
    return any(hwmon.read_str(card["path"] / "power/runtime_status") in ("suspended", "suspending")
               for card in cards)


def _parse_vulkan(output: str) -> dict:
    """{(vendor, device): "1.4.318"}"""
    found = {}
    for block in re.split(r"(?m)^\s*GPU[0-9]+\s*:\s*$", output)[1:]:
        fields = dict(re.findall(r"(?m)^\s*(vendorID|deviceID|apiVersion)\s*=\s*(\S+)", block))
        if len(fields) == 3 and re.fullmatch(r"\d+(\.\d+)+", fields["apiVersion"]):
            found[fields["vendorID"].lower(), fields["deviceID"].lower()] = fields["apiVersion"]
    return found


def _parse_opengl(output: str) -> dict:
    """{vendor: "4.6"} from eglinfo -B or glxinfo -B; software renderers are left out."""
    found = {}
    pattern = (r"(?m)^OpenGL(?: core profile)? vendor(?: string)?: (.+)\n(?:.*\n)?"
               r"OpenGL core profile version(?: string)?: (\d+\.\d+)")
    for vendor, version in re.findall(pattern, output):
        low = vendor.lower()
        if "nvidia" in low:  # before AMD: "Corporation" holds "ati"
            found["0x10de"] = version
        elif "intel" in low:
            found["0x8086"] = version
        elif "advanced micro" in low or re.search(r"\b(amd|ati)\b", low):
            found["0x1002"] = version
    return found


def _run_tool(binary: str, args: list[str], runner, which) -> tuple[str | None, str | None]:
    """(output, None) or (None, reason code)."""
    command = which(binary)
    if not command:
        return None, "no_tool"
    try:
        proc = runner([command, *args], capture_output=True, text=True, timeout=4,
                      stdin=subprocess.DEVNULL, env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return None, "failed"
    # eglinfo exits with an error when any one of its platforms is missing: read what it printed
    if (proc.returncode and binary != "eglinfo") or len(proc.stdout) > _MAX_TOOL_OUTPUT:
        return None, "failed"
    return proc.stdout, None


def _query(cards: list[dict], apis: list[str], runner, which) -> tuple[dict, dict]:
    """({slot: {api: version}}, {api: reason}). Listing the devices opens every card."""
    found: dict[str, dict] = {}
    reasons = {}
    for api in apis:
        if _asleep(cards):
            reasons[api] = "asleep"
            continue
        if api == "vulkan":
            output, reason = _run_tool("vulkaninfo", ["--summary"], runner, which)
            versions = _parse_vulkan(output or "")
        else:
            binary = "eglinfo" if which("eglinfo") or not which("glxinfo") else "glxinfo"
            output, reason = _run_tool(binary, ["-B"], runner, which)
            versions = _parse_opengl(output or "")
        reasons[api] = reason or "failed"
        for card in cards:
            key = (card["vendor"], card["device"]) if api == "vulkan" else card["vendor"]
            if key in versions:
                found.setdefault(card["pci_slot"], {})[api] = versions[key]
    return found, reasons


def card_versions(cards: list[dict], *, cache_path: Path | None = None, runner=None, which=None) -> dict:
    """{pci slot: {arch, vulkan, vulkan_reason, opengl, opengl_reason}}.

    The tools run once: their answer is kept until a graphics driver changes.
    """
    cache_path = cache_path or CACHE_FILE
    key = _driver_key()
    try:
        stored = json.loads(cache_path.read_text())
        known = dict(stored["cards"]) if stored["key"] == key else {}
    except (OSError, ValueError, KeyError, TypeError):
        known = {}
    reasons: dict = {}
    missing = [api for api in APIS if any(not known.get(c["pci_slot"], {}).get(api) for c in cards)]
    if missing:
        found, reasons = _query(cards, missing, runner or subprocess.run, which or shutil.which)
        if found:
            for slot, values in found.items():
                known.setdefault(slot, {}).update(values)
            try:
                config.write_atomic(cache_path, json.dumps({"key": key, "cards": known}))
            except OSError:
                pass  # no cache: they are read again next time
    out = {}
    for card in cards:
        have = known.get(card["pci_slot"], {})
        entry = {"arch": arch_from_name(card["name"])}
        for api in APIS:
            entry[api] = have.get(api)
            entry[f"{api}_reason"] = None if have.get(api) else reasons.get(api, "failed")
        out[card["pci_slot"]] = entry
    return out


def load_hours(path: Path | None = None, now: float | None = None) -> dict:
    """{"minutes": under load, "days": the history covers}; {} without history."""
    path = path or HISTORY_FILE
    if not path.is_file():
        return {}
    try:
        db = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=1)
        try:
            minutes, first = db.execute(
                "SELECT SUM(gpu_util_avg >= ?), MIN(ts) FROM minutes WHERE gpu_util_avg IS NOT NULL",
                (LOAD_PERCENT,)).fetchone()
        finally:
            db.close()
    except sqlite3.Error:
        return {}
    if first is None:
        return {}
    days = math.ceil(((now or time.time()) - first) / 86400)
    return {"minutes": int(minutes or 0), "days": max(1, days)}
