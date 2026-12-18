#!/usr/bin/env python3
"""Cross-platform 2-hour soak monitor for Tauri shell + Python backend.

Samples process-tree RSS, PSS (Linux), open FDs/handles, and thread count over
time, verifies stream liveness and clean logs, and fails deterministically on
sustained steady-state growth (leak) after warm-up. Stdlib only.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
from pathlib import Path
import re
import signal
import statistics
import subprocess
import sys
import tempfile
import threading
import time

REPO_ROOT = Path(__file__).resolve().parent.parent
KB = 1024.0
MB = 1024.0 * 1024.0

DEFAULT_THRESHOLDS = {
    "tauri": {
        "rss_mb": {"slope_per_h": 5.0, "delta": 15.0},
        "pss_mb": {"slope_per_h": 5.0, "delta": 15.0},
        "fds": {"slope_per_h": 10.0, "delta": 20.0},
        "threads": {"slope_per_h": 5.0, "delta": 10.0},
    },
    "backend": {
        "rss_mb": {"slope_per_h": 3.0, "delta": 10.0},
        "pss_mb": {"slope_per_h": 3.0, "delta": 10.0},
        "fds": {"slope_per_h": 10.0, "delta": 20.0},
        "threads": {"slope_per_h": 5.0, "delta": 10.0},
    },
}


def _reject_nonfinite(token: str) -> None:
    raise ValueError(f"Non-finite JSON constant: {token}")


def _linux_proc_tree(root_pid: int) -> set[int]:
    children: dict[int, list[int]] = {}
    try:
        entries = os.listdir("/proc")
    except OSError:
        return set()
    for name in entries:
        if not name.isdigit():
            continue
        pid = int(name)
        try:
            raw = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
            rp = raw.rfind(")")
            if rp < 0:
                continue
            ppid = int(raw[rp + 2 :].split()[1])
            children.setdefault(ppid, []).append(pid)
        except (OSError, ValueError, IndexError):
            continue
    if not Path(f"/proc/{root_pid}").exists():
        return set()
    tree: set[int] = set()
    stack = [root_pid]
    while stack:
        cur = stack.pop()
        if cur in tree:
            continue
        tree.add(cur)
        stack.extend(children.get(cur, ()))
    return tree


def _sample_linux(root_pid: int) -> dict | None:
    pids = _linux_proc_tree(root_pid)
    if not pids:
        return None
    rss_kb = 0
    pss_kb = 0
    pss_seen = False
    fds = 0
    threads = 0
    for pid in pids:
        try:
            for line in Path(f"/proc/{pid}/smaps_rollup").read_text(encoding="utf-8").splitlines():
                k, _, rest = line.partition(":")
                if k == "Rss":
                    rss_kb += int(rest.split()[0])
                elif k == "Pss":
                    pss_kb += int(rest.split()[0])
                    pss_seen = True
        except (OSError, ValueError, IndexError):
            pass
        try:
            fds += len(os.listdir(f"/proc/{pid}/fd"))
        except OSError:
            pass
        try:
            threads += len(os.listdir(f"/proc/{pid}/task"))
        except OSError:
            pass
    return {
        "procs": len(pids),
        "rss_mb": round(rss_kb / KB, 3),
        "pss_mb": round(pss_kb / KB, 3) if pss_seen else None,
        "fds": fds,
        "threads": threads,
    }


def _sample_macos(root_pid: int) -> dict | None:
    try:
        res = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,rss="],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    children: dict[int, list[int]] = {}
    rss_by_pid: dict[int, int] = {}
    for line in res.stdout.splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        try:
            pid, ppid, rss_kb = int(parts[0]), int(parts[1]), int(parts[2])
        except ValueError:
            continue
        rss_by_pid[pid] = rss_kb
        children.setdefault(ppid, []).append(pid)

    if root_pid not in rss_by_pid:
        return None
    pids: set[int] = set()
    stack = [root_pid]
    while stack:
        cur = stack.pop()
        if cur in pids or cur not in rss_by_pid:
            continue
        pids.add(cur)
        stack.extend(children.get(cur, ()))

    pid_arg = ",".join(str(p) for p in sorted(pids))
    threads = 0
    try:
        thr_res = subprocess.run(
            ["ps", "-M", "-p", pid_arg],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=5,
        )
        if thr_res.returncode == 0:
            threads = max(0, len([ln for ln in thr_res.stdout.splitlines()[1:] if ln.strip()]))
    except (OSError, subprocess.SubprocessError):
        pass

    fds = 0
    try:
        lsof_res = subprocess.run(
            ["lsof", "-Fn", "-p", pid_arg],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=5,
        )
        if lsof_res.returncode == 0:
            fds = sum(1 for ln in lsof_res.stdout.splitlines() if ln.startswith("f"))
    except (OSError, subprocess.SubprocessError):
        pass

    return {
        "procs": len(pids),
        "rss_mb": round(sum(rss_by_pid[p] for p in pids) / KB, 3),
        "pss_mb": None,
        "fds": fds,
        "threads": threads,
    }


def _sample_windows(root_pid: int) -> dict | None:
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    psapi = ctypes.WinDLL("psapi", use_last_error=True)

    TH32CS_SNAPPROCESS = 0x00000002
    TH32CS_SNAPTHREAD = 0x00000004
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    PROCESS_VM_READ = 0x0010
    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", wintypes.WCHAR * 260),
        ]

    class THREADENTRY32(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ThreadID", wintypes.DWORD),
            ("th32OwnerProcessID", wintypes.DWORD),
            ("tpBasePri", ctypes.c_long),
            ("tpDeltaPri", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
        ]

    class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("PageFaultCount", wintypes.DWORD),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
        ]

    vp = ctypes.c_void_p
    dw = wintypes.DWORD
    kernel32.CreateToolhelp32Snapshot.restype = vp
    kernel32.CreateToolhelp32Snapshot.argtypes = [dw, dw]
    kernel32.Process32FirstW.restype = wintypes.BOOL
    kernel32.Process32FirstW.argtypes = [vp, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.restype = wintypes.BOOL
    kernel32.Process32NextW.argtypes = [vp, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Thread32First.restype = wintypes.BOOL
    kernel32.Thread32First.argtypes = [vp, ctypes.POINTER(THREADENTRY32)]
    kernel32.Thread32Next.restype = wintypes.BOOL
    kernel32.Thread32Next.argtypes = [vp, ctypes.POINTER(THREADENTRY32)]
    kernel32.OpenProcess.restype = vp
    kernel32.OpenProcess.argtypes = [dw, wintypes.BOOL, dw]
    kernel32.GetProcessHandleCount.restype = wintypes.BOOL
    kernel32.GetProcessHandleCount.argtypes = [vp, ctypes.POINTER(dw)]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [vp]
    psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
    psapi.GetProcessMemoryInfo.argtypes = [vp, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), dw]

    children: dict[int, list[int]] = {}
    alive: set[int] = set()
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snap or snap == INVALID_HANDLE_VALUE:
        return None
    try:
        pe = PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(pe)
        if kernel32.Process32FirstW(snap, ctypes.byref(pe)):
            while True:
                alive.add(int(pe.th32ProcessID))
                children.setdefault(int(pe.th32ParentProcessID), []).append(int(pe.th32ProcessID))
                if not kernel32.Process32NextW(snap, ctypes.byref(pe)):
                    break
    finally:
        kernel32.CloseHandle(snap)

    if root_pid not in alive:
        return None
    pids: set[int] = set()
    stack = [root_pid]
    while stack:
        cur = stack.pop()
        if cur in pids or cur not in alive:
            continue
        pids.add(cur)
        stack.extend(children.get(cur, ()))

    threads = 0
    tsnap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
    if tsnap and tsnap != INVALID_HANDLE_VALUE:
        try:
            te = THREADENTRY32()
            te.dwSize = ctypes.sizeof(te)
            if kernel32.Thread32First(tsnap, ctypes.byref(te)):
                while True:
                    if int(te.th32OwnerProcessID) in pids:
                        threads += 1
                    if not kernel32.Thread32Next(tsnap, ctypes.byref(te)):
                        break
        finally:
            kernel32.CloseHandle(tsnap)

    rss_bytes = 0
    handles = 0
    for pid in pids:
        h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, False, pid)
        if not h:
            continue
        try:
            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(pmc)
            if psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
                rss_bytes += int(pmc.WorkingSetSize)
            hc = wintypes.DWORD(0)
            if kernel32.GetProcessHandleCount(h, ctypes.byref(hc)):
                handles += int(hc.value)
        finally:
            kernel32.CloseHandle(h)

    return {
        "procs": len(pids),
        "rss_mb": round(rss_bytes / MB, 3),
        "pss_mb": None,
        "fds": handles,
        "threads": threads,
    }


def sample_process_tree(root_pid: int) -> dict | None:
    if sys.platform.startswith("linux"):
        return _sample_linux(root_pid)
    if sys.platform == "darwin":
        return _sample_macos(root_pid)
    if os.name == "nt":
        return _sample_windows(root_pid)
    raise RuntimeError(f"Unsupported platform for soak monitor: {sys.platform}")


def _ols_slope_per_hour(xs_s: list[float], ys: list[float]) -> float:
    n = len(xs_s)
    if n < 2:
        return 0.0
    mx = sum(xs_s) / n
    my = sum(ys) / n
    denom = sum((x - mx) ** 2 for x in xs_s)
    if denom <= 0.0:
        return 0.0
    slope_per_s = sum((x - mx) * (y - my) for x, y in zip(xs_s, ys)) / denom
    return slope_per_s * 3600.0


def analyze_series(
    samples: list[dict],
    mode: str = "backend",
    warmup_fraction: float = 0.1,
    thresholds: dict | None = None,
) -> dict:
    """Analyze sampled series for sustained steady-state leaks after warm-up."""
    if len(samples) < 4:
        return {
            "passed": False,
            "sample_count": len(samples),
            "steady_count": 0,
            "metrics": {},
            "failures": [f"insufficient samples ({len(samples)} < 4)"],
        }

    t_min = float(samples[0]["t"])
    t_max = float(samples[-1]["t"])
    cutoff = t_min + (t_max - t_min) * max(0.0, min(0.5, warmup_fraction))
    steady = [s for s in samples if float(s["t"]) >= cutoff]
    if len(steady) < 4:
        steady = samples[-4:]

    cfg = thresholds or DEFAULT_THRESHOLDS.get(mode, DEFAULT_THRESHOLDS["backend"])
    metrics_summary: dict[str, dict] = {}
    failures: list[str] = []

    q_len = max(1, len(steady) // 4)
    for key in ("rss_mb", "pss_mb", "fds", "threads"):
        pts = [(float(s["t"]), float(s[key])) for s in steady if s.get(key) is not None]
        if len(pts) < 4:
            continue
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        slope_h = _ols_slope_per_hour(xs, ys)
        q1_med = statistics.median(ys[:q_len])
        q4_med = statistics.median(ys[-q_len:])
        delta = q4_med - q1_med

        limit = cfg.get(key, {})
        max_slope = float(limit.get("slope_per_h", float("inf")))
        max_delta = float(limit.get("delta", float("inf")))
        leaked = slope_h > max_slope and delta > max_delta

        metrics_summary[key] = {
            "min": round(min(ys), 3),
            "median": round(statistics.median(ys), 3),
            "max": round(max(ys), 3),
            "q1_median": round(q1_med, 3),
            "q4_median": round(q4_med, 3),
            "delta": round(delta, 3),
            "slope_per_hour": round(slope_h, 3),
            "leaked": leaked,
        }
        if leaked:
            failures.append(
                f"{key} steady growth: +{delta:.2f} (slope {slope_h:.2f}/h > {max_slope}/h and delta > {max_delta})"
            )

    return {
        "passed": len(failures) == 0,
        "sample_count": len(samples),
        "steady_count": len(steady),
        "metrics": metrics_summary,
        "failures": failures,
    }


def run_soak(
    mode: str,
    duration_s: float,
    sample_interval_s: float,
    warmup_fraction: float,
    binary: Path | None,
    log_path: Path | None,
    out_path: Path | None,
) -> dict:
    samples: list[dict] = []
    failures: list[str] = []
    proc: subprocess.Popen | None = None
    log_fh = None
    tmp_ctx = tempfile.TemporaryDirectory(prefix="rog-soak-")
    tmp_root = Path(tmp_ctx.name)
    home_dir = tmp_root / "home"
    home_dir.mkdir(parents=True, exist_ok=True)
    effective_log = log_path or (tmp_root / "soak-app.log")

    env = dict(os.environ)
    src_dir = str(REPO_ROOT / "src")
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{src_dir}{os.pathsep}{existing}" if existing else src_dir
    env.update(
        {
            "HOME": str(home_dir),
            "XDG_CONFIG_HOME": str(home_dir / ".config"),
            "XDG_DATA_HOME": str(home_dir / ".local" / "share"),
            "XDG_CACHE_HOME": str(home_dir / ".cache"),
            "ROG_REPO": str(REPO_ROOT),
            "ROG_MONITOR_NO_UPDATE_CHECK": "1",
            "PYTHONUNBUFFERED": "1",
        }
    )

    stream_lock = threading.Lock()
    stream_stats = {"frames": 0, "bad_lines": 0, "last_frame_at": 0.0}

    def _consume_backend(p: subprocess.Popen) -> None:
        assert p.stdout is not None
        for raw in p.stdout:
            line = raw.strip()
            if not line:
                continue
            try:
                obj = json.loads(line, parse_constant=_reject_nonfinite)
                ok = isinstance(obj, dict)
            except ValueError:
                ok = False
            with stream_lock:
                if ok:
                    stream_stats["frames"] += 1
                    stream_stats["last_frame_at"] = time.monotonic()
                else:
                    stream_stats["bad_lines"] += 1

    log_text = ""
    try:
        if mode == "tauri":
            exe = binary or (REPO_ROOT / "desktop" / "src-tauri" / "target" / "release" / "rog-monitor")
            log_fh = open(effective_log, "w", encoding="utf-8")
            proc = subprocess.Popen(
                [str(exe)],
                cwd=str(REPO_ROOT),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log_fh,
                stderr=subprocess.STDOUT,
            )
            time.sleep(min(15.0, max(1.0, duration_s * 0.1)))
        else:
            log_fh = open(effective_log, "w", encoding="utf-8")
            proc = subprocess.Popen(
                [sys.executable, "-m", "rog_monitor", "--json-stream", "--interval", "1", "--no-gpu"],
                cwd=str(REPO_ROOT),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=log_fh,
                text=True,
            )
            threading.Thread(target=_consume_backend, args=(proc,), daemon=True).start()
            wait_end = time.monotonic() + 20.0
            while time.monotonic() < wait_end:
                with stream_lock:
                    if stream_stats["frames"] >= 1:
                        break
                if proc.poll() is not None:
                    break
                time.sleep(0.1)

        if proc.poll() is not None:
            failures.append(f"{mode} process exited during startup rc={proc.returncode}")

        t0 = time.monotonic()
        next_sample = t0
        while time.monotonic() - t0 < duration_s and not failures:
            if proc.poll() is not None:
                failures.append(f"{mode} process exited prematurely rc={proc.returncode}")
                break
            now = time.monotonic()
            if now >= next_sample:
                snap = sample_process_tree(proc.pid)
                if snap is None:
                    failures.append(f"process tree disappeared for pid {proc.pid}")
                    break
                snap["t"] = round(now - t0, 2)
                samples.append(snap)
                if mode == "backend":
                    with stream_lock:
                        last_at = stream_stats["last_frame_at"]
                        frames = stream_stats["frames"]
                    stale_limit = max(30.0, sample_interval_s * 2.0)
                    if frames == 0 or (last_at > 0 and now - last_at > stale_limit):
                        failures.append("backend NDJSON stream stalled")
                        break
                next_sample += sample_interval_s
            time.sleep(min(0.5, max(0.05, next_sample - time.monotonic())))

    finally:
        if proc is not None and proc.poll() is None:
            try:
                if os.name == "nt":
                    proc.terminate()
                else:
                    proc.send_signal(signal.SIGTERM)
                proc.wait(timeout=8)
            except (OSError, subprocess.TimeoutExpired):
                proc.kill()
                proc.wait(timeout=5)
        if log_fh is not None:
            log_fh.close()
        log_text = effective_log.read_text(encoding="utf-8", errors="replace") if effective_log.exists() else ""
        tmp_ctx.cleanup()

    if mode == "tauri" and re.search(r"panicked|stack overflow", log_text, re.IGNORECASE):
        failures.append("Tauri log reported panic or stack overflow")
    if mode == "backend":
        with stream_lock:
            if stream_stats["bad_lines"] > 0:
                failures.append(f"backend emitted {stream_stats['bad_lines']} invalid NDJSON lines")
            if stream_stats["frames"] == 0:
                failures.append("backend emitted zero valid NDJSON frames")

    analysis = analyze_series(samples, mode=mode, warmup_fraction=warmup_fraction)
    all_failures = failures + analysis["failures"]
    report = {
        "mode": mode,
        "platform": sys.platform,
        "duration_s": duration_s,
        "sample_interval_s": sample_interval_s,
        "passed": len(all_failures) == 0,
        "failures": all_failures,
        "analysis": analysis,
        "stream_stats": stream_stats if mode == "backend" else None,
        "samples": samples,
    }
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Cross-OS soak monitor for Rog-Monitor.")
    ap.add_argument("--mode", choices=("tauri", "backend"), required=True)
    ap.add_argument("--duration", type=float, default=7200.0, help="Soak duration in seconds")
    ap.add_argument("--sample-interval", type=float, default=30.0, help="Sample interval in seconds")
    ap.add_argument("--warmup-fraction", type=float, default=0.1, help="Warm-up fraction dropped from trend")
    ap.add_argument("--binary", type=Path, default=None, help="Path to Tauri binary (tauri mode)")
    ap.add_argument("--log", type=Path, default=None, help="Log path for spawned process")
    ap.add_argument("--out", type=Path, default=None, help="JSON report output path")
    args = ap.parse_args(argv)

    report = run_soak(
        mode=args.mode,
        duration_s=args.duration,
        sample_interval_s=args.sample_interval,
        warmup_fraction=args.warmup_fraction,
        binary=args.binary,
        log_path=args.log,
        out_path=args.out,
    )
    summary = {k: v for k, v in report.items() if k != "samples"}
    print(json.dumps(summary, indent=2))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
