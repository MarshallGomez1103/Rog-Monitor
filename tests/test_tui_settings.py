"""Settings mode (key c): navigation, platform reasons, confirmation with the exact
command, the same helpers as the desktop app, and the App wiring."""

import io
import json
import queue
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rich.cells import cell_len
from rich.console import Console

from rog_monitor import app, osinfo, tui_settings as ts, ui
from rog_monitor.i18n import STRINGS, Translator

try:
    from test_tui_render import fixture_state
    from test_app_orchestration import AppCase
except ImportError:  # unittest from the repository root
    from tests.test_tui_render import fixture_state
    from tests.test_app_orchestration import AppCase

CURVE = {"temps": [30, 40, 50, 60, 70, 80, 90, 100], "pwms": [0, 20, 40, 60, 90, 120, 180, 255]}
ROG_CTL = "/usr/local/libexec/rog-monitor/rog-ctl.sh"


def linux_env(**over):
    env = {"platform": "linux", "busctl": True, "supergfxctl": True, "fan_chip": True,
           "fan_keys": ["cpu", "gpu", "mid"],
           "store": {"profiles": {p: {k: CURVE for k in ("cpu", "gpu", "mid")}
                                  for p in ("quiet", "balanced", "performance")},
                     "max_rpm": {"cpu": 7000, "gpu": 6900, "mid": 7500}},
           "store_err": None, "helper": None}
    env.update(over)
    return env


def state(**over):
    s = fixture_state()
    s["gpu"].update(mode="Hybrid", supported=["Integrated", "Hybrid"])
    s["asus_profile"] = "performance"
    s.update(over)
    return s


def mode_with(env, st=None, lang="es"):
    m = ts.SettingsMode(env_reader=lambda: env)
    m.open(st or state(), lang=lang, interval=1.0)
    return m


def go_to(m, st, key):
    """Moves the cursor to the item `key` with the down key, as a person would."""
    for _ in range(40):
        items = ts.build_items(st, m.view())
        if items[m.cursor].key == key:
            return items[m.cursor]
        m.handle("DOWN", st)
    raise AssertionError(key)


def draw(st, width, height, lang="es"):
    console = Console(width=width, height=height, file=io.StringIO(), force_terminal=False)
    console.print(ui.build(st, Translator(lang), width, height))
    return console.file.getvalue()


class Items(unittest.TestCase):
    def test_every_section_and_setting_is_listed(self):
        keys = [i.key for i in ts.build_items(state(), mode_with(linux_env()).view())]
        self.assertEqual(keys, ["cpu.profile", "cpu.epp", "cpu.governor", "gpu.mode",
                                "fans.profile", "fans.cap.cpu", "fans.cap.gpu", "fans.cap.mid",
                                "fans.gaming", "battery.limit", "ui.theme", "ui.lang",
                                "ui.interval", "ui.panel.history", "ui.panel.system",
                                "ui.panel.procs"])

    def test_linux_with_everything_enables_all_but_epp_and_governor(self):
        items = {i.key: i for i in ts.build_items(state(), mode_with(linux_env()).view())}
        disabled = {k for k, i in items.items() if not i.enabled}
        self.assertEqual(disabled, {"cpu.epp", "cpu.governor"})
        self.assertEqual(items["cpu.epp"].reason, "set.r_follows")
        self.assertEqual(items["gpu.mode"].options, ["Integrated", "Hybrid"])
        self.assertEqual(items["fans.cap.cpu"].options[:3], [None, 2000, 2100])
        self.assertEqual(items["battery.limit"].options[0], 20)  # never below the app minimum

    def test_windows_and_macos_are_read_only_but_interface_works(self):
        for plat in ("windows", "mac"):
            with self.subTest(plat=plat):
                env = {**linux_env(), "platform": plat, "helper": "set.r_readonly"}
                items = ts.build_items(state(), mode_with(env).view())
                for item in items:
                    if item.key.startswith("ui."):
                        self.assertTrue(item.enabled, item.key)
                    else:
                        self.assertFalse(item.enabled, item.key)
                        self.assertEqual(item.reason, "set.r_readonly", item.key)

    def test_linux_without_rog_hardware_gives_each_reason(self):
        env = linux_env(supergfxctl=False, fan_chip=False, busctl=True, store=None,
                        helper="set.r_no_helper")
        st = state(ppd_profile=None, battery={"capacity": 50, "charge_limit": None})
        st["gpu"].update(mode=None, supported=[])
        items = {i.key: i for i in ts.build_items(st, mode_with(env, st).view())}
        self.assertEqual(items["cpu.profile"].reason, "set.r_no_ppd")
        self.assertEqual(items["gpu.mode"].reason, "set.r_no_gfx")
        self.assertEqual(items["fans.cap.cpu"].reason, "set.r_no_fan_chip")
        self.assertEqual(items["battery.limit"].reason, "set.r_no_limit")
        env2 = linux_env(helper="set.r_no_helper")
        items = {i.key: i for i in ts.build_items(state(), mode_with(env2).view())}
        self.assertEqual(items["battery.limit"].reason, "set.r_no_helper")
        self.assertEqual(items["fans.cap.gpu"].reason, "set.r_no_helper")

    def test_profile_without_saved_curves_is_disabled_with_the_reason(self):
        env = linux_env()
        env["store"]["profiles"]["quiet"] = {"cpu": CURVE}
        st = state(asus_profile="quiet")
        items = {i.key: i for i in ts.build_items(st, mode_with(env, st).view())}
        self.assertEqual(items["fans.cap.cpu"].reason, "set.r_no_curves")
        env["store_err"] = "unreadable"
        items = {i.key: i for i in ts.build_items(st, mode_with(env, st).view())}
        self.assertEqual(items["fans.cap.cpu"].reason, "set.r_store")

    def test_real_env_reader_never_crashes(self):
        env = ts.read_env(hwmon_root=Path("/nonexistent"), store_path=Path("/nonexistent/x.json"))
        self.assertIn(env["platform"], ("linux", "windows", "mac", "other"))
        broken = ts.SettingsMode(env_reader=mock.Mock(side_effect=OSError("boom")))
        broken.open(state())
        self.assertTrue(all(not i.enabled for i in ts.build_items(state(), broken.view())
                            if i.key.startswith("fans.cap.")))


class Navigation(unittest.TestCase):
    def test_moves_with_arrows_and_jk_and_wraps(self):
        st = state()
        m = mode_with(linux_env(), st)
        n = len(ts.build_items(st, m.view()))
        m.handle("UP", st)
        self.assertEqual(m.cursor, n - 1)
        m.handle("j", st)
        m.handle("DOWN", st)
        self.assertEqual(m.cursor, 1)
        m.handle("k", st)
        self.assertEqual(m.cursor, 0)

    def test_change_then_enter_asks_to_confirm_with_the_exact_command(self):
        st = state(ppd_profile="balanced")
        m = mode_with(linux_env(), st)
        go_to(m, st, "cpu.profile")
        m.handle("RIGHT", st)
        self.assertEqual(m.pending, {"cpu.profile": "performance"})
        self.assertIsNone(m.handle("ENTER", st))
        plan = m.confirm
        self.assertEqual(plan["steps"][0]["run"], [
            "busctl", "--system", "set-property", *ts.PPD_BUS, "ActiveProfile", "s",
            "performance"])
        out = draw({**st, "settings_view": m.view()}, 160, 50)
        self.assertIn("busctl --system set-property org.freedesktop.UPower.PowerProfiles", out)
        self.assertIn(Translator("es")("set.confirm_hint"), out)
        self.assertIsNone(m.handle("n", st))  # cancel: nothing to run
        self.assertIsNone(m.confirm)
        m.handle("RIGHT", st)
        m.handle("ENTER", st)
        effect = m.handle("y", st)
        self.assertEqual(effect[0], "plan")
        self.assertTrue(m.busy)

    def test_disabled_item_explains_and_unchanged_enter_does_nothing(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "cpu.epp")
        self.assertIsNone(m.handle("+", st))
        self.assertEqual(m.error[0], "set.r_follows")
        go_to(m, st, "ui.theme")
        self.assertIsNone(m.handle("ENTER", st))
        self.assertEqual(m.error[0], "set.unchanged")

    def test_config_items_apply_without_confirmation(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "ui.interval")
        m.handle("+", st)
        self.assertEqual(m.handle("ENTER", st), ("config", "ui.interval", 2.0))
        go_to(m, st, "ui.lang")
        m.handle("-", st)  # es is first: named choices wrap around to the last one
        self.assertEqual(m.handle("ENTER", st), ("config", "ui.lang", "ko"))
        go_to(m, st, "ui.interval")
        for _ in range(10):
            m.handle("+", st)  # numbers stop at the end instead of wrapping
        self.assertEqual(m.pending["ui.interval"], ts.INTERVALS[-1])

    def test_battery_limit_steps_stay_in_range_and_use_rog_ctl(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "battery.limit")
        for _ in range(30):
            m.handle("-", st)
        self.assertEqual(m.pending["battery.limit"], 20)  # the app's minimum, never lower
        m.handle("ENTER", st)
        self.assertEqual(m.confirm["steps"][0]["run"],
                         ["/usr/bin/pkexec", ROG_CTL, "battery-limit", "20"])
        with self.assertRaises(ValueError):
            ts.make_plan(ts.build_items(st, m.view())[m.cursor], 19, m.view(), st)

    def test_fan_cap_plan_writes_then_restarts_once_and_warns_on_risk(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "fans.cap.gpu")
        m.handle("+", st)  # no cap -> 2000 RPM: risky at the hot points
        m.handle("ENTER", st)
        plan = m.confirm
        self.assertEqual([("write" in s, s.get("run")) for s in plan["steps"]],
                         [(True, None), (False, ["/usr/bin/pkexec", ROG_CTL, "fans-restart"])])
        self.assertEqual(plan["steps"][0]["what"], "profiles.performance.cap_rpm")
        self.assertEqual(plan["warn"], [("set.risk", {"fan": "GPU"})])
        out = draw({**st, "settings_view": m.view()}, 120, 40)
        self.assertIn("fan-curves.json", out)
        self.assertIn("pkexec /usr/local/libexec/rog-monitor/rog-ctl.sh fans-restart", out)
        self.assertIn("ADVERTENCIA", out)

    def test_fan_profile_selector_edits_another_profile(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "fans.profile")
        m.handle("-", st)
        self.assertEqual(m.fan_profile, "balanced")
        go_to(m, st, "fans.gaming")
        m.handle("+", st)
        m.handle("ENTER", st)
        self.assertEqual(m.confirm["steps"][0]["what"], "gaming_cap_rpm")
        self.assertEqual(m.confirm["steps"][0]["store"]["gaming_cap_rpm"], 2000)

    AMD = {"card": "card1", "name": "Radeon RX 7600S", "power_cap_w": 150, "power_cap_min_w": 60,
           "power_cap_max_w": 200, "power_cap_default_w": 180, "perf_level": "auto",
           "perf_levels": ["auto", "low", "high"]}

    def test_amdgpu_rows_only_with_an_amd_card_and_plans_go_through_rog_ctl(self):
        st = state()
        keys = [i.key for i in ts.build_items(st, mode_with(linux_env()).view())]
        self.assertFalse(any(k.startswith("amdgpu.") for k in keys))
        m = mode_with(linux_env(amdgpu=[dict(self.AMD)]), st)
        items = {i.key: i for i in ts.build_items(st, m.view())}
        cap, level = items["amdgpu.cap.card1"], items["amdgpu.level.card1"]
        self.assertTrue(cap.enabled and level.enabled)
        self.assertEqual((cap.options[0], cap.options[-1]), (60, 200))
        self.assertEqual(ts.show_value(cap, 150, lambda k, **a: k), "150 W")
        go_to(m, st, "amdgpu.cap.card1")
        m.handle("-", st)
        m.handle("ENTER", st)
        self.assertEqual(m.confirm["steps"][0]["run"],
                         ["/usr/bin/pkexec", ROG_CTL, "amdgpu", "power-cap", "card1", "145"])
        self.assertEqual(m.confirm["notes"], ["set.amd_reboot"])
        plan = ts.make_plan(level, "low", m.view(), st)
        self.assertEqual(plan["steps"][0]["run"], ["/usr/bin/pkexec", ROG_CTL, "amdgpu", "perf-level", "card1", "low"])
        with self.assertRaises(ValueError):
            ts.make_plan(level, "manual", m.view(), st)

    def test_amdgpu_rows_need_the_helper_and_linux(self):
        st = state()
        items = {i.key: i for i in ts.build_items(st, mode_with(linux_env(amdgpu=[dict(self.AMD)],
                                                                      helper="set.r_no_helper")).view())}
        self.assertEqual(items["amdgpu.cap.card1"].reason, "set.r_no_helper")
        env = {**linux_env(amdgpu=[dict(self.AMD)]), "platform": "windows", "helper": "set.r_readonly"}
        items = {i.key: i for i in ts.build_items(st, mode_with(env).view())}
        self.assertEqual(items["amdgpu.level.card1"].reason, "set.r_readonly")

    def test_gpu_mode_plan_matches_the_app(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "gpu.mode")
        m.handle("-", st)
        m.handle("ENTER", st)
        self.assertEqual(m.confirm["steps"][0]["run"], ["supergfxctl", "--mode", "Integrated"])
        self.assertEqual(m.confirm["notes"], ["set.gpu_logout"])

    def test_escape_cancels_confirmation_then_closes(self):
        st = state(ppd_profile="balanced")
        m = mode_with(linux_env(), st)
        m.handle("+", st)
        m.handle("ENTER", st)
        self.assertIsNone(m.handle("\x1b", st))
        self.assertTrue(m.is_open)
        self.assertEqual(m.handle("\x1b", st), ("close",))
        self.assertFalse(m.is_open)


class RunPlan(unittest.TestCase):
    def test_steps_run_in_order_and_stop_at_the_first_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fan-curves.json")
            calls = []
            plan = {"steps": [{"write": str(path), "store": {"a": 1}, "what": "x"},
                              {"run": ["/usr/bin/pkexec", ROG_CTL, "fans-restart"], "timeout": 60}]}
            res = ts.run_plan(plan, runner=lambda argv, timeout: (calls.append(argv), (False, "denied"))[1])
            self.assertEqual(res, {"ok": False, "written": True, "err": "denied"})
            self.assertEqual(calls, [["/usr/bin/pkexec", ROG_CTL, "fans-restart"]])
            self.assertEqual(path.read_text(), '{\n  "a": 1\n}\n')
            ok = ts.run_plan({"steps": [{"run": ["true"], "timeout": 1}]},
                             runner=lambda a, t: (True, ""))
            self.assertTrue(ok["ok"])

    def test_default_runner_has_no_terminal_and_a_system_path(self):
        with mock.patch.object(ts.subprocess, "run") as run:
            run.return_value = mock.Mock(returncode=0, stdout="", stderr="")
            ts.default_runner(["/usr/bin/pkexec", ROG_CTL, "fans-restart"], 60)
        kwargs = run.call_args.kwargs
        self.assertTrue(kwargs["start_new_session"])
        self.assertIs(kwargs["stdin"], ts.subprocess.DEVNULL)
        self.assertEqual(kwargs["env"]["PATH"], ts.SYSTEM_PATH)
        self.assertEqual(kwargs["timeout"], 60)


class Rendering(unittest.TestCase):
    def test_every_language_and_size_fits(self):
        st = state()
        for lang in STRINGS:
            for width, height in ((60, 20), (80, 24), (120, 40), (160, 50), (200, 60)):
                with self.subTest(lang=lang, size=(width, height)):
                    m = mode_with(linux_env(), st, lang)
                    m.handle("+", st)
                    m.handle("ENTER", st)
                    out = draw({**st, "settings_view": m.view()}, width, height, lang)
                    lines = out.splitlines()
                    self.assertLessEqual(len(lines), height)
                    self.assertTrue(all(cell_len(ln) <= width for ln in lines))
                    self.assertIn(Translator(lang)("set.title"), out)
                    self.assertNotIn("set.", out.replace("set.title", ""))  # no raw keys

    def test_windows_shows_the_reason_on_each_system_row(self):
        st = state()
        env = {**linux_env(), "platform": "windows", "helper": "set.r_readonly"}
        out = draw({**st, "settings_view": mode_with(env, st, "en").view()}, 160, 50, "en")
        self.assertGreaterEqual(out.count("read-only on this system"), 9)


class AppWiring(AppCase):
    def setUp(self):
        super().setUp()
        self.app.settings = ts.SettingsMode(env_reader=lambda: linux_env())
        self.app._settings_results = queue.Queue()
        self.app._settings_thread = None
        self.app.config.save = mock.Mock(return_value=True)

    def test_c_opens_keys_go_to_settings_and_escape_closes(self):
        st = self.app._tui_sample()
        self.assertIsNone(st["settings_view"])
        self.assertTrue(self.app.handle_key("c", st))
        self.assertTrue(self.app.settings.is_open)
        self.assertIsNotNone(self.app._tui_sample()["settings_view"])
        self.app.handle_key("h", st)  # inside settings, h does not open the help
        self.assertFalse(self.app.help_visible)
        self.app.handle_key("\x1b", st)
        self.assertFalse(self.app.settings.is_open)
        self.assertTrue(self.app.handle_key("c", st))
        self.assertFalse(self.app.handle_key("q", st))  # q still quits

    def test_interface_changes_are_saved_and_applied(self):
        st = self.app._tui_sample()
        self.app.handle_key("c", st)
        go_to(self.app.settings, st, "ui.theme")
        self.app.handle_key("+", st)
        self.app.handle_key("ENTER", st)
        self.assertEqual(self.app.theme, "ice")
        self.assertEqual(self.app.config.data["theme"], "ice")
        go_to(self.app.settings, st, "ui.interval")
        self.app.handle_key("+", st)
        self.app.handle_key("ENTER", st)
        self.assertEqual(self.app.interval, 2.0)
        go_to(self.app.settings, st, "ui.lang")
        self.app.handle_key("-", st)
        self.app.handle_key("ENTER", st)
        self.assertEqual(self.app.t.lang, "es")  # en -> previous in the list
        self.assertEqual(self.app.config.save.call_count, 3)

    def test_confirmed_plan_runs_in_a_worker_and_reports(self):
        st = self.app._tui_sample()
        st["battery"] = {"capacity": 80, "charge_limit": 80}
        self.app.handle_key("c", st)
        go_to(self.app.settings, st, "battery.limit")
        self.app.handle_key("-", st)
        self.app.handle_key("ENTER", st)
        with mock.patch.object(ts, "run_plan", return_value={"ok": True, "written": False,
                                                              "err": ""}) as run:
            self.app.handle_key("y", st)
            self.app._settings_thread.join(2)
        plan = run.call_args.args[0]
        self.assertEqual(plan["steps"][0]["run"], ["/usr/bin/pkexec", ROG_CTL, "battery-limit", "75"])
        self.app._drain_settings_results()
        self.assertIn("75%", self.app.message)
        self.assertFalse(self.app.settings.busy)
        self.app.alerts.log.assert_called()

    def test_failed_fan_restart_says_saved_but_not_applied(self):
        self.app.settings.open(self.app._tui_sample())
        plan = {"key": "fans.cap.cpu", "label": "set.fan_cap", "label_args": {"fan": "CPU"},
                "value": 4000, "steps": [], "warn": [], "notes": []}
        self.app._settings_results.put((plan, {"ok": False, "written": True, "err": "dismissed"}))
        self.app._drain_settings_results()
        self.assertIn("dismissed", self.app.message)
        self.assertIn(self.app.t("set.saved_not_applied", what="CPU cap", err="dismissed"),
                      self.app.message)

    def test_settings_never_reach_the_json_snapshot(self):
        self.app.handle_key("c", self.app._tui_sample())
        payload = json.loads(self.app.snapshot_json())
        self.assertNotIn("settings_view", payload)


class SimulatedPlatforms(unittest.TestCase):
    def test_platform_name_follows_osinfo_at_call_time(self):
        with mock.patch.object(osinfo, "IS_WINDOWS", True):
            self.assertEqual(ts.platform_name(), "windows")
            self.assertEqual(ts.read_env()["platform"], "windows")
        with mock.patch.object(osinfo, "IS_WINDOWS", False), \
                mock.patch.object(osinfo, "IS_MAC", True, create=True):
            self.assertEqual(ts.platform_name(), "mac")
            env = ts.read_env()
            self.assertEqual((env["fan_chip"], env["helper"]), (False, "set.r_readonly"))


if __name__ == "__main__":
    unittest.main()


class Panels(unittest.TestCase):
    """Main-screen panels the user can turn off from settings (History, System, Processes)."""

    def test_items_follow_the_hidden_set(self):
        st = state(panels_hidden=["system"])
        items = {i.key: i for i in ts.build_items(st, mode_with(linux_env(), st).view())}
        self.assertEqual(items["ui.panel.system"].current, "off")
        self.assertEqual(items["ui.panel.history"].current, "on")
        self.assertTrue(items["ui.panel.procs"].enabled)
        t = Translator("es")
        self.assertEqual(ts.show_value(items["ui.panel.system"], "off", t), "oculto")
        self.assertEqual(ts.show_value(items["ui.panel.system"], "on", t), "visible")

    def test_toggle_returns_a_config_effect(self):
        st = state()
        m = mode_with(linux_env(), st)
        go_to(m, st, "ui.panel.procs")
        m.handle("RIGHT", st)
        self.assertEqual(m.handle("ENTER", st), ("config", "ui.panel.procs", "off"))

    def test_hidden_panels_leave_the_screen(self):
        full = draw(state(), 160, 60, "en")
        self.assertIn("PROCESSES", full.upper())
        lean = draw(state(panels_hidden=["history", "system", "procs"]), 160, 60, "en")
        for title in ("HISTORY", "SYSTEM", "PROCESSES"):
            self.assertIn(title, full.upper())
        self.assertNotIn("PROCESSES", lean.upper().split("\n", 3)[3])
        self.assertLess(len(lean.rstrip().splitlines()), len(full.rstrip().splitlines()) + 1)

    def test_app_saves_the_choice(self):
        a = object.__new__(app.App)
        a.t = Translator("en")
        a.panels_hidden = set()
        a.message, a._message_until = "", 0.0
        a.config = mock.Mock(data={})
        a.config.save.return_value = True
        st = {}
        a._settings_effect(("config", "ui.panel.history", "off"), st)
        self.assertEqual(a.panels_hidden, {"history"})
        self.assertEqual(st["panels_hidden"], ["history"])
        self.assertEqual(a.config.data["tui_panels_hidden"], ["history"])
        self.assertIn("History panel", a.message)
        a._settings_effect(("config", "ui.panel.history", "on"), st)
        self.assertEqual(a.config.data["tui_panels_hidden"], [])
