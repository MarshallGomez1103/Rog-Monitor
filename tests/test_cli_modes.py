"""N-B-01: CLI (cli.py / __main__.py) with a fake App, fake readers and fake subprocess.

Nothing reads the real /sys or /proc, no desktop shell starts and no TTY is needed.
"""

import contextlib
import io
import json
import runpy
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import __version__, cli, osinfo


def run_main(argv):
    """Ejecuta cli.main(argv) capturando stdout/stderr; devuelve (rc, out, err)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rc = cli.main(argv)
    return rc, out.getvalue(), err.getvalue()


def parse_fail(argv):
    """parse_args que debe terminar con SystemExit; devuelve (code, stderr)."""
    err = io.StringIO()
    with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
        try:
            cli.parse_args(argv)
        except SystemExit as exc:
            return exc.code, err.getvalue()
    raise AssertionError(f"parse_args({argv}) no terminó con SystemExit")


class ParseArgs(unittest.TestCase):
    def test_defaults(self):
        a = cli.parse_args([])
        self.assertFalse(a.once)
        self.assertFalse(a.desktop)
        self.assertFalse(a.json)
        self.assertFalse(a.json_stream)
        self.assertFalse(a.procs_all)
        self.assertFalse(a.no_gpu)
        self.assertIsNone(a.interval)
        self.assertIsNone(a.theme)
        self.assertIsNone(a.lang)
        self.assertEqual(a.telemetry_schema, 1)

    def test_schema_is_explicit_and_rejects_unknown_versions(self):
        self.assertEqual(cli.parse_args(['--telemetry-schema', '2']).telemetry_schema, 2)
        self.assertEqual(parse_fail(['--telemetry-schema', '3'])[0], 2)

    def test_each_boolean_flag_sets_only_itself(self):
        flags = {
            "--once": "once", "--desktop": "desktop", "--json": "json",
            "--json-stream": "json_stream", "--procs-all": "procs_all",
            "--json-summary": "json_summary",
            "--no-gpu": "no_gpu",
        }
        for flag, attr in flags.items():
            with self.subTest(flag=flag):
                ns = vars(cli.parse_args([flag]))
                self.assertTrue(ns[attr])
                others = [k for k in flags.values() if k != attr]
                self.assertFalse(any(ns[k] for k in others))

    def test_interval_is_float(self):
        self.assertEqual(cli.parse_args(["--interval", "2.5"]).interval, 2.5)
        self.assertEqual(cli.parse_args(["--interval", "3"]).interval, 3.0)
        self.assertIsInstance(cli.parse_args(["--interval", "3"]).interval, float)

    def test_interval_invalid_exits_2_with_message(self):
        code, err = parse_fail(["--interval", "abc"])
        self.assertEqual(code, 2)
        self.assertIn("--interval", err)
        self.assertIn("invalid float value", err)

    def test_interval_missing_value_exits_2(self):
        code, err = parse_fail(["--interval"])
        self.assertEqual(code, 2)
        self.assertIn("expected one argument", err)

    def test_theme_choices(self):
        for theme in ("rog", "ice", "matrix"):
            self.assertEqual(cli.parse_args(["--theme", theme]).theme, theme)
        code, err = parse_fail(["--theme", "rainbow"])
        self.assertEqual(code, 2)
        self.assertIn("invalid choice", err)

    def test_lang_choices(self):
        # the 8 TUI languages are complete (i18n.STRINGS)
        for lang in ("es", "en", "fr", "it", "pt", "zh", "ja", "ko"):
            self.assertEqual(cli.parse_args(["--lang", lang]).lang, lang)
        code, _ = parse_fail(["--lang", "xx"])
        self.assertEqual(code, 2)

    def test_unknown_flag_exits_2(self):
        code, err = parse_fail(["--nope"])
        self.assertEqual(code, 2)
        self.assertIn("unrecognized arguments", err)

    def test_version_prints_and_exits_0(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            with self.assertRaises(SystemExit) as cm:
                cli.parse_args(["--version"])
        self.assertEqual(cm.exception.code, 0)
        self.assertEqual(out.getvalue().strip(), f"rog-monitor {__version__}")

    def test_help_exits_0_and_lists_flags(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            with self.assertRaises(SystemExit) as cm:
                cli.parse_args(["--help"])
        self.assertEqual(cm.exception.code, 0)
        for flag in ("--once", "--json-stream", "--procs-all", "--desktop", "--interval"):
            self.assertIn(flag, out.getvalue())

    def test_combined_flags(self):
        a = cli.parse_args(["--json-stream", "--interval", "0.5", "--no-gpu",
                            "--theme", "ice", "--lang", "en"])
        self.assertTrue(a.json_stream)
        self.assertEqual((a.interval, a.no_gpu, a.theme, a.lang), (0.5, True, "ice", "en"))


def make_fake_app_class():
    """App falso: reutiliza los run_* reales de App pero sin construir lectores.

    Los lectores (procs, rapl) son Mocks y snapshot_json devuelve JSON fijo,
    así que run_json/run_once ejecutan su lógica real sin tocar el sistema.
    """
    from rog_monitor.app import App

    class FakeApp(App):
        instances = []
        snapshots = None  # iterador de líneas o excepciones

        def __init__(self, args):
            self.args = args
            self.interval = args.interval or 1.0
            self.procs = mock.Mock()
            self.rapl = mock.Mock()
            self.t = lambda key, **kw: key
            self.calls = []
            self.log_errors = 0
            FakeApp.instances.append(self)

        def snapshot_json(self):
            item = next(FakeApp.snapshots)
            if isinstance(item, BaseException):
                raise item
            return item

        def sample(self):
            return {"fake": True}

        def _log_error(self):
            self.log_errors += 1

        def run(self):
            self.calls.append("run")

    return FakeApp


class MainModes(unittest.TestCase):
    def setUp(self):
        self.FakeApp = make_fake_app_class()
        self.FakeApp.instances = []
        self.FakeApp.snapshots = iter(())
        p = mock.patch("rog_monitor.app.App", self.FakeApp)
        p.start()
        self.addCleanup(p.stop)
        # nunca dormir de verdad
        sp = mock.patch("time.sleep")
        self.sleep = sp.start()
        self.addCleanup(sp.stop)

    def test_json_prints_one_valid_snapshot_rc0(self):
        snap = {"schema": 1, "cpu": {"load": 12.5}, "gpu": None}
        self.FakeApp.snapshots = iter([json.dumps(snap)])
        rc, out, _ = run_main(["--json"])
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out), snap)
        self.assertEqual(out.count("\n"), 1)
        app = self.FakeApp.instances[0]
        # prime de lectores por delta antes de la foto
        app.procs.read.assert_called_once_with()
        app.rapl.read_watts.assert_called_once_with()
        self.sleep.assert_called_once_with(0.5)

    def test_json_summary_prints_the_small_widget_json(self):
        snap = {"schema": 1, "version": "22.0.0", "ts": 1.5, "ppd_profile": "quiet",
                "cpu": {"avg": 90.0, "usage": 12.25}, "gpu": {"active": None},
                "limits": {"cpu": [70, 85, 92], "gpu": [60, 75, 83]}}
        self.FakeApp.snapshots = iter([json.dumps(snap)])
        rc, out, _ = run_main(["--json-summary"])
        self.assertEqual(rc, 0)
        self.assertEqual(out.count("\n"), 1)
        data = json.loads(out)
        self.assertEqual(data["cpu"], {"temp": 90.0, "usage": 12.2, "level": "hot"})
        self.assertEqual(data["gpu"]["level"], "na")
        self.assertEqual(data["profile"], "power-saver")
        app = self.FakeApp.instances[0]
        app.procs.read.assert_called_once_with()
        self.sleep.assert_called_once_with(0.5)

    def test_json_schema_two_is_opt_in_and_legacy_still_works(self):
        snap = {'schema': 1, 'ts': 0, 'series': {'cpu_temp': [0, None]}}
        self.FakeApp.snapshots = iter([json.dumps(snap)])
        rc, out, _ = run_main(['--json', '--telemetry-schema', '2'])
        self.assertEqual(rc, 0)
        message = json.loads(out)
        self.assertEqual((message['schema'], message['type'], message['seq']), (2, 'snapshot', 0))
        self.assertEqual(message['data'], snap)

    def test_json_stream_schema_two_survives_sampler_failure_and_resyncs(self):
        from tests.test_telemetry_protocol import reconcile
        snapshots = [{'schema': 1, 'ts': 1700000000 + n, 'series': {'cpu_temp': list(range(max(0, n - 3), n + 1))}} for n in range(35)]
        self.FakeApp.snapshots = iter([json.dumps(s) for s in snapshots[:10]] + [OSError('failed sample')] + [json.dumps(s) for s in snapshots[10:]] + [KeyboardInterrupt()])
        rc, out, _ = run_main(['--json-stream', '--telemetry-schema', '2'])
        self.assertEqual(rc, 0)
        messages = [json.loads(line) for line in out.splitlines()]
        rebuilt = None
        for n, message in enumerate(messages):
            rebuilt = reconcile(rebuilt, message)
            self.assertEqual(rebuilt, snapshots[n])
            self.assertEqual(message['seq'], n)
        self.assertEqual(messages[30]['type'], 'snapshot')
        self.assertEqual(len({m['stream'] for m in messages}), 1)

    def test_json_passes_parsed_args_to_app(self):
        self.FakeApp.snapshots = iter(["{}"])
        run_main(["--json", "--no-gpu", "--interval", "2", "--theme", "matrix", "--lang", "es"])
        a = self.FakeApp.instances[0].args
        self.assertTrue(a.json and a.no_gpu)
        self.assertEqual((a.interval, a.theme, a.lang), (2.0, "matrix", "es"))

    def test_once_renders_through_ui_build_rc0(self):
        with mock.patch("rog_monitor.app.ui.build", return_value="ONCE-RENDERED") as build:
            rc, out, _ = run_main(["--once"])
        self.assertEqual(rc, 0)
        self.assertIn("ONCE-RENDERED", out)
        build.assert_called_once()
        self.assertEqual(build.call_args.args[0], {"fake": True})
        self.sleep.assert_called_once_with(0.5)
        self.assertEqual(self.FakeApp.instances[0].calls, [])  # no entró al bucle TUI

    def test_no_flags_runs_interactive_loop(self):
        rc, out, _ = run_main([])
        self.assertEqual(rc, 0)
        self.assertEqual(out, "")
        self.assertEqual(self.FakeApp.instances[0].calls, ["run"])

    def test_json_stream_emits_ndjson_until_interrupt(self):
        lines = [json.dumps({"n": i}) for i in range(3)]
        self.FakeApp.snapshots = iter(lines + [KeyboardInterrupt()])
        rc, out, _ = run_main(["--json-stream", "--interval", "0.25"])
        self.assertEqual(rc, 0)
        parsed = [json.loads(line) for line in out.splitlines()]
        self.assertEqual(parsed, [{"n": 0}, {"n": 1}, {"n": 2}])

    def test_json_stream_survives_a_failing_snapshot(self):
        self.FakeApp.snapshots = iter(
            ['{"n": 0}', RuntimeError("boom"), '{"n": 2}', KeyboardInterrupt()])
        rc, out, _ = run_main(["--json-stream"])
        self.assertEqual(rc, 0)
        self.assertEqual([json.loads(x) for x in out.splitlines()], [{"n": 0}, {"n": 2}])
        self.assertEqual(self.FakeApp.instances[0].log_errors, 1)

    def test_json_stream_closed_pipe_ends_cleanly_rc0(self):
        """Consumidor que cierra el pipe (p. ej. `| head -1`): salida limpia."""
        class ClosedPipe:
            def write(self, _):
                raise BrokenPipeError

            def flush(self):
                raise BrokenPipeError

        self.FakeApp.snapshots = iter(['{"n": 0}'] * 5)
        with mock.patch.object(sys, "stdout", ClosedPipe()):
            rc = cli.main(["--json-stream"])
        self.assertEqual(rc, 0)
        # se detuvo en la primera línea: quedan 4 sin consumir
        self.assertEqual(len(list(self.FakeApp.snapshots)), 4)

    def test_json_stream_primes_readers_and_paces_with_interval(self):
        # time.sleep is patched process-wide, so a background thread left by another
        # test can add its own calls; keep only the ones made by this thread.
        main = threading.get_ident()
        mine = []
        self.sleep.side_effect = lambda secs: mine.append(secs) if threading.get_ident() == main else None
        self.FakeApp.snapshots = iter(['{"n": 0}', KeyboardInterrupt()])
        run_main(["--json-stream", "--interval", "4"])
        app = self.FakeApp.instances[0]
        app.procs.read.assert_called_once_with()
        app.rapl.read_watts.assert_called_once_with()
        self.assertEqual(mine[0], 0.5)
        pacing = mine[1]
        self.assertTrue(0.0 <= pacing <= 4.0, pacing)

    def test_json_takes_precedence_over_once(self):
        self.FakeApp.snapshots = iter(['{"x": 1}'])
        rc, out, _ = run_main(["--json", "--once"])
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out), {"x": 1})


def _stat_line(pid, comm, utime, stime, rss, cpu=3):
    """Línea /proc/<pid>/stat mínima válida (52 campos)."""
    tail = ["S", "1"] + ["0"] * 9 + [str(utime), str(stime)] + ["0"] * 8
    tail += [str(rss)] + ["0"] * 14 + [str(cpu)] + ["0"] * 10
    return f"{pid} ({comm}) " + " ".join(tail)


OSES = ("linux", "windows", "mac")


@contextlib.contextmanager
def pin_os(os_name):
    """Pin the OS branch cli.main takes. The CLI picks its process reader (and whether
    --desktop is allowed) from IS_WINDOWS and IS_MAC, so a test that fakes one reader must
    pin the branch that uses it; otherwise a Windows or macOS runner reads its real
    process list."""
    assert os_name in OSES, os_name
    with mock.patch.object(cli, "IS_WINDOWS", os_name == "windows"), \
            mock.patch.object(cli, "IS_MAC", os_name == "mac"):
        yield


@contextlib.contextmanager
def fake_proc_reader(reader, os_name):
    """Pin the OS branch and replace the reader that branch builds with `reader`.

    Linux: procs.ProcReader(). Windows: winsys.WinProcReader(WinApi()). macOS:
    macsys.MacProcReader(MacApi(), ps_ttl=0.0). WinApi and MacApi are faked too, so no
    real system call or `ps` run happens. Yields the mocked reader class."""
    if os_name == "windows":
        from rog_monitor import winsys
        with pin_os("windows"), mock.patch.object(winsys, "WinApi") as api, \
                mock.patch.object(winsys, "WinProcReader", return_value=reader) as cls:
            yield cls
            cls.assert_called_once_with(api.return_value)
    elif os_name == "mac":
        from rog_monitor import macsys
        with pin_os("mac"), mock.patch.object(macsys, "MacApi") as api, \
                mock.patch.object(macsys, "MacProcReader", return_value=reader) as cls:
            yield cls
            cls.assert_called_once_with(api.return_value, ps_ttl=0.0)
    else:
        with pin_os("linux"), mock.patch("rog_monitor.procs.ProcReader",
                                         return_value=reader) as cls:
            yield cls
            cls.assert_called_once_with()


class ProcsAll(unittest.TestCase):
    def test_procs_all_json_with_fake_reader(self):
        rows = [{"pid": 7, "name": "a", "cpu": 1.5, "cpu_core": 12.0,
                 "mem_mb": 3, "last_cpu": 2},
                {"pid": 9, "name": "b", "cpu": 0.0, "cpu_core": 0.0,
                 "mem_mb": 1, "last_cpu": None}]
        # Every branch runs on every OS: the reader is fake, so nothing OS-specific runs.
        for os_name in OSES:
            with self.subTest(os=os_name):
                reader = mock.Mock()
                reader.read.side_effect = [[], rows]
                with fake_proc_reader(reader, os_name), mock.patch("time.sleep") as sleep:
                    rc, out, _ = run_main(["--procs-all"])
                self.assertEqual(rc, 0)
                self.assertEqual(json.loads(out), {"procs": rows, "count": 2})
                self.assertEqual(reader.read.call_args_list, [
                    mock.call(top=1, include_idle=True),
                    mock.call(top=100000, include_idle=True),
                ])
                sleep.assert_called_once_with(0.5)

    def test_procs_all_does_not_build_app(self):
        for os_name in OSES:
            with self.subTest(os=os_name):
                reader = mock.Mock()
                reader.read.return_value = []
                with fake_proc_reader(reader, os_name), mock.patch("time.sleep"), \
                        mock.patch("rog_monitor.app.App") as app:
                    rc, out, _ = run_main(["--procs-all"])
                self.assertEqual(rc, 0)
                self.assertEqual(json.loads(out), {"procs": [], "count": 0})
                app.assert_not_called()

    def test_procs_all_uses_the_reader_of_the_running_os(self):
        """Unpinned: the real IS_WINDOWS / IS_MAC pick the reader of the running OS."""
        from rog_monitor import macsys, winsys
        reader = mock.Mock()
        reader.read.return_value = []
        with mock.patch("rog_monitor.procs.ProcReader", return_value=reader) as linux, \
                mock.patch.object(winsys, "WinApi"), \
                mock.patch.object(winsys, "WinProcReader", return_value=reader) as win, \
                mock.patch.object(macsys, "MacApi"), \
                mock.patch.object(macsys, "MacProcReader", return_value=reader) as mac, \
                mock.patch("time.sleep"):
            rc, out, _ = run_main(["--procs-all"])
        self.assertEqual((rc, json.loads(out)["count"]), (0, 0))
        name = "windows" if cli.IS_WINDOWS else "mac" if cli.IS_MAC else "linux"
        readers = {"linux": linux, "windows": win, "mac": mac}
        for os_name, cls in readers.items():
            if os_name == name:
                cls.assert_called_once()
            else:
                cls.assert_not_called()

    @unittest.skipUnless(osinfo.IS_LINUX, "exercises the Linux /proc reader; Windows and macOS have their "
                         "own reader tests (tests.test_winsys, tests.test_macsys)")
    def test_procs_all_end_to_end_on_fake_proc_tree(self):
        """The real ProcReader over a fake /proc: valid JSON and correct deltas."""
        from rog_monitor import procs

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "42").mkdir()
            (root / "42" / "stat").write_text(_stat_line(42, "busy", 10, 0, 256))
            totals = iter([1000, 1000, 1100])  # constructor, first read, second read
            real_path = Path

            def fake_path(p):
                return root if p == "/proc" else real_path(p)

            def bump(*_):
                (root / "42" / "stat").write_text(_stat_line(42, "busy", 30, 0, 256))

            with pin_os("linux"), mock.patch.object(procs, "Path", fake_path), \
                    mock.patch.object(procs, "_total_jiffies", lambda: next(totals)), \
                    mock.patch("time.sleep", side_effect=bump):
                rc, out, _ = run_main(["--procs-all"])
        self.assertEqual(rc, 0)
        data = json.loads(out)
        self.assertEqual(data["count"], 1)
        row = data["procs"][0]
        self.assertEqual((row["pid"], row["name"], row["last_cpu"]), (42, "busy", 3))
        self.assertEqual(row["cpu"], 20.0)  # (30-10)*100/(1100-1000)


class Desktop(unittest.TestCase):
    # The launch tests pin the Linux branch: Popen is mocked, so start.sh (bash) never
    # runs and the tests check the same argv on every OS. Windows and macOS have their own test.
    def test_desktop_spawns_start_sh_detached_and_returns_0(self):
        with pin_os("linux"), mock.patch("subprocess.Popen") as popen, \
                mock.patch("rog_monitor.app.App") as app:
            rc, out, _ = run_main(["--desktop"])
        self.assertEqual(rc, 0)
        self.assertEqual(out, "")
        app.assert_not_called()
        popen.assert_called_once()
        argv = popen.call_args.args[0]
        self.assertEqual(argv[0], "bash")
        script = Path(argv[1])
        self.assertEqual(script.name, "start.sh")
        self.assertEqual(script.parent.name, "desktop")
        self.assertTrue(script.is_absolute())
        kw = popen.call_args.kwargs
        self.assertTrue(kw["start_new_session"])
        self.assertEqual(kw["stdin"], subprocess.DEVNULL)
        self.assertEqual(kw["stdout"], subprocess.DEVNULL)
        self.assertEqual(kw["stderr"], subprocess.DEVNULL)

    def test_desktop_script_directory_exists_in_repo_layout(self):
        with pin_os("linux"), mock.patch("subprocess.Popen") as popen:
            run_main(["--desktop"])
        popen.assert_called_once()
        script = Path(popen.call_args.args[0][1])
        self.assertTrue(script.parent.is_dir())
        self.assertTrue(script.is_file())

    def test_desktop_off_linux_explains_and_exits_2_without_launching(self):
        """The desktop app is Linux-only: on Windows and macOS --desktop starts nothing and
        points to the terminal view with that OS's command."""
        for os_name, cmd in (("windows", "py -m rog_monitor"),
                             ("mac", "python3 -m rog_monitor")):
            with self.subTest(os=os_name):
                with pin_os(os_name), mock.patch("subprocess.Popen") as popen, \
                        mock.patch("rog_monitor.app.App") as app:
                    rc, out, err = run_main(["--desktop"])
                self.assertEqual(rc, 2)
                self.assertEqual(out, "")
                self.assertIn("Linux-only", err)
                self.assertIn(cmd, err)
                popen.assert_not_called()
                app.assert_not_called()

    def test_procs_all_wins_over_desktop(self):
        for os_name in OSES:
            with self.subTest(os=os_name):
                reader = mock.Mock()
                reader.read.return_value = []
                with fake_proc_reader(reader, os_name), mock.patch("time.sleep"), \
                        mock.patch("subprocess.Popen") as popen:
                    rc, out, _ = run_main(["--procs-all", "--desktop"])
                self.assertEqual(rc, 0)
                popen.assert_not_called()
                self.assertEqual(json.loads(out)["count"], 0)


class ModuleEntryPoint(unittest.TestCase):
    def test_python_m_rog_monitor_exits_with_main_rc(self):
        for rc in (0, 3):
            with self.subTest(rc=rc), \
                    mock.patch("rog_monitor.cli.main", return_value=rc) as main, \
                    mock.patch.object(sys, "argv", ["rog-monitor"]):
                with self.assertRaises(SystemExit) as cm:
                    runpy.run_module("rog_monitor.__main__", run_name="__main__")
                self.assertEqual(cm.exception.code, rc)
                main.assert_called_once_with()

    def test_import_of_main_module_does_not_run_cli(self):
        with mock.patch("rog_monitor.cli.main") as main:
            ns = runpy.run_module("rog_monitor.__main__", run_name="not_main")
        main.assert_not_called()
        self.assertIn("main", ns)


if __name__ == "__main__":
    unittest.main()
