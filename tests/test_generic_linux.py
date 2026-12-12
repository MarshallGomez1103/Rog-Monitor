"""Linux de otros fabricantes y distros: NVMe con multipath nativo (Fedora), discos
SATA con drivetemp y CPU sin coretemp/k10temp (zona térmica o SoC ARM)."""

import os
import tempfile
import unittest
from pathlib import Path

from rog_monitor import cpu, sysinfo


def write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class FakeSysfs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.sys = self.root / "sys"
        self.devices = self.root / "devices"

    def reader(self, chips):
        rd = object.__new__(sysinfo.SysReader)
        rd.sys = str(self.sys)
        rd.nvme_devs = chips.get("nvme", [])
        rd.drivetemp_devs = chips.get("drivetemp", [])
        return rd

    def nvme_hwmon(self, hw: str, ctrl: str, millic: int) -> Path:
        dev = self.root / "hwmon" / hw
        ctrl_dir = self.devices / ctrl
        ctrl_dir.mkdir(parents=True, exist_ok=True)
        write(dev / "name", "nvme\n")
        write(dev / "temp1_label", "Composite\n")
        write(dev / "temp1_input", f"{millic}\n")
        os.symlink(ctrl_dir, dev / "device")
        return dev

    def block(self, name: str, device_target: str | None = None, multipath=()):
        base = self.sys / "block" / name
        base.mkdir(parents=True, exist_ok=True)
        if device_target:
            target = self.devices / device_target
            target.mkdir(parents=True, exist_ok=True)
            os.symlink(target, base / "device")
        for entry in multipath:
            (base / "multipath" / entry).mkdir(parents=True)


class NvmeMapping(FakeSysfs):
    def test_multipath_nvme0n1_cuelga_de_nvme1(self):
        """Fedora con nvme_core.multipath=Y: el nombre del namespace no coincide
        con el controlador y antes solo salía la temperatura de un disco."""
        hw = [self.nvme_hwmon("hwmon2", "nvme0", 39000), self.nvme_hwmon("hwmon3", "nvme1", 51000)]
        self.block("nvme0n1", multipath=["nvme0c1n1"])
        self.block("nvme1n1", multipath=["nvme1c0n1"])
        rd = self.reader({"nvme": hw})
        temps = rd._nvme_temp_by_ctrl()
        self.assertEqual(temps, {"nvme0": 39.0, "nvme1": 51.0})
        self.assertEqual(rd._temp_for("nvme0n1", temps), 51.0)
        self.assertEqual(rd._temp_for("nvme1n1", temps), 39.0)

    def test_sin_multipath_usa_el_enlace_device(self):
        hw = [self.nvme_hwmon("hwmon2", "nvme0", 44000)]
        self.block("nvme0n1", device_target="nvme0")
        rd = self.reader({"nvme": hw})
        self.assertEqual(rd._temp_for("nvme0n1", rd._nvme_temp_by_ctrl()), 44.0)

    def test_solo_el_nombre_como_ultima_opcion(self):
        hw = [self.nvme_hwmon("hwmon2", "nvme2", 47000)]
        rd = self.reader({"nvme": hw})
        self.assertEqual(rd._temp_for("nvme2n1", rd._nvme_temp_by_ctrl()), 47.0)
        self.assertIsNone(rd._temp_for("nvme5n1", rd._nvme_temp_by_ctrl()))

    def test_sata_con_drivetemp(self):
        dev = self.root / "hwmon" / "hwmon5"
        scsi = self.devices / "0:0:0:0"
        (scsi / "block" / "sda").mkdir(parents=True)
        write(dev / "name", "drivetemp\n")
        write(dev / "temp1_input", "36000\n")
        os.symlink(scsi, dev / "device")
        rd = self.reader({"drivetemp": [dev]})
        temps = rd._nvme_temp_by_ctrl()
        self.assertEqual(temps, {"sda": 36.0})
        self.assertEqual(rd._temp_for("sda", temps), 36.0)
        self.assertIsNone(rd._temp_for("sdb", temps))

    def test_sensor_ilegible_no_rompe(self):
        dev = self.root / "hwmon" / "hwmon6"
        write(dev / "name", "drivetemp\n")
        write(dev / "temp1_input", "36000\n")  # sin enlace device
        rd = self.reader({"drivetemp": [dev]})
        self.assertEqual(rd._nvme_temp_by_ctrl(), {})


class CpuFallback(FakeSysfs):
    def chip(self, name, labels):
        dev = self.root / "hwmon" / name
        write(dev / "name", f"{name}\n")
        for i, (label, millic) in enumerate(labels, 1):
            write(dev / f"temp{i}_input", f"{millic}\n")
            if label:
                write(dev / f"temp{i}_label", f"{label}\n")
        return dev

    def test_zonas_de_respaldo(self):
        for name in ("x86_pkg_temp", "cpu_thermal", "soc_thermal"):
            with self.subTest(name=name):
                dev = self.chip(name, [(None, 58000)])
                rd = cpu.CpuReader({name: [dev]}, stat_path=str(self.root / "nostat"))
                out = rd.read()
                self.assertEqual(out["package"], 58.0)
                self.assertEqual(out["cores"], [58.0])

    def test_coretemp_gana_al_respaldo(self):
        core = self.chip("coretemp", [("Package id 0", 70000), ("Core 0", 65000)])
        zone = self.chip("x86_pkg_temp", [(None, 10000)])
        rd = cpu.CpuReader({"coretemp": [core], "x86_pkg_temp": [zone]},
                           stat_path=str(self.root / "nostat"))
        self.assertEqual(rd.read()["package"], 70.0)


class RealFilesystems(unittest.TestCase):
    def test_sistemas_de_archivos_de_otras_distros(self):
        for fs in ("btrfs", "xfs", "ext4", "bcachefs", "f2fs", "ntfs3", "fuseblk"):
            self.assertIn(fs, sysinfo.SysReader.REAL_FS, fs)


if __name__ == "__main__":
    unittest.main()
