"""AMD GPU controls: amdgpu_ctl (read side) and scripts/rog-amdgpu.sh (root side),
both against a fake /sys/class/drm."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from rog_monitor import amdgpu_ctl as ac

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "rog-amdgpu.sh"
UW = 1_000_000


def fake_drm(root: Path, driver="amdgpu", cap=150, lo=60, hi=200, default=180, level="auto",
             with_cap=True):
    drm = root / "drm"
    drivers = root / "bus" / "drivers"
    (drivers / driver).mkdir(parents=True, exist_ok=True)
    pci = root / "devices" / "0000:03:00.0"
    (pci / "hwmon" / "hwmon4").mkdir(parents=True)
    (pci / "driver").symlink_to(drivers / driver)
    h = pci / "hwmon" / "hwmon4"
    if with_cap:
        (h / "power1_cap").write_text(f"{cap * UW}\n")
        (h / "power1_cap_min").write_text(f"{lo * UW}\n")
        (h / "power1_cap_max").write_text(f"{hi * UW}\n")
        (h / "power1_cap_default").write_text(f"{default * UW}\n")
    (pci / "power_dpm_force_performance_level").write_text(level + "\n")
    (pci / "product_name").write_text("Radeon RX 7600S\n")
    (pci / "mem_info_vram_total").write_text(str(8 * 1024 ** 3) + "\n")
    (drm / "card1").mkdir(parents=True)
    (drm / "card1" / "device").symlink_to(pci)
    (drm / "card1-eDP-1").mkdir()  # a connector, not a card
    return drm, h, pci


class Reader(unittest.TestCase):
    def test_reads_an_amdgpu_card(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, _, _ = fake_drm(Path(tmp))
            cards = ac.read_cards(drm)
            self.assertEqual(len(cards), 1)
            c = cards[0]
            self.assertEqual((c["card"], c["pci"], c["name"]), ("card1", "0000:03:00.0", "Radeon RX 7600S"))
            self.assertEqual((c["power_cap_w"], c["power_cap_min_w"], c["power_cap_max_w"],
                              c["power_cap_default_w"]), (150, 60, 200, 180))
            self.assertEqual(c["perf_level"], "auto")
            self.assertEqual(c["vram_mb"], 8192)
            self.assertTrue(ac.can_cap(c) and ac.can_set_level(c))

    def test_other_drivers_and_missing_tree_are_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, _, _ = fake_drm(Path(tmp), driver="nvidia")
            self.assertEqual(ac.read_cards(drm), [])
            self.assertEqual(ac.read_cards(Path(tmp) / "nope"), [])

    def test_card_without_power_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, _, _ = fake_drm(Path(tmp), with_cap=False)
            c = ac.read_cards(drm)[0]
            self.assertFalse(ac.can_cap(c))
            self.assertTrue(ac.can_set_level(c))

    def test_cap_options_stay_inside_the_card_range(self):
        opts = ac.cap_options({"power_cap_min_w": 62, "power_cap_max_w": 200,
                               "power_cap_default_w": 183, "power_cap_w": 150})
        self.assertEqual((opts[0], opts[-1]), (62, 200))
        self.assertIn(183, opts)
        self.assertIn(65, opts)
        self.assertTrue(all(62 <= o <= 200 for o in opts))
        self.assertEqual(ac.cap_options({"power_cap_min_w": 0, "power_cap_max_w": 0}), [])

    def test_ctl_args_validate(self):
        self.assertEqual(ac.ctl_args("card1", "power-cap", 120), ["amdgpu", "power-cap", "card1", "120"])
        self.assertEqual(ac.ctl_args("card0", "perf-level", "low"), ["amdgpu", "perf-level", "card0", "low"])
        self.assertEqual(ac.ctl_args("card0", "power-cap-reset"), ["amdgpu", "power-cap-reset", "card0"])
        for bad in (("../card1", "power-cap", 100), ("card1", "power-cap", "100"), ("card1", "power-cap", True),
                    ("card1", "perf-level", "manual"), ("card1", "rm", None), ("card1;x", "perf-level", "low")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ac.ctl_args(*bad)

    def test_json_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, _, _ = fake_drm(Path(tmp))
            old = ac.DRM
            try:
                ac.DRM = drm
                import io, contextlib
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    ac.main(["--json"])
            finally:
                ac.DRM = old
            self.assertEqual(json.loads(buf.getvalue())["cards"][0]["power_cap_w"], 150)


class RootScript(unittest.TestCase):
    def run_script(self, drm, *args):
        env = {"PATH": "/usr/bin:/bin", "ROG_DRM_DIR": str(drm)}
        return subprocess.run(["bash", str(SCRIPT), *args], env=env, capture_output=True, text=True, timeout=30)

    def test_power_cap_inside_the_range_is_written_and_read_back(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, h, _ = fake_drm(Path(tmp))
            r = self.run_script(drm, "power-cap", "card1", "120")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "power_cap_w=120")
            self.assertEqual((h / "power1_cap").read_text().strip(), str(120 * UW))

    def test_out_of_range_and_bad_input_write_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, h, pci = fake_drm(Path(tmp))
            before = (h / "power1_cap").read_text()
            for args in (("power-cap", "card1", "250"), ("power-cap", "card1", "10"),
                         ("power-cap", "card1", "-5"), ("power-cap", "card1", "1e3"),
                         ("power-cap", "../card1", "100"), ("power-cap", "card9", "100"),
                         ("perf-level", "card1", "manual"), ("perf-level", "card1", "auto;reboot"),
                         ("power-cap", "card1"), ("nope",)):
                with self.subTest(args=args):
                    r = self.run_script(drm, *args)
                    self.assertEqual(r.returncode, 2, r.stdout)
            self.assertEqual((h / "power1_cap").read_text(), before)
            self.assertEqual((pci / "power_dpm_force_performance_level").read_text().strip(), "auto")

    def test_refuses_a_card_that_is_not_amdgpu(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, h, _ = fake_drm(Path(tmp), driver="i915")
            r = self.run_script(drm, "power-cap", "card1", "100")
            self.assertEqual(r.returncode, 2)
            self.assertIn("amdgpu", r.stderr)

    def test_reset_and_perf_level(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm, h, pci = fake_drm(Path(tmp))
            r = self.run_script(drm, "power-cap-reset", "card1")
            self.assertEqual(r.stdout.strip(), "power_cap_w=180")
            r = self.run_script(drm, "perf-level", "card1", "low")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "perf_level=low")

    def test_rog_ctl_routes_amdgpu_and_clears_the_test_dir(self):
        text = (REPO / "scripts" / "rog-ctl.sh").read_text()
        self.assertIn('exec env -u ROG_DRM_DIR "$LIBEXEC/rog-amdgpu.sh" "$@"', text)


if __name__ == "__main__":
    unittest.main()
