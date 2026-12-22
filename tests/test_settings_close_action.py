"""close_action: quit, minimize, tray or ask. Anything else means quit and is not rewritten.

Everything happens in a temporary directory: CONFIG_FILE is patched in both
rog_monitor.config and rog_monitor.settings, so the real ~/.config is never touched.
Interface: update_settings() accepts the four values and ignores the rest;
get_settings() reports "quit" when the file holds anything else, without writing.
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import config, settings

VALUES = ("quit", "minimize", "tray", "ask")
UNKNOWN = ("formatear", "MINIMIZE", "Tray", "", " tray", None, 3, True, ["tray"], {"tray": 1})


class CloseActionSettings(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="rogclose-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.cfg_file = self.tmp / "rog-monitor" / "config.json"
        for mod in (config, settings):
            p = mock.patch.object(mod, "CONFIG_FILE", self.cfg_file)
            p.start()
            self.addCleanup(p.stop)

    def write(self, obj):
        self.cfg_file.parent.mkdir(parents=True, exist_ok=True)
        self.cfg_file.write_text(json.dumps(obj))

    def on_disk(self):
        return json.loads(self.cfg_file.read_text())

    def test_each_value_is_saved_and_read_back(self):
        for value in VALUES:
            with self.subTest(value=value):
                res = settings.update_settings({"close_action": value})
                self.assertTrue(res["ok"])
                self.assertEqual(res["close_action"], value)
                self.assertEqual(self.on_disk()["close_action"], value)
                self.assertEqual(settings.get_settings()["close_action"], value)

    def test_an_unknown_value_does_not_replace_the_saved_one(self):
        self.assertEqual(settings.update_settings({"close_action": "minimize"})["close_action"], "minimize")
        for value in UNKNOWN:
            with self.subTest(value=value):
                res = settings.update_settings({"close_action": value})
                self.assertEqual(res["close_action"], "minimize")
                self.assertEqual(self.on_disk()["close_action"], "minimize")

    def test_reading_without_a_file_means_quit_and_writes_nothing(self):
        self.assertEqual(settings.get_settings()["close_action"], "quit")
        self.assertFalse(self.cfg_file.exists())

    def test_a_missing_or_unknown_stored_value_reads_as_quit_and_the_file_stays(self):
        for stored in ({"lang": "es"}, *({"close_action": v} for v in UNKNOWN)):
            with self.subTest(stored=stored):
                self.write(stored)
                before = self.cfg_file.read_bytes()
                self.assertEqual(settings.get_settings()["close_action"], "quit")
                self.assertEqual(self.cfg_file.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
