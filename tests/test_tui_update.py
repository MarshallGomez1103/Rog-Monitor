"""Update offer of the TUI: git check, skip file, apply, panel and keys."""

import io
import os
import queue
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rich.console import Console

from rog_monitor import app, tui_update, ui
from rog_monitor.i18n import STRINGS, Translator
from rog_monitor.keys import ESC

try:
    from test_tui_render import fixture_state
except ImportError:  # run from the repo root
    from tests.test_tui_render import fixture_state

GIT = shutil.which("git")


def git(cwd, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, env=env)


@unittest.skipUnless(GIT, "git not installed")
class GitCheckout(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.remote = self.tmp / "remote.git"
        self.up = self.tmp / "up"
        self.local = self.tmp / "local"
        git(self.tmp, "init", "-q", "--bare", "-b", "master", str(self.remote))
        git(self.tmp, "init", "-q", "-b", "master", str(self.up))
        (self.up / "VERSION").write_text("24.0.0\n")
        git(self.up, "add", "VERSION")
        git(self.up, "commit", "-q", "-m", "chore: start")
        git(self.up, "remote", "add", "origin", str(self.remote))
        git(self.up, "push", "-q", "origin", "master")
        git(self.tmp, "clone", "-q", str(self.remote), str(self.local))
        self.patch_env = mock.patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": os.devnull,
                                                      "GIT_CONFIG_NOSYSTEM": "1"})
        self.patch_env.start()
        self.addCleanup(self.patch_env.stop)

    def push(self, message, version=None, path="a.txt"):
        f = self.up / path
        f.write_text(f.read_text() + "x" if f.exists() else "x")
        if version:
            (self.up / "VERSION").write_text(version + "\n")
        git(self.up, "add", "-A")
        git(self.up, "commit", "-q", "-m", message)
        git(self.up, "push", "-q", "origin", "master")

    def test_up_to_date_offers_nothing(self):
        self.assertIsNone(tui_update.check(self.local))

    def test_not_a_checkout_offers_nothing(self):
        self.assertIsNone(tui_update.check(self.tmp / "nothing"))

    def test_behind_lists_version_count_and_three_clean_notes(self):
        for msg in ("feat(disk): yours vs system", "fix: battery state", "docs: readme",
                    "feat(tui): update prompt"):
            self.push(msg)
        self.push("chore: bump", version="24.1.0")
        info = tui_update.check(self.local)
        self.assertEqual(info["behind"], 5)
        self.assertEqual(info["version"], "24.1.0")
        self.assertEqual(info["local_version"], "24.0.0")
        # feat/fix first (newest first), chores and docs only fill the gaps
        self.assertEqual(info["notes"], ["Update prompt", "Battery state", "Yours vs system"])
        self.assertEqual(len(info["sha"]), 40)

    def test_skip_hides_this_upstream_but_not_the_next(self):
        skip_file = self.tmp / "cfg" / "update-skip.json"
        self.push("feat: one")
        info = tui_update.check(self.local)
        self.assertTrue(tui_update.should_offer(info, skip_file))
        self.assertTrue(tui_update.skip(info["sha"], skip_file))
        self.assertFalse(tui_update.should_offer(tui_update.check(self.local), skip_file))
        self.push("feat: two")
        self.assertTrue(tui_update.should_offer(tui_update.check(self.local), skip_file))

    def test_a_copy_left_on_an_old_branch_follows_the_main_branch(self):
        git(self.up, "branch", "feat/v22")
        git(self.up, "push", "-q", "origin", "feat/v22")
        git(self.local, "fetch", "-q", "origin")
        git(self.local, "checkout", "-q", "-b", "feat/v22", "--track", "origin/feat/v22")
        git(self.local, "branch", "-q", "-D", "master")
        self.push("feat: on master only", version="24.1.0")
        info = tui_update.check(self.local)     # @{upstream} (feat/v22) has nothing new
        self.assertEqual(info["behind"], 1)
        self.assertEqual(info["version"], "24.1.0")
        result = tui_update.apply(self.local)
        self.assertTrue(result["ok"], result)
        head = subprocess.run(["git", "-C", str(self.local), "rev-parse", "--abbrev-ref", "HEAD"],
                              capture_output=True, text=True).stdout.strip()
        self.assertEqual(head, "master")
        self.assertIsNone(tui_update.check(self.local))

    def test_old_branch_with_local_work_is_left_alone(self):
        git(self.local, "checkout", "-q", "-b", "feat/v22")
        (self.local / "mine.txt").write_text("x")
        git(self.local, "add", "mine.txt")
        git(self.local, "commit", "-q", "-m", "mine")
        self.push("feat: on master only")
        result = tui_update.apply(self.local)
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "diverged")
        (self.local / "VERSION").write_text("dirty\n")
        self.assertEqual(tui_update.apply(self.local)["code"], "local_changes")

    def test_main_branch_falls_back_to_master(self):
        git(self.local, "remote", "set-head", "origin", "-d")
        self.assertEqual(tui_update.main_branch(self.local), "master")
        self.assertEqual(tui_update.main_branch(self.tmp / "nothing"), "master")

    def test_apply_fast_forwards_and_reports_a_version_change(self):
        self.push("feat: one", version="24.1.0")
        result = tui_update.apply(self.local)
        self.assertEqual(result, {"ok": True, "err": "", "version_changed": True, "deps": "skipped"})
        self.assertEqual((self.local / "VERSION").read_text().strip(), "24.1.0")
        self.assertIsNone(tui_update.check(self.local))

    def test_apply_never_overwrites_local_changes(self):
        self.push("feat: one")
        (self.local / "a.txt").write_text("mine")
        result = tui_update.apply(self.local)
        self.assertFalse(result["ok"])
        self.assertTrue(result["err"])
        self.assertEqual((self.local / "a.txt").read_text(), "mine")


class Notes(unittest.TestCase):
    def test_prefix_is_dropped_and_long_lines_are_cut(self):
        self.assertEqual(tui_update.note_line("feat(disk)!: big change"), "Big change")
        self.assertEqual(tui_update.note_line("Merge stuff"), "Merge stuff")
        self.assertEqual(tui_update.note_line("fix: "), "")
        long = tui_update.note_line("feat: " + "a" * 200)
        self.assertEqual(len(long), tui_update.NOTE_WIDTH)
        self.assertTrue(long.endswith("…"))

    def test_user_facing_types(self):
        self.assertTrue(tui_update.user_facing("feat(disk): x"))
        self.assertTrue(tui_update.user_facing("Merge pull request #1"))
        self.assertFalse(tui_update.user_facing("test(cli): x"))
        self.assertFalse(tui_update.user_facing("chore: x"))

    def test_corrupt_skip_file_offers_again(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "update-skip.json"
            f.write_text("{nope")
            self.assertIsNone(tui_update.skipped_sha(f))
            self.assertTrue(tui_update.should_offer({"sha": "abc"}, f))
            self.assertFalse(tui_update.should_offer(None, f))

    def test_every_label_has_all_languages(self):
        for key, translations in tui_update.LABELS.items():
            self.assertEqual(set(translations), set(STRINGS), key)
            for lang in STRINGS:
                self.assertEqual(STRINGS[lang][key], translations[lang])


OFFER = {"sha": "f" * 40, "behind": 3, "version": "24.1.0", "local_version": "24.0.0",
         "notes": ["Disk view by type", "Update prompt"]}


def draw(state, lang="es", width=120, height=40):
    console = Console(width=width, height=height, file=io.StringIO(), force_terminal=False)
    console.print(ui.build(state, Translator(lang), width, height))
    return console.file.getvalue()


class Panel(unittest.TestCase):
    def test_panel_shows_version_notes_question_and_keys(self):
        lines = tui_update.panel_lines(OFFER, Translator("es"))
        out = draw(dict(fixture_state(), update_view={"lines": lines, "busy": False}))
        for text in ("ACTUALIZACIÓN", "24.1.0, 3 cambios", "Lo nuevo:", "· Disk view by type",
                     "¿Actualizar ya?", "a  actualizar ya", "o  omitir esta versión", "Esc  más tarde"):
            self.assertIn(text, out)

    def test_busy_panel_hides_the_keys(self):
        lines = tui_update.panel_lines(OFFER, Translator("en"))
        out = draw(dict(fixture_state(), update_view={"lines": lines, "busy": True}), lang="en")
        self.assertIn("Updating…", out)
        self.assertNotIn("skip this version", out)

    def test_without_notes_there_is_no_whats_new_line(self):
        lines = tui_update.panel_lines(dict(OFFER, notes=[]), Translator("en"))
        self.assertNotIn("What's new:", lines)


class Keys(unittest.TestCase):
    def make(self):
        a = object.__new__(app.App)
        a.t = Translator("es")
        a.update_offer = dict(OFFER)
        a.update_busy = False
        a._update_thread = None
        a._update_results = queue.Queue()
        a.message = ""
        a._message_until = 0.0
        a.alerts = mock.Mock()
        return a

    def test_escape_hides_the_offer_until_next_start(self):
        a = self.make()
        self.assertTrue(a.handle_key(ESC, {}))
        self.assertIsNone(a.update_offer)
        self.assertIsNone(a._update_view())

    def test_other_keys_are_swallowed_while_the_offer_is_up(self):
        a = self.make()
        a.detail_view = None
        self.assertTrue(a.handle_key("h", {}))
        self.assertIsNotNone(a.update_offer)

    def test_q_still_quits(self):
        self.assertFalse(self.make().handle_key("q", {}))

    def test_skip_saves_the_upstream_commit(self):
        a = self.make()
        with mock.patch.object(tui_update, "skip", return_value=True) as skip:
            a.handle_key("o", {})
        skip.assert_called_once_with("f" * 40)
        self.assertIsNone(a.update_offer)
        self.assertIn("omitida", a.message)

    def test_update_runs_in_a_worker_and_reports(self):
        a = self.make()
        done = {"ok": True, "err": "", "version_changed": True, "deps": "failed"}
        with mock.patch.object(tui_update, "apply", return_value=done), \
                mock.patch.object(app, "_os_name", return_value="linux"):
            a.handle_key("a", {})
            self.assertTrue(a.update_busy)
            self.assertTrue(a._update_view()["busy"])
            a.handle_key("a", {})   # a second press while busy does nothing
            a._update_thread.join(5)
            a._drain_update_results()
        self.assertFalse(a.update_busy)
        self.assertIsNone(a.update_offer)
        self.assertIn("Actualizado", a.message)
        self.assertIn("install-system.sh", a.message)
        self.assertIn("install.sh", a.message)

    def test_failed_update_keeps_the_checkout_and_says_why(self):
        a = self.make()
        with mock.patch.object(tui_update, "apply", return_value={"ok": False, "err": "not ff"}):
            a.handle_key("a", {})
            a._update_thread.join(5)
            a._drain_update_results()
        self.assertIn("not ff", a.message)

    def test_a_skipped_commit_is_never_offered(self):
        a = self.make()
        a.update_offer = None
        a._update_results.put(("check", dict(OFFER)))
        with mock.patch.object(tui_update, "skipped_sha", return_value="f" * 40):
            a._drain_update_results()
        self.assertIsNone(a.update_offer)
        a._update_results.put(("check", dict(OFFER, sha="e" * 40)))
        a._drain_update_results()
        self.assertEqual(a.update_offer["sha"], "e" * 40)

    def test_check_is_off_outside_a_checkout_or_when_disabled(self):
        a = self.make()
        with mock.patch.dict(os.environ, {"ROG_MONITOR_NO_UPDATE_CHECK": "1"}), \
                mock.patch.object(app.threading, "Thread") as thread:
            a._start_update_check()
        thread.assert_not_called()
        with mock.patch.object(tui_update, "is_checkout", return_value=False), \
                mock.patch.dict(os.environ, {}, clear=False) as env, \
                mock.patch.object(app.threading, "Thread") as thread:
            env.pop("ROG_MONITOR_NO_UPDATE_CHECK", None)
            a._start_update_check()
        thread.assert_not_called()

    def test_check_needs_a_terminal(self):
        a = self.make()
        env = {k: v for k, v in os.environ.items() if k != "ROG_MONITOR_NO_UPDATE_CHECK"}
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(tui_update, "is_checkout", return_value=True), \
                mock.patch.object(tui_update, "check", return_value=dict(OFFER)), \
                mock.patch.object(app.threading, "Thread") as thread:
            with mock.patch.object(app.sys, "stdin") as stdin, mock.patch.object(app.sys, "stdout") as stdout:
                stdin.isatty.return_value = False
                stdout.isatty.return_value = True
                a._start_update_check()
                thread.assert_not_called()
                stdin.isatty.return_value = True
                a._start_update_check()
            thread.assert_called_once()
            thread.call_args.kwargs["target"]()
        a._drain_update_results()
        self.assertEqual(a.update_offer["sha"], "f" * 40)


if __name__ == "__main__":
    unittest.main()
