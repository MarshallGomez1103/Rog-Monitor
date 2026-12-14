"""native_bench: builds native/vec_fma.c once and measures honest AVX (or says why not)."""

import os
import struct
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from rog_monitor import native_bench as nb  # noqa: E402


class Pure(unittest.TestCase):
    def test_x86_detection(self):
        for m in ("x86_64", "AMD64", "i686"):
            self.assertTrue(nb.is_x86(m), m)
        for m in ("aarch64", "arm64", "riscv64", ""):
            self.assertFalse(nb.is_x86(m), m)

    def test_source_ships_with_the_package(self):
        src = nb.source_bytes()
        self.assertIsNotNone(src)
        self.assertIn(b"_mm256_fmadd_ps", src)
        self.assertIn(b"_mm512_fmadd_ps", src)
        # no -march: each kernel asks for its own instruction set, and the CPU is checked first
        self.assertIn(b'__builtin_cpu_supports("avx2")', src)

    def test_cache_dir_follows_xdg(self):
        self.assertEqual(nb.cache_dir({"XDG_CACHE_HOME": "/c"}), Path("/c/rog-monitor/native"))

    def test_binary_name_changes_with_the_source_and_the_compiler(self):
        env = {"XDG_CACHE_HOME": "/c"}
        a = nb.binary_path(b"x", "/usr/bin/gcc", env)
        self.assertNotEqual(a, nb.binary_path(b"y", "/usr/bin/gcc", env))
        self.assertNotEqual(a, nb.binary_path(b"x", "/usr/bin/clang", env))

    def test_reasons_without_building(self):
        self.assertEqual(nb.build(machine="aarch64"), (None, None, "not_x86"))
        self.assertEqual(nb.build(machine="x86_64", which=lambda n: None), (None, None, "no_compiler"))

    def test_failed_compile_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = lambda *a, **k: types.SimpleNamespace(returncode=1)  # noqa: E731
            out = nb.build(env={"XDG_CACHE_HOME": tmp}, which=lambda n: "/usr/bin/" + n, run=run, machine="x86_64")
        self.assertEqual(out, (None, "cc", "build_failed"))

    def test_probe_keeps_only_known_modes(self):
        run = lambda *a, **k: types.SimpleNamespace(returncode=0, stdout="scalar avx2 sse9\n")  # noqa: E731
        self.assertEqual(nb.probe("/x", run=run), ["scalar", "avx2"])
        run = lambda *a, **k: types.SimpleNamespace(returncode=2, stdout="")  # noqa: E731
        self.assertEqual(nb.probe("/x", run=run), [])

    def test_prepare_says_why_when_nothing_runs(self):
        out = nb.prepare(machine="aarch64")
        self.assertEqual(out, {"program": None, "modes": [], "compiler": None, "reason": "not_x86"})


@unittest.skipUnless(nb.is_x86() and nb.find_compiler() and sys.platform.startswith("linux"),
                     "needs x86 Linux with a C compiler")
class RealBuild(unittest.TestCase):
    def test_builds_once_probes_and_counts_mflop(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = {"XDG_CACHE_HOME": tmp}
            first = nb.prepare(env=env)
            self.assertIsNotNone(first["program"], first)
            self.assertIn("scalar", first["modes"])
            mtime = os.stat(first["program"]).st_mtime_ns
            again = nb.prepare(env=env)
            self.assertEqual(again["program"], first["program"])
            self.assertEqual(os.stat(again["program"]).st_mtime_ns, mtime, "built only once")
            self.assertEqual(os.stat(first["program"]).st_mode & 0o777, 0o700)
            for mode in first["modes"]:
                counter = os.path.join(tmp, f"count-{mode}")
                proc = subprocess.Popen([first["program"], mode, counter], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    deadline = time.monotonic() + 10
                    value = 0
                    while time.monotonic() < deadline and value == 0:
                        time.sleep(0.1)
                        if os.path.exists(counter):
                            with open(counter, "rb") as fh:
                                raw = fh.read(8)
                            value = struct.unpack("<Q", raw)[0] if len(raw) == 8 else 0
                    self.assertGreater(value, 0, mode)
                finally:
                    proc.terminate()
                    proc.wait(timeout=5)
            # a mode the CPU cannot run is refused, not faked
            res = subprocess.run([first["program"], "sse9", os.path.join(tmp, "x")], check=False)
            self.assertEqual(res.returncode, 2)


if __name__ == "__main__":
    unittest.main()
