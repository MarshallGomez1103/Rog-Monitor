"""`monitor --fleet-json`: the fleet as one JSON line per tick, for the desktop app.

The desktop shells (Electron and Tauri) start this, read stdout and show the
"Servers" view. Every line is built here from checked values only (fleet.card,
fleet._num, fleet._text), never copied from what a server sent. Commands come on
stdin, one JSON object a line: {"cmd": "retry" | "silence", "alias": "..."}.
When stdin closes (the window closed or the app quit) every SSH link stops.
"""

import json
import sys
import threading
import time

from . import fleet

SCHEMA = 1
MAX_PROCS = 8
MAX_DISKS = 12
NAMES = {"host key changed": "host_key"}


def _disks(snap):
    out = []
    for d in ((snap or {}).get("sys") or {}).get("disks") or []:
        if not isinstance(d, dict):
            continue
        out.append({"mount": fleet._text(d.get("mount")) or "?",
                    **{k: fleet._num(d.get(k)) for k in ("percent", "used_gb", "total_gb", "temp")}})
        if len(out) >= MAX_DISKS:
            break
    return out


def _procs(snap):
    snap = snap or {}
    rows = [p for p in snap.get("procs") or [] if isinstance(p, dict)]
    rows = rows or [p for p in snap.get("procs_mem") or [] if isinstance(p, dict)]
    out = []
    for p in rows[:MAX_PROCS]:
        pid = fleet._num(p.get("pid"))
        out.append({"pid": None if pid is None else int(pid), "name": fleet._text(p.get("name")) or "?",
                    "cpu": fleet._num(p.get("cpu_core")), "mem_mb": fleet._num(p.get("mem_mb"))})
    return out


def server_line(row, server, snap, watcher, now):
    """One server for the desktop view (only checked fields)."""
    alarms = server.alarms if server else {}
    quiet = watcher._quiet.get(row["alias"]) if watcher.silenced(row["alias"]) else None
    return {
        "alias": row["alias"], "host": row["host"], "state": row["state"], "mode": row.get("mode"),
        "since": row.get("since"), "tags": list(row.get("tags") or []),
        "card": row.get("card"), "disks": _disks(snap), "procs": _procs(snap),
        "alarms": watcher.active(row["alias"]), "silenced_until": quiet,
        "limits": {k: v for k, v in alarms.items()},
    }


def frame(fl, servers, watcher, now):
    by_alias = {s.alias: s for s in servers}
    rows = fl.rows()
    out = []
    for row in rows:
        link = fl.link(row["alias"])
        out.append(server_line(row, by_alias.get(row["alias"]), link.snapshot if link else None, watcher, now))
    return {"schema": SCHEMA, "t": round(now, 3), "servers": out}


def handle(line, fl, watcher, silence):
    """Apply one stdin command; anything else is ignored."""
    try:
        msg = json.loads(line)
    except (ValueError, RecursionError):
        return None
    if not isinstance(msg, dict) or not isinstance(msg.get("alias"), str):
        return None
    alias = msg["alias"]
    if fl.link(alias) is None:
        return None
    if msg.get("cmd") == "retry":
        fl.restart(alias)
        return "retry"
    if msg.get("cmd") == "silence":
        silence(watcher, alias)
        return "silence"
    return None


def stream(servers, fl, watcher, silence, out=sys.stdout, stdin=sys.stdin, interval=2.0,
           clock=time.time, tick=None):
    """Run until stdin closes. `tick` (tests) is an Event that ends the run when set."""
    done = tick or threading.Event()

    def read():
        for line in stdin:
            handle(line, fl, watcher, silence)
        done.set()

    threading.Thread(target=read, daemon=True).start()
    fl.start()
    try:
        while True:
            watcher.check(servers, fl.rows())
            try:
                out.write(json.dumps(frame(fl, servers, watcher, clock()), allow_nan=False) + "\n")
                out.flush()
            except (BrokenPipeError, ValueError):
                break
            if done.wait(interval):
                break
    finally:
        fl.stop()
    return 0


def run(t, servers=None, interval=2.0):
    from . import fleet_collector, fleet_runner
    from .fleet_alarms import Watcher
    from .fleet_tui import cycle_silence

    servers = fleet.load() if servers is None else servers
    fl = fleet_runner.Fleet(servers, collector=fleet_collector.build(), interval=interval)
    names = {"cpu": "CPU", "ram": "RAM", "disk": t("fl.disk"), "temp": t("fl.temp"),
             "load": t("fl.load"), "down": t("fl.down"), "host key changed": t("fl.keychg")}
    watcher = Watcher(label=lambda n: names.get(n, n))
    return stream(servers, fl, watcher, cycle_silence, interval=min(max(interval, 1.0), 10.0))
