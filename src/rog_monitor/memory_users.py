"""Which programs use the RAM or the video memory, read only when a page asks.

The desktop app calls this while the Memory page or a graphics page is open:

    python -m rog_monitor.memory_users --json --target ram|integrated|dedicated

and reads one JSON line: ``{"ok": true, "target": ..., "state": "ok", "own_only": bool,
"shared": bool, "total_mb": int|null, "programs": [{"name", "count", "mb"}]}``, biggest first.
``state`` is ``asleep`` (the card sleeps and is left alone), ``none`` (no such card) or
``unsupported``; ``{"ok": false}`` means the figures exist but could not be read.
``mb`` is MiB. ``own_only`` means other users' programs cannot be seen.

Only names go out: no paths and no arguments.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import gpu, gpu_clocks, hwmon
from .procs import PAGE_KB

MAX_PROGRAMS = 200
TARGETS = ("ram", "integrated", "dedicated")


def _reply(target: str, state: str = "ok", programs=(), total_kb=None,
           own_only: bool = False, shared: bool = False) -> dict:
    return {"ok": True, "target": target, "state": state, "own_only": own_only, "shared": shared,
            "total_mb": round(total_kb / 1024) if total_kb else None, "programs": list(programs)}


def _image(entry: Path) -> str | None:
    """The file name of what a process runs, only to tell whether parent and child are one
    program. A sandboxed helper hides `exe`, but its command line stays readable."""
    try:
        path = os.readlink(entry / "exe").removesuffix(" (deleted)")
    except OSError:
        try:
            first = (entry / "cmdline").read_bytes().split(b"\0")[0].split(b" ")[0]
            path = first.decode("utf-8", "replace")
        except OSError:
            return None
    return os.path.basename(path) or None


def _processes(proc: Path) -> dict[int, dict]:
    table = {}
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            stat = (entry / "stat").read_text(errors="replace")
            end = stat.rindex(")")
            fields = stat[end + 2:].split()
            ppid, rss_kb = int(fields[1]), int(fields[21]) * PAGE_KB
        except (OSError, ValueError, IndexError):
            continue  # ended while being read
        comm = stat[stat.index("(") + 1:end]
        name = comm.rstrip("/").rsplit("/", 1)[-1] or comm
        table[int(entry.name)] = {"name": name, "ppid": ppid, "rss_kb": rss_kb,
                                  "image": _image(entry), "dir": entry}
    table.pop(os.getpid(), None)  # the reader is not one of the programs it reports
    return table


def _program(pid: int, table: dict) -> str:
    """The name of the program a process belongs to: its oldest parent that runs the same
    executable, so a browser's helper processes count as the browser."""
    me = table[pid]
    for _ in range(64):  # a reused pid must not make a loop
        up = table.get(me["ppid"])
        if not up:
            break
        same = up["image"] == me["image"] if me["image"] else up["name"] == me["name"]
        if not same:
            break
        me = up
    return me["name"]


def _group(amounts: dict[int, int], table: dict) -> dict[str, list]:
    groups: dict[str, list] = {}
    for pid, kb in amounts.items():
        if pid in table and kb > 0:
            groups.setdefault(_program(pid, table), []).append((pid, kb))
    return groups


def _rows(sizes: dict[str, tuple[int, int]]) -> list[dict]:
    rows = [{"name": name, "count": count, "mb": round(kb / 1024, 1)}
            for name, (count, kb) in sizes.items() if kb >= 1024]
    rows.sort(key=lambda row: (-row["mb"], row["name"]))
    return rows[:MAX_PROGRAMS]


def _pss_kb(entry: Path) -> int | None:
    try:
        for line in (entry / "smaps_rollup").read_text().splitlines():
            if line.startswith("Pss:"):
                return int(line.split()[1])
    except (OSError, ValueError, IndexError):
        pass
    return None


def _private_kb(entry: Path) -> int | None:
    """Resident minus shared pages, for a process whose proportional size cannot be read."""
    try:
        fields = (entry / "statm").read_text().split()
        return (int(fields[1]) - int(fields[2])) * PAGE_KB
    except (OSError, ValueError, IndexError):
        return None


def _mem_total_kb(proc: Path) -> int | None:
    try:
        for line in (proc / "meminfo").read_text().splitlines():
            if line.startswith("MemTotal:"):
                return int(line.split()[1])
    except (OSError, ValueError, IndexError):
        pass
    return None


def _ram(proc: Path) -> dict:
    table = _processes(proc)
    sizes = {}
    for name, members in _group({p: row["rss_kb"] for p, row in table.items()}, table).items():
        if len(members) > 1:
            # resident sizes would count the pages the processes share once each
            members = [(pid, _pss_kb(table[pid]["dir"]) or _private_kb(table[pid]["dir"]) or kb)
                       for pid, kb in members]
        sizes[name] = (len(members), sum(kb for _, kb in members))
    return _reply("ram", programs=_rows(sizes), total_kb=_mem_total_kb(proc))


def _ram_elsewhere(system: str) -> dict:
    """Windows and macOS: their process readers already measure each process's memory."""
    if system == "win32":
        from . import winsys

        api = winsys.WinApi()
        reader, total = winsys.WinProcReader(api), api.memory().get("total_phys")
    else:
        from . import macsys

        api = macsys.MacApi()
        reader, total = macsys.MacProcReader(api), api.memory().get("total")
        reader._ps.refresh_now()  # other users' programs: a single read cannot wait for a later one
    reader.read()
    sizes: dict[str, tuple[int, int]] = {}
    for row in reader.top_memory(100_000):
        if row["pid"] != os.getpid():
            count, kb = sizes.get(row["name"], (0, 0))
            sizes[row["name"]] = (count + 1, kb + row["mem_mb"] * 1024)
    return _reply("ram", programs=_rows(sizes), total_kb=total // 1024 if total else None)


def _card(target: str) -> tuple[str, Path] | None:
    """(vendor, PCI folder) of the integrated or the dedicated card, from sysfs alone."""
    nvidia, intel, amd = (gpu._pci_display(v) for v in ("0x10de", "0x8086", "0x1002"))
    igpu = [d for d in intel if d.name == "0000:00:02.0"]
    arc = [d for d in intel if d.name != "0000:00:02.0"]
    # as in gpu.py: of two AMD chips the one with less memory is the integrated one, and a
    # lone one is integrated only beside another dedicated card
    amd.sort(key=lambda d: hwmon.read_int(d / "mem_info_vram_total") or 0)
    amd_apu = amd[:1] if len(amd) > 1 or (amd and (nvidia or (arc and not igpu))) else []
    cards = {
        "integrated": [("intel", d) for d in igpu] + [("amd", d) for d in amd_apu],
        "dedicated": ([("nvidia", d) for d in nvidia] + [("amd", d) for d in amd
                      if d not in amd_apu] + [("intel", d) for d in arc]),
    }
    if nvidia and arc and not igpu and not amd:
        cards["integrated"] = [("intel", arc[0])]  # as in gpu.py: it takes the first page
    if cards[target]:
        return cards[target][0]
    only = cards["integrated"] + cards["dedicated"]
    # a computer with a single card shows it as the first one, whatever its sort
    return only[0] if target == "integrated" and len(only) == 1 else None


def _uses_ram(vendor: str, dev: Path) -> bool:
    """True for a chip without memory of its own: the first page also shows a dedicated card
    when there is no integrated one. amdgpu publishes the load of the memory and of the PCI
    link only for dedicated cards (Vega 10 has just the second one)."""
    if vendor == "intel":
        return dev.name == "0000:00:02.0"
    own_memory = any((dev / name).exists() for name in ("mem_busy_percent", "pcie_bw"))
    return vendor == "amd" and not own_memory


def _kib(value: str) -> int:
    number, _, unit = value.strip().partition(" ")
    scale = {"KiB": 1, "MiB": 1024, "GiB": 1024 * 1024}.get(unit)
    return int(number) * scale if scale else int(number) // 1024  # no unit means bytes


def _drm_memory(table: dict, slot: str, regions: tuple[str, ...] | None) -> dict | None:
    """{pid: KiB} of the card at `slot` from the DRM figures of each open file, or None when
    there are clients but the driver publishes no memory figure for any."""
    amounts: dict[int, int] = {}
    seen: set[str] = set()
    published = False
    for pid in sorted(table):
        folder = table[pid]["dir"]
        try:
            handles = os.listdir(folder / "fd")
        except OSError:
            continue  # someone else's process
        for handle in handles:
            try:
                if not os.readlink(folder / "fd" / handle).startswith("/dev/dri/"):
                    continue
                text = (folder / "fdinfo" / handle).read_text()
            except OSError:
                continue
            info = dict(line.split(":", 1) for line in text.splitlines() if ":" in line)
            client = info.get("drm-client-id", "").strip()
            if info.get("drm-pdev", "").strip() != slot or client in seen:
                continue  # another card, or the same client inherited by another process
            seen.add(client)
            used: dict[str, int] = {}
            for prefix in ("drm-total-", "drm-memory-", "drm-resident-"):  # the last one wins
                for key, value in info.items():
                    if key.startswith(prefix):
                        try:
                            used[key[len(prefix):]] = _kib(value)
                        except ValueError:
                            pass
            published = published or bool(used)
            amounts[pid] = amounts.get(pid, 0) + sum(
                kb for region, kb in used.items()
                if (region.startswith(regions) if regions else region != "cpu"))
    return amounts if published or not seen else None


def _video(target: str, proc: Path) -> dict:
    card = _card(target)
    if card is None:
        return _reply(target, "none")
    vendor, dev = card
    if gpu._pci_asleep(dev):  # asking the driver would wake it
        return _reply(target, "asleep")
    table = _processes(proc)
    own_only, shared = vendor != "nvidia", target == "integrated" and _uses_ram(vendor, dev)
    if vendor == "nvidia":
        try:
            amounts: dict[int, int] = {}
            for row in gpu_clocks.read_vram_processes():
                # a process in both the compute and the graphics list holds that memory once
                amounts[row["pid"]] = max(amounts.get(row["pid"], 0), row["vram_mb"] * 1024)
            total = gpu_clocks.read_telemetry().get("vram_total")
        except (OSError, AttributeError, gpu_clocks.NvmlError):
            return {"ok": False, "target": target}
        total_kb = int(total * 1024) if total else None
    else:
        # a dedicated card's own memory; an integrated one only has the computer's RAM
        amounts = _drm_memory(table, dev.name, None if shared else ("vram", "local"))
        if amounts is None:
            return {"ok": False, "target": target}
        vram = hwmon.read_int(dev / "mem_info_vram_total")
        total_kb = _mem_total_kb(proc) if shared else (vram // 1024 if vram else None)
    sizes = {name: (len(m), sum(kb for _, kb in m)) for name, m in _group(amounts, table).items()}
    return _reply(target, programs=_rows(sizes), total_kb=total_kb,
                  own_only=own_only, shared=shared)


def read(target: str, proc: Path | str = "/proc", system: str | None = None) -> dict:
    system = system or sys.platform
    if system.startswith("linux"):
        return _ram(Path(proc)) if target == "ram" else _video(target, Path(proc))
    if target == "ram" and system in ("win32", "darwin"):
        return _ram_elsewhere(system)
    return _reply(target, "unsupported")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m rog_monitor.memory_users",
        description="List the programs using memory (changes nothing).")
    parser.add_argument("--json", action="store_true", help="print the list as JSON")
    parser.add_argument("--target", choices=TARGETS, default="ram")
    args = parser.parse_args(argv)
    try:
        reply = read(args.target)
    except OSError:
        reply = {"ok": False, "target": args.target}
    print(json.dumps(reply))
    return 0  # the answer is the JSON line; the apps read it only on exit code 0


if __name__ == "__main__":
    sys.exit(main())
