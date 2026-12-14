"""Top processes by instantaneous CPU usage, computed from /proc deltas."""

import contextlib
import os
import re
import signal
import time
from pathlib import Path

PAGE_KB = os.sysconf("SC_PAGE_SIZE") // 1024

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
    _Timeout (catch it to keep whatever was collected). Main-thread only."""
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


def _stat_data(text: str, pid: int) -> dict | None:
    end = text.rfind(")")
    if not text.startswith(f"{pid} (") or end < 0:
        return None
    comm = text[text.find("(") + 1:end]
    fields = text[end + 2:].split()
    try:
        ppid, jiffies = int(fields[1]), int(fields[11]) + int(fields[12])
        rss = int(fields[21])
        if ppid < 0 or not re.fullmatch(r"[0-9]+", fields[19]):
            return None
        return {"pid": pid, "name": comm[:24], "ppid": ppid,
                "starttime": fields[19], "state": fields[0],
                "rss_bytes": rss * PAGE_KB * 1024, "mem_mb": rss * PAGE_KB // 1024,
                "last_cpu": int(fields[36]) if len(fields) > 36 else None,
                "_comm": comm, "_jiffies": jiffies}
    except (IndexError, ValueError):
        return None


def _read_process(entry) -> dict | None:
    try:
        pid = int(entry.name)
        first = _stat_data((entry / "stat").read_text(), pid)
        if first is None:
            return None
        uid = None
        try:
            status = (entry / "status").read_text()
            match = re.search(r"^Uid:[\t ]+(\d+)[\t ]+(\d+)[\t ]+(\d+)[\t ]+(\d+)[\t ]*$", status, re.M)
            if match and all(0 <= int(value) <= 0xffffffff for value in match.groups()):
                uid = int(match[1])
        except OSError:
            pass
        second = _stat_data((entry / "stat").read_text(), pid)
        if second is None or any(first[key] != second[key] for key in ("starttime", "_comm")):
            return None
        second.pop("_comm")
        second["uid"] = uid
        return second
    except (OSError, ValueError):
        return None


class ProcReader:
    def __init__(self):
        self._last: dict[int, int] = {}
        self._last_starttime: dict[int, str] = {}
        self._last_total = _total_jiffies()
        # Última lista COMPLETA de procesos activos (con last_cpu) del ciclo
        # más reciente. by_core() la reusa para agrupar por núcleo sin volver
        # a recorrer /proc.
        self._last_rows: list[dict] = []

    def read(self, top: int = 5, include_idle: bool = False) -> list[dict]:
        total = _total_jiffies()
        dt = total - self._last_total
        ncpu = os.cpu_count() or 1
        current: dict[int, int] = {}
        starttimes: dict[int, str] = {}
        rows = []
        stamp = time.time()

        # Scan exceeded 1 s (e.g. a D-state process) — return whatever we
        # managed to collect. State is partial; next cycle re-deltas from here.
        with contextlib.suppress(_Timeout), _scan_alarm():
            for entry in Path("/proc").iterdir():
                if not entry.name.isdigit():
                    continue
                data = _read_process(entry)
                if data is None:
                    continue
                pid, jiffies = data["pid"], data.pop("_jiffies")
                current[pid] = jiffies
                starttimes[pid] = data["starttime"]
                prev = self._last.get(pid)
                # Un starttime distinto o jiffies que retroceden exigen nueva base.
                if prev is None or dt <= 0 or jiffies < prev \
                        or self._last_starttime.get(pid) != data["starttime"]:
                    continue
                # % of the WHOLE CPU (all cores); cpu_core is the top-style
                # per-core figure (100 = one full core)
                cpu = (jiffies - prev) * 100 / dt
                if cpu <= 0 and not include_idle:
                    continue
                rows.append(
                    {
                        **data,
                        "cpu": round(cpu, 1),
                        "cpu_core": round(cpu * ncpu, 1),
                        "ts": stamp,
                    }
                )

        self._last = current
        self._last_starttime = starttimes
        self._last_total = total
        # cpu desc; mem como desempate para que la lista completa (include_idle)
        # ponga primero lo que más consume y no quede arbitraria entre los idle.
        rows.sort(key=lambda r: (r["cpu"], r["mem_mb"]), reverse=True)
        # by_core() reusa la lista del ciclo normal (top); cuando pedimos la lista
        # completa (one-shot CLI) no contaminamos el estado compartido.
        if not include_idle:
            self._last_rows = rows
        return rows[:top]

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
        rows = []
        stamp = time.time()
        with contextlib.suppress(_Timeout), _scan_alarm():
            for entry in Path("/proc").iterdir():
                if not entry.name.isdigit():
                    continue
                data = _read_process(entry)
                if data is None:
                    continue
                data.pop("_jiffies")
                if data["mem_mb"] > 0:
                    rows.append({**data, "ts": stamp})
        rows.sort(key=lambda r: r["mem_mb"], reverse=True)
        return rows[:top]


if __name__ == "__main__":
    # Minimal self-check: two read() cycles should produce valid dicts without
    # hanging. Run with: python -m rog_monitor.procs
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
