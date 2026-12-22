"""Top processes by instantaneous CPU usage, computed from /proc deltas."""

import contextlib
import os
import signal
import threading
from pathlib import Path

# os.sysconf does not exist on Windows (winsys.WinProcReader is used there); 4 KiB fallback
PAGE_KB = (os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096) // 1024

# ponytail: signal.alarm is the zero-dep ceiling — 1 s is plenty for /proc;
# this entire module runs in the main Python thread so SIGALRM lands here.
_SCAN_TIMEOUT_S = 1  # hard cap on the full /proc scan


class _Timeout(Exception):
    pass


def _alarm_handler(signum, frame):  # noqa: ARG001
    raise _Timeout


@contextlib.contextmanager
def _scan_alarm():
    """Hard-cap a /proc scan at _SCAN_TIMEOUT_S. On timeout the body sees
    _Timeout (catch it to keep whatever was collected). Main-thread only;
    without SIGALRM (Windows) or outside the main thread there is no cap."""
    if not hasattr(signal, "SIGALRM") or threading.current_thread() is not threading.main_thread():
        yield
        return
    old = signal.signal(signal.SIGALRM, _alarm_handler)
    signal.alarm(_SCAN_TIMEOUT_S)
    try:
        yield
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)


def _total_jiffies(path: str = "/proc/stat") -> int:
    # Solo los 8 primeros campos: guest/guest_nice ya están dentro de user/nice
    # (igual que cpu.read_stat), sumarlos inflaba el divisor del % por proceso.
    try:
        with open(path) as fh:
            return sum(int(x) for x in fh.readline().split()[1:9])
    except (OSError, ValueError):
        return 0


class ProcReader:
    def __init__(self):
        self._last: dict[int, int] = {}
        self._last_total = _total_jiffies()
        # Última lista COMPLETA de procesos activos (con last_cpu) del ciclo
        # más reciente. by_core() la reusa para agrupar por núcleo sin volver
        # a recorrer /proc.
        self._last_rows: list[dict] = []
        # RSS of ALL processes read in the same pass as read(): top_memory()
        # uses it once instead of walking /proc again in the same tick.
        self._mem_rows: list[dict] | None = None
        # Every process of the last read() pass, idle ones included: the TUI process view
        # (key o) sorts and pages it without walking /proc a second time.
        self._table: list[dict] = []
        self._users: dict[int, str] = {}  # uid -> name, unknown uids included

    def _owner(self, entry: Path) -> tuple[int | None, str | None]:
        """(uid, user name) from the owner of /proc/<pid>: one stat call, no file read."""
        try:
            uid = entry.stat().st_uid
        except OSError:
            return None, None
        if uid not in self._users:
            # ponytail: kept for the life of the reader, so a recycled dynamic uid shows its
            # first name; expire the entries if that ever matters.
            try:
                import pwd  # not on Windows, where this module is still imported

                self._users[uid] = pwd.getpwuid(uid).pw_name
            except (ImportError, KeyError, OSError):
                self._users[uid] = str(uid)
        return uid, self._users[uid]

    def read(self, top: int = 5, include_idle: bool = False) -> list[dict]:
        total = _total_jiffies()
        dt = total - self._last_total
        ncpu = os.cpu_count() or 1
        current: dict[int, int] = {}
        rows = []
        mem_rows = []
        table = []  # every process of this pass, idle ones included (TUI process view)

        # Scan exceeded 1 s (e.g. a D-state process) — return whatever we
        # managed to collect. State is partial; next cycle re-deltas from here.
        with contextlib.suppress(_Timeout), _scan_alarm():
            for entry in Path("/proc").iterdir():
                if not entry.name.isdigit():
                    continue
                pid = int(entry.name)
                try:
                    stat = (entry / "stat").read_text()
                except OSError:
                    continue
                # comm may contain spaces/parens: split around the last ')'
                rparen = stat.rfind(")")
                comm = stat[stat.find("(") + 1 : rparen]
                fields = stat[rparen + 2 :].split()
                try:
                    rss_pages = int(fields[21])
                except (IndexError, ValueError):
                    continue
                mem_mb = rss_pages * PAGE_KB // 1024
                if mem_mb > 0:
                    mem_rows.append({"pid": pid, "name": comm[:24], "mem_mb": mem_mb})
                try:
                    jiffies = int(fields[11]) + int(fields[12])  # utime + stime
                    # field 39 (1-based) = processor: last logical CPU this task ran
                    # on. Index 36 here because fields[] starts after "comm) ".
                    last_cpu = int(fields[36]) if len(fields) > 36 else None
                    ppid, starttime = int(fields[1]), int(fields[19])
                except (IndexError, ValueError):
                    continue
                current[pid] = jiffies
                prev = self._last.get(pid)
                # jiffies < prev: PID reutilizado por otro proceso; se trata como
                # nuevo (current[pid] ya guarda la base del próximo ciclo).
                if prev is None or dt <= 0 or jiffies < prev:
                    table.append({"pid": pid, "name": comm[:24], "cpu": 0.0, "cpu_core": 0.0,
                                  "mem_mb": mem_mb, "last_cpu": last_cpu})
                    continue
                # % of the WHOLE CPU (all cores); cpu_core is the top-style
                # per-core figure (100 = one full core)
                cpu = (jiffies - prev) * 100 / dt
                table.append({"pid": pid, "name": comm[:24], "cpu": round(cpu, 1),
                              "cpu_core": round(cpu * ncpu, 1), "mem_mb": mem_mb,
                              "last_cpu": last_cpu})
                if cpu <= 0 and not include_idle:
                    continue
                uid, user = self._owner(entry)  # listed rows only: idle ones cost nothing
                rows.append(
                    {
                        "pid": pid,
                        "name": comm[:24],
                        "cpu": round(cpu, 1),
                        "cpu_core": round(cpu * ncpu, 1),
                        "mem_mb": mem_mb,
                        "last_cpu": last_cpu,
                        "ppid": ppid,
                        "uid": uid,
                        "user": user,
                        "state": fields[0],
                        "starttime": starttime,
                        "rss_bytes": rss_pages * PAGE_KB * 1024,
                    }
                )

        self._last = current
        self._last_total = total
        self._mem_rows = mem_rows
        if not include_idle:
            self._table = table
        # cpu desc; mem como desempate para que la lista completa (include_idle)
        # ponga primero lo que más consume y no quede arbitraria entre los idle.
        rows.sort(key=lambda r: (r["cpu"], r["mem_mb"]), reverse=True)
        # by_core() reusa la lista del ciclo normal (top); cuando pedimos la lista
        # completa (one-shot CLI) no contaminamos el estado compartido.
        if not include_idle:
            self._last_rows = rows
        return rows[:top]

    def table(self) -> list[dict]:
        """Every process of the last read() pass (pid, name, cpu, cpu_core, mem_mb)."""
        return list(self._table)

    def by_core(self, per_core: int = 5) -> dict[int, list[dict]]:
        """Procesos activos agrupados por núcleo lógico (last_cpu) del último
        ciclo de read(). Devuelve {cpu_logico: [procesos top ...]}.

        Pensado para la vista de detalle por núcleo: cada lista trae hasta
        `per_core` procesos ordenados por uso de CPU. Degrada elegante: si
        last_cpu no está disponible (kernel exótico), simplemente no aparecen.
        """
        out: dict[int, list[dict]] = {}
        for row in self._last_rows:
            cpu = row.get("last_cpu")
            if cpu is None:
                continue
            out.setdefault(cpu, []).append(row)
        for cpu in out:
            out[cpu].sort(key=lambda r: r["cpu"], reverse=True)
            out[cpu] = out[cpu][:per_core]
        return out

    def top_memory(self, top: int = 8) -> list[dict]:
        """Top processes by resident RAM (no deltas needed)."""
        rows, self._mem_rows = self._mem_rows, None
        if rows is None:
            rows = self._scan_memory()
        rows.sort(key=lambda r: r["mem_mb"], reverse=True)
        return rows[:top]

    def _scan_memory(self) -> list[dict]:
        rows = []
        with contextlib.suppress(_Timeout), _scan_alarm():
            for entry in Path("/proc").iterdir():
                if not entry.name.isdigit():
                    continue
                try:
                    stat = (entry / "stat").read_text()
                except OSError:
                    continue
                rparen = stat.rfind(")")
                comm = stat[stat.find("(") + 1 : rparen]
                fields = stat[rparen + 2 :].split()
                try:
                    rss_pages = int(fields[21])
                except (IndexError, ValueError):
                    continue
                mem = rss_pages * PAGE_KB // 1024
                if mem > 0:
                    rows.append({"pid": int(entry.name), "name": comm[:24], "mem_mb": mem})
        return rows


if __name__ == "__main__":
    # Minimal self-check: two read() cycles should produce valid dicts without
    # hanging. Run with: python -m rog_monitor.procs
    import time

    reader = ProcReader()
    r1 = reader.read(top=5)
    time.sleep(0.2)
    r2 = reader.read(top=5)
    assert isinstance(r2, list), "read() must return a list"
    for row in r2:
        assert "pid" in row and "cpu" in row and "mem_mb" in row, f"bad row: {row}"
    mem = reader.top_memory(top=5)
    assert isinstance(mem, list) and all("mem_mb" in m for m in mem), "bad top_memory"
    print(f"OK: {len(r2)} procs, top cpu={r2[0]['cpu'] if r2 else 'n/a'}%, "
          f"{len(mem)} by mem")


def _clk_tck() -> int:
    try:
        return os.sysconf("SC_CLK_TCK")
    except (AttributeError, ValueError, OSError):
        return 100


def _boot_time(path: str = "/proc/stat") -> float | None:
    try:
        with open(path) as fh:
            for line in fh:
                if line.startswith("btime "):
                    return float(line.split()[1])
    except (OSError, ValueError):
        pass
    return None


def cmdline(pid: int, root: str = "/proc") -> str:
    """The command line of one process ("" when it is gone, a kernel thread or unreadable)."""
    try:
        raw = (Path(root) / str(int(pid)) / "cmdline").read_bytes()
    except (OSError, ValueError):
        return ""
    return " ".join(p.decode("utf-8", "replace") for p in raw.split(b"\0") if p)


def detail(pid: int, root: str = "/proc", now: float | None = None) -> dict | None:
    """What /proc says about one process, for the TUI detail pane: command line, user,
    state, threads, parent, start time and memory. None when the process is gone or the
    system has no /proc (Windows, macOS: the row itself is all there is)."""
    import time
    base = Path(root) / str(int(pid))
    try:
        stat = (base / "stat").read_text()
        status = (base / "status").read_text()
    except OSError:
        return None
    out: dict = {"pid": int(pid)}
    out["cmd"] = cmdline(pid, root)
    fields = {}
    for line in status.splitlines():
        key, _, value = line.partition(":")
        fields[key.strip()] = value.strip()
    out["name"] = fields.get("Name", "")
    out["state"] = fields.get("State", "")
    try:
        out["threads"] = int(fields.get("Threads", ""))
    except ValueError:
        out["threads"] = None
    try:
        out["ppid"] = int(fields.get("PPid", ""))
    except ValueError:
        out["ppid"] = None
    for key, name in (("VmRSS", "rss_mb"), ("VmSwap", "swap_mb")):
        try:
            out[name] = int(fields.get(key, "").split()[0]) // 1024
        except (IndexError, ValueError):
            out[name] = None
    out["user"] = None
    try:
        uid = int(fields.get("Uid", "").split()[0])
        try:
            import pwd
            out["user"] = pwd.getpwuid(uid).pw_name
        except (ImportError, KeyError):
            out["user"] = str(uid)
    except (IndexError, ValueError):
        pass
    out["started_s_ago"] = None
    try:
        rest = stat[stat.rfind(")") + 2:].split()
        start = int(rest[19]) / _clk_tck()  # field 22 (1-based): starttime, in clock ticks
        boot = _boot_time(str(Path(root) / "stat"))
        if boot is not None:
            now = time.time() if now is None else now
            out["started_s_ago"] = max(0, int(now - (boot + start)))
    except (IndexError, ValueError):
        pass
    return out
