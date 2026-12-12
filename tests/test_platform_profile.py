"""platform_profile genérico (cualquier OEM) y RAPL en AMD, sobre sysfs falso y solo lectura."""

import tempfile
import unittest
from pathlib import Path

from rog_monitor import platform_profile
from rog_monitor.platform_profile import PlatformProfileReader

try:
    from tests.test_power_fake_sysfs import FakeSysfsCase
except ModuleNotFoundError:
    from test_power_fake_sysfs import FakeSysfsCase
from rog_monitor import power


class GenericProfile(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def put(self, rel, content=""):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def test_lenovo_style_profile_without_asus(self):
        self.put("sys/firmware/acpi/platform_profile", "balanced\n")
        self.put("sys/firmware/acpi/platform_profile_choices", "low-power balanced performance\n")
        self.put("sys/class/platform-profile/platform-profile-0/name", "lenovo-wmi-gamezone\n")
        info = platform_profile.read(self.root)
        self.assertEqual(info, {"available": True, "current": "balanced",
                                "choices": ["low-power", "balanced", "performance"],
                                "providers": ["lenovo-wmi-gamezone"], "asus_wmi": False,
                                "source": "/sys/firmware/acpi/platform_profile", "writable": False})

    def test_asus_detected_by_platform_device_module_or_provider(self):
        self.put("sys/firmware/acpi/platform_profile", "quiet\n")
        self.assertFalse(platform_profile.read(self.root)["asus_wmi"])
        self.put("sys/class/platform-profile/platform-profile-0/name", "asus-wmi\n")
        self.assertTrue(platform_profile.read(self.root)["asus_wmi"])
        (self.root / "sys/devices/platform/asus-nb-wmi").mkdir(parents=True)
        self.assertTrue(platform_profile.read(self.root)["asus_wmi"])

    def test_missing_and_garbage_values(self):
        info = platform_profile.read(self.root)
        self.assertFalse(info["available"])
        self.assertIsNone(info["current"])
        self.assertIsNone(info["source"])
        self.assertEqual(info["choices"], [])
        self.put("sys/firmware/acpi/platform_profile", "<script>\n")
        self.put("sys/firmware/acpi/platform_profile_choices", "quiet $(x) balanced\n")
        info = platform_profile.read(self.root)
        self.assertIsNone(info["current"])
        self.assertEqual(info["choices"], ["quiet", "balanced"])

    def test_reader_caches_and_returns_copies(self):
        now = [10.0]
        self.put("sys/firmware/acpi/platform_profile", "quiet\n")
        reader = PlatformProfileReader(self.root, ttl=5, clock=lambda: now[0])
        first = reader.read()
        first["choices"].append("mutated")
        self.put("sys/firmware/acpi/platform_profile", "performance\n")
        now[0] += 4
        self.assertEqual(reader.read()["current"], "quiet")
        self.assertEqual(reader.read()["choices"], [])
        now[0] += 2
        self.assertEqual(reader.read()["current"], "performance")


class AmdRapl(FakeSysfsCase):
    """AMD Zen: intel_rapl_msr registra la zona como intel-rapl:0; amd-rapl:0 también vale."""

    def test_amd_package_zone_under_intel_rapl_name(self):
        self.put("sys/class/powercap/intel-rapl:0/name", "package-0\n")
        self.put("sys/class/powercap/intel-rapl:0/energy_uj", "123\n")
        self.assertTrue(power.RaplReader().available)

    def test_amd_rapl_spelling(self):
        self.put("sys/class/powercap/amd-rapl:0/name", "package-0\n")
        self.put("sys/class/powercap/amd-rapl:0/energy_uj", "123\n")
        self.put("sys/class/powercap/amd-rapl:0/max_energy_range_uj", "65532610987\n")
        reader = power.RaplReader()
        self.assertTrue(reader.available)
        self.assertEqual(reader.max_range, 65532610987)


if __name__ == "__main__":
    unittest.main()
