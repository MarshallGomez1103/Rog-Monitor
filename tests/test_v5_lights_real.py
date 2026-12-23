"""Lighting against an asusctl that behaves like the installed one.

`aura effect breathe` without `--colour2` is refused, although the page offers one colour.
Nothing real runs: every command goes to FakeKeyboard and every file to a temporary folder.
desktop/test/v5-lights-real.test.js asks this module (`main`) for the real reader's answers.
"""

import contextlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import aura, settings

ASUSCTL = "/fake/bin/asusctl"
MODES = "Usage: asusctl aura effect [COMMAND]\n\nCommands:\n  static  Static\n  breathe  Breathing\n"
HELP = {
    "static": "Options:\n  --colour <C>\n  --zone <Z>\n",
    "breathe": "Options:\n  --colour <C>\n  --colour2 <C>\n  --speed <S>\n  --zone <Z>\n",
}


class FakeKeyboard:
    """Stands for aura._run. `commands` holds what would have changed the keyboard."""

    def __init__(self, refuses=()):
        self.refuses = set(refuses)
        self.commands = []

    def __call__(self, cmd, timeout=5.0):
        if cmd[0] == "busctl":
            return True, "/xyz/ljones/aura/aura_0" if "tree" in cmd else "au 2 0 1"
        if cmd[-1] == "--help":
            return True, MODES if len(cmd) == 4 else HELP[cmd[3]]
        if cmd[1:3] == ["leds", "get"]:
            return True, "Current keyboard led brightness: High"
        self.commands.append(cmd[1:])
        if cmd[1:3] == ["aura", "effect"]:
            if cmd[3] in self.refuses:
                return False, "Error: the keyboard refused this mode"
            if cmd[3] == "breathe" and "--colour2" not in cmd:
                return False, "Required options not provided:\n    --colour2"
        return True, ""


@contextlib.contextmanager
def keyboard(folder, **kwargs):
    fake = FakeKeyboard(**kwargs)
    with mock.patch.object(aura, "AURA_FILE", Path(folder) / "aura.json"), \
            mock.patch.object(aura, "_run", fake), \
            mock.patch.object(aura, "_find_binary",
                              lambda names: ASUSCTL if names is aura.ASUSCTL_CANDIDATES else None), \
            mock.patch.object(aura.shutil, "which", lambda name: "/fake/bin/" + name if name == "pw-record" else None), \
            mock.patch.object(aura.AuraManager, "_detect_peripherals", lambda self: []), \
            mock.patch.dict(aura._CAPS_CACHE, {}, clear=True):
        yield fake


def main():
    """One call of the backend: {"apply": state} or {} (read), with optional "refuses"."""
    request = json.loads(sys.argv[1])
    with tempfile.TemporaryDirectory() as folder, keyboard(folder, refuses=request.get("refuses", ())) as fake:
        reply = (aura.apply_state(request["apply"]) if "apply" in request
                 else aura.AuraManager().snapshot(force=True))
    print(json.dumps({"reply": reply, "commands": fake.commands}))


class LightingOnTheRealTool(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def test_breathing_is_applied_and_still_offers_one_colour(self):
        with keyboard(self.folder) as fake:
            effects = {fx["id"]: fx for fx in aura.AuraManager().snapshot(force=True)["asus"]["effects"]}
            res = aura.apply_state({"effect": "breathe", "colour": "0000ff"})
        self.assertEqual(effects["breathe"]["colours"], 1)
        self.assertTrue(res["ok"], res.get("err"))
        self.assertIn("0000ff", fake.commands[-1])

    def test_off_only_turns_the_lights_off_and_the_next_start_stays_off(self):
        with keyboard(self.folder, refuses={"static", "breathe"}) as fake:
            off = aura.apply_state({"effect": "breathe", "colour": "0000ff", "brightness": "off"})
            start = aura.apply_startup_profile()
        self.assertTrue(off["ok"], off.get("err"))
        self.assertTrue(start["ok"], start.get("err"))
        self.assertEqual(fake.commands, [["leds", "set", "off"]] * 2)

    def test_a_refused_mode_keeps_the_tool_line_apart_and_never_a_path(self):
        with keyboard(self.folder, refuses={"static"}):
            res = aura.apply_state({"effect": "static", "colour": "ff0000"})
            stuck = f"Command '['{ASUSCTL}', 'leds', 'set', 'high']' timed out after 6.0 seconds"
            with mock.patch.object(aura, "_run", lambda cmd, timeout=5.0: (False, stuck)):
                late = aura.apply_state({"effect": "static", "colour": "ff0000"})
        self.assertEqual((res["ok"], res.get("detail")), (False, "Error: the keyboard refused this mode"))
        self.assertEqual((late["ok"], late.get("detail")), (False, None))

    def test_a_sensitivity_of_ten_percent_is_kept(self):
        for asked, kept in ((10, 10), (25, 25), (3, 10), (200, 200)):
            with self.subTest(asked=asked):
                self.assertEqual(settings._normalize_aura_draft({"music_sensitivity": asked}),
                                 {"music_sensitivity": kept})


if __name__ == "__main__":
    unittest.main()
