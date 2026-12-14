"""CPU sub-tests (int/float/bulk) per P/E group: topology with a fake /sys,
pinning with sched_setaffinity and its fallback, thermal limits and CLI. No real loads."""

import contextlib
import io
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import benchmarks as bm


class FakeSys(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="bench-sys-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path


class Topology(FakeSys):
    def test_intel_hybrid_groups_follow_the_kernel_lists(self):
        self.write("devices/cpu_core/cpus", "0-11\n")
        self.write("devices/cpu_atom/cpus", "12-19\n")
        topo = bm.cpu_topology(self.root, allowed=list(range(20)))
        self.assertEqual(topo["topology"], "hybrid")
        self.assertEqual([(g["name"], g["cpus"]) for g in topo["groups"]],
                         [("P", list(range(12))), ("E", list(range(12, 20)))])

    def test_only_cpus_allowed_to_this_process(self):
        self.write("devices/cpu_core/cpus", "0-3")
        self.write("devices/cpu_atom/cpus", "4-7")
        topo = bm.cpu_topology(self.root, allowed=[0, 1, 2, 3])
        self.assertEqual([(g["name"], g["cpus"]) for g in topo["groups"]], [("P", [0, 1, 2, 3])])
        topo = bm.cpu_topology(self.root, allowed=[2, 5])
        self.assertEqual([(g["name"], g["cpus"]) for g in topo["groups"]], [("P", [2]), ("E", [5])])
        # nothing allowed in any hybrid group -> one "all" group with the allowed CPUs
        self.write("devices/cpu_atom/cpus", "4-7")
        topo = bm.cpu_topology(self.root, allowed=[9])
        self.assertEqual(topo["groups"], [{"name": "all", "cpus": [9]}])

    def test_uniform_when_missing_malformed_empty_or_overlapping(self):
        cases = [None, ("0-3", "x-y"), ("0-3", ""), ("0-5", "4-7")]
        for case in cases:
            with self.subTest(case=case):
                shutil.rmtree(self.root / "devices", ignore_errors=True)
                if case:
                    self.write("devices/cpu_core/cpus", case[0])
                    self.write("devices/cpu_atom/cpus", case[1])
                topo = bm.cpu_topology(self.root, allowed=[0, 1, 2, 3])
                self.assertEqual(topo["topology"], "uniform")
                self.assertEqual(topo["groups"], [{"name": "all", "cpus": [0, 1, 2, 3]}])

    def test_hybrid_without_affinity_api_collapses_to_one_unpinned_group(self):
        self.write("devices/cpu_core/cpus", "0-3")
        self.write("devices/cpu_atom/cpus", "4-7")
        fake_os = types.SimpleNamespace(sched_getaffinity=lambda pid: {0, 1}, cpu_count=lambda: 2)
        with mock.patch.object(bm, "os", fake_os):
            topo = bm.cpu_topology(self.root)
        self.assertEqual((topo["topology"], topo["affinity"]), ("hybrid", False))
        self.assertEqual(topo["groups"], [{"name": "all", "cpus": [0, 1]}])

    def test_allowed_cpus_fallback_to_cpu_count(self):
        def boom(pid):
            raise OSError("no")
        fake_os = types.SimpleNamespace(sched_getaffinity=boom, cpu_count=lambda: 3)
        with mock.patch.object(bm, "os", fake_os):
            self.assertEqual(bm._allowed_cpus(), [0, 1, 2])
        self.assertEqual(bm._allowed_cpus(), sorted(os.sched_getaffinity(0)))

    def test_cpu_list_str(self):
        self.assertEqual(bm.cpu_list_str([0, 1, 2, 5, 7, 8]), "0-2,5,7-8")
        self.assertEqual(bm.cpu_list_str([3]), "3")
        self.assertEqual(bm.cpu_list_str([]), "")


class Limits(FakeSys):
    def test_cpu_max_ghz_is_the_mean_of_policies(self):
        self.write("devices/system/cpu/cpufreq/policy0/cpuinfo_max_freq", "4900000")
        self.write("devices/system/cpu/cpufreq/policy12/cpuinfo_max_freq", "2600000")
        self.write("devices/system/cpu/cpufreq/policy13/cpuinfo_max_freq", "garbage")
        self.assertEqual(bm.cpu_max_ghz(self.root), 3.75)
        self.assertIsNone(bm.cpu_max_ghz(self.root / "missing"))

    def test_tjmax_prefers_package_sensor(self):
        dev = self.root / "hwmon3"
        self.write("hwmon3/temp2_label", "Core 0")
        self.write("hwmon3/temp2_crit", "105000")
        self.write("hwmon3/temp1_label", "Package id 0")
        self.write("hwmon3/temp1_crit", "100000")
        self.write("hwmon3/temp3_crit", "0")
        self.assertEqual(bm.cpu_tjmax({"coretemp": [dev]}), 100.0)
        (dev / "temp1_crit").unlink()
        self.assertEqual(bm.cpu_tjmax({"coretemp": [dev]}), 105.0)
        self.assertIsNone(bm.cpu_tjmax({}))
        self.assertIsNone(bm.cpu_tjmax({"k10temp": [self.root / "empty"]}))

    def test_temp_limits_sources_and_config_fallbacks(self):
        dev = self.root / "hwmon1"
        self.write("hwmon1/temp1_label", "Package id 0")
        self.write("hwmon1/temp1_crit", "100000")
        cfg = {"alerts": {"cpu_temp_warn": 90, "gpu_temp_warn": 80}}
        lim = bm.temp_limits({"coretemp": [dev]}, cfg, self.root)
        self.assertEqual((lim["cpu_temp_limit_c"], lim["cpu_temp_limit_source"]), (100.0, "tjmax"))
        self.assertEqual((lim["gpu_temp_limit_c"], lim["gpu_temp_limit_source"]), (80.0, "alert"))
        lim = bm.temp_limits({}, cfg, self.root)
        self.assertEqual((lim["cpu_temp_limit_c"], lim["cpu_temp_limit_source"]), (90.0, "alert"))
        for broken in (None, object(), {"alerts": None}):
            with self.subTest(cfg=broken):
                lim = bm.temp_limits({}, broken, self.root)
                self.assertEqual(lim["cpu_temp_limit_c"], bm.DEFAULT_CPU_TEMP_LIMIT_C)
                self.assertEqual(lim["gpu_temp_limit_c"], bm.DEFAULT_GPU_TEMP_LIMIT_C)
                self.assertIsNone(lim["cpu_max_ghz"])


class FakeProc:
    _next = 1000

    def __init__(self, cmd, **kw):
        FakeProc._next += 1
        self.pid = FakeProc._next
        self.cmd, self.kw = cmd, kw

    def poll(self):
        return 0

    def wait(self, timeout=None):
        return 0


class Affinity(unittest.TestCase):
    def setUp(self):
        self.procs = []

        def popen(cmd, **kw):
            proc = FakeProc(cmd, **kw)
            self.procs.append(proc)
            return proc

        p = mock.patch.object(bm.subprocess, "Popen", popen)
        p.start()
        self.addCleanup(p.stop)
        self.dirs = []
        real_mkdtemp = tempfile.mkdtemp
        self.addCleanup(lambda: [shutil.rmtree(d, ignore_errors=True) for d in self.dirs])
        p = mock.patch.object(bm.tempfile, "mkdtemp",
                              lambda prefix="": self.dirs.append(real_mkdtemp(prefix=prefix)) or self.dirs[-1])
        p.start()
        self.addCleanup(p.stop)

    def test_each_worker_is_pinned_to_its_cpu(self):
        calls = []
        with mock.patch.object(bm.os, "sched_setaffinity", lambda pid, cpus: calls.append((pid, cpus)),
                               create=True):
            load = bm._CpuLoad(2, bm.CPU_KERNELS["int"], pin=[4, 6])
            load.start()
            load.stop()
        self.assertTrue(load.pinned)
        self.assertEqual(calls, [(self.procs[0].pid, {4}), (self.procs[1].pid, {6})])
        self.assertEqual(self.procs[0].cmd[2], bm.CPU_KERNELS["int"])
        self.assertTrue(self.procs[0].kw["start_new_session"])

    def test_pin_failure_falls_back_to_unpinned_and_keeps_running(self):
        def refuse(pid, cpus):
            raise OSError(22, "Invalid argument")
        with mock.patch.object(bm.os, "sched_setaffinity", refuse, create=True):
            load = bm._CpuLoad(2, pin=[0, 99])
            load.start()
        self.assertFalse(load.pinned)
        self.assertEqual(len(self.procs), 2)   # the workers are still there, just unpinned
        load.stop()

    def test_pin_without_api(self):
        with mock.patch.object(bm, "os", types.SimpleNamespace()):
            self.assertFalse(bm._pin(123, 0))

    def test_default_load_is_unchanged_and_never_pins(self):
        with mock.patch.object(bm.os, "sched_setaffinity", side_effect=AssertionError("pin"), create=True):
            load = bm._CpuLoad(1)
            load.start()
            load.stop()
        self.assertIsNone(load.pinned)
        self.assertEqual(self.procs[0].cmd[2], bm.CPU_BURN)


class Kernels(unittest.TestCase):
    def test_every_kernel_compiles_writes_its_counter_and_has_a_unit(self):
        self.assertEqual(set(bm.CPU_KERNELS), set(bm.SPLIT_KINDS))
        self.assertEqual(set(bm.SPLIT_UNITS), set(bm.SPLIT_KINDS))
        self.assertIs(bm.CPU_KERNELS["float"], bm.CPU_BURN)
        for kind, script in bm.CPU_KERNELS.items():
            with self.subTest(kind):
                code = compile(script, f"<{kind}>", "exec")
                self.assertIn("pwrite", code.co_names)

    def test_kernels_really_count(self):
        """Each kernel really runs ~0.6 s and leaves a counter > 0 (1 process, bounded)."""
        tmp = Path(tempfile.mkdtemp(prefix="bench-kern-"))
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        for kind, script in bm.CPU_KERNELS.items():
            with self.subTest(kind):
                out = tmp / kind
                proc = subprocess.Popen([sys.executable, "-c", script, str(out)])
                try:
                    proc.wait(timeout=0.6)
                except subprocess.TimeoutExpired:
                    pass
                finally:
                    proc.kill()
                    proc.wait(timeout=5)
                self.assertGreater(int.from_bytes(out.read_bytes()[:8], "little"), 0)


class Clock:
    def __init__(self):
        self.now = 50.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class SplitLoad:
    """Fake load: work = rate × fake clock time."""
    made = []

    def __init__(self, clock, rates, pinned=True, error=None):
        self.clock, self.rates, self.pinned_ok, self.error = clock, rates, pinned, error

    def __call__(self, workers, script=None, pin=None, argv=None):
        kind = f"vec_{argv[1]}" if argv else next(k for k, s in bm.CPU_KERNELS.items() if s is script)
        load = types.SimpleNamespace(workers=workers, pin=pin, kind=kind, stops=0, t0=None, pinned=None)
        clock, rate, ok = self.clock, self.rates[kind], self.pinned_ok

        def start():
            load.t0 = clock.now
            load.pinned = ok if pin else None

        def work():
            if self.error:
                raise self.error
            return rate * workers * (clock.now - load.t0)

        def stop():
            load.stops += 1

        load.start, load.work, load.stop = start, work, stop
        SplitLoad.made.append(load)
        return load


NO_NATIVE = {"program": None, "modes": [], "compiler": None, "reason": "no_compiler"}


class RunSplit(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        SplitLoad.made = []
        for p in (mock.patch.object(bm.time, "sleep", self.clock.sleep),
                  mock.patch.object(bm.time, "monotonic", self.clock.monotonic),
                  # hermetic: no compiler is looked for unless a test passes `native`
                  mock.patch.object(bm.native_bench, "prepare", lambda **kw: dict(NO_NATIVE))):
            p.start()
            self.addCleanup(p.stop)

    def _topo(self, groups, affinity=True, topology="hybrid"):
        return mock.patch.object(bm, "cpu_topology", lambda root=None: {
            "topology": topology, "affinity": affinity, "groups": groups})

    def test_hybrid_split_rates_per_thread_and_elapsed(self):
        rates = {"int": 10.0, "float": 20.0, "bulk": 5.0}
        groups = [{"name": "P", "cpus": [0, 1, 2, 3]}, {"name": "E", "cpus": [4, 5]}]
        with self._topo(groups), mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)):
            out = bm.run_cpu_split(seconds=3, warmup=1)
        self.assertEqual(out["kinds"], ["int", "float", "bulk"])
        self.assertEqual((out["topology"], out["seconds"], out["warmup_seconds"]), ("hybrid", 3, 1))
        p, e = out["groups"]
        self.assertEqual((p["name"], p["cpus"], p["threads"], p["pinned"]), ("P", "0-3", 4, True))
        self.assertEqual(p["results"]["int"], {"rate": 40.0, "per_thread": 10.0, "unit": "iter/s"})
        self.assertEqual(e["results"]["bulk"], {"rate": 10.0, "per_thread": 5.0, "unit": "MiB/s"})
        self.assertEqual(out["elapsed_s"], 2 * 3 * 4.0)   # grupos × tipos × (warm-up + medido)
        self.assertEqual(out["avx"], {"measured": False, "reason": "no_compiler", "compiler": None})
        self.assertEqual([m.pin for m in SplitLoad.made[:3]], [[0, 1, 2, 3]] * 3)
        self.assertTrue(all(m.stops == 1 for m in SplitLoad.made))
        json.dumps(out, allow_nan=False)

    def test_native_vector_kernels_add_gflops_columns(self):
        # the fake counter is MFLOP: 2000 MFLOP/s per thread = 2.0 GFLOP/s
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0, "vec_scalar": 2000.0, "vec_avx2": 32000.0}
        native = {"program": "/cache/vec_fma-x", "modes": ["scalar", "avx2"], "compiler": "gcc", "reason": None}
        with self._topo([{"name": "all", "cpus": [0, 1]}], topology="uniform"), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)):
            out = bm.run_cpu_split(seconds=2, warmup=0, native=native)
        self.assertEqual(out["kinds"], ["int", "float", "bulk", "vec_scalar", "vec_avx2"])
        res = out["groups"][0]["results"]
        self.assertEqual(res["vec_scalar"], {"rate": 4.0, "per_thread": 2.0, "unit": "GFLOP/s"})
        self.assertEqual(res["vec_avx2"], {"rate": 64.0, "per_thread": 32.0, "unit": "GFLOP/s"})
        self.assertEqual(out["avx"], {"measured": True, "modes": ["scalar", "avx2"], "compiler": "gcc",
                                      "avx2": True, "avx512": False})
        vec = [m for m in SplitLoad.made if m.kind.startswith("vec_")]
        self.assertEqual([m.kind for m in vec], ["vec_scalar", "vec_avx2"])
        json.dumps(out, allow_nan=False)

    def test_native_false_skips_the_vector_kernels(self):
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0}
        with self._topo([{"name": "all", "cpus": [0]}], topology="uniform"), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)), \
                mock.patch.object(bm.native_bench, "prepare", side_effect=AssertionError("no build")):
            out = bm.run_cpu_split(seconds=1, warmup=0, native=False)
        self.assertEqual(out["kinds"], ["int", "float", "bulk"])
        self.assertFalse(out["avx"]["measured"])

    def test_unpinned_group_is_reported(self):
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0}
        with self._topo([{"name": "all", "cpus": [0, 1]}], topology="uniform"), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates, pinned=False)):
            out = bm.run_cpu_split(seconds=1, warmup=0)
        self.assertFalse(out["groups"][0]["pinned"])
        with self._topo([{"name": "all", "cpus": [0, 1]}], affinity=False, topology="uniform"), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)):
            out = bm.run_cpu_split(seconds=1, warmup=0)
        self.assertFalse(out["groups"][0]["pinned"])
        self.assertIsNone(SplitLoad.made[-1].pin)

    def test_durations_are_bounded(self):
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0}
        with self._topo([{"name": "all", "cpus": [0]}]), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)):
            out = bm.run_cpu_split(seconds=999, warmup=-5, kinds=("int",))
        self.assertEqual((out["seconds"], out["warmup_seconds"]), (bm.SPLIT_MAX_SECONDS, 0))
        with self._topo([{"name": "all", "cpus": [0]}]), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)):
            self.assertEqual(bm.run_cpu_split(seconds=0, kinds=("int",))["seconds"], 1)

    def test_cancellation_stops_the_running_load_and_propagates(self):
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0}
        with self._topo([{"name": "all", "cpus": [0]}]), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates, error=KeyboardInterrupt())):
            with self.assertRaises(KeyboardInterrupt):
                bm.run_cpu_split(seconds=1, warmup=0)
        self.assertEqual([(m.kind, m.stops) for m in SplitLoad.made], [("int", 1)])

    def test_zero_time_window_gives_no_rate(self):
        rates = {"int": 1.0, "float": 1.0, "bulk": 1.0}
        with self._topo([{"name": "all", "cpus": [0]}]), \
                mock.patch.object(bm, "_CpuLoad", SplitLoad(self.clock, rates)), \
                mock.patch.object(bm.time, "sleep", lambda s: None):
            out = bm.run_cpu_split(seconds=1, warmup=0, kinds=("int",))
        self.assertEqual(out["groups"][0]["results"]["int"]["rate"], None)
        self.assertEqual(out["groups"][0]["results"]["int"]["per_thread"], None)


class CliSplit(unittest.TestCase):
    def _run(self, argv):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = bm.main(argv)
        return rc, buf.getvalue()

    def test_split_subcommand_json_and_text(self):
        fake = {"kinds": ["int"], "seconds": 2, "warmup_seconds": 1, "topology": "uniform", "affinity": True,
                "groups": [{"name": "all", "cpus": "0-1", "threads": 2, "pinned": True,
                            "results": {"int": {"rate": 2e7, "per_thread": 1e7, "unit": "iter/s"}}}],
                "elapsed_s": 3.0, "avx": {"measured": False, "reason": "native_code_required"}}
        calls = []
        with mock.patch.object(bm, "run_cpu_split", lambda s, w: calls.append((s, w)) or fake):
            rc, out = self._run(["split", "--seconds", "2"])
            self.assertEqual((rc, json.loads(out)["cpu_split"]), (0, fake))
            rc, out = self._run(["split", "--text", "--lang", "en"])
        self.assertEqual(calls, [(2, bm.SPLIT_WARMUP_S), (bm.SPLIT_SECONDS, bm.SPLIT_WARMUP_S)])
        self.assertIn("CPU by operation type", out)
        self.assertIn("10 M iter/s", out)
        self.assertIn("AVX: not measured", out)

    def test_cpu_split_seconds_runs_the_split_after_a_good_run(self):
        calls = []
        with mock.patch.object(bm, "run_cpu_benchmark", lambda **kw: {"ok": True, "kind": "cpu"}), \
                mock.patch.object(bm, "run_cpu_split", lambda seconds: calls.append(seconds) or {"x": 1}):
            rc, out = self._run(["cpu", "--split-seconds", "3"])
        self.assertEqual((rc, json.loads(out)["cpu_split"], calls), (0, {"x": 1}, [3]))
        with mock.patch.object(bm, "run_cpu_benchmark", lambda **kw: {"ok": False}), \
                mock.patch.object(bm, "run_cpu_split", side_effect=AssertionError("no split")):
            rc, out = self._run(["cpu", "--split-seconds", "3"])
        self.assertNotIn("cpu_split", json.loads(out))

    def test_gpu_text_output(self):
        with mock.patch.object(bm, "run_gpu_benchmark", lambda **kw: {"ok": False, "err": "sin GPU"}):
            rc, out = self._run(["gpu", "--text", "--lang", "es"])
        self.assertEqual(out.strip(), "El benchmark falló: sin GPU")

    def test_sigterm_becomes_keyboard_interrupt_and_handler_is_restored(self):
        before = signal.getsignal(signal.SIGTERM)
        seen = []

        def fake_cpu(**kw):
            seen.append(signal.getsignal(signal.SIGTERM))
            return {"ok": False}

        with mock.patch.object(bm, "run_cpu_benchmark", fake_cpu):
            self._run(["cpu"])
        self.assertIs(seen[0], bm._interrupt)
        self.assertEqual(signal.getsignal(signal.SIGTERM), before)
        with self.assertRaises(KeyboardInterrupt):
            bm._interrupt(signal.SIGTERM, None)

    def test_outside_main_thread_the_handler_is_skipped(self):
        with mock.patch.object(bm.signal, "signal", side_effect=ValueError("not main thread")), \
                mock.patch.object(bm, "run_gpu_benchmark", lambda **kw: {"ok": False}):
            rc, _ = self._run(["gpu"])
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
