"""Inventario de drivers sobre árboles /sys falsos: nada toca el host ni ejecuta herramientas reales."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import drivers
from rog_monitor.drivers import (DriverInventory, distro_family, matching_packages, parse_package_list,
                                 parse_pci_ids, update_command)

PCI_IDS = """# fixture pci.ids
10de  NVIDIA Corporation
\t2520  GA106M [GeForce RTX 3060 Mobile / Max-Q]
\t\t1043 1e11  subsystem line ignored
8086  Intel Corporation
\t51f0  Alder Lake-P PCH CNVi WiFi
\t7a24  Fixture SMBus
1002  Advanced Micro Devices, Inc. [AMD/ATI]
\t1681  Rembrandt [Radeon 680M]
C 00  Unclassified device
\t00  Non-VGA unclassified device
"""

PACMAN = "linux 6.12.1.arch1-1\nlinux-firmware 20241210-1\nmesa 1:24.3.1-1\nnvidia-utils 560.35.03-5\n" \
         "nvidia-open 560.35.03-5\nasusctl 6.0.12-1\nbad;name 1\n"
NV_PROC = ("NVRM version: NVIDIA UNIX Open Kernel Module for x86_64  560.35.03  Release Build  "
           "(dvs-builder@U16)  Wed Aug 21\nGCC version:  gcc version 14.2.1\n")


class FakeTree:
    def __init__(self, root: Path):
        self.root = root

    def put(self, rel, content=""):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def mkdir(self, rel):
        path = self.root / rel
        path.mkdir(parents=True, exist_ok=True)
        return path

    def link(self, rel, target):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(target, path)

    def pci(self, slot, vendor, device, klass, driver=None, module=None, runtime="active"):
        base = f"sys/bus/pci/devices/{slot}"
        self.put(base + "/vendor", f"0x{vendor}\n")
        self.put(base + "/device", f"0x{device}\n")
        self.put(base + "/class", f"0x{klass}\n")
        self.put(base + "/power/runtime_status", runtime + "\n")
        if driver:
            drv = self.mkdir(f"sys/bus/pci/drivers/{driver}")
            if module:
                self.mkdir(f"sys/module/{module}")
                os.symlink(self.root / f"sys/module/{module}", drv / "module")
            os.symlink(drv, self.root / base / "driver")
        return self.root / base


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tree = FakeTree(self.root)
        self.calls = []
        self.outputs = {"pacman": (0, PACMAN)}
        self.tools = {"pacman", "ethtool"}

        def runner(argv, **kw):
            self.calls.append(argv)
            name = os.path.basename(argv[0])
            if name == "ethtool":
                return subprocess.CompletedProcess(argv, 0, stdout="driver: iwlwifi\nversion: 6.12.1-arch1-1\n"
                                                   "firmware-version: 89.202a2f7b.0 so-a0-gf-a0-89.uc\n", stderr="")
            code, out = self.outputs.get(name, (1, ""))
            return subprocess.CompletedProcess(argv, code, stdout=out, stderr="")

        self.runner = runner
        self.clock = [100.0]

    def inventory(self, **kw):
        return DriverInventory(self.root, runner=self.runner,
                               which=lambda name: f"/fake/bin/{name}" if name in self.tools else None,
                               clock=lambda: self.clock[0], **kw)

    def arch_laptop(self):
        t = self.tree
        t.put("etc/os-release", 'NAME="Arch Linux"\nPRETTY_NAME="Arch Linux"\nID=arch\n')
        t.put("proc/sys/kernel/osrelease", "6.12.1-arch1-1\n")
        t.mkdir("usr/lib/modules/6.12.1-arch1-1")
        t.put("usr/share/hwdata/pci.ids", PCI_IDS)
        t.pci("0000:01:00.0", "10de", "2520", "030000", "nvidia", "nvidia")
        t.put("sys/module/nvidia/version", "560.35.03\n")
        t.put("proc/driver/nvidia/version", NV_PROC)
        t.put("usr/lib/libnvidia-ml.so.560.35.03", "")
        t.put("usr/lib/libnvidia-ml.so.1", "")
        t.pci("0000:05:00.0", "1002", "1681", "030400", "amdgpu", "amdgpu")
        wifi = t.pci("0000:00:14.3", "8086", "51f0", "028000", "iwlwifi", "iwlwifi")
        t.mkdir("sys/class/net/wlan0/wireless")
        os.symlink(wifi, self.root / "sys/class/net/wlan0/device")
        t.mkdir("sys/class/net/lo")  # virtual: no device link
        t.pci("0000:00:1f.4", "8086", "7a24", "0c0500", "i801_smbus", "i2c_i801")
        t.pci("0000:00:1f.5", "8086", "ffff", "0c8000")  # sin driver ni nombre en pci.ids
        usb = t.mkdir("sys/devices/pci0000:00/usb1/1-14")
        t.put("sys/devices/pci0000:00/usb1/1-14/idVendor", "8087\n")
        t.put("sys/devices/pci0000:00/usb1/1-14/idProduct", "0033\n")
        t.put("sys/devices/pci0000:00/usb1/1-14/product", "AX211 Bluetooth\n")
        iface = t.mkdir("sys/devices/pci0000:00/usb1/1-14/1-14:1.0")
        t.mkdir("sys/bus/usb/drivers/btusb")
        t.mkdir("sys/module/btusb")
        os.symlink(self.root / "sys/module/btusb", self.root / "sys/bus/usb/drivers/btusb/module")
        os.symlink(self.root / "sys/bus/usb/drivers/btusb", iface / "driver")
        t.mkdir("sys/class/bluetooth/hci0")
        os.symlink(iface, self.root / "sys/class/bluetooth/hci0/device")
        t.mkdir("sys/module/asus_nb_wmi")
        t.mkdir("sys/module/asus_wmi")
        t.mkdir("sys/devices/platform/asus-nb-wmi")
        self.assertTrue(usb.is_dir())


class Parsers(unittest.TestCase):
    def test_pci_ids_only_wanted_and_vendor_fallback(self):
        names = parse_pci_ids(PCI_IDS, {("10de", "2520"), ("8086", "ffff"), ("abcd", "0001")})
        self.assertEqual(names[("10de", "2520")], ("NVIDIA Corporation", "GA106M [GeForce RTX 3060 Mobile / Max-Q]"))
        self.assertEqual(names[("8086", "ffff")], ("Intel Corporation", None))
        self.assertNotIn(("abcd", "0001"), names)

    def test_distro_families(self):
        root = Path("/nonexistent-root")
        cases = [({"ID": "arch"}, "arch"), ({"ID": "omarchy", "ID_LIKE": "arch"}, "arch"),
                 ({"ID": "cachyos", "ID_LIKE": "arch"}, "arch"), ({"ID": "fedora"}, "fedora"),
                 ({"ID": "ubuntu", "ID_LIKE": "debian"}, "debian"), ({"ID": "pop", "ID_LIKE": "ubuntu debian"}, "debian"),
                 ({"ID": "opensuse-tumbleweed", "ID_LIKE": "opensuse suse"}, "opensuse"),
                 ({"ID": "opensuse-slowroll"}, "opensuse"), ({"ID": "gentoo"}, None), ({}, None)]
        for osr, family in cases:
            self.assertEqual(distro_family(osr, root), family, osr)

    def test_fedora_atomic_needs_ostree_marker(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "run").mkdir()
            (Path(d) / "run/ostree-booted").write_text("")
            self.assertEqual(distro_family({"ID": "bazzite", "ID_LIKE": "fedora"}, Path(d)), "fedora-atomic")
            self.assertEqual(distro_family({"ID": "arch"}, Path(d)), "arch")

    def test_package_lists_drop_unsafe_names(self):
        self.assertEqual(parse_package_list("arch", PACMAN)["mesa"], "1:24.3.1-1")
        self.assertNotIn("bad;name", parse_package_list("arch", PACMAN))
        deb = "ii \tnvidia-driver-550\t550.120-0ubuntu1\nrc \tnvidia-driver-535\t535.1\nii \tlibgl1-mesa-dri\t24.0.9\n"
        pkgs = parse_package_list("debian", deb)
        self.assertEqual(set(pkgs), {"nvidia-driver-550", "libgl1-mesa-dri"})
        self.assertEqual(parse_package_list("fedora", "kernel 6.11.4-301.fc41\n"), {"kernel": "6.11.4-301.fc41"})

    def test_update_commands_per_family(self):
        self.assertEqual(update_command("arch", ["nvidia-utils", "nvidia-utils"]), "sudo pacman -Syu nvidia-utils")
        self.assertEqual(update_command("fedora", ["akmod-nvidia"]), "sudo dnf upgrade --refresh akmod-nvidia")
        self.assertEqual(update_command("fedora-atomic", ["kernel"]), "rpm-ostree upgrade")
        self.assertEqual(update_command("debian", ["linux-firmware"]),
                         "sudo apt update && sudo apt install --only-upgrade linux-firmware")
        self.assertEqual(update_command("debian", []), "sudo apt update && sudo apt upgrade")
        self.assertEqual(update_command("opensuse", ["Mesa"]), "sudo zypper refresh && sudo zypper update Mesa")
        self.assertIsNone(update_command(None, ["x"]))
        self.assertEqual(update_command("arch", ["ok", "rm -rf /", "$(x)", ";"]), "sudo pacman -Syu ok")

    def test_matching_packages_globs_and_limit(self):
        pkgs = {f"nvidia-driver-{n}": "1" for n in (535, 545, 550, 560)}
        found = matching_packages("debian", "nvidia", pkgs)
        self.assertEqual(len(found), 3)
        self.assertEqual(matching_packages(None, "nvidia", pkgs), [])


class Inventory(Base):
    def test_arch_laptop_full_inventory(self):
        self.arch_laptop()
        inv = self.inventory().read()
        json.dumps(inv, allow_nan=False)
        self.assertEqual(inv["distro"]["family"], "arch")
        self.assertEqual(inv["distro"]["package_manager"], "pacman")
        self.assertEqual(inv["kernel"]["status"], "unchecked")
        self.assertEqual(inv["kernel"]["update"], "sudo pacman -Syu linux")
        by_slot = {d["slot"]: d for d in inv["drivers"]}
        nv = by_slot["0000:01:00.0"]
        self.assertEqual((nv["category"], nv["driver"], nv["version"], nv["userspace"]),
                         ("gpu", "nvidia", "560.35.03", "560.35.03"))
        self.assertEqual(nv["version_source"], "/proc/driver/nvidia/version")
        self.assertEqual(nv["userspace_source"], "libnvidia-ml")
        self.assertEqual(nv["status"], "consistent")
        self.assertEqual(nv["update"], "sudo pacman -Syu nvidia-utils nvidia-open")
        self.assertIn("GeForce RTX 3060", nv["device"])
        amd = by_slot["0000:05:00.0"]
        self.assertEqual((amd["driver"], amd["version"], amd["version_source"]), ("amdgpu", "6.12.1-arch1-1", "in-kernel"))
        self.assertEqual(amd["userspace"], "Mesa 1:24.3.1-1")
        self.assertEqual(amd["update"], "sudo pacman -Syu mesa linux linux-firmware")
        wifi = by_slot["0000:00:14.3"]
        self.assertEqual((wifi["category"], wifi["iface"], wifi["firmware"]),
                         ("wifi", "wlan0", "89.202a2f7b.0 so-a0-gf-a0-89.uc"))
        self.assertEqual(wifi["update"], "sudo pacman -Syu linux linux-firmware")
        bt = by_slot["hci0"]
        self.assertEqual((bt["category"], bt["driver"], bt["device"], bt["firmware"]),
                         ("bluetooth", "btusb", "AX211 Bluetooth", None))
        self.assertEqual(by_slot["0000:00:1f.4"]["category"], "smbus")
        self.assertEqual(by_slot["0000:00:1f.4"]["module"], "i2c_i801")
        orphan = by_slot["0000:00:1f.5"]
        self.assertEqual((orphan["status"], orphan["device"]), ("no_driver", "Intel Corporation"))
        self.assertEqual([d["category"] for d in inv["drivers"]][:3], ["gpu", "gpu", "wifi"])
        self.assertEqual(inv["asus"]["asusd"], "6.0.12-1")
        self.assertTrue(inv["asus"]["asus_nb_wmi"] and inv["asus"]["asus_wmi"] and inv["asus"]["platform_device"])
        self.assertEqual(inv["asus"]["update"], "sudo pacman -Syu asusctl")
        self.assertEqual(inv["mesa"], {"version": "1:24.3.1-1", "source": "pacman"})
        self.assertEqual(inv["pci_ids"], "/usr/share/hwdata/pci.ids")
        # nvidia-smi no hace falta: la versión de usuario sale del nombre de la librería.
        self.assertFalse(any("nvidia-smi" in c[0] for c in self.calls))

    def test_nvidia_mismatch_is_the_only_outdated_gpu_flag(self):
        self.arch_laptop()
        (self.root / "usr/lib/libnvidia-ml.so.560.35.03").rename(self.root / "usr/lib/libnvidia-ml.so.565.77")
        nv = next(d for d in self.inventory().read()["drivers"] if d["driver"] == "nvidia")
        self.assertEqual((nv["status"], nv["reason_code"]), ("outdated", "nvidia_mismatch"))
        self.assertEqual(nv["userspace"], "565.77")

    def test_two_library_versions_are_not_compared(self):
        self.arch_laptop()
        self.tree.put("usr/lib64/libnvidia-ml.so.550.1", "")
        nv = next(d for d in self.inventory().read()["drivers"] if d["driver"] == "nvidia")
        self.assertEqual(nv["status"], "unchecked")

    def test_nvidia_smi_only_when_every_dgpu_function_is_active(self):
        self.arch_laptop()
        (self.root / "usr/lib/libnvidia-ml.so.560.35.03").unlink()
        self.tools.add("nvidia-smi")
        self.outputs["nvidia-smi"] = (0, "560.35.03\n")
        (self.root / "sys/bus/pci/devices/0000:01:00.0/power/runtime_status").write_text("suspended\n")
        nv = next(d for d in self.inventory().read()["drivers"] if d["driver"] == "nvidia")
        self.assertIsNone(nv["userspace"])
        self.assertEqual(nv["status"], "unchecked")
        self.assertFalse(any("nvidia-smi" in c[0] for c in self.calls))
        (self.root / "sys/bus/pci/devices/0000:01:00.0/power/runtime_status").write_text("active\n")
        nv = next(d for d in self.inventory().read(force=True)["drivers"] if d["driver"] == "nvidia")
        self.assertEqual((nv["userspace"], nv["userspace_source"], nv["status"]), ("560.35.03", "nvidia-smi", "consistent"))

    def test_kernel_reboot_pending_only_with_other_kernels_installed(self):
        self.arch_laptop()
        modules = self.root / "usr/lib/modules"
        (modules / "6.12.1-arch1-1").rename(modules / "6.12.4-arch1-1")
        kernel = self.inventory().read()["kernel"]
        self.assertEqual((kernel["status"], kernel["reason_code"], kernel["modules_dir"]),
                         ("outdated", "kernel_modules_missing", False))
        self.assertEqual(kernel["installed"], ["6.12.4-arch1-1"])
        (modules / "6.12.4-arch1-1").rmdir()
        kernel = self.inventory().read()["kernel"]
        self.assertEqual((kernel["status"], kernel["modules_dir"]), ("unchecked", None))

    def test_ttl_cache_and_independent_copies(self):
        self.arch_laptop()
        inv = self.inventory(ttl=300)
        first = inv.read()
        first["drivers"].clear()
        n = len(self.calls)
        self.clock[0] += 299
        self.assertTrue(inv.read()["drivers"])
        self.assertEqual(len(self.calls), n)
        self.clock[0] += 2
        inv.read()
        self.assertGreater(len(self.calls), n)
        self.clock[0] -= 1000  # reloj hacia atrás: se relee
        inv.read()

    def test_empty_root_degrades_without_tools(self):
        self.tools = set()
        inv = self.inventory().read()
        self.assertEqual(inv["drivers"], [])
        self.assertIsNone(inv["distro"]["family"])
        self.assertIsNone(inv["kernel"]["release"])
        self.assertIsNone(inv["kernel"]["update"])
        self.assertFalse(inv["distro"]["packages_read"])
        self.assertIsNone(inv["pci_ids"])
        self.assertEqual(self.calls, [])

    def test_failing_package_tool_falls_back_to_full_upgrade(self):
        self.arch_laptop()
        self.outputs["pacman"] = (1, "")
        inv = self.inventory().read()
        self.assertEqual(inv["kernel"]["update"], "sudo pacman -Syu")
        self.assertIsNone(inv["mesa"]["version"])
        self.assertIsNone(inv["asus"]["update"])

    def test_tool_errors_and_oversized_output_are_ignored(self):
        self.arch_laptop()

        def boom(argv, **kw):
            raise subprocess.TimeoutExpired(argv, 1)
        self.runner = boom
        self.assertFalse(self.inventory().read()["distro"]["packages_read"])
        self.runner = lambda argv, **kw: subprocess.CompletedProcess(argv, 0, stdout="x" * (drivers._MAX_TOOL_OUTPUT + 1))
        self.assertFalse(self.inventory().read()["distro"]["packages_read"])

    def test_debian_and_fedora_commands_use_installed_packages(self):
        t = self.tree
        t.put("etc/os-release", "ID=ubuntu\nID_LIKE=debian\nPRETTY_NAME=\"Ubuntu 24.04\"\n")
        t.pci("0000:01:00.0", "10de", "2520", "030000", "nvidia", "nvidia")
        self.tools = {"dpkg-query"}
        self.outputs["dpkg-query"] = (0, "ii \tnvidia-driver-550\t550.120\nii \tlinux-image-generic\t6.8.0.49\n")
        nv = self.inventory().read()["drivers"][0]
        self.assertEqual(nv["update"], "sudo apt update && sudo apt install --only-upgrade nvidia-driver-550")
        t.put("etc/os-release", "ID=fedora\n")
        self.tools = {"rpm"}
        self.outputs["rpm"] = (0, "akmod-nvidia 560.35.03-1.fc41\nkernel 6.11.4-301.fc41\n")
        nv = self.inventory().read()["drivers"][0]
        self.assertEqual(nv["update"], "sudo dnf upgrade --refresh akmod-nvidia")

    def test_ethtool_absent_or_na_firmware(self):
        self.arch_laptop()
        self.tools.discard("ethtool")
        wifi = next(d for d in self.inventory().read()["drivers"] if d["category"] == "wifi")
        self.assertIsNone(wifi["firmware"])

    def test_main_prints_json(self):
        fake = mock.Mock()
        fake.read.return_value = {"schema": 1}
        with mock.patch.object(drivers, "DriverInventory", return_value=fake), \
                mock.patch("builtins.print") as printed:
            self.assertEqual(drivers.main(["--json"]), 0)
        self.assertEqual(json.loads(printed.call_args[0][0]), {"schema": 1})


if __name__ == "__main__":
    unittest.main()
