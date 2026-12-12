"""Vista TUI de drivers y etiqueta genérica del perfil de plataforma (8 idiomas)."""

import unittest

from rog_monitor.drivers_view import LABELS, profile_label, rows
from rog_monitor.i18n import STRINGS, Translator

try:
    from tests.test_tui_render import fixture_state, render
    from tests.test_app_orchestration import AppCase
except ModuleNotFoundError:
    from test_tui_render import fixture_state, render
    from test_app_orchestration import AppCase

LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")

INVENTORY = {
    "distro": {"name": "Arch Linux", "id": "arch", "package_manager": "pacman"},
    "kernel": {"release": "6.12.1-arch1-1", "status": "outdated", "reason_code": "kernel_modules_missing",
               "update": "sudo pacman -Syu linux"},
    "mesa": {"version": "24.3.1", "source": "pacman"},
    "drivers": [
        {"category": "gpu", "device": "NVIDIA GA106M", "slot": "0000:01:00.0", "driver": "nvidia",
         "version": "560.35.03", "userspace": "565.77", "status": "outdated", "reason_code": "nvidia_mismatch",
         "update": "sudo pacman -Syu nvidia-utils"},
        {"category": "wifi", "device": "Intel AX211", "slot": "0000:00:14.3", "driver": "iwlwifi",
         "version": "6.12.1-arch1-1", "firmware": "89.202a2f7b.0", "status": "unchecked", "update": None},
        {"category": "bridge", "device": "Intel PCH", "slot": "0000:00:1f.0", "driver": "lpc_ich",
         "version": "6.12.1-arch1-1", "status": "weird", "update": "sudo pacman -Syu linux"},
        {"category": "mystery", "device": None, "slot": "0000:00:1f.5", "driver": None, "status": "no_driver"},
        "not-a-dict",
    ],
    "asus": {"asus_nb_wmi": True, "asus_wmi": False, "asusd": None, "asusd_installed": True,
             "update": "sudo pacman -Syu asusctl"},
}


class DriversRows(unittest.TestCase):
    def test_labels_have_eight_languages_and_reach_the_tui(self):
        for key, values in LABELS.items():
            self.assertEqual(set(values), set(LANGS), key)
            for lang in LANGS:
                self.assertTrue(values[lang].strip(), (key, lang))
                self.assertEqual(STRINGS[lang][key], values[lang])

    def test_rows_show_versions_status_and_copyable_commands(self):
        t = Translator("en")
        result = {key: (label, value, source) for key, label, value, source in rows({"drivers": INVENTORY}, t)}
        self.assertEqual(result["distro"][1], "Arch Linux · pacman")
        self.assertIn("modules of the running kernel are gone", result["kernel"][1])
        self.assertEqual(result["kernel_update"][1], "sudo pacman -Syu linux")
        self.assertIn("560.35.03", result["drv0"][1])
        self.assertIn("user space 565.77", result["drv0"][1])
        self.assertIn("NVIDIA kernel module and library differ", result["drv0"][1])
        self.assertEqual(result["drv0_update"][1], "sudo pacman -Syu nvidia-utils")
        self.assertIn("firmware 89.202a2f7b.0", result["drv1"][1])
        self.assertEqual(result["drv1_update"][1], t("drivers.no_command"))
        self.assertNotIn("drv2_update", result)  # puentes/chipset comparten la orden del kernel
        self.assertIn("not checked", result["drv2"][1])
        self.assertEqual(result["drv3"][1], t("drivers.no_driver_bound"))
        self.assertTrue(result["drv3"][0].startswith("Other · unknown"))
        self.assertIn("asusd installed", result["asus"][1])
        self.assertIn("asus_wmi not loaded", result["asus"][1])
        self.assertEqual(result["asus_update"][1], "sudo pacman -Syu asusctl")
        self.assertEqual(result["mesa"][2], "pacman")

    def test_loading_and_empty_inventory(self):
        t = Translator("es")
        self.assertEqual(rows({"drivers": None}, t), [("loading", t("drivers.title"), t("drivers.loading"), "")])
        keys = [key for key, *_ in rows({"drivers": {}}, t)]
        self.assertEqual(keys, ["distro", "kernel", "kernel_update", "mesa", "asus", "note"])

    def test_render_pages_fit_in_every_language(self):
        state = fixture_state()
        state.update(detail_view="drivers", detail_page=0, drivers=INVENTORY)
        for lang in LANGS:
            for page in range(3):
                state["detail_page"] = page
                out = render(state, 60, 20, lang)
                self.assertLessEqual(len(out.splitlines()), 20)
                self.assertNotIn("drivers.", out)
                self.assertIn("DRIVERS", out)


class ProfileLabel(unittest.TestCase):
    def test_generic_label_and_choices_without_asus(self):
        t = Translator("en")
        state = {"asus_profile": "balanced",
                 "platform_profile": {"asus_wmi": False, "choices": ["low-power", "balanced", "performance"]}}
        self.assertEqual(profile_label(state, t),
                         ("Platform profile", "balanced  [choices: low-power/balanced/performance]"))
        state["platform_profile"]["choices"] = []
        self.assertEqual(profile_label(state, t), ("Platform profile", "balanced"))

    def test_asus_label_kept_when_asus_or_unknown(self):
        t = Translator("en")
        for info in ({"asus_wmi": True, "choices": ["quiet"]}, None, {}):
            self.assertEqual(profile_label({"asus_profile": "quiet", "platform_profile": info}, t),
                             (t("asus_profile"), "quiet"))
        self.assertEqual(profile_label({"asus_profile": None, "platform_profile": {"asus_wmi": False}}, t),
                         (t("asus_profile"), None))

    def test_tui_profile_panel_uses_generic_label(self):
        state = fixture_state()
        state["platform_profile"] = {"asus_wmi": False, "choices": ["low-power", "balanced", "performance"]}
        out = render(state, 160, None, "en")
        self.assertIn("Platform profile", out)
        self.assertIn("low-power/balanced/performance", out)


class DriversKey(AppCase):
    def test_d_toggles_view_and_loads_inventory_only_while_open(self):
        from unittest import mock
        self.app.drivers = mock.Mock()
        self.app.drivers.get.return_value = {"drivers": []}
        self.assertIsNone(self.app.sample()["drivers"])
        self.app.drivers.get.assert_not_called()
        self.app.handle_key("d", {})
        self.assertEqual(self.app.detail_view, "drivers")
        self.assertEqual(self.app.sample()["drivers"], {"drivers": []})
        self.assertNotIn("drivers", __import__("json").loads(self.app.snapshot_json()))
        self.app.handle_key("d", {})
        self.assertIsNone(self.app.detail_view)
        self.app.drivers.get.side_effect = RuntimeError("boom")
        self.app.detail_view = "drivers"
        self.assertIsNone(self.app._drivers_state())


if __name__ == "__main__":
    unittest.main()
