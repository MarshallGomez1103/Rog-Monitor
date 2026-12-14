"""Synthetic CPU/GPU thermal benchmarks for the desktop app."""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import signal
import statistics
import struct
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

from . import __version__
from .config import Config
from .cpu import CpuReader, khz_to_ghz
from .cpu_info import parse_cpu_list
from .fans import FanReader, guardian_status, load_caps
from . import gpu_pathtrace, native_bench
from .gpu import GpuReader
from .hwmon import read_int, read_str, scan
from .power import BatteryReader, RaplReader, asus_profile, ppd_profile


# Versión del esquema del resultado. 1 = solo samples+summary (≤ v20);
# 2 = + conditions, warm-up, repeticiones, stats (p50/p95/p99) y throughput.
SCHEMA_VERSION = 2

# Método de percentil (documentado en docs/BENCHMARKS.md): interpolación lineal
# "inclusive" (tipo 7 de Hyndman-Fan; = statistics.quantiles(method='inclusive')).
PERCENTILE_METHOD = "linear-inclusive"

# Magnitudes con estadística completa (las que existan en las muestras).
STAT_KEYS = (
    "cpu_temp", "cpu_package", "cpu_watts", "cpu_freq_ghz", "cpu_util",
    "gpu_temp", "gpu_watts", "gpu_util", "gpu_clock_mhz",
)

# Condición térmica de partida: solo AVISA (nunca bloquea). Se avisa si la CPU
# arranca por encima de IDLE_BASELINE_C + START_MARGIN_C.
# ponytail: 55 °C ≈ reposo real de este portátil en performance (50-58 °C); con 45 avisaba casi siempre.
IDLE_BASELINE_C = 55.0
START_MARGIN_C = 10.0
WARMUP_S = 5
COOLDOWN_S = 10

# Cada hilo de carga cuenta iteraciones completadas (lotes de CPU_BURN_BATCH) y
# escribe el acumulado en su propio archivo (pwrite de 8 bytes): el padre lo lee
# sin tuberías ni locks. Es la métrica de "rendimiento" (iter/s) del benchmark.
CPU_BURN_BATCH = 100_000
CPU_BURN = (
    "import os, struct, sys\n"
    "fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT, 0o600)\n"
    "value = 0.0001\n"
    "done = 0\n"
    "while True:\n"
    f"    for _ in range({CPU_BURN_BATCH}):\n"
    "        value = (value * 1.00000031) + 3.14159265\n"
    "        if value > 1_000_000:\n"
    "            value = 0.0001\n"
    f"    done += {CPU_BURN_BATCH}\n"
    "    os.pwrite(fd, struct.pack('<Q', done), 0)\n"
)


# CPU sub-tests by operation type (same style as CPU_BURN: one Python process
# per thread, accumulated counter written with pwrite). Python cannot emit
# vector instructions (AVX/SSE): "bulk" runs a C routine from the standard
# library (zlib.crc32 over 1 MiB) that may or may not use SIMD depending on
# how zlib was compiled. It is NOT an AVX measurement; the vec_* kernels are
# (native_bench.py builds native/vec_fma.c, see docs/BENCHMARKS.md).
CPU_INT_BATCH = 100_000
CPU_BULK_BATCH = 16
CPU_BULK_BUFFER = 1 << 20
CPU_KERNELS = {
    "int": (
        "import os, struct, sys\n"
        "fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT, 0o600)\n"
        "value = 1\n"
        "done = 0\n"
        "while True:\n"
        f"    for _ in range({CPU_INT_BATCH}):\n"
        "        value = (value * 1103515245 + 12345) & 0x7FFFFFFF\n"
        f"    done += {CPU_INT_BATCH}\n"
        "    os.pwrite(fd, struct.pack('<Q', done), 0)\n"
    ),
    "float": CPU_BURN,
    "bulk": (
        "import os, struct, sys, zlib\n"
        "fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT, 0o600)\n"
        f"buf = bytes(range(256)) * ({CPU_BULK_BUFFER} // 256)\n"
        "crc = 0\n"
        "done = 0\n"
        "while True:\n"
        f"    for _ in range({CPU_BULK_BATCH}):\n"
        "        crc = zlib.crc32(buf, crc)\n"
        f"    done += {CPU_BULK_BATCH}\n"
        "    os.pwrite(fd, struct.pack('<Q', done), 0)\n"
    ),
}
# Counter unit of each kernel: loop iterations, or MiB processed.
SPLIT_UNITS = {"int": "iter/s", "float": "iter/s", "bulk": "MiB/s"}
SPLIT_KINDS = ("int", "float", "bulk")
# Native vector kernels (native/vec_fma.c): the counter is MFLOP, shown as GFLOP/s.
VEC_KINDS = tuple(f"vec_{m}" for m in native_bench.MODES)
VEC_UNIT = "GFLOP/s"
VEC_SCALE = 1000.0
SPLIT_SECONDS = 3      # measured phase per sub-test (the app passes --split-seconds 3)
SPLIT_WARMUP_S = 1     # interpreter start-up + settling, outside the measurement
SPLIT_MAX_SECONDS = 30
SYS_ROOT = Path("/sys")


# ---------------------------------------------------------------- verdict
# Per-run verdict thresholds (documented in docs/BENCHMARKS.md, "Verdict").
VERDICT_MIN_SAMPLES = 6             # measured samples per repetition needed to compare thirds
VERDICT_DROP_THROTTLE_PCT = 8.0     # drop from 1st to last third that already counts as THROTTLING
VERDICT_DROP_STEADY_PCT = 3.0       # largest drop that still counts as sustained throughput
VERDICT_DROP_CRIT_FACTOR = 2.0      # drop >= 2 × threshold = critical severity
VERDICT_THROTTLE_TIME_PCT = 2.0     # % of the measured time with package throttling
VERDICT_TEMP_AT_LIMIT_C = 3.0       # p95 within <= 3 °C of the limit = at the limit
VERDICT_HEADROOM_MARGIN_C = 15.0    # p95 >= 15 °C below the limit = there is headroom
VERDICT_CLOCK_LOW_RATIO = 0.55      # p50 clock below 55 % of the maximum
VERDICT_REASONS_MAX = 2
# Temperature limit when there is no readable TjMax: the default alert threshold.
DEFAULT_CPU_TEMP_LIMIT_C = 92.0
DEFAULT_GPU_TEMP_LIMIT_C = 85.0


# ---------------------------------------------------------------- estadística
# Funciones puras (sin hardware): testeadas con series fijas en tests/test_benchmarks.py.

def _finite(value):
    """None o no finito (NaN/inf) = no es una medición: JSON.parse rechaza NaN en el renderer."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def percentile(values: list[float], q: float) -> float | None:
    """Percentil q (0-100) por interpolación lineal inclusive (tipo 7):
    posición h = (n-1)*q/100 sobre la serie ordenada. None si no hay datos."""
    data = sorted(values)
    if not data:
        return None
    h = (len(data) - 1) * q / 100
    lo = math.floor(h)
    hi = min(lo + 1, len(data) - 1)
    return data[lo] + (h - lo) * (data[hi] - data[lo])


def describe(values: list[float]) -> dict | None:
    """n, mean, min, max, stdev (muestral, n-1; None si n<2) y p50/p95/p99."""
    vals = [v for v in map(_finite, values) if v is not None]
    if not vals:
        return None
    return {
        "n": len(vals),
        "mean": round(statistics.fmean(vals), 3),
        "min": round(min(vals), 3),
        "max": round(max(vals), 3),
        "stdev": round(statistics.stdev(vals), 3) if len(vals) > 1 else None,
        "p50": round(percentile(vals, 50), 3),
        "p95": round(percentile(vals, 95), 3),
        "p99": round(percentile(vals, 99), 3),
    }


def cv_percent(values: list[float]) -> float | None:
    """Coeficiente de variación = stdev muestral / media * 100. None si n<2 o media 0."""
    vals = [v for v in map(_finite, values) if v is not None]
    if len(vals) < 2:
        return None
    mean = statistics.fmean(vals)
    return round(statistics.stdev(vals) / mean * 100, 3) if mean else None


def sample_stats(samples: list[dict], keys=STAT_KEYS) -> dict:
    """describe() por magnitud presente en las muestras (las ausentes no aparecen)."""
    out = {}
    for key in keys:
        stats = describe([s.get(key) for s in samples])
        if stats:
            out[key] = stats
    return out


def build_stats(reps: list[list[dict]], keys=STAT_KEYS) -> dict:
    """Estadística por repetición + agregada (todas las muestras medidas juntas)
    + CV entre repeticiones de la media de cada magnitud (None con 1 repetición)."""
    per_rep = [sample_stats(r, keys) for r in reps]
    pooled = [s for r in reps for s in r]
    cv = {}
    if len(reps) > 1:
        for key in keys:
            means = [st[key]["mean"] for st in per_rep if key in st]
            value = cv_percent(means)
            if value is not None:
                cv[key] = value
    return {
        "percentile_method": PERCENTILE_METHOD,
        "aggregate": sample_stats(pooled, keys),
        "per_rep": per_rep,
        "cv_across_reps_pct": cv or None,
    }


def throughput(samples: list[dict]) -> float | None:
    """Iteraciones/s totales = Δwork / Δt entre la primera y la última muestra medida."""
    pts = [(s["t"], s["work"]) for s in samples
           if _finite(s.get("work")) is not None and _finite(s.get("t")) is not None]
    if len(pts) < 2 or pts[-1][0] <= pts[0][0]:
        return None
    return round((pts[-1][1] - pts[0][1]) / (pts[-1][0] - pts[0][0]), 1)


# ---------------------------------------------------------------- verdict (pure)
# No hardware: takes the already built result (samples, stats, summary, conditions).
# Table-driven tests in tests/test_bench_verdict.py.

def _measured_by_rep(samples: list[dict]) -> list[list[dict]]:
    reps: dict = {}
    for s in samples:
        if not s.get("warmup") and _finite(s.get("t")) is not None:
            reps.setdefault(s.get("rep", 1), []).append(s)
    return [sorted(r, key=lambda s: s["t"]) for _, r in sorted(reps.items(), key=lambda kv: str(kv[0]))]


def thirds_drop_pct(samples: list[dict], key: str = "work", cumulative: bool = True) -> float | None:
    """Drop (%) between the first and the last third of the measured phase, mean over the
    repetitions. cumulative=True: `key` is a counter (rate = Δkey/Δt per third);
    False: `key` is a level (mean per third, e.g. GPU clock). Positive = it went down.
    None if no repetition has VERDICT_MIN_SAMPLES valid points."""
    drops = []
    for rep in _measured_by_rep(samples):
        pts = [(s["t"], s[key]) for s in rep if _finite(s.get(key)) is not None]
        n = len(pts)
        if n < VERDICT_MIN_SAMPLES:
            continue
        k = n // 3
        if cumulative:
            def rate(a, b):
                return (b[1] - a[1]) / (b[0] - a[0]) if b[0] > a[0] else None
            first, last = rate(pts[0], pts[k]), rate(pts[n - 1 - k], pts[n - 1])
        else:
            first = statistics.fmean(v for _, v in pts[:k])
            last = statistics.fmean(v for _, v in pts[-k:])
        if first is None or last is None or first <= 0:
            continue
        drops.append((first - last) / first * 100)
    return round(statistics.fmean(drops), 1) if drops else None


def throttle_share(samples: list[dict]) -> tuple[float | None, float | None]:
    """(package throttling ms, % of the measured time) summing the counter delta
    per repetition. (None, None) if the kernel does not expose the counter."""
    total_ms = 0.0
    span_s = 0.0
    known = False
    for rep in _measured_by_rep(samples):
        pts = [s for s in rep if _finite(s.get("cpu_throttle_ms")) is not None]
        if len(pts) < 2:
            continue
        known = True
        total_ms += max(0.0, pts[-1]["cpu_throttle_ms"] - pts[0]["cpu_throttle_ms"])
        span_s += max(0.0, pts[-1]["t"] - pts[0]["t"])
    if not known:
        return None, None
    return round(total_ms, 1), (round(total_ms / (span_s * 1000) * 100, 2) if span_s > 0 else None)


def _r(value, digits=1):
    return None if value is None else round(value, digits)


def verdict_signals(result: dict) -> dict:
    """The quantities that decide the verdict, all from what the run already stores."""
    kind = result.get("kind") or "cpu"
    samples = result.get("samples") or []
    agg = (result.get("stats") or {}).get("aggregate") or {}
    cond = result.get("conditions") or {}
    summary = result.get("summary") or {}
    sig: dict = {"kind": kind}
    if kind == "gpu":
        sensor, temp_key, limit = "gpu", "gpu_temp", cond.get("gpu_temp_limit_c")
        if any("work" in s for s in samples):
            # path tracer: paths finished per second is the real measure, like the CPU run
            sig["drop_metric"] = "throughput"
            sig["drop_pct"] = thirds_drop_pct(samples, "work", cumulative=True)
        else:
            sig["drop_metric"] = "gpu_clock"
            sig["drop_pct"] = thirds_drop_pct(samples, "gpu_clock_mhz", cumulative=False)
        sig["throttle_ms"], sig["throttle_pct"] = None, None   # CPU counter: does not apply
        sig["clock_p50"] = sig["clock_max"] = sig["clock_ratio"] = None
    else:
        temp_key = "cpu_package" if "cpu_package" in agg else "cpu_temp"
        sensor, limit = "cpu", cond.get("cpu_temp_limit_c")
        sig["drop_metric"] = "throughput"
        sig["drop_pct"] = thirds_drop_pct(samples, "work", cumulative=True)
        sig["throttle_ms"], sig["throttle_pct"] = throttle_share(samples)
        p50 = (agg.get("cpu_freq_ghz") or {}).get("p50")
        cmax = cond.get("cpu_max_ghz")
        sig["clock_p50"], sig["clock_max"] = p50, cmax
        sig["clock_ratio"] = round(p50 / cmax, 3) if p50 and cmax else None
    p95 = (agg.get(temp_key) or {}).get("p95")
    sig["sensor"] = sensor
    sig["temp_key"] = temp_key
    sig["temp_p95"] = p95
    sig["temp_limit"] = limit
    sig["temp_margin"] = _r(limit - p95) if p95 is not None and limit is not None else None
    over = [(label, c) for label, c in (summary.get("fan_cap") or {}).items() if not c.get("ok")]
    over.sort(key=lambda lc: (lc[1].get("max") or 0) - (lc[1].get("cap") or 0), reverse=True)
    sig["fan_cap_exceeded"] = (
        {"fan": over[0][0], "max": over[0][1].get("max"), "cap": over[0][1].get("cap")} if over else None)
    sig["cap_respected"] = summary.get("cap_respected")
    return sig


def compute_verdict(result: dict) -> dict:
    """STABLE / THROTTLING / HEADROOM with the 1-2 reasons (with numbers) that decided it.

    - THROTTLING if any bad signal: p95 within <= VERDICT_TEMP_AT_LIMIT_C of the limit,
      drop between thirds >= VERDICT_DROP_THROTTLE_PCT, package throttling
      >= VERDICT_THROTTLE_TIME_PCT of the measured time or p50 clock < VERDICT_CLOCK_LOW_RATIO
      of the maximum. Severity "crit" if it hits the thermal limit or the drop is >= 2× the threshold.
    - HEADROOM if there are no bad signals, the p95 stays >= VERDICT_HEADROOM_MARGIN_C below the
      limit, the drop is <= VERDICT_DROP_STEADY_PCT and the fans did not go past their cap.
    - STABLE otherwise. verdict None if there is no measurable temperature or throughput.
    """
    sig = verdict_signals(result)
    drop, margin = sig["drop_pct"], sig["temp_margin"]
    temp = {"sensor": sig["sensor"], "value": sig["temp_p95"], "limit": sig["temp_limit"], "margin": margin}
    dcode = sig["drop_metric"]   # throughput | gpu_clock

    bad = []   # (code, params, critical)
    if margin is not None and margin <= VERDICT_TEMP_AT_LIMIT_C:
        bad.append(("temp_at_limit", temp, True))
    if drop is not None and drop >= VERDICT_DROP_THROTTLE_PCT:
        bad.append((f"{dcode}_drop", {"value": drop, "limit": VERDICT_DROP_THROTTLE_PCT},
                    drop >= VERDICT_DROP_THROTTLE_PCT * VERDICT_DROP_CRIT_FACTOR))
    if sig["throttle_pct"] is not None and sig["throttle_pct"] >= VERDICT_THROTTLE_TIME_PCT:
        bad.append(("throttle_time", {"value": sig["throttle_ms"], "share": sig["throttle_pct"],
                                      "limit": VERDICT_THROTTLE_TIME_PCT}, False))
    if sig["clock_ratio"] is not None and sig["clock_ratio"] < VERDICT_CLOCK_LOW_RATIO:
        bad.append(("clock_low", {"value": sig["clock_p50"], "max": sig["clock_max"],
                                  "ratio": round(sig["clock_ratio"] * 100, 1),
                                  "limit": round(VERDICT_CLOCK_LOW_RATIO * 100, 1)}, False))

    def reason(code, params):
        return {"code": code, **{k: v for k, v in params.items() if v is not None}}

    out = {"signals": sig, "thresholds": verdict_thresholds()}
    if bad:
        bad.sort(key=lambda b: not b[2])   # critical ones first, stable order
        out.update(verdict="throttling", severity="crit" if bad[0][2] else "warn",
                   reasons=[reason(c, p) for c, p, _ in bad[:VERDICT_REASONS_MAX]])
        return out

    if margin is None and drop is None and sig["throttle_pct"] is None and sig["clock_ratio"] is None:
        out.update(verdict=None, severity=None, reasons=[{"code": "insufficient_data"}])
        return out

    if drop is None:
        sustain = None
    elif drop <= VERDICT_DROP_STEADY_PCT:
        sustain = (f"{dcode}_steady", {"value": drop, "limit": VERDICT_DROP_STEADY_PCT})
    else:
        sustain = (f"{dcode}_drift", {"value": drop, "steady": VERDICT_DROP_STEADY_PCT,
                                      "limit": VERDICT_DROP_THROTTLE_PCT})
    temp_reason = ("temp_margin", {**temp, "need": VERDICT_HEADROOM_MARGIN_C}) if margin is not None else None
    cap = sig["fan_cap_exceeded"]
    headroom = (margin is not None and margin >= VERDICT_HEADROOM_MARGIN_C
                and drop is not None and drop <= VERDICT_DROP_STEADY_PCT and cap is None)
    if headroom:
        out.update(verdict="headroom", severity=None,
                   reasons=[reason(*temp_reason), reason(*sustain)])
        return out

    # STABLE: first what prevented HEADROOM, then the confirmation that there is no throttling.
    picks = []
    if cap:
        picks.append(("fan_cap_exceeded", {"fan": cap["fan"], "value": cap["max"], "limit": cap["cap"]}))
    if temp_reason and margin < VERDICT_HEADROOM_MARGIN_C:
        picks.append(temp_reason)
    if sustain and sustain[0].endswith("_drift"):
        picks.append(sustain)
    if temp_reason is None:
        picks.append(("temp_unknown", {}))
    if sustain is None:
        picks.append(("sustain_unknown", {"min": VERDICT_MIN_SAMPLES}))
    for extra in (sustain, temp_reason):
        if extra and extra not in picks:
            picks.append(extra)
    out.update(verdict="stable", severity=None,
               reasons=[reason(c, p) for c, p in picks[:VERDICT_REASONS_MAX]])
    return out


def verdict_thresholds() -> dict:
    """The thresholds in force, stored with each verdict (to compare runs)."""
    return {
        "min_samples": VERDICT_MIN_SAMPLES,
        "drop_throttle_pct": VERDICT_DROP_THROTTLE_PCT,
        "drop_steady_pct": VERDICT_DROP_STEADY_PCT,
        "drop_crit_factor": VERDICT_DROP_CRIT_FACTOR,
        "throttle_time_pct": VERDICT_THROTTLE_TIME_PCT,
        "temp_at_limit_c": VERDICT_TEMP_AT_LIMIT_C,
        "headroom_margin_c": VERDICT_HEADROOM_MARGIN_C,
        "clock_low_ratio": VERDICT_CLOCK_LOW_RATIO,
    }


# ---------------------------------------------------------------- limits and topology

def cpu_max_ghz(sys_root: Path = SYS_ROOT) -> float | None:
    """Mean of cpuinfo_max_freq per policy (same mean as the samples' freq_ghz)."""
    vals = [read_int(p) for p in sorted((sys_root / "devices/system/cpu/cpufreq").glob("policy*/cpuinfo_max_freq"))]
    vals = [v for v in vals if v]
    return round(khz_to_ghz(statistics.fmean(vals)), 2) if vals else None


def cpu_tjmax(chips: dict) -> float | None:
    """TjMax of the package sensor (temp*_crit from coretemp/k10temp), in °C."""
    for name in ("coretemp", "k10temp", "zenpower"):
        for dev in chips.get(name) or []:
            crits = []
            for crit in sorted(dev.glob("temp*_crit")):
                value = read_int(crit)
                if not value:
                    continue
                label = (read_str(dev / crit.name.replace("_crit", "_label")) or "").lower()
                crits.append((0 if "package" in label or label in ("tctl", "tdie") else 1, value / 1000.0))
            if crits:
                return min(crits)[1]
    return None


def temp_limits(chips: dict, cfg, sys_root: Path = SYS_ROOT) -> dict:
    """Limits the verdict compares against: the CPU TjMax if it can be read, otherwise the
    configured alert threshold; GPU = alert threshold (NVML slowdown is not read here)."""
    alerts = {}
    try:
        alerts = (cfg.get("alerts") if cfg is not None else None) or {}
    except AttributeError:
        alerts = {}
    tj = cpu_tjmax(chips)
    return {
        "cpu_temp_limit_c": tj if tj is not None else float(alerts.get("cpu_temp_warn", DEFAULT_CPU_TEMP_LIMIT_C)),
        "cpu_temp_limit_source": "tjmax" if tj is not None else "alert",
        "gpu_temp_limit_c": float(alerts.get("gpu_temp_warn", DEFAULT_GPU_TEMP_LIMIT_C)),
        "gpu_temp_limit_source": "alert",
        "cpu_max_ghz": cpu_max_ghz(sys_root),
    }


def _allowed_cpus() -> list[int]:
    try:
        return sorted(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        return list(range(os.cpu_count() or 1))


def cpu_topology(sys_root: Path = SYS_ROOT, allowed: list[int] | None = None) -> dict:
    """Groups of logical CPUs for the sub-tests. Intel hybrid: kernel lists
    /sys/devices/cpu_core/cpus (P) and cpu_atom/cpus (E); otherwise a single "all" group.
    Only CPUs this process is allowed to use (cgroup/cpuset). Without sched_setaffinity
    P cannot be separated from E: one unpinned "all" group."""
    allowed_set = set(_allowed_cpus() if allowed is None else allowed)
    affinity = hasattr(os, "sched_setaffinity")
    p_cpus = parse_cpu_list(read_str(sys_root / "devices/cpu_core/cpus"))
    e_cpus = parse_cpu_list(read_str(sys_root / "devices/cpu_atom/cpus"))
    hybrid = bool(p_cpus) and bool(e_cpus) and not set(p_cpus) & set(e_cpus)
    if hybrid and affinity:
        groups = [{"name": name, "cpus": sorted(set(cpus) & allowed_set)}
                  for name, cpus in (("P", p_cpus), ("E", e_cpus))]
        groups = [g for g in groups if g["cpus"]]
    else:
        groups = []
    if not groups:
        groups = [{"name": "all", "cpus": sorted(allowed_set)}]
    return {"topology": "hybrid" if hybrid else "uniform", "affinity": affinity, "groups": groups}


def cpu_list_str(cpus: list[int]) -> str:
    """[0,1,2,5] -> "0-2,5" (kernel format)."""
    out, start, prev = [], None, None
    for c in sorted(cpus):
        if start is None:
            start = prev = c
        elif c == prev + 1:
            prev = c
        else:
            out.append(f"{start}-{prev}" if prev != start else str(start))
            start = prev = c
    if start is not None:
        out.append(f"{start}-{prev}" if prev != start else str(start))
    return ",".join(out)


def _collect_sample(cpu: CpuReader, gpu: GpuReader, fans: FanReader, rapl: RaplReader, started: float,
                    profile: str | None = None) -> dict:
    cpu_state = cpu.read()
    gpu_state = gpu.read()
    fan_state = fans.read(profile)
    active = gpu_state.get("active") or {}
    return {
        "t": round(time.monotonic() - started, 3),
        "cpu_temp": _finite(cpu_state.get("avg")),
        "cpu_package": _finite(cpu_state.get("package")),
        "cpu_watts": _finite(rapl.read_watts()),
        "cpu_freq_ghz": _finite(cpu_state.get("freq_ghz")),
        "cpu_util": _finite(cpu_state.get("usage")),
        "cpu_throttle_count": cpu_state.get("throttle_count"),
        "cpu_throttle_ms": cpu_state.get("throttle_ms"),
        "gpu_temp": _finite(active.get("temp")),
        "gpu_watts": _finite(active.get("power")),
        "gpu_util": _finite(active.get("util")),
        "gpu_clock_mhz": _finite(active.get("clock_mhz")),
        "fans": {fan["label"]: fan["rpm"] for fan in fan_state},
    }


def _summarize(samples: list[dict], profile: str | None = None) -> dict:
    def max_of(key: str):
        values = [v for v in (_finite(sample.get(key)) for sample in samples) if v is not None]
        return max(values) if values else None

    first = samples[0] if samples else {}
    last = samples[-1] if samples else {}
    fan_max = {}
    for sample in samples:
        for label, rpm in sample.get("fans", {}).items():
            fan_max[label] = max(fan_max.get(label, 0), rpm)

    # verdict: did every capped fan stay at/under its cap? (±75 RPM jitter)
    caps = load_caps(profile)
    cap_check = {
        label: {"cap": cap, "max": fan_max.get(label), "ok": fan_max.get(label, 0) <= cap + 75}
        for label, cap in caps.items()
        if label in fan_max
    }

    return {
        "fan_cap": cap_check or None,
        "cap_respected": all(c["ok"] for c in cap_check.values()) if cap_check else None,
        "cpu_temp_max": max_of("cpu_temp"),
        "cpu_package_max": max_of("cpu_package"),
        "cpu_watts_max": max_of("cpu_watts"),
        "gpu_temp_max": max_of("gpu_temp"),
        "gpu_watts_max": max_of("gpu_watts"),
        "gpu_util_max": max_of("gpu_util"),
        "throttle_events": (
            (last.get("cpu_throttle_count") or 0) - (first.get("cpu_throttle_count") or 0)
        ),
        "throttle_ms": (
            (last.get("cpu_throttle_ms") or 0) - (first.get("cpu_throttle_ms") or 0)
        ),
        "fan_rpm_max": fan_max,
    }


def _terminate_process(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    proc.send_signal(signal.SIGTERM)
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def _pin(pid: int, cpu: int) -> bool:
    """Pins a process to one logical CPU. False (without raising) if the OS does not allow it:
    no sched_setaffinity, CPU outside the cpuset or process already finished."""
    try:
        os.sched_setaffinity(pid, {cpu})
        return True
    except (AttributeError, OSError, ValueError):
        return False


class _CpuLoad:
    """N Python processes at 100%; each one publishes its iterations in a file.
    script = kernel (CPU_BURN by default); pin = one logical CPU per worker (optional)."""

    def __init__(self, workers: int, script: str = CPU_BURN, pin: list[int] | None = None,
                 argv: list[str] | None = None):
        self.workers = workers
        self.script = script
        self.argv = argv                  # native program + mode; the counter file goes last
        self.pin = pin
        self.pinned: bool | None = None   # None = pinning was not requested
        self.procs: list[subprocess.Popen] = []
        self.dir = ""

    def start(self) -> None:
        self.dir = tempfile.mkdtemp(prefix="rog-bench-")
        self.procs = [
            subprocess.Popen(
                (list(self.argv) if self.argv else [sys.executable, "-c", self.script]) + [os.path.join(self.dir, str(i))],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            for i in range(self.workers)
        ]
        if self.pin:
            # the parent pins after the spawn: it knows for sure whether it worked (fallback = unpinned)
            self.pinned = all([_pin(proc.pid, cpu) for proc, cpu in zip(self.procs, self.pin)])

    def alive(self) -> bool:
        return True  # la carga de CPU dura lo que pida el bucle

    def work(self) -> int:
        total = 0
        for i in range(self.workers):
            try:
                with open(os.path.join(self.dir, str(i)), "rb") as fh:
                    raw = fh.read(8)
                if len(raw) == 8:
                    total += struct.unpack("<Q", raw)[0]
            except OSError:
                pass  # el worker aún no creó su archivo
        return total

    def stop(self) -> None:
        for proc in self.procs:
            if proc.poll() is None:
                proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
        if self.dir:
            shutil.rmtree(self.dir, ignore_errors=True)  # dir propio de mkdtemp
            self.dir = ""


def _nvidia_driver() -> str | None:
    """Versión del driver NVIDIA desde sysfs (sin lanzar nvidia-smi)."""
    return read_str(Path("/sys/module/nvidia/version")) or read_str(Path("/sys/module/amdgpu/version"))


def _conditions(cpu_state: dict, gpu_state: dict, params: dict) -> dict:
    """Condiciones del run (CP-7.05), leídas de los lectores ya existentes."""
    bat = BatteryReader().read()
    active = gpu_state.get("active") or {}
    guardian = guardian_status()
    profile = asus_profile()
    return {
        "app_version": __version__,
        "schema": SCHEMA_VERSION,
        "kernel": os.uname().release,
        "cpu_model": cpu_state.get("model"),
        "gpu_name": active.get("name"),
        "gpu_driver": _nvidia_driver(),
        # on_ac null (sin adaptador legible) = fuente desconocida, no «battery»
        "power_source": (None if bat is None or bat.get("on_ac") is None
                         else ("ac" if bat["on_ac"] else "battery")),
        "asus_profile": profile,
        "ppd_profile": ppd_profile(),
        "epp": cpu_state.get("epp"),
        "governor": cpu_state.get("governor"),
        "fan_caps": load_caps(profile) or None,
        "guardian": {"mode": guardian.get("mode"), "thermal_state": guardian.get("thermal_state")},
        "ambient_start": {"cpu_temp": cpu_state.get("avg"), "gpu_temp": active.get("temp")},
        **params,
    }


def _run_repetitions(load, seconds: int, warmup: int, reps: int, cooldown: int,
                     idle_baseline: float, margin: float, params: dict) -> dict:
    """Bucle común CPU/GPU: por repetición, aviso de arranque en caliente,
    warm-up (muestras con warmup=True, fuera de stats) y fase medida."""
    chips = scan()
    cfg = Config()
    cpu = CpuReader(chips)
    gpu = GpuReader(chips)
    fans = FanReader(chips, cfg)
    rapl = RaplReader()
    profile = asus_profile()

    # prime the RAPL delta calculation before the hot loop starts
    rapl.read_watts()
    time.sleep(0.5)
    conditions = _conditions(cpu.read(), gpu.read(), params)
    conditions.update(temp_limits(chips, cfg))

    started = time.monotonic()
    wall_started = datetime.now(timezone.utc).isoformat()
    samples: list[dict] = []
    runs: list[dict] = []
    warnings: list[dict] = []
    for rep in range(1, reps + 1):
        if rep > 1 and cooldown > 0:
            time.sleep(cooldown)
        start = _collect_sample(cpu, gpu, fans, rapl, started, profile)
        hot = start["cpu_temp"] is not None and start["cpu_temp"] > idle_baseline + margin
        if hot:
            warnings.append({"code": "start_hot", "rep": rep, "cpu_temp": start["cpu_temp"],
                             "limit": idle_baseline + margin})
        load.start()
        rep_samples: list[dict] = []
        try:
            for phase_s, is_warm in ((warmup, True), (seconds, False)):
                deadline = time.monotonic() + phase_s
                while time.monotonic() < deadline and load.alive():
                    rep_samples.append(_tag(_collect_sample(cpu, gpu, fans, rapl, started, profile),
                                            load, rep, is_warm))
                    time.sleep(1)
            rep_samples.append(_tag(_collect_sample(cpu, gpu, fans, rapl, started, profile), load, rep, False))
        finally:
            load.stop()
        samples += rep_samples
        measured = [s for s in rep_samples if not s["warmup"]]
        runs.append({
            "rep": rep,
            "start": {"cpu_temp": start["cpu_temp"], "gpu_temp": start["gpu_temp"]},
            "hot_start": hot,
            "score_ips": throughput(measured),
        })

    measured_reps = [[s for s in samples if s["rep"] == r["rep"] and not s["warmup"]] for r in runs]
    return {
        "samples": samples,
        "measured": [s for rep in measured_reps for s in rep],
        "measured_reps": measured_reps,
        "runs": runs,
        "warnings": warnings,
        "conditions": conditions,
        "started_at": wall_started,
        "profile": profile,
    }


def _tag(sample: dict, load, rep: int, warm: bool) -> dict:
    sample["rep"] = rep
    sample["warmup"] = warm
    work = load.work()
    if work is not None:
        sample["work"] = work
    return sample


def _finish(kind: str, label: str, seconds: int, warmup: int, reps: int, run: dict, extra: dict) -> dict:
    """Arma el resultado v2: stats por repetición/agregadas, throughput y condiciones."""
    stats = build_stats(run["measured_reps"])
    for r, per in zip(run["runs"], stats["per_rep"]):
        r["stats"] = per
    result = {
        "ok": True,
        "schema": SCHEMA_VERSION,
        "kind": kind,
        "seconds": seconds,
        "warmup_seconds": warmup,
        "repetitions": reps,
        "tool": label,
        "started_at": run["started_at"],
        "samples": run["samples"],
        "summary": _summarize(run["measured"], run["profile"]),
        "stats": {k: v for k, v in stats.items() if k != "per_rep"},
        "runs": run["runs"],
        "warnings": run["warnings"],
        "conditions": run["conditions"],
        **extra,
    }
    result["verdict"] = compute_verdict(result)
    scores = [r["score_ips"] for r in run["runs"] if r["score_ips"] is not None]
    if scores:
        threads = run["conditions"].get("threads") or 1
        result["throughput"] = {
            "unit": "iter/s",
            "score_ips": round(statistics.fmean(scores), 1),
            "per_thread_ips": round(statistics.fmean(scores) / threads, 1),
            "per_rep": scores,
            "cv_pct": cv_percent(scores),
        }
    return result


def run_cpu_benchmark(seconds: int = 45, workers: int | None = None, warmup: int = WARMUP_S,
                      reps: int = 1, cooldown: int = COOLDOWN_S,
                      idle_baseline: float = IDLE_BASELINE_C, margin: float = START_MARGIN_C) -> dict:
    workers = workers or max(1, os.cpu_count() or 1)
    params = {"threads": workers, "seconds": seconds, "warmup_seconds": warmup, "repetitions": reps,
              "idle_baseline_c": idle_baseline, "start_margin_c": margin}
    run = _run_repetitions(_CpuLoad(workers), seconds, warmup, reps, cooldown,
                           idle_baseline, margin, params)
    return _finish("cpu", f"CPU al 100% · {workers} hilos en paralelo", seconds, warmup, reps, run, {})


def _avx_info(native: dict | None) -> dict:
    if not native or not native.get("program"):
        return {"measured": False, "reason": (native or {}).get("reason") or "native_code_required",
                "compiler": (native or {}).get("compiler")}
    modes = list(native.get("modes") or [])
    return {"measured": True, "modes": modes, "compiler": native.get("compiler"),
            "avx2": "avx2" in modes, "avx512": "avx512" in modes}


def run_cpu_split(seconds: int = SPLIT_SECONDS, warmup: int = SPLIT_WARMUP_S,
                  kinds=SPLIT_KINDS, sys_root: Path = SYS_ROOT, native: dict | bool | None = None) -> dict:
    """int / float / bulk sub-tests per core group (P / E on Intel hybrid,
    otherwise "all"): one worker pinned per logical CPU of the group, `warmup` s outside the
    measurement and `seconds` s measured (Δcounter / Δt). The groups run separately.
    Duration ≈ groups × kinds × (warmup + seconds) + process start-up; cancellable
    (KeyboardInterrupt/SIGTERM): each load stops in its finally."""
    seconds = max(1, min(int(seconds), SPLIT_MAX_SECONDS))
    warmup = max(0, min(int(warmup), SPLIT_MAX_SECONDS))
    # native vector kernels: built once (None = auto); False skips them
    if native is None:
        native = native_bench.prepare()
    native = native if isinstance(native, dict) else None
    vec = [f"vec_{m}" for m in (native or {}).get("modes") or []] if native and native.get("program") else []
    all_kinds = list(kinds) + vec
    topo = cpu_topology(sys_root)
    started = time.monotonic()
    groups = []
    for group in topo["groups"]:
        cpus = group["cpus"]
        pin = cpus if topo["affinity"] else None
        results, pinned = {}, bool(pin)
        for kind in all_kinds:
            if kind in VEC_KINDS:
                load = _CpuLoad(len(cpus), pin=pin, argv=[native["program"], kind[4:]])
            else:
                load = _CpuLoad(len(cpus), CPU_KERNELS[kind], pin=pin)
            load.start()
            try:
                if warmup:
                    time.sleep(warmup)
                w0, t0 = load.work(), time.monotonic()
                time.sleep(seconds)
                w1, t1 = load.work(), time.monotonic()
            finally:
                load.stop()
            pinned = pinned and bool(load.pinned)
            rate = (w1 - w0) / (t1 - t0) if t1 > t0 and w1 is not None and w0 is not None else None
            if kind in VEC_KINDS and rate is not None:
                rate /= VEC_SCALE
            results[kind] = {
                "rate": _r(rate),
                "per_thread": _r(rate / len(cpus)) if rate is not None else None,
                "unit": VEC_UNIT if kind in VEC_KINDS else SPLIT_UNITS[kind],
            }
        groups.append({"name": group["name"], "cpus": cpu_list_str(cpus), "threads": len(cpus),
                       "pinned": pinned, "results": results})
    return {
        "kinds": all_kinds,
        "seconds": seconds,
        "warmup_seconds": warmup,
        "topology": topo["topology"],
        "affinity": topo["affinity"],
        "groups": groups,
        "elapsed_s": round(time.monotonic() - started, 1),
        # Honesty: AVX is only reported when the native kernel ran; otherwise it says why not.
        "avx": _avx_info(native),
    }


# Cuántas instancias paralelas lanzar cuando la carga es un demo "ligero"
# (vkcube/glxgears). Una sola instancia se queda ~7% de uso porque está
# limitada por vsync y geometría trivial; 4 en modo IMMEDIATE saturan la
# dGPU al ~99% en la RTX 4060.
GPU_LOAD_INSTANCES = 4

# Mesa y NVIDIA usan variables distintas para desactivar el vsync; ponemos
# ambas para uncapear el framerate y exigir de verdad la GPU.
GPU_LOAD_ENV = {
    "vblank_mode": "0",            # Mesa
    "__GL_SYNC_TO_VBLANK": "0",    # NVIDIA
}


def _gpu_load_plan() -> tuple[list[list[str]], str] | None:
    """Devuelve (lista de comandos a lanzar en paralelo, etiqueta).

    Prefiere benchmarks reales (glmark2/vkmark). Si solo hay demos ligeros
    (vkcube/glxgears) lanza varias instancias sin vsync para saturar la GPU.
    """
    glmark2 = shutil.which("glmark2")
    if glmark2:
        return [[glmark2, "--off-screen"]], "glmark2 --off-screen"
    vkmark = shutil.which("vkmark")
    if vkmark:
        return [[vkmark]], "vkmark"
    vkcube = shutil.which("vkcube")
    if vkcube:
        cmd = [vkcube, "--present_mode", "0", "--width", "1920", "--height", "1080"]
        return [list(cmd) for _ in range(GPU_LOAD_INSTANCES)], f"vkcube ×{GPU_LOAD_INSTANCES} (immediate 1080p)"
    glxgears = shutil.which("glxgears")
    if glxgears:
        return [[glxgears, "-fullscreen"] for _ in range(GPU_LOAD_INSTANCES)], f"glxgears ×{GPU_LOAD_INSTANCES}"
    return None


class _GpuLoad:
    """Instancias paralelas de glmark2/vkmark/vkcube/glxgears (sin métrica de trabajo)."""

    def __init__(self, commands: list[list[str]]):
        self.commands = commands
        self.procs: list[subprocess.Popen] = []

    def start(self) -> None:
        load_env = dict(os.environ, **GPU_LOAD_ENV)
        self.procs = [
            subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                env=load_env,
            )
            for command in self.commands
        ]

    def alive(self) -> bool:
        # mientras quede al menos un proceso de carga vivo
        return any(p.poll() is None for p in self.procs)

    def work(self) -> None:
        return None

    def stop(self) -> None:
        for proc in self.procs:
            _terminate_process(proc)


class _PathTraceLoad:
    """One vk_pathtrace process (native/vk_pathtrace.c); it publishes the camera paths it has
    finished in a counter file, like the CPU kernels, so the run has a real throughput."""

    def __init__(self, argv: list[str]):
        self.argv = argv
        self.proc: subprocess.Popen | None = None
        self.dir = ""
        self.info: dict = {}

    def start(self) -> None:
        self.dir = tempfile.mkdtemp(prefix="rog-bench-")
        out = open(os.path.join(self.dir, "out"), "wb")
        try:
            self.proc = subprocess.Popen(list(self.argv) + [os.path.join(self.dir, "count")],
                                         stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.DEVNULL,
                                         start_new_session=True)
        finally:
            out.close()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def work(self) -> int | None:
        try:
            with open(os.path.join(self.dir, "count"), "rb") as fh:
                raw = fh.read(8)
        except OSError:
            return 0  # still building the scene
        return struct.unpack("<Q", raw)[0] if len(raw) == 8 else 0

    def _read_info(self) -> None:
        try:
            with open(os.path.join(self.dir, "out"), "rb") as fh:
                first = fh.readline().decode("utf-8", "replace").strip()
            info = json.loads(first) if first else {}
        except (OSError, ValueError):
            info = {}
        if isinstance(info, dict) and info:
            self.info = info

    def stop(self) -> None:
        if self.proc is not None:
            _terminate_process(self.proc)
        if self.dir:
            self._read_info()
            shutil.rmtree(self.dir, ignore_errors=True)
            self.dir = ""


def _gpu_load(env=None) -> tuple[object | None, str | None, dict]:
    """(load, label, extra for the result). The Vulkan path tracer first; the demo tools only
    when it cannot run (or ROG_MONITOR_GPU_LOAD=demos); (None, None, extra) when nothing can."""
    env = os.environ if env is None else env
    pt_info: dict = {"used": False}
    if env.get("ROG_MONITOR_GPU_LOAD") != "demos":
        prepared = gpu_pathtrace.prepare()
        if prepared.get("program"):
            argv = gpu_pathtrace.run_argv(prepared["program"])
            label = (f"Vulkan path tracing · {prepared.get('device') or 'GPU'} · "
                     f"{gpu_pathtrace.WIDTH}×{gpu_pathtrace.HEIGHT} · {gpu_pathtrace.BOUNCES} bounces")
            pt_info = {"used": True, "device": prepared.get("device"), "type": prepared.get("type"),
                       "vendor": prepared.get("vendor"), "api": prepared.get("api"),
                       "compiler": prepared.get("compiler"), "width": gpu_pathtrace.WIDTH,
                       "height": gpu_pathtrace.HEIGHT, "bounces": gpu_pathtrace.BOUNCES,
                       "rt_cores": False}
            return _PathTraceLoad(argv), label, {"instances": 1, "pathtrace": pt_info}
        pt_info = {"used": False, "reason": prepared.get("reason"), "compiler": prepared.get("compiler")}
    else:
        pt_info = {"used": False, "reason": "disabled"}
    plan = _gpu_load_plan()
    if plan:
        commands, label = plan
        return _GpuLoad(commands), label, {"instances": len(commands), "pathtrace": pt_info}
    return None, None, {"pathtrace": pt_info}


def run_gpu_benchmark(seconds: int = 45, warmup: int = WARMUP_S, reps: int = 1,
                      cooldown: int = COOLDOWN_S, idle_baseline: float = IDLE_BASELINE_C,
                      margin: float = START_MARGIN_C) -> dict:
    load, label, extra = _gpu_load()
    if load is None:
        return {
            "ok": False,
            "kind": "gpu",
            "pathtrace": extra.get("pathtrace"),
            "err": ("No pude preparar la prueba de path tracing en Vulkan (necesita un compilador de C "
                    "y el driver Vulkan de la GPU) y no encontré glmark2, vkmark, vkcube ni glxgears. "
                    "Instala uno de esos para habilitar el benchmark de GPU."),
        }
    params = {"threads": 1 if isinstance(load, _PathTraceLoad) else len(load.commands), "seconds": seconds,
              "warmup_seconds": warmup, "repetitions": reps,
              "idle_baseline_c": idle_baseline, "start_margin_c": margin}
    run = _run_repetitions(load, seconds, warmup, reps, cooldown, idle_baseline, margin, params)

    traced = isinstance(load, _PathTraceLoad)
    if traced:
        info = load.info
        extra["pathtrace"].update({k: info[k] for k in ("triangles", "bvh_nodes", "bvh_depth") if k in info})
        if not any(s.get("work") for s in run["measured"]):
            reason = info.get("reason") if info.get("ok") is False else None
            return {"ok": False, "kind": "gpu", "pathtrace": extra["pathtrace"],
                    "err": "El path tracer de Vulkan no llegó a renderizar"
                           + (f" ({reason})." if reason else ".")}

    if not run["measured"]:
        return {"ok": False, "kind": "gpu", "err": "No pude capturar muestras del benchmark GPU."}

    summary = _summarize(run["measured"], run["profile"])
    if (
        not traced   # the path tracer's own counter already proves the GPU did the work
        and summary.get("gpu_temp_max") is None
        and summary.get("gpu_watts_max") is None
        and summary.get("gpu_util_max") is None
    ):
        return {
            "ok": False,
            "kind": "gpu",
            "err": (
                f"La carga local ({label}) corrió, pero no vi telemetría real de la GPU. "
                "Probablemente no enganchó la dGPU. Cambia a modo Hybrid/dGPU e inténtalo de nuevo."
            ),
        }

    result = _finish("gpu", label, seconds, warmup, reps, run, extra)
    if traced and result.get("throughput"):
        result["throughput"]["unit"] = "paths/s"
    return result


def _interrupt(_signum, _frame):
    raise KeyboardInterrupt  # SIGTERM (app timeout) -> the finally blocks stop the load


def _emit(result: dict, text: bool, lang: str | None) -> None:
    if text:
        from .bench_view import render_text
        from .i18n import Translator
        print(render_text(result, Translator(lang)))
    else:
        print(json.dumps(result))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rog_monitor.benchmarks")
    sub = parser.add_subparsers(dest="cmd", required=True)

    def output_args(p):
        p.add_argument("--text", action="store_true", help="informe legible (terminal) en vez de JSON")
        p.add_argument("--lang", default=None, help="idioma del informe --text (es, en, fr, it, pt, zh, ja, ko)")

    sp = sub.add_parser("split", help="solo las sub-pruebas int/float/bulk por grupo de núcleos")
    sp.add_argument("--seconds", type=int, default=SPLIT_SECONDS)
    sp.add_argument("--warmup", type=int, default=SPLIT_WARMUP_S)
    output_args(sp)

    for name in ("cpu", "gpu"):
        p = sub.add_parser(name)
        output_args(p)
        p.add_argument("--seconds", type=int, default=45, help="duración medida por repetición")
        p.add_argument("--warmup", type=int, default=WARMUP_S, help="segundos de calentamiento excluidos de stats")
        p.add_argument("--reps", type=int, default=1, help="repeticiones")
        p.add_argument("--cooldown", type=int, default=COOLDOWN_S, help="pausa entre repeticiones (s)")
        p.add_argument("--idle-baseline", type=float, default=IDLE_BASELINE_C,
                       help="°C de CPU en reposo; con --start-margin define el aviso de arranque en caliente")
        p.add_argument("--start-margin", type=float, default=START_MARGIN_C)
        if name == "cpu":
            p.add_argument("--workers", type=int, default=None)
            p.add_argument("--split-seconds", type=int, default=0,
                           help="añade las sub-pruebas int/float/bulk (s medidos por sub-prueba; 0 = no)")

    args = parser.parse_args(argv)
    try:
        previous = signal.signal(signal.SIGTERM, _interrupt)
    except ValueError:   # outside the main thread
        previous = None
    try:
        return _main(args)
    finally:
        if previous is not None:
            signal.signal(signal.SIGTERM, previous)


def _main(args) -> int:
    if args.cmd == "split":
        _emit({"ok": True, "kind": "cpu_split", "cpu_split": run_cpu_split(args.seconds, args.warmup)},
              args.text, args.lang)
        return 0
    common = dict(seconds=args.seconds, warmup=max(0, args.warmup), reps=max(1, args.reps),
                  cooldown=max(0, args.cooldown), idle_baseline=args.idle_baseline, margin=args.start_margin)
    if args.cmd == "cpu":
        result = run_cpu_benchmark(workers=args.workers, **common)
        if args.split_seconds > 0 and result.get("ok"):
            result["cpu_split"] = run_cpu_split(seconds=args.split_seconds)
        _emit(result, args.text, args.lang)
        return 0
    if args.cmd == "gpu":
        _emit(run_gpu_benchmark(**common), args.text, args.lang)
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
