"""Fault-injection tests for hwmon parsing, renumbering resilience, and live stream stress."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import cpu, gpu, hwmon

REPO_ROOT = Path(__file__).resolve().parent.parent
STRESS_SCRIPT = REPO_ROOT / "scripts" / "fault-injection-stress.py"


class HwmonFaultHardeningTests(unittest.TestCase):
    def test_temps_filters_implausible_and_corrupt_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            chip = Path(tmp) / "hwmon0"
            chip.mkdir()
            (chip / "name").write_text("coretemp\n", encoding="utf-8")
            # Plausible 105 C+ passes; NaN, negative absurd, and positive absurd are dropped
            files = {
                "temp1_label": "Package id 0\n",
                "temp1_input": "106500\n",
                "temp2_label": "Core 0\n",
                "temp2_input": "NaN\n",
                "temp3_label": "Core 1\n",
                "temp3_input": "-50000\n",
                "temp4_label": "Core 2\n",
                "temp4_input": "999999000\n",
            }
            for k, v in files.items():
                (chip / k).write_text(v, encoding="utf-8")

            parsed = hwmon.temps(chip)
            self.assertEqual(parsed, {"Package id 0": 106.5})

    def test_rog_sysfs_root_and_renumbered_hwmon_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            sysfs = Path(tmp) / "sysfs"
            hw0 = sysfs / "sys" / "class" / "hwmon" / "hwmon0"
            hw0.mkdir(parents=True)
            (hw0 / "name").write_text("coretemp\n", encoding="utf-8")
            (hw0 / "temp1_label").write_text("Package id 0\n", encoding="utf-8")
            (hw0 / "temp1_input").write_text("58000\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {"ROG_SYSFS_ROOT": str(sysfs)}):
                chips = hwmon.scan()
                rd = cpu.CpuReader(chips, stat_path=str(Path(tmp) / "missing_stat"))
                self.assertEqual(rd.read()["package"], 58.0)

                # Renumber hwmon0 -> hwmon4 and confirm automatic recovery
                hw4 = sysfs / "sys" / "class" / "hwmon" / "hwmon4"
                hw0.rename(hw4)
                (hw4 / "temp1_input").write_text("74000\n", encoding="utf-8")
                self.assertEqual(rd.read()["package"], 74.0)

                # Vanish completely -> None (null in JSON), then return
                (hw4 / "temp1_input").unlink()
                out_missing = rd.read()
                self.assertIsNone(out_missing["package"])
                self.assertIsNone(out_missing["avg"])

                (hw4 / "temp1_input").write_text("61000\n", encoding="utf-8")
                self.assertEqual(rd.read()["package"], 61.0)

    def test_amdgpu_renumbered_hwmon_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            sysfs = Path(tmp) / "sysfs"
            hw0 = sysfs / "sys" / "class" / "hwmon" / "hwmon0"
            hw0.mkdir(parents=True)
            (hw0 / "name").write_text("amdgpu\n", encoding="utf-8")
            (hw0 / "temp1_label").write_text("edge\n", encoding="utf-8")
            (hw0 / "temp1_input").write_text("54000\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {"ROG_SYSFS_ROOT": str(sysfs)}):
                chips = hwmon.scan()
                rd = gpu.GpuReader(chips, enabled=True)
                self.assertEqual(rd._read_amd()["temp"], 54.0)

                hw3 = sysfs / "sys" / "class" / "hwmon" / "hwmon3"
                hw0.rename(hw3)
                (hw3 / "temp1_input").write_text("69000\n", encoding="utf-8")
                self.assertEqual(rd._read_amd()["temp"], 69.0)


class FaultInjectionStressSmokeTest(unittest.TestCase):
    def test_fault_injection_stress_short_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "fault-report.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(STRESS_SCRIPT),
                    "--duration",
                    "14",
                    "--interval",
                    "0.25",
                    "--out",
                    str(report),
                ],
                cwd=str(REPO_ROOT),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=60,
            )
            self.assertEqual(
                proc.returncode,
                0,
                msg=f"stress script failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}",
            )
            self.assertTrue(report.is_file())


if __name__ == "__main__":
    unittest.main()
