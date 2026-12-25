"""GPU sensors: NVIDIA via NVML (nvidia-smi de respaldo), AMD via hwmon, Intel integrated, supergfx."""

import glob
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

from . import drivers, gpu_apis, gpu_clocks, hw_names, hwmon
from .cached import Cached
from .power import RaplReader

NVIDIA_QUERY = (
    "name,temperature.gpu,utilization.gpu,power.draw,memory.used,memory.total,"
    "clocks.gr,clocks.mem"
)
# power.draw devuelve la muestra INSTANTÁNEA: en las RTX 40 cae a ~1-3 W cada
# vez que la GPU entra un instante a un estado de sueño y la gráfica se ve
# "desplomándose". power.draw.average es el valor estable; se usa si el driver
# lo soporta (se detecta una sola vez, sin despertar la GPU).
NVIDIA_QUERY_AVG = NVIDIA_QUERY + ",power.draw.average"


# Razones de «sin lista de procesos de VRAM» (`procs_vram`), N-DEF-02: el código es
# estable y lo traduce el renderer; `reason` (texto en español) se conserva por
# compatibilidad y sale de esta misma tabla. `reader_unavailable` lo añade app.py
# cuando el lector entero lanza. Disponible => reason "" y reason_code None.
VRAM_REASONS = {
    "warming_up": "sin datos todavía",              # 1.er tick: el hilo aún no leyó
    "no_nvidia": "nvidia-smi no está disponible",   # sin nvidia-smi ni dGPU NVIDIA en PCI
    "dgpu_asleep": "la dGPU NVIDIA no está activa",  # runtime-suspend: no se despierta
    "dgpu_inactive": "la dGPU NVIDIA no está activa",  # hay otra GPU activa (iGPU/AMD)
    "nvml_error": "el driver NVIDIA no expuso la lista de procesos",  # NVML falló (y smi tampoco)
    "smi_error": "el driver NVIDIA no expuso la lista de procesos",   # nvidia-smi sin respuesta
    "no_nvidia_tools": "el driver NVIDIA no expuso la lista de procesos",  # PCI sí, NVML y smi no
}


def _vram_off(code: str, vendor: str | None) -> dict:
    return {"available": False, "reason": VRAM_REASONS[code], "reason_code": code,
            "vendor": vendor, "procs": []}


def _run(cmd: list[str], timeout: float = 4.0) -> str | None:
    try:
        return subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=True,
            stdin=subprocess.DEVNULL,  # never let children steal terminal keys
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def _num(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _sysfs_prefix() -> str:
    return os.environ.get("ROG_SYSFS_ROOT", "").strip().rstrip("/")


def _safe_exists(path: Path) -> bool:
    try:
        return path.exists()
    except OSError:
        return False


def _safe_resolve(path: Path) -> Path:
    try:
        return path.resolve()
    except OSError:
        return path


def _pci_display(vendor: str) -> list[Path]:
    """PCI display functions for a given vendor hex ID (class 0x03*)."""
    out = []
    prefix = _sysfs_prefix()
    for dev in sorted(glob.glob(f"{prefix}/sys/bus/pci/devices/*")):
        base = Path(dev)
        if (hwmon.read_str(base / "vendor") == vendor
                and (hwmon.read_str(base / "class") or "").startswith("0x03")):
            out.append(base)
    return out


def _pci_asleep(dev: Path) -> bool:
    """True when a PCI device is in runtime-suspend (D3). Reading sysfs never wakes it."""
    return hwmon.read_str(dev / "power/runtime_status") in ("suspended", "suspending")


def _nvidia_pci() -> list[Path]:
    """Funciones PCI de la dGPU NVIDIA (vendor 0x10de, clase display)."""
    return _pci_display("0x10de")


def _intel_gpus() -> tuple[Path | None, Path | None]:
    """(integrated at 0000:00:02.0, first discrete Intel Arc) from PCI sysfs."""
    igpu = dgpu = None
    for dev in _pci_display("0x8086"):
        if dev.name == "0000:00:02.0" and igpu is None:
            igpu = dev
        elif dev.name != "0000:00:02.0" and dgpu is None:
            dgpu = dev
    return igpu, dgpu


def _intel_igpu() -> Path | None:
    """PCI function of the Intel integrated GPU: always 00:02.0, so a discrete Arc is left out."""
    return _intel_gpus()[0]


def _pci_name(dev: Path) -> str | None:
    """Device name from the system PCI database."""
    key = tuple((hwmon.read_str(dev / f) or "").removeprefix("0x") for f in ("vendor", "device"))
    for rel in drivers.PCI_IDS:
        try:
            text = Path("/", rel).read_text(errors="replace")
        except OSError:
            continue
        return (drivers.parse_pci_ids(text, {key}).get(key) or (None, None))[1]
    return None


def display_cards() -> list[dict]:
    """Every graphics card, from identity files of sysfs: reading them wakes nothing."""
    return [{"path": dev, "pci_slot": dev.name, "vendor": vendor,
             "device": hwmon.read_str(dev / "device"), "name": _pci_name(dev)}
            for vendor in ("0x8086", "0x1002", "0x10de") for dev in _pci_display(vendor)]


def _power_facts(dev: Path) -> dict:
    """PCI power state and runtime power management; only what the kernel publishes."""
    values = {"power_state": hwmon.read_str(dev / "power_state"),
              "runtime_control": hwmon.read_str(dev / "power/control")}
    return {key: value for key, value in values.items() if value}


def _fan_facts(hw: Path) -> dict:
    """The fan of a card that has its own (desktop cards)."""
    pwm, top = hwmon.read_int(hw / "pwm1"), hwmon.read_int(hw / "pwm1_max")
    if pwm is not None and top:
        return {"fan_percent": round(pwm * 100 / top)}
    rpm = hwmon.read_int(hw / "fan1_input")
    return {} if rpm is None else {"fan_rpm": rpm}


class IntelIgpuReader:
    """Intel GPU reader (integrated or discrete Arc) from i915 or xe sysfs without root."""

    def __init__(self, dev: Path, kind: str = "integrated"):
        self._dev = dev
        self._kind = kind
        prefix = _sysfs_prefix()
        card = next(iter(sorted(glob.glob(f"{prefix}/sys/bus/pci/devices/{dev.name}/drm/card[0-9]*"))), None)
        self._card = Path(card) if card else dev
        driver = dev / "driver"
        driver_name = _safe_resolve(driver).name if _safe_exists(driver) else None
        self._driver = driver_name
        self._is_xe = driver_name == "xe"
        if self._is_xe:
            self._rc6 = dev / "tile0/gt0/gtidle/idle_residency_ms"
            self._rc6_alt = self._card / "device/tile0/gt0/gtidle/idle_residency_ms"
            self._freq = dev / "tile0/gt0/freq0/act_freq"
            self._freq_alt = self._card / "device/tile0/gt0/freq0/act_freq"
        else:
            self._rc6 = self._card / "gt/gt0/rc6_residency_ms"
            self._rc6_alt = dev / "tile0/gt0/gtidle/idle_residency_ms"
            self._freq = self._card / "gt_act_freq_mhz"
            self._freq_alt = dev / "tile0/gt0/freq0/act_freq"
        self._last: tuple[int, float] | None = None
        hw = next(iter(sorted(glob.glob(f"{prefix}/sys/bus/pci/devices/{dev.name}/hwmon/hwmon*"))), None)
        self._hwmon = Path(hw) if hw else None
        # The /proc of the same tree as this /sys. ponytail: i915 names only, xe publishes others.
        root = str(dev).rpartition("/sys/bus/pci/devices/")[0] or "/"
        self._root = Path(root)
        self._clients = (gpu_apis.DrmClients(self._root / "proc")
                         if kind == "integrated" and driver_name == "i915" else None)
        self._eu: int | None = None
        # Only integrated Intel GPUs share the CPU package's uncore RAPL zone.
        self._rapl = RaplReader("uncore") if kind == "integrated" else None
        self._base = {
            "vendor": "intel",
            "kind": kind,
            "name": _pci_name(dev) or "Intel Graphics",
            "driver": driver_name,
            "pci_slot": dev.name,
            "shared_memory": kind == "integrated",
            "temp": None,  # no sensor on iGPU; dGPU reads hwmon if present
        }

    def _pick_existing(self, primary: Path, fallback: Path) -> Path:
        return primary if _safe_exists(primary) else fallback

    def _awake_percent(self) -> int | None:
        """Share of the time out of RC6 / GT idle sleep. Engine load needs root, and adding
        it up per process misses the desktop compositor, whose counters are private."""
        rc6_path = self._pick_existing(self._rc6, self._rc6_alt)
        enabled = hwmon.read_int(rc6_path.with_name("rc6_enable"))
        ms, now = hwmon.read_int(rc6_path), time.monotonic()
        last, self._last = self._last, None if ms is None or enabled == 0 else (ms, now)
        if last is None or self._last is None or ms < last[0] or now <= last[1]:
            return None
        asleep = (ms - last[0]) / 10 / (now - last[1])
        return max(0, min(100, round(100 - min(100.0, asleep))))

    def _hwmon_power_w(self) -> float | None:
        if self._hwmon is None:
            return None
        raw = hwmon.read_int(self._hwmon / "power1_average") or hwmon.read_int(self._hwmon / "power1_input")
        return round(raw / 1_000_000, 1) if raw else None

    def _hwmon_temp(self) -> float | None:
        if self._hwmon is None:
            return None
        temps = hwmon.temps(self._hwmon)
        return next(iter(temps.values()), None)

    def _vram_pair(self) -> tuple[int | None, int | None]:
        total = (hwmon.read_int(self._dev / "tile0/vram0/size")
                 or hwmon.read_int(self._dev / "mem_info_vram_total"))
        used = hwmon.read_int(self._dev / "mem_info_vram_used")
        return (
            round(used / 1048576) if used is not None and total else None,
            round(total / 1048576) if total else None,
        )

    def _execution_units(self) -> int | None:
        if self._eu is None and self._clients:
            try:
                node = next(n for n in os.listdir(self._dev / "drm") if n.startswith("renderD"))
            except (OSError, StopIteration):
                return None
            self._eu = gpu_apis.eu_total(self._root / "dev/dri" / node) or 0  # asked once
        return self._eu

    def _facts(self) -> dict:
        """Facts listed only when the card gives them; read while it is awake."""
        out = _power_facts(self._dev)
        top = (hwmon.read_int(self._card / "gt_RP0_freq_mhz")
               or hwmon.read_int(self._dev / "tile0/gt0/freq0/rp0_freq"))
        if top:
            out["max_clock_mhz"] = top
        if self._clients:
            out.update(self._clients.read(self._dev.name, time.monotonic()))
        units = self._execution_units()
        if units:
            out["execution_units"] = units
        if self._kind == "dedicated" and self._hwmon:
            out.update(_fan_facts(self._hwmon))
        return out

    def read(self) -> dict:
        asleep = _pci_asleep(self._dev)  # reading its own files would wake it
        if asleep:
            self._last = None  # no awake share across a sleep
            if self._kind == "dedicated":
                ident = {k: self._base[k] for k in ("vendor", "kind", "name", "driver", "pci_slot")}
                return {**ident, "state": "suspended"}
        freq_path = self._pick_existing(self._freq, self._freq_alt)
        out = {
            **self._base,
            "util": None if asleep else self._awake_percent(),
            "util_source": "awake",
            "clock_mhz": None if asleep else hwmon.read_int(freq_path),
            # RAPL counts in the CPU package, so it can be read while the chip sleeps.
            "power": self._rapl.read_watts() if self._rapl else self._hwmon_power_w(),
        }
        if self._kind == "dedicated":
            out["temp"] = self._hwmon_temp()
            vram_used, vram_total = self._vram_pair()
            out["vram_used"] = vram_used
            out["vram_total"] = vram_total
        if not asleep:
            out.update(self._facts())
        return out


def _amd_pci_dir(dev: Path) -> Path:
    """PCI directory of the card for an amdgpu hwmon chip: the hwmonN/device link
    (real sysfs) or, if it does not exist, the resolved path .../<pci>/hwmon/hwmonN."""
    link = dev / "device"
    return link if link.exists() else Path(os.path.realpath(dev)).parent.parent


def _amd_vram_total(dev: Path) -> int:
    return hwmon.read_int(_amd_pci_dir(dev) / "mem_info_vram_total") or 0


def _split_amdgpus(devs: list[Path], lone_is_integrated: bool) -> tuple[Path | None, Path | None]:
    """Return (integrated_hwmon, dedicated_hwmon) for discovered amdgpu chips."""
    if not devs:
        return None, None
    if len(devs) == 1:
        # Next to another dedicated card, the lone amdgpu chip is the APU's integrated GPU.
        # Standalone, keep it in `active` so single-GPU layouts do not duplicate slots.
        return (devs[0], None) if lone_is_integrated else (None, devs[0])
    ordered = sorted(
        devs,
        key=lambda d: (
            _amd_vram_total(d),
            0 if hwmon.read_int(_amd_pci_dir(d) / "boot_vga") == 1 else 1,
            _safe_resolve(_amd_pci_dir(d)).name,
        ),
    )
    return ordered[0], ordered[-1]


class GpuReader:
    def __init__(self, chips: dict, enabled: bool = True):
        self.enabled = enabled
        self.has_nvidia_smi = shutil.which("nvidia-smi") is not None
        self._power_avg: bool | None = None  # solo para el respaldo nvidia-smi
        self._nvml_ok = True  # False si no hay libnvidia-ml: todo vía nvidia-smi
        self._nvidia_pci = _nvidia_pci()
        self.has_supergfx = shutil.which("supergfxctl") is not None
        igpu = _intel_igpu() if enabled else None
        self._igpu = IntelIgpuReader(igpu, kind="integrated") if igpu else None
        intel_dgpu = _intel_gpus()[1] if enabled else None
        # A lone amdgpu chip is the integrated one next to an NVIDIA card, or next to an Arc
        # when there is no Intel integrated chip.
        self._lone_amd_integrated = bool(self._nvidia_pci or (intel_dgpu and not igpu))
        amd_chips = chips.get("amdgpu", [])
        self._amd_igpu, self.amd = _split_amdgpus(amd_chips, self._lone_amd_integrated)
        self._amd_dual = len(amd_chips) >= 2
        self._amd_names: dict[str, str | None] = {}  # one read of the PCI database per card
        self._intel_dgpu = IntelIgpuReader(intel_dgpu, kind="dedicated") if intel_dgpu else None
        if self._nvidia_pci and not igpu and not amd_chips:  # an Arc next to an NVIDIA card takes the first slot
            self._igpu, self._intel_dgpu = self._intel_dgpu, None
        self._nvidia_dead_until = 0.0
        # NVML o, sin él, hasta 3 llamadas a nvidia-smi (≤6.5 s): siempre en segundo
        # plano; el tick devuelve la última lista (F3-06).
        self._vram = Cached(self._read_vram_procs, ttl=5.0, sync_first=False, initial=_vram_off(
            "warming_up", "nvidia" if self.has_nvidia_smi or self._nvidia_pci else None))
        self.supported: list[str] = self._supported_modes()
        # supergfxctl tarda hasta 4 s por llamada: TTL 10 s en segundo plano y
        # backoff exponencial (hasta 120 s) si falla; el tick lee el último valor.
        self._sg = Cached(self._read_supergfx, ttl=10.0, backoff_max=120.0) \
            if self.has_supergfx else None

    def _supported_modes(self) -> list[str]:
        if not self.has_supergfx:
            return []
        out = _run(["supergfxctl", "-s"])
        if not out:
            return []
        return [m.strip() for m in out.strip("[]").split(",") if m.strip()]

    def invalidate(self) -> None:
        """Force a fresh supergfx read soon (after a mode change)."""
        if self._sg:
            self._sg.invalidate()

    def _read_supergfx(self) -> tuple | None:
        mode = _run(["supergfxctl", "-g"])
        if mode is None:
            return None  # fallo transitorio: Cached conserva el último modo
        pending = (_run(["supergfxctl", "-P"]) or "").strip()
        pending = None if pending.lower() in ("", "none", "unknown", mode.lower()) else pending
        action = (_run(["supergfxctl", "-p"]) or "").strip()
        action = None if action.lower() in ("", "none", "noaction", "unknown") else action
        return mode, pending, action

    def mode_info(self) -> dict:
        mode, pending, action = (self._sg.get() if self._sg else None) or (None, None, None)
        return {
            "mode": mode,
            "pending": pending,
            "pending_action": action,
            "supported": self.supported,
        }

    def _dgpu_asleep(self) -> bool:
        """True si la dGPU está en runtime-suspend (D3). Leer sysfs no la despierta;
        nvidia-smi / nvmlInit sí, así que en ese caso no se la toca."""
        return any(
            hwmon.read_str(p / "power/runtime_status") in ("suspended", "suspending")
            for p in self._nvidia_pci
        )

    def _read_nvidia(self) -> dict | None:
        if time.monotonic() < self._nvidia_dead_until or self._dgpu_asleep():
            return None
        if self._nvml_ok:
            try:
                return {"vendor": "nvidia", **gpu_clocks.read_telemetry()}
            except (OSError, AttributeError):
                self._nvml_ok = False  # sin libnvidia-ml / símbolo: respaldo nvidia-smi
            except gpu_clocks.NvmlError:
                pass  # init falló (dGPU apagada/driver dormido): prueba nvidia-smi
        if not self.has_nvidia_smi:
            self._nvidia_dead_until = time.monotonic() + 15
            return None
        if self._power_avg is None:
            self._power_avg = "power.draw.average" in (
                _run(["nvidia-smi", "--help-query-gpu"], timeout=4.0) or "")
        query = NVIDIA_QUERY_AVG if self._power_avg else NVIDIA_QUERY
        out = _run(
            ["nvidia-smi", f"--query-gpu={query}", "--format=csv,noheader,nounits"],
            timeout=2.0,
        )
        if not out:
            # dGPU off or driver asleep: back off to avoid 2s stalls every tick
            self._nvidia_dead_until = time.monotonic() + 15
            return None

        parts = [p.strip() for p in out.splitlines()[0].split(",")]
        if len(parts) < 6:
            return None

        power = _num(parts[3])
        if len(parts) > 8:
            power = _num(parts[8]) or power

        return {
            "vendor": "nvidia",
            "name": parts[0],
            "temp": _num(parts[1]),
            "util": _num(parts[2]),
            "power": power,
            "vram_used": _num(parts[4]),
            "vram_total": _num(parts[5]),
            "clock_mhz": _num(parts[6]) if len(parts) > 6 else None,
            "vram_clock_mhz": _num(parts[7]) if len(parts) > 7 else None,
        }

    @staticmethod
    def _proc_name(pid: int, fallback: str = "") -> str:
        try:
            name = Path(f"/proc/{pid}/comm").read_text().strip()
            if name:
                return name[:48]
        except OSError:
            pass
        base = Path(fallback).name if fallback else ""
        return (base or str(pid))[:48]

    @staticmethod
    def _merge_vram_rows(rows: list[dict]) -> list[dict]:
        by_pid: dict[int, dict] = {}
        for row in rows:
            pid = row.get("pid")
            mem = row.get("vram_mb")
            if not isinstance(pid, int) or not isinstance(mem, (int, float)):
                continue
            current = by_pid.setdefault(pid, {
                "pid": pid,
                "name": row.get("name") or str(pid),
                "vram_mb": 0,
                "type": row.get("type") or "",
            })
            current["vram_mb"] = max(int(current["vram_mb"]), int(mem))
            if row.get("type") and row["type"] not in current["type"]:
                current["type"] = (current["type"] + "+" + row["type"]).strip("+")
        out = list(by_pid.values())
        out.sort(key=lambda r: r["vram_mb"], reverse=True)
        return out

    def _read_nvidia_vram_query(self) -> list[dict] | None:
        # Driver versions disagree on the field name, so try both.
        for mem_field in ("used_memory", "used_gpu_memory"):
            out = _run([
                "nvidia-smi",
                f"--query-compute-apps=pid,process_name,{mem_field}",
                "--format=csv,noheader,nounits",
            ], timeout=2.0)
            if out is None:
                continue
            rows = []
            for line in out.splitlines():
                parts = [p.strip() for p in line.split(",")]
                if len(parts) < 3:
                    continue
                try:
                    pid = int(parts[0])
                    mem = int(float(parts[2].replace("MiB", "").strip()))
                except (TypeError, ValueError):
                    continue
                if mem <= 0:
                    continue
                rows.append({
                    "pid": pid,
                    "name": self._proc_name(pid, parts[1]),
                    "vram_mb": mem,
                    "type": "C",
                })
            return rows
        return None

    def _read_nvidia_vram_table(self) -> list[dict] | None:
        out = _run(["nvidia-smi"], timeout=2.5)
        if not out:
            return None
        rows = []
        # Example process row:
        # |    0   N/A  N/A      1234      G   /usr/bin/game              2048MiB |
        row_re = re.compile(
            r"^\|\s*\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z+]+)\s+(.+?)\s+(\d+)\s*MiB\s*\|"
        )
        for line in out.splitlines():
            match = row_re.match(line)
            if not match:
                continue
            pid = int(match.group(1))
            kind = match.group(2)
            name = match.group(3).strip()
            mem = int(match.group(4))
            if mem <= 0:
                continue
            rows.append({
                "pid": pid,
                "name": self._proc_name(pid, name),
                "vram_mb": mem,
                "type": kind,
            })
        return rows

    def vram_processes(self, active: dict | None = None, top: int = 12) -> dict:
        if not self.has_nvidia_smi and not self._nvidia_pci:
            return _vram_off("no_nvidia", None)
        if self._dgpu_asleep():
            return _vram_off("dgpu_asleep", "nvidia")
        if active is not None and active.get("vendor") != "nvidia":
            return _vram_off("dgpu_inactive", "nvidia")
        procs = self._vram.get()
        return {**procs, "procs": procs["procs"][:top]}

    def _read_vram_procs(self) -> dict:
        query_rows = table_rows = None
        nvml_failed = False
        if self._nvml_ok:
            try:
                query_rows = [
                    {**r, "name": self._proc_name(r["pid"])}
                    for r in gpu_clocks.read_vram_processes()
                ]
            except (OSError, AttributeError):
                self._nvml_ok = False
                nvml_failed = True
            except gpu_clocks.NvmlError:
                nvml_failed = True
        if query_rows is None and self.has_nvidia_smi:
            query_rows = self._read_nvidia_vram_query()
            table_rows = self._read_nvidia_vram_table()
        if query_rows is None and table_rows is None:
            code = ("nvml_error" if nvml_failed
                    else "smi_error" if self.has_nvidia_smi else "no_nvidia_tools")
            return _vram_off(code, "nvidia")
        rows = (query_rows or []) + (table_rows or [])
        return {"available": True, "reason": "", "reason_code": None, "vendor": "nvidia",
                "procs": self._merge_vram_rows(rows)}

    def _refresh_amd_chips(self) -> None:
        for attr in ("amd", "_amd_igpu"):
            hw = getattr(self, attr)
            if hw is None:
                continue
            chip_name = hwmon.read_str(hw / "name")
            if not _safe_exists(hw) or (chip_name is not None and chip_name != "amdgpu"):
                chips = hwmon.scan().get("amdgpu", [])
                self._amd_igpu, self.amd = _split_amdgpus(chips, self._lone_amd_integrated)
                self._amd_dual = len(chips) >= 2
                break

    def _read_amd_dev(self, hw: Path | None, kind: str | None = None) -> dict | None:
        if hw is None:
            return None
        # The card's attributes live in the PCI device (hwmonN/device), not
        # two levels above /sys/class/hwmon/hwmonN (that is /sys/class).
        pci = _amd_pci_dir(hw)
        pci_real = _safe_resolve(pci) if _safe_exists(pci) else pci
        slot = pci_real.name
        if slot not in self._amd_names:
            self._amd_names[slot] = _pci_name(pci_real)
        ident = {"vendor": "amd", "driver": "amdgpu", "pci_slot": slot}
        if kind is not None:
            ident["kind"] = kind
        if _pci_asleep(pci):  # opening a sensor would wake it: identity only
            return {**ident, "state": "suspended", "name": self._amd_names[slot] or "AMD GPU"}
        temps = hwmon.temps(hw)
        edge = temps.get("edge")
        junction = temps.get("junction")
        # power1_average on old kernels; power1_input on new ones (RDNA3+)
        power = hwmon.read_int(hw / "power1_average") or hwmon.read_int(hw / "power1_input")
        busy = hwmon.read_int(pci / "gpu_busy_percent")
        sclk = hwmon.read_int(hw / "freq1_input")
        mclk = hwmon.read_int(hw / "freq2_input")
        used = hwmon.read_int(pci / "mem_info_vram_used")
        total = hwmon.read_int(pci / "mem_info_vram_total")
        out = {
            **ident,
            "name": hwmon.read_str(pci / "product_name") or self._amd_names[slot] or "AMD GPU",
            "temp": edge if edge is not None else next(iter(temps.values()), None),
            "util": busy,
            "power": round(power / 1_000_000, 1) if power else None,
            "vram_used": round(used / 1048576) if used is not None and total else None,
            "vram_total": round(total / 1048576) if total else None,
            "clock_mhz": round(sclk / 1_000_000) if sclk else None,
            "vram_clock_mhz": round(mclk / 1_000_000) if mclk else None,
        }
        if edge is not None and junction is not None:
            out["hotspot"] = junction
        out.update(_power_facts(pci))
        out.update(_fan_facts(hw))
        states = re.findall(r"(\d+)\s*mhz", hwmon.read_str(pci / "pp_dpm_sclk") or "", re.I)
        if states:
            out["max_clock_mhz"] = max(map(int, states))
        return out

    def _read_amd(self) -> dict | None:
        self._refresh_amd_chips()
        kind = "dedicated" if self._amd_dual else None
        return self._read_amd_dev(self.amd, kind=kind)

    def _read_amd_igpu(self) -> dict | None:
        self._refresh_amd_chips()
        return self._read_amd_dev(self._amd_igpu, kind="integrated")

    def _read_intel_dgpu(self) -> dict | None:
        return self._intel_dgpu.read() if self._intel_dgpu else None

    def read(self) -> dict:
        info = dict(self.mode_info())
        info["active"] = None
        info["igpu"] = None
        if self.enabled:
            asleep = None
            for read_card in (self._read_nvidia, self._read_amd, self._read_intel_dgpu):
                card = read_card()
                if card and card.get("state") == "suspended":
                    asleep = asleep or card  # an awake card further on still wins
                elif card:
                    info["active"] = card
                    break
            if asleep and not info["active"] and not self._nvidia_pci:  # NVIDIA: gpu_info tells
                info["dgpu"] = asleep
            info["igpu"] = self._igpu.read() if self._igpu else self._read_amd_igpu()
            for card in (info["active"], info["igpu"], info.get("dgpu")):
                if card and card.get("name"):  # readers keep the system's text
                    card["name"] = hw_names.clean(card["name"])
        return info
