"""Portable build (scripts/build-portable.py): the package must work from inside a zip file.

The full build needs pip and the network, so CI builds and runs the real .pyz; here the
package alone is zipped and imported from the zip in a child Python.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
PKG = REPO / "src" / "rog_monitor"

PROBE = """
import json, sys
import rog_monitor
from rog_monitor import power_control, tui_update
print(json.dumps({
    "portable": rog_monitor.PORTABLE,
    "version": rog_monitor.__version__,
    "devices": len(power_control._load_db().get("devices", [])),
    "checkout": tui_update.is_checkout(),
    "file": rog_monitor.__file__,
}))
"""


def zip_package(dest: Path, with_version: bool = True) -> Path:
    with zipfile.ZipFile(dest, "w") as z:
        for path in PKG.rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                z.write(path, Path("rog_monitor") / path.relative_to(PKG))
        if with_version:
            z.write(REPO / "VERSION", "rog_monitor/VERSION")
    return dest


def probe(zip_path: Path, cwd: Path) -> dict:
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env["PYTHONPATH"] = str(zip_path)
    out = subprocess.run([sys.executable, "-s", "-c", PROBE], cwd=cwd, env=env,
                         capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout.strip().splitlines()[-1])


class FromAZip(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_package_reads_its_files_from_the_zip(self):
        info = probe(zip_package(self.dir / "app.pyz"), self.dir)
        self.assertIn("app.pyz", info["file"])
        self.assertTrue(info["portable"])
        self.assertEqual(info["version"], (REPO / "VERSION").read_text(encoding="utf-8").strip())
        expected = len(json.loads((PKG / "device_profiles.json").read_text(encoding="utf-8"))["devices"])
        self.assertGreater(expected, 0)
        self.assertEqual(info["devices"], expected)

    def test_never_offers_to_update_even_inside_a_clone(self):
        (self.dir / ".git").mkdir()  # the .pyz dropped into a git clone
        info = probe(zip_package(self.dir / "app.pyz"), self.dir)
        self.assertFalse(info["checkout"])

    def test_missing_version_falls_back(self):
        info = probe(zip_package(self.dir / "app.pyz", with_version=False), self.dir)
        self.assertEqual(info["version"], "0.0.0-dev")

    def test_a_normal_checkout_is_not_portable(self):
        import rog_monitor
        self.assertFalse(rog_monitor.PORTABLE)


class BuildScript(unittest.TestCase):
    def test_build_script_is_importable_and_documents_usage(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("build_portable", REPO / "scripts" / "build-portable.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertIn("rog-monitor.pyz", mod.__doc__)
        self.assertIn("from rog_monitor.cli import main", mod.MAIN)


if __name__ == "__main__":
    unittest.main()
