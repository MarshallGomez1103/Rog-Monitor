"""`battery.voltage_v` in the snapshot.

Interface under test: the dict of `power.BatteryReader.read()` carries `voltage_v`,
the volts read from `voltage_now` (microvolts in sysfs), or None when that file is
missing or unreadable. The design voltage is never reported in its place. With no
battery, `read()` stays None.

All sysfs access goes to a temporary tree.
"""

import json
import unittest

from rog_monitor import power

try:  # `unittest discover -s tests` or `-m unittest tests.…`
    from test_power_fake_sysfs import FakeSysfsCase
    from test_sensors_list import build_app
except ImportError:  # pragma: no cover - depends on how tests are discovered
    from tests.test_power_fake_sysfs import FakeSysfsCase
    from tests.test_sensors_list import build_app


class BatteryVoltage(FakeSysfsCase):
    BAT = "sys/class/power_supply/BAT0"

    def bat(self, **attrs):
        for name, value in attrs.items():
            self.put(f"{self.BAT}/{name}", f"{value}\n")

    def read(self) -> dict:
        data = power.BatteryReader().read()
        self.assertIn("voltage_v", data)
        return data

    def assertVolts(self, data: dict, volts: float):
        self.assertIsInstance(data["voltage_v"], float)
        self.assertAlmostEqual(data["voltage_v"], volts, delta=0.005)

    def test_volts_from_voltage_now(self):
        self.bat(capacity=76, status="Discharging", power_now=18_500_000,
                 voltage_now=15_920_000)
        data = self.read()
        self.assertVolts(data, 15.92)
        self.assertEqual(data["watts"], 18.5)

    def test_volts_when_power_is_derived_from_current(self):
        self.bat(capacity=76, current_now=1_000_000, voltage_now=15_920_000)
        data = self.read()
        self.assertVolts(data, 15.92)
        self.assertEqual(data["watts"], 15.9)

    def test_charge_based_battery_reports_the_present_voltage_not_the_design_one(self):
        self.bat(capacity=50, charge_full=4_000_000, charge_full_design=5_000_000,
                 charge_now=2_000_000, voltage_min_design=15_480_000,
                 voltage_now=16_850_000)
        self.assertVolts(self.read(), 16.85)

    def test_each_read_follows_the_file(self):
        self.bat(capacity=50, voltage_now=15_920_000)
        reader = power.BatteryReader()
        self.assertAlmostEqual(reader.read().get("voltage_v", 0), 15.92, delta=0.005)
        self.bat(voltage_now=17_100_000)
        self.assertAlmostEqual(reader.read()["voltage_v"], 17.1, delta=0.005)

    def test_without_voltage_now_the_value_is_null(self):
        self.bat(capacity=76, power_now=18_500_000, voltage_min_design=15_480_000)
        data = self.read()
        self.assertIsNone(data["voltage_v"])
        self.assertEqual((data["capacity"], data["watts"]), (76, 18.5))

    def test_unreadable_voltage_now_is_null(self):
        self.bat(capacity=76, voltage_now="n/a", voltage_min_design=15_480_000)
        self.assertIsNone(self.read()["voltage_v"])

    def test_no_battery_stays_null(self):
        self.assertIsNone(power.BatteryReader().read())

    def test_the_json_snapshot_carries_the_voltage(self):
        self.bat(capacity=76, status="Discharging", voltage_now=15_920_000)
        battery = power.BatteryReader()
        application = build_app(self, self.root / "sys/class/hwmon")
        application.battery = battery
        data = json.loads(application.snapshot_json())
        self.assertIn("voltage_v", data["battery"])
        self.assertAlmostEqual(data["battery"]["voltage_v"], 15.92, delta=0.005)


if __name__ == "__main__":
    unittest.main()
