"""disk_reveal: shows an item of the scanned folder in the file manager, and nothing else."""
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

from rog_monitor import disk_reveal as dr


class CheckTarget(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.file = os.path.join(self.root, "a", "b.txt")
        os.makedirs(os.path.dirname(self.file))
        open(self.file, "w").close()

    def tearDown(self):
        self.tmp.cleanup()

    def test_inside_the_scan_and_the_root_itself(self):
        self.assertEqual(dr.check_target(self.file, self.root), self.file)
        self.assertEqual(dr.check_target(self.root, self.root), self.root)
        self.assertEqual(dr.check_target(self.file, self.root + "/"), self.file)

    def test_refusals(self):
        cases = {
            "": "invalid_path", "relative/x": "invalid_path", self.root + "/a/../a/b.txt": "invalid_path",
            self.root + "/a//b.txt": "invalid_path", "/x\0y": "invalid_path", "/" + "x" * 5000: "invalid_path",
            os.path.dirname(self.root): "outside_scan", self.root + "-other/x": "outside_scan",
            os.path.join(self.root, "nope"): "missing",
        }
        for path, reason in cases.items():
            with self.subTest(path=path[:40]), self.assertRaises(dr.RevealError) as cm:
                dr.check_target(path, self.root)
            self.assertEqual(cm.exception.reason, reason)
        with self.assertRaises(dr.RevealError) as cm:
            dr.check_target(self.file, None)
        self.assertEqual(cm.exception.reason, "no_scan")


@mock.patch.object(dr, "IS_WINDOWS", False)
@mock.patch.object(dr, "IS_MAC", False)
class LinuxReveal(unittest.TestCase):
    def test_filemanager1_selects_the_item_with_an_encoded_uri(self):
        calls = []

        def run(argv, **kw):
            calls.append(argv)
            return subprocess.CompletedProcess(argv, 0)
        spawn = mock.Mock()
        out = dr.reveal("/home/me/it's a file.txt", which=lambda n: "/usr/bin/" + n, run=run, spawn=spawn)
        self.assertEqual(out, {"ok": True, "method": "filemanager1"})
        argv = calls[0]
        self.assertEqual(argv[-2], "['file:///home/me/it%27s%20a%20file.txt']")
        self.assertIn("org.freedesktop.FileManager1.ShowItems", argv)
        spawn.assert_not_called()

    def test_falls_back_to_xdg_open_on_the_folder(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, "x.bin")
            open(f, "w").close()
            spawn = mock.Mock(return_value=True)
            run = mock.Mock(return_value=subprocess.CompletedProcess([], 1))
            out = dr.reveal(f, which=lambda n: "/usr/bin/" + n, run=run, spawn=spawn)
            self.assertEqual(out, {"ok": True, "method": "xdg-open"})
            spawn.assert_called_once_with(["/usr/bin/xdg-open", d])
            spawn.reset_mock()
            dr.reveal(d, which=lambda n: None if n == "gdbus" else "/usr/bin/" + n, run=run, spawn=spawn)
            spawn.assert_called_once_with(["/usr/bin/xdg-open", d])

    def test_no_opener(self):
        self.assertEqual(dr.reveal("/x", which=lambda n: None, spawn=mock.Mock()),
                         {"ok": False, "reason": "no_opener"})


class Platforms(unittest.TestCase):
    def test_macos_and_windows_select_the_item(self):
        spawn = mock.Mock(return_value=True)
        with mock.patch.object(dr, "IS_MAC", True), mock.patch.object(dr, "IS_WINDOWS", False):
            self.assertEqual(dr.reveal("/Users/me/a", spawn=spawn)["method"], "finder")
        spawn.assert_called_with(["/usr/bin/open", "-R", "/Users/me/a"])
        with mock.patch.object(dr, "IS_WINDOWS", True):
            self.assertEqual(dr.reveal("C:\\a", spawn=spawn)["method"], "explorer")
        spawn.assert_called_with(["explorer.exe", "/select,", "C:\\a"])


class Main(unittest.TestCase):
    def test_one_json_line_and_exit_zero(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(dr.main(["--root", "/nonexistent-root", "--path", "/elsewhere"]), 0)
        self.assertEqual(json.loads(buf.getvalue()), {"ok": False, "reason": "outside_scan"})


if __name__ == "__main__":
    unittest.main()
