"""Read-only readers for macOS (ctypes + libSystem, no new dependencies).

The macOS TUI shows CPU (total and per-core usage; frequency only on Intel Macs),
RAM and swap, load average, uptime, local volumes, network, battery (percentage,
watts, cycles and health), processes and GPU usage (Apple Silicon, AMD or Intel)
from the IOKit registry.

What macOS does not expose without root (or without private SMC/IOReport APIs):
CPU and GPU temperatures, fan RPM and CPU package watts (`powermetrics` needs
sudo). They are shown as "not exposed"; sudo is never requested.

Nothing here writes to the system or asks for administrator rights. Per-tick calls
(CPU, memory, network, own processes) are ctypes; data that only a program provides
(ioreg for battery and GPU, ps for other users' processes) is read in the background
with a cache, so the tick never waits.

Designed to be testable on Linux: every system call lives in `MacApi`; the readers
take an object with the same interface, so the tests use a fake one.
"""

from __future__ import annotations

import ctypes
import os
import platform
import plistlib
import struct
import subprocess
import time

from . import hw_names
from .cached import Cached
from .memory_info import BLANK

# ---------------------------------------------------------------------------
# Structures and constants (fixed sizes, checkable on any platform)
# ---------------------------------------------------------------------------

_u32, _u64, _i32 = ctypes.c_uint32, ctypes.c_uint64, ctypes.c_int32


class _VmStats64(ctypes.Structure):
    """vm_statistics64 (mach/vm_statistics.h), 152 bytes."""
    _fields_ = [
        ("free_count", _u32), ("active_count", _u32), ("inactive_count", _u32),
        ("wire_count", _u32), ("zero_fill_count", _u64), ("reactivations", _u64),
        ("pageins", _u64), ("pageouts", _u64), ("faults", _u64), ("cow_faults", _u64),
        ("lookups", _u64), ("hits", _u64), ("purges", _u64),
        ("purgeable_count", _u32), ("speculative_count", _u32),
        ("decompressions", _u64), ("compressions", _u64), ("swapins", _u64),
        ("swapouts", _u64), ("compressor_page_count", _u32), ("throttled_count", _u32),
        ("external_page_count", _u32), ("internal_page_count", _u32),
        ("total_uncompressed_pages_in_compressor", _u64),
    ]


class _ProcTaskInfo(ctypes.Structure):
    """proc_taskinfo (sys/proc_info.h), 96 bytes. Times are in
    mach_absolute_time units (nanoseconds on Intel, 41.67 ns ticks on Apple Silicon)."""
    _fields_ = [
        ("pti_virtual_size", _u64), ("pti_resident_size", _u64),
        ("pti_total_user", _u64), ("pti_total_system", _u64),
        ("pti_threads_user", _u64), ("pti_threads_system", _u64),
        ("pti_policy", _i32), ("pti_faults", _i32), ("pti_pageins", _i32),
        ("pti_cow_faults", _i32), ("pti_messages_sent", _i32),
        ("pti_messages_received", _i32), ("pti_syscalls_mach", _i32),
        ("pti_syscalls_unix", _i32), ("pti_csw", _i32), ("pti_threadnum", _i32),
        ("pti_numrunning", _i32), ("pti_priority", _i32),
    ]


class _Statfs64(ctypes.Structure):
    """struct statfs with 64-bit inodes (sys/mount.h), 2168 bytes."""
    _fields_ = [
        ("f_bsize", _u32), ("f_iosize", _i32), ("f_blocks", _u64), ("f_bfree", _u64),
        ("f_bavail", _u64), ("f_files", _u64), ("f_ffree", _u64), ("f_fsid", _i32 * 2),
        ("f_owner", _u32), ("f_type", _u32), ("f_flags", _u32), ("f_fssubtype", _u32),
        ("f_fstypename", ctypes.c_char * 16), ("f_mntonname", ctypes.c_char * 1024),
        ("f_mntfromname", ctypes.c_char * 1024), ("f_flags_ext", _u32),
        ("f_reserved", _u32 * 7),
    ]


class _Timebase(ctypes.Structure):
    _fields_ = [("numer", _u32), ("denom", _u32)]


PROCESSOR_CPU_LOAD_INFO = 2
CPU_STATE_MAX = 4  # user, system, idle, nice
HOST_VM_INFO64 = 4
HOST_VM_INFO64_COUNT = ctypes.sizeof(_VmStats64) // 4
PROC_PIDTASKINFO = 4
MNT_NOWAIT = 2
MNT_LOCAL = 0x00001000
MNT_DONTBROWSE = 0x00100000
# sysctl {CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0}: if_msghdr2 with 64-bit counters
NET_RT_IFLIST2_MIB = (4, 17, 0, 0, 6, 0)
RTM_IFINFO2 = 0x12
IFF_LOOPBACK = 0x8
IFT_ETHER = 0x06  # Wi-Fi and Ethernet: no utun/bridge (VPNs and bridges double-count bytes)
# if_msghdr2: 32-byte header + if_data64; ifi_ibytes/obytes at +64/+72 of if_data64
_IFM_HDR = struct.Struct("<HBBiiH2xiiii")
_IFM_DATA = 32
IOREG = "/usr/sbin/ioreg"
PS = "/bin/ps"


def parse_iflist2(buf: bytes) -> tuple[int, int]:
    """Cumulative (rx, tx) of the non-loopback Ethernet/Wi-Fi interfaces, from
    the sysctl NET_RT_IFLIST2 buffer (a sequence of routing messages)."""
    rx = tx = 0
    off, n = 0, len(buf)
    while off + 4 <= n:
        msglen, _ver, mtype = struct.unpack_from("<HBB", buf, off)
        if msglen <= 0:
            break
        if mtype == RTM_IFINFO2 and off + _IFM_DATA + 80 <= n and msglen >= _IFM_DATA + 80:
            _len, _v, _t, _addrs, flags, *_ = _IFM_HDR.unpack_from(buf, off)
            ifi_type = buf[off + _IFM_DATA]
            if not flags & IFF_LOOPBACK and ifi_type == IFT_ETHER:
                ibytes, obytes = struct.unpack_from("<QQ", buf, off + _IFM_DATA + 64)
                rx += ibytes
                tx += obytes
        off += msglen
    return rx, tx


def _cstr(raw: bytes) -> str:
    return raw.split(b"\0", 1)[0].decode("utf-8", errors="replace")


def _run(cmd: list[str], timeout: float = 4.0) -> bytes | None:
    try:
        return subprocess.run(cmd, capture_output=True, timeout=timeout, check=True,
                              stdin=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError):
        return None


def parse_ioreg(raw: bytes | None) -> list[dict]:
    """`ioreg -a` output (XML plist) -> list of property dictionaries."""
    if not raw:
        return []
    try:
        data = plistlib.loads(raw)
    except (plistlib.InvalidFileException, ValueError, TypeError, AttributeError):
        return []
    if isinstance(data, dict):
        data = [data]
    return [d for d in data if isinstance(d, dict)] if isinstance(data, list) else []


def parse_ps(text: str) -> list[tuple[int, str, float, int]]:
    """`ps -axo pid=,pcpu=,rss=,comm=` -> [(pid, name, %cpu of one core, rss KiB)]."""
    out = []
    for line in text.splitlines():
        parts = line.split(None, 3)
        if len(parts) < 4:
            continue
        try:
            pid, pcpu, rss = int(parts[0]), float(parts[1].replace(",", ".")), int(parts[2])
        except ValueError:
            continue
        out.append((pid, os.path.basename(parts[3].strip()) or parts[3].strip(), pcpu, rss))
    return out


# ---------------------------------------------------------------------------
# System layer (only instantiated on macOS)
# ---------------------------------------------------------------------------


class MacApi:
    """Calls into libSystem (sysctl, Mach, libproc) and IOKit through `ioreg`. Each method
    returns Python values or raises OSError; it never writes to the system."""

    def __init__(self):
        lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        self.lib = lib
        vp, sz = ctypes.c_void_p, ctypes.c_size_t
        lib.sysctlbyname.argtypes = [ctypes.c_char_p, vp, ctypes.POINTER(sz), vp, sz]
        lib.sysctl.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.c_uint, vp,
                               ctypes.POINTER(sz), vp, sz]
        lib.mach_host_self.restype = _u32
        lib.host_processor_info.argtypes = [_u32, ctypes.c_int, ctypes.POINTER(_u32),
                                            ctypes.POINTER(ctypes.POINTER(_u32)),
                                            ctypes.POINTER(_u32)]
        lib.host_statistics64.argtypes = [_u32, ctypes.c_int, ctypes.POINTER(_VmStats64),
                                          ctypes.POINTER(_u32)]
        lib.vm_deallocate.argtypes = [_u32, ctypes.c_size_t, ctypes.c_size_t]
        lib.proc_listallpids.argtypes = [vp, ctypes.c_int]
        lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, _u64, vp, ctypes.c_int]
        lib.proc_name.argtypes = [ctypes.c_int, vp, _u32]
        lib.mach_timebase_info.argtypes = [ctypes.POINTER(_Timebase)]
        # Intel Macs: the 64-bit statfs symbol has a suffix; on arm64 there is no other one.
        name = "getfsstat$INODE64" if platform.machine() == "x86_64" else "getfsstat"
        try:
            self._getfsstat = getattr(lib, name)
        except AttributeError:
            self._getfsstat = None
        else:
            self._getfsstat.argtypes = [vp, ctypes.c_int, ctypes.c_int]
        self.task = _u32.in_dll(lib, "mach_task_self_").value
        self.host = lib.mach_host_self()  # one port for the whole life of the process
        tb = _Timebase()
        lib.mach_timebase_info(ctypes.byref(tb))
        self.ns_per_tick = tb.numer / tb.denom if tb.denom else 1.0
        self.ncpu = os.cpu_count() or 1

    # -- sysctl -------------------------------------------------------------
    def sysctl(self, name: str) -> bytes | None:
        size = ctypes.c_size_t(0)
        key = name.encode()
        if self.lib.sysctlbyname(key, None, ctypes.byref(size), None, 0) != 0 or not size.value:
            return None
        buf = ctypes.create_string_buffer(size.value)
        if self.lib.sysctlbyname(key, buf, ctypes.byref(size), None, 0) != 0:
            return None
        return buf.raw[:size.value]

    def sysctl_int(self, name: str) -> int | None:
        raw = self.sysctl(name)
        if raw is None or len(raw) not in (4, 8):
            return None
        return struct.unpack("<q" if len(raw) == 8 else "<i", raw)[0]

    def sysctl_str(self, name: str) -> str | None:
        raw = self.sysctl(name)
        return (_cstr(raw).strip() or None) if raw else None

    # -- CPU ----------------------------------------------------------------
    def cpu_ticks(self) -> list[tuple[int, int, int, int]]:
        """Cumulative ticks per core: (user, system, idle, nice)."""
        count, info, info_count = _u32(), ctypes.POINTER(_u32)(), _u32()
        kr = self.lib.host_processor_info(self.host, PROCESSOR_CPU_LOAD_INFO,
                                          ctypes.byref(count), ctypes.byref(info),
                                          ctypes.byref(info_count))
        if kr != 0:
            raise OSError(f"host_processor_info: {kr}")
        try:
            return [tuple(int(info[i * CPU_STATE_MAX + s]) for s in range(CPU_STATE_MAX))
                    for i in range(count.value)]
        finally:
            self.lib.vm_deallocate(self.task, ctypes.cast(info, ctypes.c_void_p).value or 0,
                                   info_count.value * 4)

    # -- Memory, swap, time -------------------------------------------------
    def memory(self) -> dict[str, int]:
        st = _VmStats64()
        cnt = _u32(HOST_VM_INFO64_COUNT)
        kr = self.lib.host_statistics64(self.host, HOST_VM_INFO64, ctypes.byref(st),
                                        ctypes.byref(cnt))
        if kr != 0:
            raise OSError(f"host_statistics64: {kr}")
        total = self.sysctl_int("hw.memsize")
        if not total:
            raise OSError("hw.memsize")
        return {"total": total, "page_size": os.sysconf("SC_PAGE_SIZE"),
                "free": st.free_count, "active": st.active_count,
                "inactive": st.inactive_count, "wired": st.wire_count,
                "speculative": st.speculative_count, "purgeable": st.purgeable_count,
                "compressed": st.compressor_page_count, "internal": st.internal_page_count,
                "external": st.external_page_count}

    def swap(self) -> tuple[int, int]:
        """(total, used) in bytes, from vm.swapusage (struct xsw_usage)."""
        raw = self.sysctl("vm.swapusage")
        if not raw or len(raw) < 24:
            raise OSError("vm.swapusage")
        total, _avail, used = struct.unpack_from("<QQQ", raw)
        return total, used

    def boot_time(self) -> float:
        raw = self.sysctl("kern.boottime")
        if not raw or len(raw) < 12:
            raise OSError("kern.boottime")
        sec, usec = struct.unpack_from("<qi", raw)
        return sec + usec / 1e6

    # -- Network and disks --------------------------------------------------
    def net_bytes(self) -> tuple[int, int]:
        mib = (ctypes.c_int * 6)(*NET_RT_IFLIST2_MIB)
        size = ctypes.c_size_t(0)
        if self.lib.sysctl(mib, 6, None, ctypes.byref(size), None, 0) != 0:
            raise OSError(ctypes.get_errno(), "sysctl NET_RT_IFLIST2")
        size.value += 4096  # a new interface between the two calls does not truncate the list
        buf = ctypes.create_string_buffer(size.value)
        if self.lib.sysctl(mib, 6, buf, ctypes.byref(size), None, 0) != 0:
            raise OSError(ctypes.get_errno(), "sysctl NET_RT_IFLIST2")
        return parse_iflist2(buf.raw[:size.value])

    def mounts(self) -> list[dict]:
        if self._getfsstat is None:
            raise OSError("getfsstat")
        n = self._getfsstat(None, 0, MNT_NOWAIT)
        if n <= 0:
            raise OSError("getfsstat")
        arr = (_Statfs64 * (n + 4))()
        n = self._getfsstat(arr, ctypes.sizeof(arr), MNT_NOWAIT)
        if n <= 0:
            raise OSError("getfsstat")
        return [{"mount": _cstr(s.f_mntonname), "device": _cstr(s.f_mntfromname),
                 "fstype": _cstr(s.f_fstypename), "flags": s.f_flags,
                 "total": s.f_blocks * s.f_bsize, "free": s.f_bavail * s.f_bsize}
                for s in arr[:n]]

    # -- Processes ----------------------------------------------------------
    def pids(self) -> list[int]:
        n = self.lib.proc_listallpids(None, 0)
        if n <= 0:
            raise OSError("proc_listallpids")
        arr = (ctypes.c_int * (n + 64))()
        n = self.lib.proc_listallpids(arr, ctypes.sizeof(arr))
        if n <= 0:
            raise OSError("proc_listallpids")
        return [p for p in arr[:n] if p > 0]

    def process_name(self, pid: int) -> str:
        buf = ctypes.create_string_buffer(256)
        n = self.lib.proc_name(pid, buf, 256)
        return buf.raw[:n].decode("utf-8", errors="replace") if n > 0 else ""

    def process_stats(self, pid: int) -> tuple[int, int] | None:
        """(user+system CPU time in ns, resident memory in bytes) or None if the
        process belongs to another user (macOS denies it without root) or has exited."""
        info = _ProcTaskInfo()
        size = ctypes.sizeof(info)
        if self.lib.proc_pidinfo(pid, PROC_PIDTASKINFO, 0, ctypes.byref(info), size) != size:
            return None
        ticks = info.pti_total_user + info.pti_total_system
        return int(ticks * self.ns_per_tick), int(info.pti_resident_size)

    @staticmethod
    def ps() -> list[tuple[int, str, float, int]] | None:
        raw = _run([PS, "-axo", "pid=,pcpu=,rss=,comm="], timeout=4.0)
        return None if raw is None else parse_ps(raw.decode("utf-8", errors="replace"))

    # -- IOKit (registry, no root) ------------------------------------------
    @staticmethod
    def ioreg(cls: str) -> list[dict] | None:
        raw = _run([IOREG, "-r", "-d", "1", "-w", "0", "-a", "-c", cls], timeout=4.0)
        return None if raw is None else parse_ioreg(raw)


# ---------------------------------------------------------------------------
# Readers with the same shape as the Linux ones
# ---------------------------------------------------------------------------


def _safe(fn, *args):
    try:
        return fn(*args)
    except (OSError, AttributeError, ValueError, struct.error):
        return None


def _busy_pct(prev, now) -> float | None:
    """% busy between two (user, system, idle, nice) samples. The counters are 32-bit
    and wrap around: deltas are taken modulo 2^32."""
    if prev is None or now is None:
        return None
    deltas = [(b - a) & 0xFFFFFFFF for a, b in zip(prev, now)]
    total = sum(deltas)
    if total <= 0:
        return None
    return (1 - deltas[2] / total) * 100


class MacCpuReader:
    def __init__(self, api):
        self.api = api
        self.model = hw_names.clean(_safe(api.sysctl_str, "machdep.cpu.brand_string") or "CPU")
        self._prev = _safe(api.cpu_ticks) or []
        # hw.cpufrequency only exists on Intel Macs; Apple Silicon does not publish the frequency.
        hz = _safe(api.sysctl_int, "hw.cpufrequency")
        self._ghz = round(hz / 1e9, 2) if hz else None

    def read(self) -> dict:
        now = _safe(self.api.cpu_ticks) or []
        grid, totals_prev, totals_now = [], [0, 0, 0, 0], [0, 0, 0, 0]
        for i, row in enumerate(now):
            prev = self._prev[i] if i < len(self._prev) else None
            pct = _busy_pct(prev, row)
            if prev is not None:
                for s in range(CPU_STATE_MAX):
                    totals_prev[s] += prev[s]
                    totals_now[s] += prev[s] + ((row[s] - prev[s]) & 0xFFFFFFFF)
            grid.append({"cpu": i,
                         "usage": max(0, min(100, round(pct))) if pct is not None else 0,
                         "usage_ok": pct is not None,
                         "ghz": self._ghz, "temp": None, "core_id": None})
        total = _busy_pct(totals_prev, totals_now) if now and self._prev else None
        self._prev = now
        return {
            "model": self.model,
            "cores": [],
            "core_grid": grid,
            "usage": round(total, 1) if total is not None else None,
            "iowait": None,
            "steal": None,
            "avg": None, "max": None, "min": None, "package": None, "hot90": None,
            "freq_ghz": self._ghz,
            "governor": None,
            "driver": None,
            "epp": None,
            "throttle_count": None,
            "throttle_ms": None,
            "throttle_delta": 0,
            "throttle_ms_delta": 0,
            "throttled_now": False,
        }


class MacCpuInfoReader:
    """The "i" view (CPU information) from sysctl: model, cores, Apple Silicon P/E
    cores and max frequency on Intel. Same format as cpu_info.CpuInfoReader."""

    FIELDS = ("model", "sockets", "physical_cores", "logical_cpus", "performance_cores",
              "efficiency_cores", "microcode", "base_ghz", "max_ghz")

    def __init__(self, api):
        self.api = api
        self._info = None

    def read(self) -> dict:
        if self._info is None:
            self._info = self._collect()
        return {**self._info, "source": dict(self._info["source"]),
                "virtualization": dict(self._info["virtualization"])}

    def _collect(self) -> dict:
        info = dict.fromkeys(self.FIELDS)
        source = dict.fromkeys((*self.FIELDS, "caches", "cache_totals_kib",
                                "virtualization.supported", "virtualization.firmware_enabled",
                                "virtualization.nested"))
        api = self.api

        def put(field, value, key):
            if value is not None:
                info[field], source[field] = value, f"sysctl:{key}"

        put("model", hw_names.clean(_safe(api.sysctl_str, "machdep.cpu.brand_string")),
            "machdep.cpu.brand_string")
        put("sockets", _safe(api.sysctl_int, "hw.packages"), "hw.packages")
        put("physical_cores", _safe(api.sysctl_int, "hw.physicalcpu"), "hw.physicalcpu")
        put("logical_cpus", _safe(api.sysctl_int, "hw.logicalcpu"), "hw.logicalcpu")
        if _safe(api.sysctl_int, "hw.nperflevels") == 2:  # Apple Silicon: P and E
            put("performance_cores", _safe(api.sysctl_int, "hw.perflevel0.physicalcpu"),
                "hw.perflevel0.physicalcpu")
            put("efficiency_cores", _safe(api.sysctl_int, "hw.perflevel1.physicalcpu"),
                "hw.perflevel1.physicalcpu")
        for field, key in (("base_ghz", "hw.cpufrequency"), ("max_ghz", "hw.cpufrequency_max")):
            hz = _safe(api.sysctl_int, key)
            put(field, round(hz / 1e9, 6) if hz else None, key)
        info["caches"] = []
        info["cache_totals_kib"] = dict.fromkeys(("l1d", "l1i", "l2", "l3"))
        info["virtualization"] = {"supported": None, "firmware_enabled": None, "nested": None}
        info["source"] = source
        return info


class MacSysReader:
    NET_MIN_DT = 0.05
    MIN_DISK_BYTES = 5e9  # same as Linux: no small system volumes
    SKIP_FS = frozenset(("devfs", "autofs", "nullfs", "fdesc", "lifs"))

    def __init__(self, api, clock=time.monotonic):
        self.api, self._clock = api, clock
        self._net_last = self._net()
        self._net_ts = clock()
        self._dmi = None
        self._boot = _safe(api.boot_time)

    def _net(self):
        return _safe(self.api.net_bytes)

    def _net_rates(self):
        now = self._clock()
        cur = self._net()
        if cur is None:
            return None, None
        if self._net_last is None:
            self._net_last, self._net_ts = cur, now
            return None, None
        dt = now - self._net_ts
        if dt < self.NET_MIN_DT:
            return None, None
        rates = (max(0, cur[0] - self._net_last[0]) / dt, max(0, cur[1] - self._net_last[1]) / dt)
        self._net_last, self._net_ts = cur, now
        return rates

    def _disks(self) -> list[dict]:
        mounts = _safe(self.api.mounts) or []
        out, seen = [], set()
        for m in mounts:
            mount = m.get("mount") or ""
            if m.get("fstype") in self.SKIP_FS or not m.get("flags", 0) & MNT_LOCAL:
                continue
            # Preboot, VM, Update, Data... (APFS marks them "nobrowse"): "/" already counts
            # the whole container, like "Macintosh HD" in the Finder.
            if m.get("flags", 0) & MNT_DONTBROWSE:
                continue
            total, free = m.get("total") or 0, m.get("free") or 0
            if total < self.MIN_DISK_BYTES or m.get("device") in seen:
                continue
            seen.add(m.get("device"))
            used = max(0, total - free)
            system = mount == "/"
            label = "/" if system else os.path.basename(mount.rstrip("/")) or mount
            out.append({
                "mount": mount,
                "label": label,
                "used_gb": used / 1e9,
                "total_gb": total / 1e9,
                "percent": round(used * 100 / total),
                "fstype": m.get("fstype") or "",
                "model": "",
                "block_dev": os.path.basename(m.get("device") or ""),
                "removable": mount.startswith("/Volumes/"),
                "temp": None,
                "system": system,
                "read_mbps": None, "write_mbps": None,
                "read_iops": None, "write_iops": None, "busy_pct": None,
            })
        out.sort(key=lambda x: (not x["system"], -x["total_gb"]))
        return out[:4]

    def _dmi_info(self) -> dict:
        if self._dmi is None:
            model = _safe(self.api.sysctl_str, "hw.model")
            self._dmi = {"board_vendor": "Apple" if model else None, "board_name": model,
                         "bios_version": None, "product_name": model}
        return self._dmi

    def read(self) -> dict:
        gib = 1024 ** 3
        ram = dict.fromkeys(("ram_total_gb", "ram_used_gb", "ram_percent",
                             "ram_available_gb", "ram_buffers_gb", "ram_cached_gb"))
        swap = dict.fromkeys(("swap_used_gb", "swap_total_gb", "swap_percent"))
        m = _safe(self.api.memory)
        if m and m["total"]:
            ps = m["page_size"]
            # Activity Monitor's "Memory Used": app memory (anonymous minus
            # purgeable) + wired + compressed. Cache = file-backed pages
            # + purgeable (macOS frees them on its own).
            app_pages = max(0, m["internal"] - m["purgeable"])
            used = min(m["total"], (app_pages + m["wired"] + m["compressed"]) * ps)
            cached = (m["external"] + m["purgeable"]) * ps
            ram.update(ram_total_gb=m["total"] / gib, ram_used_gb=used / gib,
                       ram_percent=round(used * 100 / m["total"]),
                       ram_available_gb=(m["total"] - used) / gib,
                       ram_cached_gb=cached / gib)
        sw = _safe(self.api.swap)
        if sw is not None:
            total, used = sw
            # macOS creates swap on demand: with no swap files, total is 0 (no bar)
            swap = {"swap_used_gb": used / gib, "swap_total_gb": total / gib,
                    "swap_percent": round(used * 100 / total) if total else None}
        rx, tx = self._net_rates()
        try:
            load = os.getloadavg()
        except OSError:
            load = None
        uptime = None if self._boot is None else max(0.0, time.time() - self._boot)
        return {
            **ram, **swap, **BLANK,
            "processes": len(_safe(self.api.pids) or ()) or None,
            "rx_mbps": None if rx is None else rx * 8 / 1_000_000,
            "tx_mbps": None if tx is None else tx * 8 / 1_000_000,
            "disks": self._disks(),
            "disk_io": [],
            "nvme_temps": [],  # SSD temperature: SMC, no public API
            "smart_block_devices": [],
            "load": load,
            "uptime_s": uptime,
            "uptime_h": None if uptime is None else uptime / 3600,
            "dmi": self._dmi_info(),
            "trim": None,  # macOS runs TRIM on its own (there is no fstrim.timer to read)
        }


def _signed64(value) -> int | None:
    """ioreg -a writes IOKit's negative integers as unsigned 64-bit values."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value - (1 << 64) if value >= 1 << 63 else value


def battery_from_ioreg(rows: list[dict]) -> dict | None:
    """AppleSmartBattery properties -> same dict as power.BatteryReader.
    No battery (desktop Mac) or no data -> None."""
    bat = next((r for r in rows if r.get("BatteryInstalled", True)), None)
    if not bat:
        return None
    cur, mx = bat.get("CurrentCapacity"), bat.get("MaxCapacity")
    cap = None
    if isinstance(cur, int) and isinstance(mx, int) and mx > 0:
        # Apple Silicon: CurrentCapacity/MaxCapacity are already % (MaxCapacity = 100);
        # Intel: both in mAh. The ratio works for both.
        cap = max(0, min(100, round(cur * 100 / mx)))
    on_ac = bat.get("ExternalConnected")
    on_ac = on_ac if isinstance(on_ac, bool) else None
    if bat.get("IsCharging"):
        status = "Charging"
    elif bat.get("FullyCharged") or (on_ac and cap == 100):
        status = "Full"
    elif on_ac:
        status = "Not charging"  # e.g. optimized charging paused at 80 %
    elif on_ac is False:
        status = "Discharging"
    else:
        status = None
    mv = bat.get("Voltage") if isinstance(bat.get("Voltage"), int) else None
    amps = _signed64(bat.get("InstantAmperage"))
    if amps is None:
        amps = _signed64(bat.get("Amperage"))
    watts = round(abs(mv * amps) / 1e6, 1) if mv and amps else None
    raw_max = bat.get("AppleRawMaxCapacity")
    if not isinstance(raw_max, int) or raw_max <= 0:
        raw_max = mx if isinstance(mx, int) and mx > 100 else None
    raw_now = bat.get("AppleRawCurrentCapacity")
    if not isinstance(raw_now, int) or raw_now < 0:
        raw_now = cur if isinstance(cur, int) and isinstance(mx, int) and mx > 100 else None
    design = bat.get("DesignCapacity") if isinstance(bat.get("DesignCapacity"), int) else None

    def wh(mah):
        return round(mah * mv / 1e6, 1) if mah and mv else None

    cycles = bat.get("CycleCount")
    return {"capacity": cap, "status": status, "watts": watts, "charge_limit": None,
            "on_ac": on_ac, "energy_full_wh": wh(raw_max),
            "energy_full_design_wh": wh(design), "energy_now_wh": wh(raw_now),
            "health_percent": round(raw_max * 100 / design) if raw_max and design else None,
            "cycle_count": cycles if isinstance(cycles, int) and not isinstance(cycles, bool)
            else None}


class MacBatteryReader:
    """AppleSmartBattery from the IOKit registry (no root). `ioreg` runs at most
    every 10 s, and in the background after the first read."""

    def __init__(self, api):
        self._cached = Cached(lambda: api.ioreg("AppleSmartBattery"), ttl=10.0,
                              backoff_max=120.0)

    def read(self) -> dict | None:
        return battery_from_ioreg(self._cached.get() or [])


def _gpu_vendor(cls: str) -> str | None:
    low = cls.lower()
    if low.startswith("agx"):
        return "apple"
    for frag, vendor in (("amd", "amd"), ("radeon", "amd"), ("intel", "intel"),
                         ("nvaccelerator", "nvidia"), ("nvidia", "nvidia")):
        if frag in low:
            return vendor
    return None


def gpu_from_ioreg(rows: list[dict], fallback_name: str | None = None) -> dict | None:
    """IOAccelerator entries -> the active GPU (gpu.GpuReader format). With two
    GPUs (Intel MacBook Pro with AMD) the discrete one is preferred."""
    best, rank = None, -1
    for row in rows:
        stats = row.get("PerformanceStatistics")
        if not isinstance(stats, dict):
            continue
        vendor = _gpu_vendor(str(row.get("IOClass") or ""))
        r = {"amd": 3, "nvidia": 3, "apple": 2, "intel": 1}.get(vendor, 0)
        if r > rank:
            best, rank = (row, stats, vendor), r
    if best is None:
        return None
    row, stats, vendor = best

    def num(*keys):
        for k in keys:
            v = stats.get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                return float(v)
        return None

    name = row.get("model")
    if isinstance(name, bytes):
        name = name.split(b"\0", 1)[0].decode("utf-8", errors="replace")
    if not name:
        name = f"{fallback_name} GPU" if vendor == "apple" and fallback_name else (
            str(row.get("IOClass") or "GPU"))
    cores = row.get("gpu-core-count")
    if isinstance(cores, int) and not isinstance(cores, bool) and cores > 0:
        name = f"{name} ({cores} cores)"
    util = num("Device Utilization %", "GPU Activity(%)")
    in_use = num("In use system memory")
    vram_used = num("vramUsedBytes")
    vram_total = num("VRAM,totalMB")
    return {
        "vendor": vendor, "name": hw_names.clean(name),
        "temp": num("Temperature(C)"),  # only some AMD GPUs publish it; Apple Silicon does not
        "util": util,
        "power": None,  # GPU watts: powermetrics (root)
        # Unified memory (Apple Silicon): what the GPU has in use, no total of its own
        "vram_used": round(vram_used / 1048576) if vram_used is not None else (
            round(in_use / 1048576) if in_use is not None else None),
        "vram_total": vram_total,
        "clock_mhz": None,
        "vram_clock_mhz": None,
    }


class MacGpuReader:
    """GPU usage (and memory in use) from IOAccelerator/PerformanceStatistics,
    without root. No hybrid/integrated mode (that is supergfxctl, Linux only)."""

    def __init__(self, api, enabled: bool = True):
        self.enabled = enabled
        brand = _safe(api.sysctl_str, "machdep.cpu.brand_string")
        self._name = brand if brand and brand.startswith("Apple") else None
        self._cached = Cached(lambda: api.ioreg("IOAccelerator"), ttl=2.0,
                              backoff_max=60.0) if enabled else None

    def invalidate(self) -> None:
        return None

    def read(self) -> dict:
        active = None
        if self._cached is not None:
            active = gpu_from_ioreg(self._cached.get() or [], self._name)
        return {"mode": None, "pending": None, "pending_action": None, "supported": [],
                "active": active}

    @staticmethod
    def vram_processes(active=None):
        return {"available": False, "reason": "nvidia-smi no está disponible",
                "reason_code": "no_nvidia", "vendor": (active or {}).get("vendor"),
                "procs": []}


class MacProcReader:
    """Processes by CPU usage and resident memory. Own processes are measured per tick
    with libproc (exact delta); macOS does not let other users' processes (root,
    _windowserver...) be opened without root, so they come from `ps` (setuid), cached
    3 s in the background. That way kernel_task and WindowServer also show up."""

    def __init__(self, api, clock=time.monotonic, ps_ttl: float = 3.0):
        self.api, self._clock = api, clock
        self._last: dict[int, int] = {}
        self._last_ts: float | None = None
        self._mem: list[dict] = []
        self._ps = Cached(api.ps, ttl=ps_ttl, backoff_max=60.0, sync_first=False,
                          initial=None)
        self.names: dict[int, str] = {}

    def read(self, top: int = 5, include_idle: bool = False) -> list[dict]:
        now = self._clock()
        pids = _safe(self.api.pids) or []
        dt = None if self._last_ts is None else now - self._last_ts
        ncpu = os.cpu_count() or 1
        current, rows, mem, names, hidden = {}, [], [], {}, set()
        for pid in pids:
            stats = self.api.process_stats(pid)
            if stats is None:
                hidden.add(pid)
                continue
            cpu_ns, rss = stats
            # Name: only asked for new pids (one syscall fewer per process and tick)
            name = (self.names.get(pid) if pid in self._last else None) \
                or self.api.process_name(pid) or str(pid)
            current[pid], names[pid] = cpu_ns, name
            mem_mb = rss // (1024 * 1024)
            if mem_mb > 0:
                mem.append({"pid": pid, "name": name[:24], "mem_mb": mem_mb})
            prev = self._last.get(pid)
            if prev is None or not dt or dt <= 0 or cpu_ns < prev:
                continue
            cpu = (cpu_ns - prev) / 1e9 / dt / ncpu * 100  # % of the WHOLE CPU
            if cpu <= 0 and not include_idle:
                continue
            rows.append({"pid": pid, "name": name[:24], "cpu": round(cpu, 1),
                         "cpu_core": round(cpu * ncpu, 1), "mem_mb": mem_mb,
                         "last_cpu": None})
        if hidden or not pids:
            for pid, name, pcpu, rss_kib in self._ps.get() or []:
                # pid 0 = kernel_task: libproc does not list it, ps does
                if pid in current or (pids and pid not in hidden and pid != 0):
                    continue
                names[pid] = name
                mem_mb = rss_kib // 1024
                if mem_mb > 0:
                    mem.append({"pid": pid, "name": name[:24], "mem_mb": mem_mb})
                if pcpu <= 0 and not include_idle:
                    continue
                rows.append({"pid": pid, "name": name[:24], "cpu": round(pcpu / ncpu, 1),
                             "cpu_core": round(pcpu, 1), "mem_mb": mem_mb, "last_cpu": None})
        self._last, self._last_ts, self.names = current, now, names
        self._mem = sorted(mem, key=lambda r: r["mem_mb"], reverse=True)
        rows.sort(key=lambda r: (r["cpu"], r["mem_mb"]), reverse=True)
        return rows[:top]

    @staticmethod
    def by_core(per_core: int = 5) -> dict:
        return {}  # macOS does not report each process's last core

    def top_memory(self, top: int = 8) -> list[dict]:
        return self._mem[:top]


class MacPowerReader:
    """CPU package watts: only `powermetrics` (root). sudo is never requested."""

    available = False

    @staticmethod
    def read_watts() -> None:
        return None


class MacFanReader:
    """Fan RPM lives in the SMC (no public API): not read. Controls nothing."""

    @staticmethod
    def read(_profile=None) -> list[dict]:
        return []

    @staticmethod
    def meta() -> dict:
        return {"schema_version": None, "active_profile": None,
                "guardian": {"mode": None, "running": False}}

    def persist_max(self) -> None:
        return None
