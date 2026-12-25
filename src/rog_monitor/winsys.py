"""Read-only readers for Windows (ctypes + WinAPI, no new dependencies).

The Windows TUI shows CPU (total and per-core usage, frequency), RAM and page
file, fixed disks, network, battery, processes and the NVIDIA GPU (NVML, the
same code as on Linux). Windows does not expose CPU temperatures without a kernel
driver; if LibreHardwareMonitor is open with its web server turned on
(Options -> Remote Web Server, port 8085), they are read from there: CPU,
GPU and disk temperatures, CPU package watts and fan RPM (read-only).

Nothing here writes to the system or asks for administrator rights.

Designed to be testable on Linux: every WinAPI call lives in `WinApi`;
the readers take an object with the same interface, so the tests use a fake one.
"""

from __future__ import annotations

import ctypes
import json
import os
import shutil
import string
import time
import urllib.request

from . import hw_names
from .cached import Cached
from .memory_info import BLANK

# ---------------------------------------------------------------------------
# Structures (fixed sizes, verifiable on any platform)
# ---------------------------------------------------------------------------

_u8, _u16, _u32, _u64 = ctypes.c_uint8, ctypes.c_uint16, ctypes.c_uint32, ctypes.c_uint64


class _MemoryStatusEx(ctypes.Structure):
    _fields_ = [("dwLength", _u32), ("dwMemoryLoad", _u32),
                ("ullTotalPhys", _u64), ("ullAvailPhys", _u64),
                ("ullTotalPageFile", _u64), ("ullAvailPageFile", _u64),
                ("ullTotalVirtual", _u64), ("ullAvailVirtual", _u64),
                ("ullAvailExtendedVirtual", _u64)]


class _PowerStatus(ctypes.Structure):
    _fields_ = [("ACLineStatus", _u8), ("BatteryFlag", _u8),
                ("BatteryLifePercent", _u8), ("SystemStatusFlag", _u8),
                ("BatteryLifeTime", _u32), ("BatteryFullLifeTime", _u32)]


class _ProcPerf(ctypes.Structure):
    """SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION (48 bytes on x64)."""
    _fields_ = [("IdleTime", ctypes.c_int64), ("KernelTime", ctypes.c_int64),
                ("UserTime", ctypes.c_int64), ("DpcTime", ctypes.c_int64),
                ("InterruptTime", ctypes.c_int64), ("InterruptCount", _u32)]


class _ProcPower(ctypes.Structure):
    """PROCESSOR_POWER_INFORMATION (CallNtPowerInformation, class 11)."""
    _fields_ = [("Number", _u32), ("MaxMhz", _u32), ("CurrentMhz", _u32),
                ("MhzLimit", _u32), ("MaxIdleState", _u32), ("CurrentIdleState", _u32)]


class _Guid(ctypes.Structure):
    _fields_ = [("d1", _u32), ("d2", _u16), ("d3", _u16), ("d4", _u8 * 8)]


class _IfRow2(ctypes.Structure):
    """MIB_IF_ROW2 (1352 bytes). WCHAR as uint16 so the size matches
    Windows also when tested on Linux (where c_wchar is 4 bytes)."""
    _fields_ = [
        ("InterfaceLuid", _u64), ("InterfaceIndex", _u32), ("InterfaceGuid", _Guid),
        ("Alias", _u16 * 257), ("Description", _u16 * 257),
        ("PhysicalAddressLength", _u32), ("PhysicalAddress", _u8 * 32),
        ("PermanentPhysicalAddress", _u8 * 32), ("Mtu", _u32), ("Type", _u32),
        ("TunnelType", _u32), ("MediaType", _u32), ("PhysicalMediumType", _u32),
        ("AccessType", _u32), ("DirectionType", _u32), ("Flags", _u8),
        ("OperStatus", _u32), ("AdminStatus", _u32), ("MediaConnectState", _u32),
        ("NetworkGuid", _Guid), ("ConnectionType", _u32),
        ("TransmitLinkSpeed", _u64), ("ReceiveLinkSpeed", _u64),
        ("InOctets", _u64), ("InUcastPkts", _u64), ("InNUcastPkts", _u64),
        ("InDiscards", _u64), ("InErrors", _u64), ("InUnknownProtos", _u64),
        ("InUcastOctets", _u64), ("InMulticastOctets", _u64), ("InBroadcastOctets", _u64),
        ("OutOctets", _u64), ("OutUcastPkts", _u64), ("OutNUcastPkts", _u64),
        ("OutDiscards", _u64), ("OutErrors", _u64), ("OutUcastOctets", _u64),
        ("OutMulticastOctets", _u64), ("OutBroadcastOctets", _u64), ("OutQLen", _u64),
    ]


class _ProcessEntry32W(ctypes.Structure):
    _fields_ = [("dwSize", _u32), ("cntUsage", _u32), ("th32ProcessID", _u32),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", _u32),
                ("cntThreads", _u32), ("th32ParentProcessID", _u32),
                ("pcPriClassBase", ctypes.c_int32), ("dwFlags", _u32),
                ("szExeFile", _u16 * 260)]


class _ProcMemCounters(ctypes.Structure):
    _fields_ = [("cb", _u32), ("PageFaultCount", _u32),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]


IF_TYPE_SOFTWARE_LOOPBACK = 24
IF_FLAG_HARDWARE = 0x01   # InterfaceAndOperStatusFlags.HardwareInterface
IF_FLAG_FILTER = 0x02     # FilterInterface: filter layer that duplicates counters
DRIVE_FIXED = 3
TH32CS_SNAPPROCESS = 0x2
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION = 8
PROCESSOR_INFORMATION = 11


def _wstr(arr) -> str:
    """0-terminated uint16 (WCHAR) array -> str."""
    data = bytearray()
    for code in arr:
        if code == 0:
            break
        data += int(code).to_bytes(2, "little")
    return data.decode("utf-16-le", errors="replace")


# ---------------------------------------------------------------------------
# WinAPI layer (only instantiated on Windows)
# ---------------------------------------------------------------------------


class WinApi:
    """Calls to kernel32/ntdll/powrprof/iphlpapi/psapi. Each method returns
    Python values or raises OSError; it never writes to the system."""

    def __init__(self):
        wd = ctypes.WinDLL  # only exists on Windows
        self.k32 = wd("kernel32", use_last_error=True)
        self.ntdll = wd("ntdll")
        self.powrprof = wd("powrprof")
        self.iphlp = wd("iphlpapi")
        vp = ctypes.c_void_p
        self.k32.CreateToolhelp32Snapshot.restype = vp
        self.k32.CreateToolhelp32Snapshot.argtypes = [_u32, _u32]
        self.k32.Process32FirstW.argtypes = [vp, ctypes.POINTER(_ProcessEntry32W)]
        self.k32.Process32NextW.argtypes = [vp, ctypes.POINTER(_ProcessEntry32W)]
        self.k32.OpenProcess.restype = vp
        self.k32.OpenProcess.argtypes = [_u32, ctypes.c_int, _u32]
        self.k32.CloseHandle.argtypes = [vp]
        p64 = ctypes.POINTER(_u64)
        self.k32.GetProcessTimes.argtypes = [vp, p64, p64, p64, p64]
        self.k32.K32GetProcessMemoryInfo.argtypes = [vp, ctypes.POINTER(_ProcMemCounters), _u32]
        self.k32.GetTickCount64.restype = _u64
        self.iphlp.GetIfTable2.argtypes = [ctypes.POINTER(vp)]
        self.iphlp.FreeMibTable.argtypes = [vp]
        self.ncpu = os.cpu_count() or 1

    # -- CPU --------------------------------------------------------------
    def system_times(self) -> tuple[int, int, int]:
        """(idle, kernel, user) accumulated in 100 ns units. kernel includes idle."""
        idle, kernel, user = _u64(), _u64(), _u64()
        if not self.k32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel),
                                       ctypes.byref(user)):
            raise ctypes.WinError(ctypes.get_last_error())
        return idle.value, kernel.value, user.value

    def per_cpu_times(self) -> list[tuple[int, int, int]]:
        arr = (_ProcPerf * self.ncpu)()
        ret = _u32()
        status = self.ntdll.NtQuerySystemInformation(
            SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION, ctypes.byref(arr),
            ctypes.sizeof(arr), ctypes.byref(ret))
        if status != 0:
            raise OSError(f"NtQuerySystemInformation: 0x{status & 0xFFFFFFFF:08x}")
        n = ret.value // ctypes.sizeof(_ProcPerf)
        return [(a.IdleTime, a.KernelTime, a.UserTime) for a in arr[:n]]

    def cpu_mhz(self) -> list[int]:
        arr = (_ProcPower * self.ncpu)()
        status = self.powrprof.CallNtPowerInformation(
            PROCESSOR_INFORMATION, None, 0, ctypes.byref(arr), ctypes.sizeof(arr))
        if status != 0:
            raise OSError(f"CallNtPowerInformation: 0x{status & 0xFFFFFFFF:08x}")
        return [a.CurrentMhz for a in arr]

    @staticmethod
    def _reg(path: str, names: tuple[str, ...]) -> dict[str, str | None]:
        import winreg  # noqa: PLC0415 (Windows only)
        out: dict[str, str | None] = dict.fromkeys(names)
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path) as key:
                for name in names:
                    try:
                        value = winreg.QueryValueEx(key, name)[0]
                        out[name] = str(value).strip() or None
                    except OSError:
                        pass
        except OSError:
            pass
        return out

    def cpu_name(self) -> str | None:
        return self._reg(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
                         ("ProcessorNameString",))["ProcessorNameString"]

    def bios(self) -> dict[str, str | None]:
        return self._reg(r"HARDWARE\DESCRIPTION\System\BIOS",
                         ("SystemManufacturer", "SystemProductName", "BaseBoardManufacturer",
                          "BaseBoardProduct", "BIOSVersion"))

    # -- Memory, power, time ----------------------------------------
    def memory(self) -> dict[str, int]:
        st = _MemoryStatusEx()
        st.dwLength = ctypes.sizeof(st)
        if not self.k32.GlobalMemoryStatusEx(ctypes.byref(st)):
            raise ctypes.WinError(ctypes.get_last_error())
        return {"total_phys": st.ullTotalPhys, "avail_phys": st.ullAvailPhys,
                "total_page": st.ullTotalPageFile, "avail_page": st.ullAvailPageFile}

    def power_status(self) -> dict[str, int]:
        st = _PowerStatus()
        if not self.k32.GetSystemPowerStatus(ctypes.byref(st)):
            raise ctypes.WinError(ctypes.get_last_error())
        return {"ac": st.ACLineStatus, "flag": st.BatteryFlag,
                "percent": st.BatteryLifePercent, "life_s": st.BatteryLifeTime}

    def uptime_s(self) -> float:
        return self.k32.GetTickCount64() / 1000.0

    # -- Disks and network --------------------------------------------------
    def fixed_drives(self) -> list[dict]:
        out = []
        for letter in string.ascii_uppercase:
            root = f"{letter}:\\"
            if self.k32.GetDriveTypeW(ctypes.c_wchar_p(root)) != DRIVE_FIXED:
                continue
            name = ctypes.create_unicode_buffer(261)
            fs = ctypes.create_unicode_buffer(261)
            ok = self.k32.GetVolumeInformationW(ctypes.c_wchar_p(root), name, 261, None,
                                                None, None, fs, 261)
            out.append({"root": root, "label": name.value if ok else "",
                        "fstype": fs.value.lower() if ok else ""})
        return out

    def net_bytes(self) -> tuple[int, int]:
        table = ctypes.c_void_p()
        status = self.iphlp.GetIfTable2(ctypes.byref(table))
        if status != 0:
            raise OSError(f"GetIfTable2: {status}")
        try:
            count = _u32.from_address(table.value).value
            rows = (_IfRow2 * count).from_address(table.value + 8)
            return sum_if_octets(rows)
        finally:
            self.iphlp.FreeMibTable(table)

    # -- Processes ----------------------------------------------------------
    def processes(self) -> list[tuple[int, str]]:
        snap = self.k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap in (None, ctypes.c_void_p(-1).value):
            raise ctypes.WinError(ctypes.get_last_error())
        out = []
        try:
            entry = _ProcessEntry32W()
            entry.dwSize = ctypes.sizeof(entry)
            ok = self.k32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                out.append((int(entry.th32ProcessID), _wstr(entry.szExeFile)))
                ok = self.k32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            self.k32.CloseHandle(snap)
        return out

    def process_stats(self, pid: int) -> tuple[int, int] | None:
        """(kernel+user CPU time in 100 ns, working set in bytes) or None if
        the process cannot be opened (protected, another user's or already finished)."""
        handle = self.k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
        if not handle:
            return None
        try:
            c, e, k, u = _u64(), _u64(), _u64(), _u64()
            if not self.k32.GetProcessTimes(handle, ctypes.byref(c), ctypes.byref(e),
                                            ctypes.byref(k), ctypes.byref(u)):
                return None
            mem = _ProcMemCounters()
            mem.cb = ctypes.sizeof(mem)
            ws = mem.WorkingSetSize if self.k32.K32GetProcessMemoryInfo(
                handle, ctypes.byref(mem), mem.cb) else 0
            return k.value + u.value, int(ws)
        finally:
            self.k32.CloseHandle(handle)

    def locale_name(self) -> str | None:
        buf = ctypes.create_unicode_buffer(85)
        return buf.value if self.k32.GetUserDefaultLocaleName(buf, 85) else None


def sum_if_octets(rows) -> tuple[int, int]:
    """(rx, tx) summing only real hardware interfaces: no loopback or filter
    layers (Windows lists the same card several times with the same bytes)."""
    rx = tx = 0
    for row in rows:
        if row.Type == IF_TYPE_SOFTWARE_LOOPBACK:
            continue
        if not row.Flags & IF_FLAG_HARDWARE or row.Flags & IF_FLAG_FILTER:
            continue
        rx += row.InOctets
        tx += row.OutOctets
    return rx, tx


# ---------------------------------------------------------------------------
# LibreHardwareMonitor (optional): read-only temperatures, watts and RPM
# ---------------------------------------------------------------------------

LHM_URL = "http://127.0.0.1:8085/data.json"
_HW_KINDS = (  # (SensorId or ImageURL fragment, hardware type)
    ("intelcpu", "cpu"), ("amdcpu", "cpu"), ("cpu.png", "cpu"),
    ("gpu-nvidia", "gpu"), ("gpu-amd", "gpu"), ("gpu-intel", "gpu"),
    ("nvidia.png", "gpu"), ("ati.png", "gpu"), ("amd.png", "gpu"), ("intel.png", "gpu"),
    ("nvme", "disk"), ("hdd", "disk"), ("ssd", "disk"),
    ("lpc", "board"), ("mainboard", "board"), ("battery", "battery"),
)


def _kind_of(text: str) -> str | None:
    low = (text or "").lower()
    for frag, kind in _HW_KINDS:
        if frag in low:
            return kind
    return None


def _value(raw) -> float | None:
    """"64,0 °C" / "45.2 W" / "1234 RPM" -> number (decimal comma included)."""
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    if not isinstance(raw, str):
        return None
    num = raw.strip().split(" ")[0].replace(",", ".")
    try:
        return float(num)
    except ValueError:
        return None


_UNIT_TYPES = {"°C": "Temperature", "W": "Power", "RPM": "Fan", "%": "Load",
               "MHz": "Clock", "MB": "SmallData", "GB": "Data"}


def parse_lhm(data) -> list[dict]:
    """LibreHardwareMonitor data.json tree -> flat list of sensors
    {kind, hw, type, name, value, index}. Tolerates versions without SensorId/Type."""
    out: list[dict] = []

    def walk(node, kind, hw, depth):
        if not isinstance(node, dict) or depth > 12:
            return
        text = str(node.get("Text") or "")
        sid = str(node.get("SensorId") or "")
        children = node.get("Children") or []
        node_kind = _kind_of(sid) or _kind_of(str(node.get("ImageURL") or ""))
        if children:
            if node_kind and not sid:  # nodo de hardware
                kind, hw = node_kind, text
            for child in children:
                walk(child, kind, hw, depth + 1)
            return
        value = _value(node.get("Value"))
        if value is None:
            return
        stype = node.get("Type")
        if not stype:
            unit = str(node.get("Value") or "").strip().split(" ")[-1]
            stype = _UNIT_TYPES.get(unit)
        out.append({"kind": _kind_of(sid) or kind, "hw": hw, "type": stype,
                    "name": text, "value": value, "sid": sid})

    walk(data, None, "", 0)
    return out


def _fetch_lhm(url: str) -> list[dict] | None:
    try:
        with urllib.request.urlopen(url, timeout=0.8) as resp:  # noqa: S310 (localhost)
            raw = resp.read(4 * 1024 * 1024)
        return parse_lhm(json.loads(raw.decode("utf-8", errors="replace")))
    except (OSError, ValueError):
        return None


class LhmSource:
    """LibreHardwareMonitor sensors over local HTTP. Queried in the
    background (the tick never waits); if it is not open, it retries every minute.
    $ROG_LHM_URL changes the address; empty turns it off."""

    def __init__(self, url: str | None = None, fetch=None):
        self.url = os.environ.get("ROG_LHM_URL", LHM_URL) if url is None else url
        fetch = fetch or _fetch_lhm
        self._cached = Cached(lambda: fetch(self.url), ttl=2.0, backoff_max=60.0,
                              sync_first=False, initial=None) if self.url else None

    def sensors(self) -> list[dict]:
        return (self._cached.get() if self._cached else None) or []

    def pick(self, kind: str, stype: str, *names: str) -> float | None:
        """First sensor of that hardware/type whose name starts with any of `names`
        (in order of preference)."""
        rows = [s for s in self.sensors() if s["kind"] == kind and s["type"] == stype]
        for name in names:
            for s in rows:
                if s["name"].lower().startswith(name.lower()):
                    return s["value"]
        return None

    def available(self) -> bool:
        return bool(self.sensors())


# ---------------------------------------------------------------------------
# Readers with the same shape as the Linux ones
# ---------------------------------------------------------------------------


def _delta_pct(prev, now) -> float | None:
    """% busy between two (idle, kernel, user) samples; kernel includes idle (as on Windows)."""
    if prev is None or now is None:
        return None
    di = now[0] - prev[0]
    dt = (now[1] - prev[1]) + (now[2] - prev[2])
    if dt <= 0 or not 0 <= di <= dt:
        return None
    return (1 - di / dt) * 100


class WinCpuReader:
    def __init__(self, api, sensors: LhmSource | None = None):
        self.api, self.sensors = api, sensors
        self.model = hw_names.clean(self._safe(api.cpu_name) or "CPU")
        self._prev = self._safe(api.system_times)
        self._prev_cores = self._safe(api.per_cpu_times) or []

    @staticmethod
    def _safe(fn):
        try:
            return fn()
        except (OSError, AttributeError, ValueError):
            return None

    def _temps(self) -> tuple[list[float], float | None]:
        if not self.sensors:
            return [], None
        rows = [s for s in self.sensors.sensors()
                if s["kind"] == "cpu" and s["type"] == "Temperature"]
        cores = [s["value"] for s in rows if s["name"].lower().startswith("core #")
                 and "distance" not in s["name"].lower()]
        package = self.sensors.pick("cpu", "Temperature", "CPU Package", "Core (Tctl/Tdie)",
                                    "CPU (Tctl/Tdie)", "Core (Tctl)", "Core Max")
        return cores, package

    def read(self) -> dict:
        now = self._safe(self.api.system_times)
        cores_now = self._safe(self.api.per_cpu_times) or []
        mhz = self._safe(self.api.cpu_mhz) or []
        total = _delta_pct(self._prev, now)
        grid = []
        for i, row in enumerate(cores_now):
            pct = _delta_pct(self._prev_cores[i] if i < len(self._prev_cores) else None, row)
            grid.append({
                "cpu": i,
                "usage": max(0, min(100, round(pct))) if pct is not None else 0,
                "usage_ok": pct is not None,
                "ghz": round(mhz[i] / 1000, 2) if i < len(mhz) and mhz[i] else None,
                "temp": None,
                "core_id": None,
            })
        self._prev, self._prev_cores = now, cores_now
        cores, package = self._temps()
        if not cores and package is not None:
            cores = [package]
        freqs = [m / 1000 for m in mhz if m]
        return {
            "model": self.model,
            "cores": cores,
            "core_grid": grid,
            "usage": round(total, 1) if total is not None else None,
            "iowait": None,
            "steal": None,
            "avg": round(sum(cores) / len(cores), 1) if cores else None,
            "max": round(max(cores), 1) if cores else None,
            "min": round(min(cores), 1) if cores else None,
            "package": package,
            "hot90": sum(1 for c in cores if c >= 90) if cores else None,
            "freq_ghz": round(sum(freqs) / len(freqs), 2) if freqs else None,
            "governor": None,
            "driver": None,
            "epp": None,
            "throttle_count": None,
            "throttle_ms": None,
            "throttle_delta": 0,
            "throttle_ms_delta": 0,
            "throttled_now": False,
        }


class WinPowerReader:
    """CPU package watts: only with LibreHardwareMonitor (Windows has no RAPL
    accessible without a driver)."""

    def __init__(self, sensors: LhmSource | None):
        self.sensors = sensors

    @property
    def available(self) -> bool:
        return bool(self.sensors and self.sensors.available())

    def read_watts(self) -> float | None:
        if not self.sensors:
            return None
        watts = self.sensors.pick("cpu", "Power", "CPU Package", "Package")
        return round(watts, 1) if watts is not None else None


class WinFanReader:
    """Read-only fan RPM (LibreHardwareMonitor). Controls nothing."""

    def __init__(self, sensors: LhmSource | None):
        self.sensors = sensors

    def read(self, _profile=None) -> list[dict]:
        if not self.sensors:
            return []
        return [{"label": s["name"], "rpm": int(s["value"]), "percent": None}
                for s in self.sensors.sensors() if s["type"] == "Fan"]

    @staticmethod
    def meta() -> dict:
        return {"schema_version": None, "active_profile": None,
                "guardian": {"mode": None, "running": False}}

    def persist_max(self) -> None:
        return None


class WinGpuReader:
    """The NVIDIA GPU comes from NVML (gpu.GpuReader, same as on Linux). Without NVIDIA,
    or if NVML gives no temperature, it is filled in from LibreHardwareMonitor."""

    def __init__(self, base, sensors: LhmSource | None):
        self.base, self.sensors = base, sensors

    def invalidate(self) -> None:
        self.base.invalidate()

    def vram_processes(self, active=None):
        return self.base.vram_processes(active)

    def _from_lhm(self) -> dict | None:
        s = self.sensors
        if not s:
            return None
        temp = s.pick("gpu", "Temperature", "GPU Core", "GPU Hot Spot", "GPU")
        util = s.pick("gpu", "Load", "GPU Core", "D3D 3D", "GPU")
        if temp is None and util is None:
            return None
        hw = next((r["hw"] for r in s.sensors() if r["kind"] == "gpu"), "") or "GPU"
        low = hw.lower()
        vendor = "nvidia" if "nvidia" in low or "geforce" in low else (
            "amd" if "amd" in low or "radeon" in low else ("intel" if "intel" in low else None))
        return {
            "vendor": vendor, "name": hw_names.clean(hw), "temp": temp, "util": util,
            "power": s.pick("gpu", "Power", "GPU Package", "GPU Power", "GPU Core"),
            "vram_used": s.pick("gpu", "SmallData", "GPU Memory Used", "D3D Dedicated Memory Used"),
            "vram_total": s.pick("gpu", "SmallData", "GPU Memory Total"),
            "clock_mhz": s.pick("gpu", "Clock", "GPU Core"),
            "vram_clock_mhz": s.pick("gpu", "Clock", "GPU Memory"),
        }

    def read(self) -> dict:
        info = self.base.read()
        active = info.get("active")
        if active is None:
            info["active"] = self._from_lhm() if self.base.enabled else None
        elif active.get("temp") is None:
            lhm = self._from_lhm() or {}
            active["temp"] = lhm.get("temp")
        return info


class WinBatteryReader:
    """GetSystemPowerStatus. Without a battery (BatteryFlag 128) returns None, same
    as on Linux."""

    NO_BATTERY, UNKNOWN, CHARGING = 128, 255, 8

    def __init__(self, api):
        self.api = api

    def read(self) -> dict | None:
        try:
            st = self.api.power_status()
        except OSError:
            return None
        if st["flag"] == self.UNKNOWN or st["flag"] & self.NO_BATTERY:
            return None
        cap = st["percent"] if st["percent"] <= 100 else None
        on_ac = {0: False, 1: True}.get(st["ac"])
        if st["flag"] & self.CHARGING:
            status = "Charging"
        elif on_ac and cap == 100:
            status = "Full"
        elif on_ac:
            status = "Not charging"
        elif on_ac is False:
            status = "Discharging"
        else:
            status = None
        return {"capacity": cap, "status": status, "watts": None, "charge_limit": None,
                "on_ac": on_ac, "energy_full_wh": None, "energy_full_design_wh": None,
                "energy_now_wh": None, "health_percent": None, "cycle_count": None}


class WinSysReader:
    NET_MIN_DT = 0.05
    MIN_DISK_BYTES = 5e9  # same as Linux: no small system partitions

    def __init__(self, api, sensors: LhmSource | None = None, disk_usage=None):
        self.api, self.sensors = api, sensors
        self._disk_usage = disk_usage or shutil.disk_usage
        self._net_last = self._net()
        self._net_ts = time.monotonic()
        self._dmi = None
        self._system_drive = (os.environ.get("SystemDrive") or "C:").upper().rstrip("\\") + "\\"

    def _net(self):
        try:
            return self.api.net_bytes()
        except OSError:
            return None

    def _net_rates(self):
        now = time.monotonic()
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

    def _disk_temps(self) -> list[float]:
        if not self.sensors:
            return []
        temps, seen = [], set()
        for s in self.sensors.sensors():
            if s["kind"] == "disk" and s["type"] == "Temperature" and s["hw"] not in seen:
                seen.add(s["hw"])  # first temperature of each disk (the main one)
                temps.append(s["value"])
        return temps

    def _disks(self) -> list[dict]:
        try:
            drives = self.api.fixed_drives()
        except OSError:
            return []
        out = []
        for d in drives:
            try:
                usage = self._disk_usage(d["root"])
            except OSError:
                continue
            if usage.total < self.MIN_DISK_BYTES:
                continue
            root = d["root"].upper()
            out.append({
                "mount": d["root"],
                "label": root.rstrip("\\") + (" " + d["label"] if d.get("label") else ""),
                "used_gb": usage.used / 1e9,
                "total_gb": usage.total / 1e9,
                "percent": round(usage.used * 100 / usage.total),
                "fstype": d.get("fstype") or "",
                "model": "",
                "block_dev": root.rstrip("\\"),
                "removable": False,
                "temp": None,
                "system": root == self._system_drive,
                "read_mbps": None, "write_mbps": None,
                "read_iops": None, "write_iops": None, "busy_pct": None,
            })
        out.sort(key=lambda x: (not x["system"], -x["total_gb"]))
        return out[:4]

    def _dmi_info(self) -> dict:
        if self._dmi is None:
            try:
                b = self.api.bios()
            except (OSError, AttributeError):
                b = {}
            self._dmi = {"board_vendor": b.get("BaseBoardManufacturer"),
                         "board_name": b.get("BaseBoardProduct"),
                         "bios_version": b.get("BIOSVersion"),
                         "product_name": b.get("SystemProductName")}
        return self._dmi

    def read(self) -> dict:
        gib = 1024 ** 3
        ram = dict.fromkeys(("ram_total_gb", "ram_used_gb", "ram_percent",
                             "ram_available_gb", "ram_buffers_gb", "ram_cached_gb"))
        swap = dict.fromkeys(("swap_used_gb", "swap_total_gb", "swap_percent"))
        extra = dict(BLANK)
        try:
            m = self.api.memory()
        except OSError:
            m = None
        if m and m["total_phys"]:
            used = m["total_phys"] - m["avail_phys"]
            ram.update(ram_total_gb=m["total_phys"] / gib, ram_used_gb=used / gib,
                       ram_percent=round(used * 100 / m["total_phys"]),
                       ram_available_gb=m["avail_phys"] / gib)
            # GlobalMemoryStatusEx: the "page file" pair is the commit limit and what is left
            extra.update(committed_gb=(m["total_page"] - m["avail_page"]) / gib,
                         commit_limit_gb=m["total_page"] / gib)
            # Page file = commit limit - physical RAM (approx., like
            # Task Manager); never negative.
            page_total = max(0, m["total_page"] - m["total_phys"])
            page_used = max(0, (m["total_page"] - m["avail_page"]) - used)
            page_used = min(page_used, page_total)
            swap = {"swap_used_gb": page_used / gib, "swap_total_gb": page_total / gib,
                    "swap_percent": round(page_used * 100 / page_total) if page_total else None}
        rx, tx = self._net_rates()
        try:
            uptime = self.api.uptime_s()
        except OSError:
            uptime = None
        try:
            extra["processes"] = len(self.api.processes()) or None
        except OSError:
            pass
        return {
            **ram, **swap, **extra,
            "rx_mbps": None if rx is None else rx * 8 / 1_000_000,
            "tx_mbps": None if tx is None else tx * 8 / 1_000_000,
            "disks": self._disks(),
            "disk_io": [],
            "nvme_temps": self._disk_temps(),
            "smart_block_devices": [],
            "load": None,
            "uptime_s": uptime,
            "uptime_h": None if uptime is None else uptime / 3600,
            "dmi": self._dmi_info(),
            "trim": None,  # periodic TRIM belongs to systemd/fstrim: not read on Windows
        }


class WinProcReader:
    """Processes by CPU usage (GetProcessTimes delta) and memory (working set)."""

    def __init__(self, api, clock=time.monotonic):
        self.api, self._clock = api, clock
        self._last: dict[int, int] = {}
        self._last_ts: float | None = None
        self._mem: list[dict] = []
        self.names: dict[int, str] = {}

    def _scan(self):
        try:
            procs = self.api.processes()
        except OSError:
            return []
        rows = []
        for pid, name in procs:
            if pid in (0, 4):  # "Idle" and "System": not user processes
                continue
            stats = self.api.process_stats(pid)
            if stats is not None:
                rows.append((pid, name, stats[0], stats[1]))
        return rows

    def read(self, top: int = 5, include_idle: bool = False) -> list[dict]:
        now = self._clock()
        scan = self._scan()
        dt = None if self._last_ts is None else now - self._last_ts
        ncpu = os.cpu_count() or 1
        current, rows, mem = {}, [], []
        names = {}
        for pid, name, cpu_time, ws in scan:
            current[pid] = cpu_time
            names[pid] = name
            short = name[:-4] if name.lower().endswith(".exe") else name
            mem_mb = ws // (1024 * 1024)
            if mem_mb > 0:
                mem.append({"pid": pid, "name": short[:24], "mem_mb": mem_mb})
            prev = self._last.get(pid)
            if prev is None or not dt or dt <= 0 or cpu_time < prev:
                continue
            # 100 ns -> s; % of the WHOLE CPU (cpu_core: 100 = one core, like top)
            cpu = (cpu_time - prev) / 1e7 / dt / ncpu * 100
            if cpu <= 0 and not include_idle:
                continue
            rows.append({"pid": pid, "name": short[:24], "cpu": round(cpu, 1),
                         "cpu_core": round(cpu * ncpu, 1), "mem_mb": mem_mb,
                         "last_cpu": None})
        self._last, self._last_ts, self.names = current, now, names
        self._mem = sorted(mem, key=lambda r: r["mem_mb"], reverse=True)
        rows.sort(key=lambda r: (r["cpu"], r["mem_mb"]), reverse=True)
        return rows[:top]

    @staticmethod
    def by_core(per_core: int = 5) -> dict:
        return {}  # Windows does not give each process's last core without ETW traces

    def top_memory(self, top: int = 8) -> list[dict]:
        return self._mem[:top]  # from the last read(): a single pass per tick


class NoAura:
    @staticmethod
    def snapshot():
        return None


class NoPowerControl:
    @staticmethod
    def snapshot():
        return None
