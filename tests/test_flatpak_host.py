"""flatpak_host: the opt-in bridge from the Flatpak sandbox to the host."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import flatpak_host as fh

INFO_ON = """[Application]
name=io.github.marshallgomez1103.RogMonitor

[Context]
shared=ipc;

[Session Bus Policy]
org.freedesktop.Notifications=talk
org.freedesktop.Flatpak=talk
"""
INFO_OFF = INFO_ON.replace("org.freedesktop.Flatpak=talk\n", "")


def info_file(tmp, text):
    p = Path(tmp) / "flatpak-info"
    p.write_text(text)
    return p


class Detection(unittest.TestCase):
    def test_on_only_inside_a_flatpak_with_the_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            on, off = info_file(tmp, INFO_ON), Path(tmp) / "off"
            off.write_text(INFO_OFF)
            self.assertTrue(fh.bridge_enabled({"FLATPAK_ID": "x"}, on))
            self.assertFalse(fh.bridge_enabled({"FLATPAK_ID": "x"}, off))
            self.assertFalse(fh.bridge_enabled({}, on), "not in a Flatpak")
            self.assertFalse(fh.bridge_enabled({"FLATPAK_ID": "x"}, Path(tmp) / "missing"))

    def test_see_is_not_enough(self):
        with tempfile.TemporaryDirectory() as tmp:
            see = info_file(tmp, INFO_ON.replace("Flatpak=talk", "Flatpak=see"))
            self.assertFalse(fh.bridge_enabled({"FLATPAK_ID": "x"}, see))

    def test_garbage_info_is_off(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertFalse(fh.bridge_enabled({"FLATPAK_ID": "x"}, info_file(tmp, "not an ini [")))


class Argv(unittest.TestCase):
    def test_prefix_only_with_the_bridge(self):
        self.assertEqual(fh.host_argv(["/usr/bin/pkexec", "/x", 5], bridge=True),
                         ["/usr/bin/flatpak-spawn", "--host", "/usr/bin/pkexec", "/x", "5"])
        self.assertEqual(fh.host_argv(["busctl", "--system"], bridge=False), ["busctl", "--system"])

    def test_default_follows_the_process(self):
        with mock.patch.object(fh, "enabled", return_value=False):
            self.assertEqual(fh.host_argv(["a"]), ["a"])
        with mock.patch.object(fh, "enabled", return_value=True):
            self.assertEqual(fh.host_argv(["a"])[:2], [fh.SPAWN, "--host"])


class FakeRun:
    def __init__(self, answers):
        self.answers, self.calls = answers, []

    def __call__(self, argv, **kw):
        self.calls.append(argv)
        rc, out = self.answers.get(tuple(argv[2:]), (1, ""))
        return subprocess.CompletedProcess(argv, rc, out, "")


class HostFiles(unittest.TestCase):
    LIB = "/usr/local/libexec/rog-monitor"

    def test_reads_stats_and_tests_on_the_host(self):
        run = FakeRun({
            ("/usr/bin/test", "-f", f"{self.LIB}/rog-ctl.sh"): (0, ""),
            ("/usr/bin/cat", "--", f"{self.LIB}/VERSION"): (0, "24.0.0\n"),
            ("/usr/bin/stat", "-L", "-c", "%u %f", "--", self.LIB): (0, "0 41ed\n"),
        })
        hfs = fh.HostFS(run=run)
        self.assertTrue(hfs.is_file(f"{self.LIB}/rog-ctl.sh"))
        self.assertFalse(hfs.is_file(f"{self.LIB}/nope"))
        self.assertEqual(hfs.read_text(f"{self.LIB}/VERSION"), "24.0.0\n")
        st = hfs.stat(self.LIB)
        self.assertEqual((st.st_uid, st.st_mode & 0o7777), (0, 0o755))
        self.assertTrue(all(c[:2] == [fh.SPAWN, "--host"] for c in run.calls))
        with self.assertRaises(OSError):
            hfs.read_text("/nope")
        with self.assertRaises(OSError):
            hfs.stat("/nope")

    def test_spawn_errors_become_oserror_or_false(self):
        def boom(*a, **k):
            raise FileNotFoundError("no flatpak-spawn")
        hfs = fh.HostFS(run=boom)
        self.assertFalse(hfs.is_file("/x"))
        with self.assertRaises(OSError):
            hfs.stat("/x")
        self.assertIsNone(fh.host_which("busctl", run=boom))

    def test_host_which(self):
        run = FakeRun({("/bin/sh", "-c", 'command -v -- "$1"', "sh", "busctl"): (0, "/usr/bin/busctl\n")})
        self.assertEqual(fh.host_which("busctl", run=run), "/usr/bin/busctl")
        self.assertIsNone(fh.host_which("supergfxctl", run=run))


class HelperCheckOnTheHost(unittest.TestCase):
    """power_control._helper_problem applies the root-owned rule to the HOST copy."""

    def test_root_owned_host_helper_passes_and_writable_one_fails(self):
        from rog_monitor import __version__, power_control as pc
        lib = Path("/usr/local/libexec/rog-monitor")
        script = lib / "apply-power-control.sh"

        def fs(dir_mode):
            run = FakeRun({
                ("/usr/bin/test", "-f", str(script)): (0, ""),
                ("/usr/bin/cat", "--", str(lib / "VERSION")): (0, f"{__version__}\n"),
                ("/usr/bin/stat", "-L", "-c", "%u %f", "--", str(lib)): (0, f"0 {dir_mode}\n"),
                ("/usr/bin/stat", "-L", "-c", "%u %f", "--", str(script)): (0, "0 81ed\n"),
            })
            return fh.HostFS(run=run)

        self.assertIsNone(pc._helper_problem(script, lib, fs=fs("41ed")))
        bad = pc._helper_problem(script, lib, fs=fs("41ff"))  # 0777 directory
        self.assertFalse(bad["ok"])


if __name__ == "__main__":
    unittest.main()
