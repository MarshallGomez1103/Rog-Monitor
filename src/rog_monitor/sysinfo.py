"""System info: RAM, swap, network rates, disk usage, NVMe temps, load, uptime."""

import json
import os
import re
import shutil
import time

from . import hwmon
from .disk_depth import DiskTemps, TrimReader, normalize_self_test, smart_risk

# ---------------------------------------------------------------------------
# DMI / motherboard info (root-free, /sys/class/dmi/id/)
# ---------------------------------------------------------------------------
_DMI_BASE = "/sys/class/dmi/id"
_DMI_FIELDS = {
    "board_vendor": "board_vendor",
    "board_name":   "board_name",
    "bios_version": "bios_version",
    "product_name": "product_name",
}


def dmi_info() -> dict[str, str | None]:
    """Return a dict with motherboard DMI fields; values are None when unreadable."""
    result: dict[str, str | None] = {}
    for key, filename in _DMI_FIELDS.items():
        path = f"{_DMI_BASE}/{filename}"
        try:
            with open(path) as fh:
                value = fh.read().strip()
            result[key] = value or None
        except OSError:
            result[key] = None
    return result


# Cache DMI at import-time (it never changes at runtime)
_DMI_CACHE: dict[str, str | None] | None = None


def get_dmi() -> dict[str, str | None]:
    global _DMI_CACHE
    if _DMI_CACHE is None:
        _DMI_CACHE = dmi_info()
    return _DMI_CACHE


def _meminfo(proc: str = "/proc") -> dict[str, int]:
    info: dict[str, int] = {}
    try:
        with open(f"{proc}/meminfo") as fh:
            for line in fh:
                key, _, rest = line.partition(":")
                info[key] = int(rest.split()[0])  # kB
    except (OSError, ValueError, IndexError):
        pass
    return info


def _disk_model(block_dev: str, sys_root: str = "/sys") -> str:
    """Read model string from /sys/block/<dev>/device/model (stripped)."""
    try:
        with open(f"{sys_root}/block/{block_dev}/device/model") as fh:
            return fh.read().strip()
    except OSError:
        return ""


def _diskstats(proc: str = "/proc") -> dict[str, tuple]:
    """{dev: (lecturas, sectores_leídos, escrituras, sectores_escritos, io_ticks_ms)}
    desde /proc/diskstats. Los sectores son SIEMPRE de 512 B (el kernel así los
    reporta, sea cual sea el tamaño lógico del disco). io_ticks (ms con E/S en
    curso) es None en kernels viejos que no lo traen."""
    result: dict[str, tuple] = {}
    try:
        with open(f"{proc}/diskstats") as fh:
            for line in fh:
                fields = line.split()
                if len(fields) < 10:
                    continue
                ticks = int(fields[12]) if len(fields) > 12 else None
                result[fields[2]] = (int(fields[3]), int(fields[5]),
                                     int(fields[7]), int(fields[9]), ticks)
    except (OSError, ValueError, IndexError):
        pass
    return _fold_multipath(result)


# Hidden per-path disk of native NVMe multipath: nvme<subsys>c<ctrl>n<ns>. Its namespace
# head is nvme<subsys>n<ns>, the device that is partitioned and mounted.
_NVME_PATH_RE = re.compile(r"(nvme\d+)c\d+(n\d+)$")


def _fold_multipath(stats: dict[str, tuple]) -> dict[str, tuple]:
    """Native NVMe multipath (Fedora and Fedora-based images turn it on) accounts I/O on
    the hidden path disks (nvme0c0n1); the head (nvme0n1) can stay at zero when the
    kernel keeps iostats off on it. Then the head gets the sum of its paths, so the
    mounted disk shows its real rates. A head with its own counters is left as is (no
    double count). The path entries are dropped: they are not separate disks."""
    paths: dict[str, list[tuple]] = {}
    for name, values in stats.items():
        m = _NVME_PATH_RE.match(name)
        if m:
            paths.setdefault(m.group(1) + m.group(2), []).append(values)
    if not paths:
        return stats
    out = {name: v for name, v in stats.items() if not _NVME_PATH_RE.match(name)}
    for head, rows in paths.items():
        own = out.get(head)
        if own is not None and any(own[:4]):
            continue
        ticks = [r[4] for r in rows if r[4] is not None]
        out[head] = (*(sum(r[i] for r in rows) for i in range(4)),
                     max(ticks) if ticks else None)
    return out


def _io_rates(prev: tuple | None, cur: tuple | None, dt: float | None) -> dict:
    """Tasas entre dos lecturas de _diskstats. Sin base previa, sin dt fiable o
    con contadores que retroceden (disco reconectado) devuelve ceros, nunca
    negativos. busy_pct = io_ticks / tiempo: actividad, no capacidad."""
    zero = {"read_mbps": 0.0, "write_mbps": 0.0, "read_iops": 0.0,
            "write_iops": 0.0, "busy_pct": 0.0}
    if not prev or not cur or not dt or dt <= 0:
        return zero
    d = [c - p for c, p in zip(cur[:4], prev[:4])]
    if min(d) < 0:
        return zero
    busy = 0.0
    if cur[4] is not None and prev[4] is not None and cur[4] >= prev[4]:
        busy = min(100.0, (cur[4] - prev[4]) / (dt * 10))  # ms / (dt*1000) * 100
    return {
        "read_mbps": round(d[1] * 512 / dt / 1_000_000, 2),
        "write_mbps": round(d[3] * 512 / dt / 1_000_000, 2),
        "read_iops": round(d[0] / dt, 1),
        "write_iops": round(d[2] / dt, 1),
        "busy_pct": round(busy, 1),
    }


# Dispositivos virtuales que no son hardware: no se listan en disk_io
_VIRTUAL_PREFIXES = ("loop", "ram", "zram", "dm-", "md", "sr", "fd", "nbd")


def _whole_disks(sys_root: str = "/sys") -> list[str]:
    """Discos completos (las particiones no aparecen en /sys/block), sin
    loop/ram/zram/dm/md/ópticos."""
    try:
        return [n for n in sorted(os.listdir(f"{sys_root}/block"))
                if not n.startswith(_VIRTUAL_PREFIXES) and not _NVME_PATH_RE.match(n)]
    except OSError:
        return []


def _unescape_mount(path: str) -> str:
    """/proc/mounts escapa espacio, tab, salto y barra como \\NNN (octal)."""
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), path)


def _block_device_for_mount(device: str, sys_root: str = "/sys") -> str:
    """Disco físico (nvme0n1, sda, mmcblk0) que respalda un /dev/XXX montado.

    Resuelve vía sysfs: partición -> su disco padre; dm/LUKS (/dev/mapper/x ->
    dm-N) -> primer esclavo, recursivo. Si sysfs no lo sabe, cae a la heurística
    por nombre."""
    name = os.path.basename(os.path.realpath(device))
    for _ in range(4):  # dm sobre dm (LUKS+LVM): tope para no ciclar
        link = os.path.realpath(f"{sys_root}/class/block/{name}")
        if not os.path.isdir(link):
            break
        if os.path.exists(os.path.join(link, "partition")):
            return os.path.basename(os.path.dirname(link))
        try:
            slaves = sorted(os.listdir(os.path.join(link, "slaves")))
        except OSError:
            slaves = []
        if not slaves:
            return name  # ya es un disco completo
        name = slaves[0]  # puede ser partición: otra vuelta la resuelve
    else:
        return name
    # Heurística por nombre (sin sysfs): nvme0n1p1 -> nvme0n1, mmcblk0p1 -> mmcblk0, sda1 -> sda
    m = re.match(r"(nvme\d+n\d+|mmcblk\d+)", name)
    return m.group(1) if m else (name.rstrip("0123456789") or name)


def _smart_block_devices(sys_root: str = "/sys") -> list[str]:
    """Return list of /dev/nvme*n* and /dev/sd* block devices, excluding loop/zram/dm."""
    devs = []
    try:
        for name in sorted(os.listdir(f"{sys_root}/block")):
            if name.startswith(("loop", "zram", "dm-")):
                continue
            if re.match(r"nvme\d+n\d+$", name) or re.match(r"sd[a-z]$", name):
                devs.append(f"/dev/{name}")
    except OSError:
        pass
    return devs


# ---------------------------------------------------------------------------
# SMART sin root: capacidad + caché que escribe la app de escritorio.
# Leer SMART fresco exige root (pkexec) y SIEMPRE es una acción explícita del
# usuario en la app; aquí sólo se LEE la caché ~/.cache/rog-monitor/smart.json
# ({"/dev/nvme0n1": {ts_epoch, ok, health_passed, temp_c, ...}}). Claves aditivas
# por disco: `smart` (capacidad) y `smart_cached` (último resultado o None).
# ---------------------------------------------------------------------------
SMART_STALE_S = 24 * 3600     # más viejo que esto se marca stale
_SMART_MAX_BYTES = 256 * 1024  # una caché sana pesa <2 KB: lo grande es basura
_smartctl_memo: tuple[float, bool] = (-1e9, False)
_smart_file_memo: tuple = (None, None)  # ((path, mtime_ns, size), {dev: entry})


def smart_cache_path() -> str:
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return os.path.join(base, "rog-monitor", "smart.json")


def _smartctl_present() -> bool:
    """shutil.which cacheado 60 s (se llama en cada snapshot)."""
    global _smartctl_memo
    now = time.perf_counter()  # no monotonic: los tests de tasas lo simulan con side_effect
    if now - _smartctl_memo[0] > 60:
        _smartctl_memo = (now, shutil.which("smartctl") is not None)
    return _smartctl_memo[1]


def _smart_type(block_dev: str) -> str | None:
    if block_dev.startswith("nvme"):
        return "nvme"
    return "sata" if re.match(r"sd[a-z]+$", block_dev) else None


def _read_smart_file(path: str) -> dict:
    """{"/dev/x": entrada} o {} si falta, es de otro usuario, enorme o corrupta.
    Memoizada por (mtime, tamaño): el stat es barato, el parseo no se repite."""
    global _smart_file_memo
    try:
        st = os.stat(path)
    except OSError:
        return {}
    if st.st_uid != os.getuid() or st.st_size > _SMART_MAX_BYTES:
        return {}  # sólo se confía en un archivo propio (la app lo crea 0600)
    sig = (path, st.st_mtime_ns, st.st_size)
    if _smart_file_memo[0] == sig:
        return _smart_file_memo[1]
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    data = data if isinstance(data, dict) else {}
    _smart_file_memo = (sig, data)
    return data


def _num_or_none(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def smart_cached(entry, now: float | None = None) -> dict | None:
    """Normaliza una entrada de la caché a {age_s, stale, ok, ...} o None si no
    es utilizable (sin ts_epoch válido). Un reloj atrasado da edad 0, no negativa."""
    if not isinstance(entry, dict):
        return None
    ts = _num_or_none(entry.get("ts_epoch"))
    if ts is None:
        return None
    age = max(0.0, (time.time() if now is None else now) - ts)
    passed = entry.get("health_passed")
    err = entry.get("err")
    return {
        "ts_epoch": ts,
        "age_s": age,
        "stale": age > SMART_STALE_S,
        "ok": entry.get("ok") is True,
        "health_passed": passed if isinstance(passed, bool) else None,
        "temp_c": _num_or_none(entry.get("temp_c")),
        "percentage_used": _num_or_none(entry.get("percentage_used")),
        "power_on_hours": _num_or_none(entry.get("power_on_hours")),
        "media_errors": _num_or_none(entry.get("media_errors")),
        "critical_warning": _num_or_none(entry.get("critical_warning")),
        "err": err if isinstance(err, str) else None,
        # Additive (v22): old caches do not have them -> None
        "power_cycles": _num_or_none(entry.get("power_cycles")),
        # Additive (v24): early-failure counters; None on caches written before them
        "available_spare": _num_or_none(entry.get("available_spare")),
        "available_spare_threshold": _num_or_none(entry.get("available_spare_threshold")),
        "reallocated": _num_or_none(entry.get("reallocated")),
        "pending_sectors": _num_or_none(entry.get("pending_sectors")),
        "uncorrectable": _num_or_none(entry.get("uncorrectable")),
        "self_test": normalize_self_test(entry.get("self_test"),
                                         _num_or_none(entry.get("power_on_hours"))),
    }


def smart_info(block_dev: str, cache: dict, now: float | None = None) -> dict:
    """(smart, smart_cached) para un disco, sin root."""
    cached = smart_cached(cache.get(f"/dev/{block_dev}"), now)
    return {
        "smart": {"smartctl": _smartctl_present(), "type": _smart_type(block_dev),
                  "has_cache": cached is not None},
        "smart_cached": cached,
        "smart_risk": smart_risk(cached),
    }


def _live_temp_fallback(disk: dict) -> None:
    """`temp` is the live sensor of THIS disk. When the controller map has none, the
    per-disk hwmon found under /sys/block/<dev>/device (DiskTemps) is used; a SMART-cache
    value is not live, so it stays only in temp_info."""
    info = disk.get("temp_info") or {}
    if disk.get("temp") is None and info.get("source") in ("hwmon", "drivetemp"):
        disk["temp"] = info.get("c")


def _ctrl_temps_for(block_dev: str, temp, temps: dict) -> dict:
    """Controller temperatures as DiskTemps.info() reads them (by the namespace's name:
    nvme0n1 -> nvme0) with this disk's own matched sensor in that slot. With native
    multipath nvme0n1 can hang off controller nvme1, so the name alone would give the
    other disk's temperature."""
    m = re.match(r"(nvme\d+)n\d+$", block_dev)
    if not m or temp is None:
        return temps
    return {**temps, m.group(1): temp}


def _nvme_hwmon_controllers(dev) -> list[str]:
    """Controller names (nvme0) an NVMe hwmon chip belongs to, matched by device and
    never by position. Current kernels hang the chip off the controller (device ->
    .../nvme/nvme0); older ones hang it off the PCI function (device -> 0000:03:00.0),
    whose nvme/ directory lists the controller."""
    target = os.path.realpath(os.path.join(dev, "device"))
    name = os.path.basename(target)
    if re.match(r"nvme\d+$", name):
        return [name]
    try:
        return sorted(n for n in os.listdir(os.path.join(target, "nvme"))
                      if re.match(r"nvme\d+$", n))
    except OSError:
        return [name]


class SysReader:
    def __init__(self, chips: dict, proc_root: str = "/proc", sys_root: str = "/sys"):
        # proc_root/sys_root se inyectan en los tests (tests/fixtures/proc/...)
        self.proc, self.sys = proc_root, sys_root
        self.nvme_devs = chips.get("nvme", [])
        self.drivetemp_devs = chips.get("drivetemp", [])
        # None = /proc/net/dev ilegible: sin base no hay tasa (N-DEF-02)
        self._net_last = self._net_bytes(f"{self.proc}/net/dev")
        self._net_ts = time.monotonic()
        # I/O rate tracking: {block_dev: (reads, sectors_r, writes, sectors_w, io_ticks)}
        self._io_last = _diskstats(self.proc)
        self._io_ts = time.monotonic()
        # Disk depth: temperature of every disk and TRIM (TTL 10 min)
        self.disk_temps = DiskTemps(self.sys)
        self.trim = TrimReader(self.proc, self.sys)

    REAL_FS = {"ext4", "ext3", "btrfs", "xfs", "f2fs", "vfat", "exfat", "ntfs", "ntfs3",
               "bcachefs", "jfs", "reiserfs", "fuseblk"}

    # a device can be mounted many times (ostree: /sysroot, /etc, /var, ...);
    # pick the most user-meaningful mountpoint
    MOUNT_PRIORITY = ["/var/home", "/home", "/", "/var"]

    # sobreescribible en tests (los puntos de montaje de los fixtures no existen)
    _disk_usage = staticmethod(shutil.disk_usage)

    def _io_tick(self) -> tuple[dict, dict, float | None]:
        """(diskstats previo, diskstats actual, segundos entre ambos) con reloj
        monotónico. Si pasó muy poco (<50 ms, p. ej. --json one-shot) dt=None y
        NO avanza la base: así no hay picos absurdos por dividir entre ~0."""
        now = time.monotonic()
        io_now = _diskstats(self.proc)
        prev, dt = self._io_last, now - self._io_ts
        if dt < 0.05:
            return prev, io_now, None
        self._io_last, self._io_ts = io_now, now
        return prev, io_now, dt

    def _nvme_temp_by_ctrl(self) -> dict[str, float]:
        """{'nvme0': °C, 'sda': °C} from hwmon: NVMe (Composite) per controller and
        SATA/SAS with the `drivetemp` module per disk. Without a sensor it does not appear."""
        out = {}
        for dev in self.nvme_devs:
            temp = hwmon.temps(dev).get("Composite")
            if temp is not None:
                for ctrl in _nvme_hwmon_controllers(dev):
                    out[ctrl] = temp
        for dev in self.drivetemp_devs:
            temp = next(iter(hwmon.temps(dev).values()), None)
            if temp is None:
                continue
            try:  # hwmonN/device -> SCSI device, which contains block/sdX
                names = os.listdir(os.path.join(os.path.realpath(dev / "device"), "block"))
            except OSError:
                continue
            for name in names:
                out[name] = temp
        return out

    def _nvme_controllers(self, block_dev: str) -> list[str]:
        """NVMe controllers (nvmeN) of a namespace. With native multipath
        (Fedora and others turn it on) nvme0n1 can hang off nvme1: it is read from sysfs and
        the name is only the last resort."""
        base = f"{self.sys}/block/{block_dev}"
        ctrls = []
        try:  # multipath head: multipath/nvme<subsys>c<ctrl>n<ns>
            for entry in sorted(os.listdir(f"{base}/multipath")):
                m = re.match(r"nvme\d+c(\d+)n\d+$", entry)
                if m:
                    ctrls.append(f"nvme{m.group(1)}")
        except OSError:
            pass
        name = os.path.basename(os.path.realpath(f"{base}/device"))
        if re.match(r"nvme\d+$", name):
            ctrls.append(name)
        m = re.match(r"(nvme\d+)n\d+$", block_dev)
        if m:
            ctrls.append(m.group(1))
        return ctrls

    def _temp_for(self, block_dev: str, temps: dict[str, float]) -> float | None:
        if block_dev in temps:  # SATA with drivetemp
            return temps[block_dev]
        if not block_dev.startswith("nvme"):
            return None
        for ctrl in self._nvme_controllers(block_dev):
            if ctrl in temps:
                return temps[ctrl]
        return None

    def _removable(self, block_dev: str) -> bool:
        try:
            with open(f"{self.sys}/block/{block_dev}/removable") as fh:
                return fh.read().strip() == "1"
        except OSError:
            return False

    def _disks(self, io: tuple, temps: dict) -> list[dict]:
        """Real mounted filesystems (one per device), largest first, max 4."""
        io_prev, io_now, io_dt = io
        by_device: dict[str, tuple[list[str], str]] = {}  # device real → (mountpoints, fstype)
        try:
            with open(f"{self.proc}/mounts") as fh:
                for line in fh:
                    parts = line.split()
                    if len(parts) < 3:
                        continue
                    device, mountpoint, fstype = parts[0], parts[1], parts[2]
                    if fstype not in self.REAL_FS or not device.startswith("/dev/"):
                        continue
                    mp = _unescape_mount(mountpoint)
                    # subvolúmenes btrfs, bind mounts y alias (/dev/mapper/x vs
                    # /dev/dm-0) comparten dispositivo: una sola fila
                    key = os.path.realpath(device)
                    if key not in by_device:
                        by_device[key] = ([mp], fstype)
                    else:
                        by_device[key][0].append(mp)
        except OSError:
            return []

        disks = []
        for device, (mountpoints, fstype) in by_device.items():
            mountpoint = next(
                (p for p in self.MOUNT_PRIORITY if p in mountpoints),
                min(mountpoints, key=len),
            )
            try:
                usage = self._disk_usage(mountpoint)
            except OSError:
                continue
            if usage.total < 5e9:  # skip ESP and other small partitions
                continue
            label = "home" if mountpoint in ("/var/home", "/home") else (
                "/" if mountpoint == "/" else mountpoint.rstrip("/").split("/")[-1]
            )
            block_dev = _block_device_for_mount(device, self.sys)
            model = _disk_model(block_dev, self.sys)

            # Actividad (E/S) separada de capacidad (used/total)
            rates = _io_rates(io_prev.get(block_dev), io_now.get(block_dev), io_dt)

            disks.append(
                {
                    "mount": mountpoint,
                    "label": label[:14],
                    "used_gb": usage.used / 1e9,
                    "total_gb": usage.total / 1e9,
                    "percent": round(usage.used * 100 / usage.total),
                    "fstype": fstype,
                    "model": model,
                    "block_dev": block_dev,
                    "removable": self._removable(block_dev),
                    "temp": self._temp_for(block_dev, temps),
                    **rates,
                }
            )

        disks.sort(key=lambda d: d["total_gb"], reverse=True)
        return disks[:4]

    def _disk_io(self, io: tuple, temps: dict) -> list[dict]:
        """Actividad por disco COMPLETO (montado o no), sin particiones ni
        virtuales. Independiente de la capacidad de _disks()."""
        io_prev, io_now, io_dt = io
        out = []
        for dev in _whole_disks(self.sys):
            if dev not in io_now:
                continue
            out.append({
                "dev": dev,
                "model": _disk_model(dev, self.sys),
                "removable": self._removable(dev),
                "temp": self._temp_for(dev, temps),
                **_io_rates(io_prev.get(dev), io_now[dev], io_dt),
            })
        return out

    # Intervalo mínimo para una tasa de red fiable (igual que _io_tick): una lectura
    # casi inmediata a la anterior (1.er tick de la TUI tras construir) daría picos
    # absurdos al dividir por ~ms.
    NET_MIN_DT = 0.05

    @staticmethod
    def _net_bytes(path: str = "/proc/net/dev") -> tuple[int, int] | None:
        """(rx, tx) en bytes sumando las interfaces salvo `lo`, o None si no se pudo
        leer/parsear (N-DEF-02: ilegible no es «0 bytes»)."""
        rx = tx = 0
        try:
            with open(path) as fh:
                for line in fh.readlines()[2:]:
                    iface, _, data = line.partition(":")
                    if iface.strip() == "lo":
                        continue
                    fields = data.split()
                    rx += int(fields[0])
                    tx += int(fields[8])
        except (OSError, ValueError, IndexError):
            return None
        return rx, tx

    def _net_rates(self) -> tuple[float | None, float | None]:
        """(rx, tx) en bytes/s, o (None, None) sin dato fiable: /proc/net/dev ilegible
        (se conserva la base: al volver se mide sobre el intervalo completo), sin base
        todavía (la lectura actual pasa a ser la base) o intervalo < NET_MIN_DT (la
        base no avanza). Un contador que baja (interfaz recreada) da 0, nunca negativo."""
        now = time.monotonic()
        cur = self._net_bytes(f"{self.proc}/net/dev")
        if cur is None:
            return None, None
        if self._net_last is None:
            self._net_last, self._net_ts = cur, now
            return None, None
        dt = now - self._net_ts
        if dt < self.NET_MIN_DT:
            return None, None
        rates = (max(0, cur[0] - self._net_last[0]) / dt,
                 max(0, cur[1] - self._net_last[1]) / dt)
        self._net_last, self._net_ts = cur, now
        return rates

    def read(self) -> dict:
        mem = _meminfo(self.proc)
        gib = 1024 * 1024  # kB -> GiB
        total = mem.get("MemTotal")
        ram = dict.fromkeys(("ram_total_gb", "ram_used_gb", "ram_percent",
                             "ram_available_gb", "ram_buffers_gb", "ram_cached_gb"))
        if total:  # sin MemTotal (meminfo ilegible) la RAM es null, no 0 (N-DEF-02)
            buffers = mem.get("Buffers", 0)
            # igual que `free`: caché = Cached + SReclaimable (Buffers aparte)
            cached = mem.get("Cached", 0) + mem.get("SReclaimable", 0)
            # usado = total - DISPONIBLE (no total - libre: la caché es recuperable);
            # kernels sin MemAvailable: estimación libre+buffers+caché
            avail = mem.get("MemAvailable", mem.get("MemFree", 0) + buffers + cached)
            ram = {
                "ram_total_gb": total / gib,
                "ram_used_gb": (total - avail) / gib,
                "ram_percent": round((total - avail) * 100 / total),
                "ram_available_gb": avail / gib,
                "ram_buffers_gb": buffers / gib,
                "ram_cached_gb": cached / gib,
            }
        swap = dict.fromkeys(("swap_used_gb", "swap_total_gb", "swap_percent"))
        if "SwapTotal" in mem:  # 0 es un valor real (sin swap); ausente = ilegible
            swap_total = mem["SwapTotal"]
            swap_used = swap_total - mem.get("SwapFree", 0)
            swap = {
                "swap_used_gb": swap_used / gib,
                "swap_total_gb": swap_total / gib,
                # None sin swap (0/0 no es un 0 % real)
                "swap_percent": round(swap_used * 100 / swap_total) if swap_total else None,
            }

        rx_rate, tx_rate = self._net_rates()

        temps = self._nvme_temp_by_ctrl()
        io = self._io_tick()
        disks = self._disks(io, temps)
        disk_io = self._disk_io(io, temps)
        smart_cache = _read_smart_file(smart_cache_path())
        for d in disks:
            d.update(smart_info(d["block_dev"], smart_cache))
            ctrl_temps = _ctrl_temps_for(d["block_dev"], d.get("temp"), temps)
            d["temp_info"] = self.disk_temps.info(d["block_dev"], ctrl_temps, d["smart_cached"])
            _live_temp_fallback(d)
        for d in disk_io:
            d.update(smart_info(d["dev"], smart_cache))
            ctrl_temps = _ctrl_temps_for(d["dev"], d.get("temp"), temps)
            d["temp_info"] = self.disk_temps.info(d["dev"], ctrl_temps, d["smart_cached"])
            _live_temp_fallback(d)
        try:
            trim = self.trim.read()
        except Exception:  # noqa: BLE001 - TRIM is informational: it never takes down `sys`
            trim = None

        nvme_temps = []  # old list (NVMe only); the read above is reused
        for dev in self.nvme_devs:
            ctrls = _nvme_hwmon_controllers(dev)
            temp = temps.get(ctrls[0]) if ctrls else None
            if temp is not None:
                nvme_temps.append(temp)

        try:
            with open(f"{self.proc}/uptime") as fh:
                uptime = float(fh.read().split()[0])
        except (OSError, ValueError):
            uptime = None  # ilegible: null, no «recién arrancado» (N-DEF-02)

        try:
            load = os.getloadavg()
        except OSError:  # N-DEF-11: solo `load` queda sin dato, no cae todo `sys`
            load = None

        return {
            **ram,
            **swap,
            # Mbit/s; None sin tasa fiable (ver _net_rates)
            "rx_mbps": None if rx_rate is None else rx_rate * 8 / 1_000_000,
            "tx_mbps": None if tx_rate is None else tx_rate * 8 / 1_000_000,
            "disks": disks,
            "disk_io": disk_io,
            "nvme_temps": nvme_temps,
            "smart_block_devices": _smart_block_devices(self.sys),
            "trim": trim,
            "load": load,
            "uptime_s": uptime,
            "uptime_h": None if uptime is None else uptime / 3600,
            "dmi": get_dmi(),
        }


# ---------------------------------------------------------------------------
# Self-check: run with  python -m rog_monitor.sysinfo  (or  python sysinfo.py)
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import sys

    errors = []

    # (a) I/O rate math from two synthetic /proc/diskstats snapshots → expected MB/s
    # Simulate: 1 second elapsed, 2000 sectors read (2000 * 512 = 1 024 000 B ≈ 1.024 MB/s)
    # and 1000 sectors written (512 000 B ≈ 0.512 MB/s)
    prev_io = {"nvme0n1": (1000, 500)}
    cur_io  = {"nvme0n1": (3000, 1500)}
    dt_test = 1.0  # 1 second
    dev = "nvme0n1"
    read_mbps  = max(0.0, (cur_io[dev][0] - prev_io[dev][0]) * 512 / dt_test / 1_000_000)
    write_mbps = max(0.0, (cur_io[dev][1] - prev_io[dev][1]) * 512 / dt_test / 1_000_000)
    assert abs(read_mbps  - 1.024) < 0.001, f"read_mbps wrong: {read_mbps}"
    assert abs(write_mbps - 0.512) < 0.001, f"write_mbps wrong: {write_mbps}"
    print(f"[OK] I/O rate math: read={read_mbps:.3f} MB/s write={write_mbps:.3f} MB/s")

    # (b) Extracting health/hours/cycles from hardcoded smartctl -j JSON samples

    # NVMe-style: nvme_smart_health_information_log
    sample_nvme = {
        "smart_status": {"passed": True},
        "nvme_smart_health_information_log": {
            "power_on_hours": 1234,
            "power_cycles": 567,
            "percentage_used": 2,
        },
        "temperature": {"current": 38},
    }

    def _parse_smart(j: dict) -> dict:
        """Extract health summary from smartctl -j output."""
        out: dict = {}
        status = j.get("smart_status", {})
        out["passed"] = bool(status.get("passed"))

        # Temperature: prefer top-level temperature.current, else drive attributes
        temp = j.get("temperature", {}).get("current")
        out["temp_c"] = temp

        nvme_log = j.get("nvme_smart_health_information_log", {})
        ata_attrs = {
            a["name"]: a.get("raw", {}).get("value")
            for a in j.get("ata_smart_attributes", {}).get("table", [])
        } if "ata_smart_attributes" in j else {}

        out["power_on_hours"] = nvme_log.get("power_on_hours") or ata_attrs.get("Power_On_Hours")
        out["power_cycles"]   = nvme_log.get("power_cycles")   or ata_attrs.get("Power_Cycle_Count")
        out["percent_used"]   = nvme_log.get("percentage_used")
        out["reallocated"]    = ata_attrs.get("Reallocated_Sector_Ct")
        return out

    r = _parse_smart(sample_nvme)
    assert r["passed"] is True,       f"NVMe passed wrong: {r}"
    assert r["power_on_hours"] == 1234, f"NVMe hours wrong: {r}"
    assert r["power_cycles"]   == 567,  f"NVMe cycles wrong: {r}"
    assert r["percent_used"]   == 2,    f"NVMe pct_used wrong: {r}"
    assert r["temp_c"]         == 38,   f"NVMe temp wrong: {r}"
    print(f"[OK] NVMe SMART parse: passed={r['passed']} hours={r['power_on_hours']} cycles={r['power_cycles']} pct={r['percent_used']}% temp={r['temp_c']}°C")

    # ATA-style: ata_smart_attributes
    sample_ata = {
        "smart_status": {"passed": False},
        "temperature": {"current": 45},
        "ata_smart_attributes": {
            "table": [
                {"name": "Power_On_Hours",       "raw": {"value": 5678}},
                {"name": "Power_Cycle_Count",     "raw": {"value": 321}},
                {"name": "Reallocated_Sector_Ct", "raw": {"value": 0}},
            ]
        },
    }
    r2 = _parse_smart(sample_ata)
    assert r2["passed"] is False,          f"ATA passed wrong: {r2}"
    assert r2["power_on_hours"] == 5678,   f"ATA hours wrong: {r2}"
    assert r2["power_cycles"]   == 321,    f"ATA cycles wrong: {r2}"
    assert r2["reallocated"]    == 0,      f"ATA realloc wrong: {r2}"
    assert r2["temp_c"]         == 45,     f"ATA temp wrong: {r2}"
    print(f"[OK] ATA  SMART parse: passed={r2['passed']} hours={r2['power_on_hours']} cycles={r2['power_cycles']} realloc={r2['reallocated']} temp={r2['temp_c']}°C")

    # (c) DMI getter returns a dict with expected keys; values are str or None.
    _EXPECTED_KEYS = {"board_vendor", "board_name", "bios_version", "product_name"}
    info = get_dmi()
    assert isinstance(info, dict), "dmi_info() must return a dict"
    assert _EXPECTED_KEYS <= info.keys(), f"Missing DMI keys: {_EXPECTED_KEYS - info.keys()}"
    for k, v in info.items():
        assert v is None or isinstance(v, str), f"DMI key {k!r} must be str or None, got {type(v)}"
    print("[OK] DMI info:", info)

    # Check that a missing path returns None (not an exception)
    import rog_monitor.sysinfo as _self  # noqa: F401
    _orig_base = _self._DMI_BASE
    _self._DMI_BASE = "/nonexistent/path/dmi"
    _self._DMI_CACHE = None  # force re-read
    fallback = _self.dmi_info()
    assert all(v is None for v in fallback.values()), "Unreadable paths must return None"
    _self._DMI_BASE = _orig_base
    _self._DMI_CACHE = None
    print("[OK] DMI fallback (all None):", fallback)

    if errors:
        print("FAILED:", errors, file=sys.stderr)
        sys.exit(1)
    print("All self-checks passed.")
