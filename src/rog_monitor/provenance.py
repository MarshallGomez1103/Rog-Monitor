"""Procedencia del equipo («Mi sistema», informe anti-estafa) sin root.

Cada campo es un dict:
    {id, group, value, kind, source, confidence, note, [device, model, age_s, stale]}
- value: el dato tal cual (texto, número o epoch en segundos) o None si no hay.
- kind: text | date (epoch s) | hours | count | seconds | wh | mah | percent.
- source: archivo o comando del que sale (técnico, sin traducir).
- confidence: "hardware" (lo reporta el firmware o el propio dispositivo),
  "kernel" (estimación del kernel/SO: fechas de archivos, registros, diario),
  "not_exposed" (Linux no lo expone, o exige root). Sin valor siempre es not_exposed.
- note: código corto que las vistas traducen (needs_root, no_interface, ...).

Nunca se inventa: las horas de vida de CPU y GPU NO existen en Linux y se dicen así; la
fecha de instalación es una estimación con su fuente; los seriales (root) no se leen.
"""

import copy
import datetime as _dt
import glob
import json
import os
import re
import time

from .cached import Cached
from .disk_depth import run_tool

CONF_HW, CONF_KERNEL, CONF_NONE = "hardware", "kernel", "not_exposed"
GROUPS = ("machine", "age", "usage", "battery")

TTL_S = 60                 # campos dinámicos (uptime, batería, caché SMART)
INSTALL_TTL_S = 600        # señales de instalación (stat + primera línea de registros)
JOURNAL_TTL_S = 3600       # journalctl --list-boots puede tardar: en segundo plano, 1 h

DMI_FIELDS = ("sys_vendor", "product_name", "product_family", "board_vendor", "board_name",
              "bios_vendor", "bios_version", "bios_date")
PKG_LOGS = ("var/log/pacman.log", "var/log/dnf.rpm.log", "var/log/dnf5.log",
            "var/log/apt/history.log")
_MIN_EPOCH = 946684800     # 2000-01-01: antes de esto una fecha es basura (reloj sin RTC)
_MAX_STR = 120


def field(fid, group, value, kind, source, confidence, note=None, **extra) -> dict:
    return {"id": fid, "group": group, "value": value, "kind": kind, "source": source,
            "confidence": confidence if value is not None else CONF_NONE, "note": note, **extra}


def _read(path: str, limit: int = 4096) -> str | None:
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read(limit).strip() or None
    except OSError:
        return None


def _int(path: str) -> int | None:
    raw = _read(path, 64)
    return int(raw) if raw is not None and re.fullmatch(r"-?\d+", raw) else None


def _bios_date(raw: str | None) -> str | None:
    """DMI da MM/DD/YYYY; se muestra en ISO (sin cambiar el dato)."""
    m = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", raw or "")
    return f"{m.group(3)}-{m.group(1)}-{m.group(2)}" if m else raw


def parse_log_stamp(line: str | None) -> int | None:
    """Epoch de la primera marca ISO de una línea de registro (pacman, dnf, apt).
    Con zona (Z, +0100, -05:00) se respeta; sin zona se toma la hora local."""
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})[T ]+(\d{2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?",
                  line or "")
    if not m:
        return None
    y, mo, d, h, mi = (int(m.group(i)) for i in range(1, 6))
    s = int(m.group(6) or 0)
    tz = None
    if m.group(7):
        if m.group(7) == "Z":
            tz = _dt.timezone.utc
        else:
            raw = m.group(7).replace(":", "")
            sign = -1 if raw[0] == "-" else 1
            tz = _dt.timezone(sign * _dt.timedelta(hours=int(raw[1:3]), minutes=int(raw[3:5])))
    try:
        stamp = _dt.datetime(y, mo, d, h, mi, s, tzinfo=tz).timestamp()
    except (ValueError, OverflowError, OSError):
        return None
    return int(stamp)


def first_log_line(path: str, max_lines: int = 8) -> str | None:
    """Primera línea no vacía (apt history.log empieza con una vacía). Nunca lee más de
    max_lines líneas ni 4 KB por línea: el archivo puede pesar cientos de MB."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for _ in range(max_lines):
                line = fh.readline(4096)
                if not line:
                    return None
                if line.strip():
                    return line.strip()
    except OSError:
        return None
    return None


def _plausible(epoch, now) -> bool:
    return isinstance(epoch, (int, float)) and _MIN_EPOCH <= epoch <= now + 86400


class ProvenanceReader:
    """Campos de procedencia con TTL. Todo se inyecta para los tests (raíces falsas,
    lanzador de herramientas, relojes, lector de la caché SMART)."""

    def __init__(self, root: str = "/", sys_root: str = "/sys", proc_root: str = "/proc",
                 runner=run_tool, clock=time.monotonic, wall=time.time,
                 smart_cache=None, journal_sync: bool = False):
        self.root, self.sys, self.proc = root, sys_root, proc_root
        self.runner, self.clock, self.wall = runner, clock, wall
        self._smart_cache = smart_cache
        self._value, self._at = None, None
        self._dmi = None
        self._install, self._install_at = None, None
        self._journal = Cached(self._read_journal, JOURNAL_TTL_S, sync_first=journal_sync)

    # -- API --------------------------------------------------------------------------
    def read(self) -> dict:
        now = self.clock()
        if self._value is None or now - self._at >= TTL_S:
            self._value = {"ts_epoch": int(self.wall()), "fields": self._collect()}
            self._at = now
        return copy.deepcopy(self._value)

    def invalidate(self) -> None:
        self._value = None

    # -- grupos -----------------------------------------------------------------------
    def _collect(self) -> list[dict]:
        return (self._machine() + self._age() + self._usage() + self._battery())

    def _path(self, rel: str) -> str:
        return os.path.join(self.root, rel)

    def _machine(self) -> list[dict]:
        if self._dmi is None:  # DMI no cambia en caliente
            base = f"{self.sys}/class/dmi/id"
            out = []
            for name in DMI_FIELDS:
                value = _read(f"{base}/{name}", 256)
                if name == "bios_date":
                    value = _bios_date(value)
                out.append(field(name, "machine", value[:_MAX_STR] if value else None, "text",
                                 f"/sys/class/dmi/id/{name}", CONF_HW,
                                 "bios_changes" if name == "bios_date" else None))
            # Seriales: 0400 root en sysfs. Ni se intenta leerlos (privacidad + root).
            out.append(field("serial", "machine", None, "text",
                             "/sys/class/dmi/id/product_serial", CONF_NONE, "needs_root"))
            self._dmi = out
        return copy.deepcopy(self._dmi)

    def _age(self) -> list[dict]:
        out = [field("first_power_on", "age", None, "date", "", CONF_NONE, "use_hints")]
        out += self._install_signals()
        uptime = None
        raw = _read(f"{self.proc}/uptime", 128)
        try:
            uptime = int(float(raw.split()[0])) if raw else None
        except (ValueError, IndexError):
            uptime = None
        out.append(field("uptime", "age", uptime, "seconds", "/proc/uptime", CONF_KERNEL))
        journal = self._journal.get()
        if journal is not None:  # mientras journalctl corre en segundo plano no se muestra
            out += journal
        return out

    def _usage(self) -> list[dict]:
        out = [field("cpu_hours", "usage", None, "hours", "", CONF_NONE, "no_interface"),
               field("gpu_hours", "usage", None, "hours", "", CONF_NONE, "no_interface")]
        from . import sysinfo
        cache = (self._smart_cache() if callable(self._smart_cache)
                 else sysinfo._read_smart_file(sysinfo.smart_cache_path()))
        now = self.wall()
        for dev in sysinfo._whole_disks(self.sys):
            if sysinfo._smart_type(dev) is None:
                continue
            cached = sysinfo.smart_cached(cache.get(f"/dev/{dev}"), now)
            ok = isinstance(cached, dict) and cached.get("ok")
            extra = {"device": dev, "model": sysinfo._disk_model(dev, self.sys) or None,
                     "age_s": cached["age_s"] if ok else None,
                     "stale": cached["stale"] if ok else None}
            source = f"smartctl -j -a /dev/{dev} (~/.cache/rog-monitor/smart.json)"
            for fid, key in (("disk_hours", "power_on_hours"), ("disk_cycles", "power_cycles")):
                value = cached.get(key) if ok else None
                out.append(field(fid, "usage", value, "hours" if fid == "disk_hours" else "count",
                                 source, CONF_HW, "smart_cache" if value is not None else "not_in_cache",
                                 **extra))
        return out

    def _battery(self) -> list[dict]:
        bats = sorted(glob.glob(f"{self.sys}/class/power_supply/BAT*"))
        if not bats:
            return [field("battery", "battery", None, "text", "/sys/class/power_supply/BAT*",
                          CONF_NONE, "absent")]
        path = bats[0]
        src = f"/sys/class/power_supply/{os.path.basename(path)}"
        out = []
        for fid, name in (("battery_manufacturer", "manufacturer"), ("battery_model", "model_name"),
                          ("battery_technology", "technology")):
            value = _read(f"{path}/{name}", 128)
            out.append(field(fid, "battery", value[:_MAX_STR] if value else None, "text",
                             f"{src}/{name}", CONF_HW))
        cycles = _int(f"{path}/cycle_count")
        cycles = cycles if cycles is not None and cycles >= 0 else None
        out.append(field("battery_cycles", "battery", cycles, "count", f"{src}/cycle_count", CONF_HW,
                         "may_be_unreported" if cycles == 0 else None))
        # energy_* en µWh; algunos portátiles sólo dan charge_* en µAh
        unit, kind, div = "energy", "wh", 1_000_000
        full, design = _int(f"{path}/energy_full"), _int(f"{path}/energy_full_design")
        if full is None and design is None:
            unit, kind, div = "charge", "mah", 1000
            full, design = _int(f"{path}/charge_full"), _int(f"{path}/charge_full_design")
        out.append(field("battery_energy_design", "battery",
                         round(design / div, 2) if design and design > 0 else None, kind,
                         f"{src}/{unit}_full_design", CONF_HW))
        out.append(field("battery_energy_full", "battery",
                         round(full / div, 2) if full and full > 0 else None, kind,
                         f"{src}/{unit}_full", CONF_HW))
        health = round(full * 100 / design, 1) if full and design and full > 0 and design > 0 else None
        out.append(field("battery_health", "battery", health, "percent",
                         f"{unit}_full / {unit}_full_design", CONF_HW))
        y, m, d = (_int(f"{path}/manufacture_{p}") for p in ("year", "month", "day"))
        date = None
        if y and 1990 <= y <= 2100:
            date = f"{y:04d}" + (f"-{m:02d}" if m and 1 <= m <= 12 else "") + \
                   (f"-{d:02d}" if m and d and 1 <= d <= 31 else "")
        out.append(field("battery_manufacture_date", "battery", date, "text",
                         f"{src}/manufacture_year|month|day", CONF_HW))
        return out

    # -- fechas de instalación ----------------------------------------------------------
    def _birth_times(self, paths: list[str]) -> dict[str, int]:
        """{ruta: nacimiento epoch} vía `stat -c %W` (statx; 0 = desconocido). Python <3.15
        no expone st_birthtime en Linux; si algún día lo hace, se usa primero."""
        out = {}
        pending = []
        for p in paths:
            try:
                st = os.stat(p)
            except OSError:
                continue
            birth = getattr(st, "st_birthtime", None)
            if birth:
                out[p] = int(birth)
            else:
                pending.append(p)
        if pending:
            text = self.runner(["stat", "-c", "%W\t%n", "--", *pending]) or ""
            for line in text.splitlines():
                w, _, name = line.partition("\t")
                if w.isdigit() and int(w) > 0 and name in pending:
                    out[name] = int(w)
        return out

    def _install_signals(self) -> list[dict]:
        now_m = self.clock()
        if self._install is not None and now_m - self._install_at < INSTALL_TTL_S:
            return copy.deepcopy(self._install)
        now = self.wall()
        root_p, mid_p, inst_p = self._path(""), self._path("etc/machine-id"), self._path("var/log/installer")
        root_p = root_p.rstrip("/") or "/"
        births = self._birth_times([root_p, mid_p, inst_p])
        ostree = os.path.isdir(self._path("sysroot/ostree")) or os.path.exists(self._path("run/ostree-booted"))
        signals = []

        def add(fid, epoch, source, note=None):
            ok = _plausible(epoch, now)
            signals.append(field(fid, "age", int(epoch) if ok else None, "date", source, CONF_KERNEL, note))

        add("root_birth", births.get(root_p), "stat -c %W /", "deployment" if ostree else None)
        for fid, path, rel in (("machine_id", mid_p, "/etc/machine-id"),
                               ("installer_log", inst_p, "/var/log/installer")):
            if path in births:
                add(fid, births[path], f"stat -c %W {rel}")
            else:
                try:
                    add(fid, os.stat(path).st_mtime, f"mtime {rel}")
                except OSError:
                    add(fid, None, rel)
        pkg = None
        for rel in PKG_LOGS:
            path = self._path(rel)
            if os.path.isfile(path):
                pkg = (parse_log_stamp(first_log_line(path)), "/" + rel)
                break
        add("pkg_log_first", pkg[0] if pkg else None,
            f"{pkg[1]} (first line)" if pkg else "pacman.log | dnf.rpm.log | dnf5.log | apt/history.log",
            "log_lower_bound")
        dated = [s for s in signals if s["value"] is not None]
        best = min(dated, key=lambda s: s["value"]) if dated else None
        summary = field("os_install_estimate", "age", best["value"] if best else None, "date",
                        best["source"] if best else "", CONF_KERNEL, "earliest")
        self._install, self._install_at = [summary, *signals], now_m
        return copy.deepcopy(self._install)

    # -- diario de systemd (sin root sólo con acceso al diario del sistema) --------------
    def _journal_readable(self) -> bool:
        files = glob.glob(self._path("var/log/journal/*/system*.journal")) + \
            glob.glob(self._path("run/log/journal/*/system*.journal"))
        return any(os.access(p, os.R_OK) for p in files)

    def _read_journal(self) -> list[dict]:
        source = "journalctl --list-boots"
        if not self._journal_readable():
            return [field("boot_count", "age", None, "count", source, CONF_NONE, "journal_no_access")]
        text = self.runner(["journalctl", "--list-boots", "--no-pager", "-q", "-o", "json"], 15)
        count = first = None
        if text and text.lstrip().startswith("["):
            try:
                boots = json.loads(text)
            except ValueError:
                boots = None
            if isinstance(boots, list):
                count = len(boots)
                stamps = [b.get("first_entry") for b in boots if isinstance(b, dict)]
                stamps = [s for s in stamps if isinstance(s, int) and s > 0]
                first = min(stamps) // 1_000_000 if stamps else None
        else:
            # systemd sin salida JSON para --list-boots: la ignora (texto) o falla (reintento).
            # Una línea por arranque: índice + boot ID de 32 hex.
            if text is None:
                text = self.runner(["journalctl", "--list-boots", "--no-pager"], 15) or ""
            count = sum(1 for line in text.splitlines() if re.match(r"\s*-?\d+\s+[0-9a-f]{32}", line))
        if not count:
            return [field("boot_count", "age", None, "count", source, CONF_NONE, "journal_no_access")]
        out = [field("boot_count", "age", count, "count", source, CONF_KERNEL, "journal_retained")]
        if first and _plausible(first, self.wall()):
            out.append(field("first_boot_logged", "age", first, "date", source, CONF_KERNEL,
                             "journal_retained"))
        return out


def main(argv=None) -> int:
    """`python -m rog_monitor.provenance`: vuelca los campos en JSON (depuración)."""
    print(json.dumps(ProvenanceReader(journal_sync=True).read(), indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
