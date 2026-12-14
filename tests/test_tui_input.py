"""La TUI debe ignorar ratón/escapes/teclas sin acción y no remuestrear por tecla."""

import fcntl
import os
import select
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest import mock

try:
    import termios
except ImportError:  # non-POSIX
    termios = None

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"

# SGR: clic izq. (press/release), rueda, clic der.; X10; flecha, SS3 y ESC solitario
CLICK = b"\x1b[<0;10;5M\x1b[<0;10;5m"
WHEEL = b"\x1b[<64;10;5M"
RIGHT = b"\x1b[<2;10;5M\x1b[<2;10;5m"
X10 = b"\x1b[M #!"
ARROW = b"\x1b[A\x1bOP"

LAUNCHER = """
import sys
sys.path.insert(0, {src!r})
sys.path.insert(0, {tests!r})
from pathlib import Path
from fixture_backend import tui_backend
calls = [0]
with tui_backend() as app:
    orig = app.sample
    def counted():
        calls[0] += 1
        return orig()
    app.sample = counted
    try:
        app.run()
    finally:
        Path({out!r}).write_text(str(calls[0]))
"""


def _launcher(out):
    return LAUNCHER.format(src=str(SRC), tests=str(ROOT / "tests"), out=str(out))


def _pump(master, out, seconds, until=None):
    # until: corta en cuanto aparece ese texto (evita fallos por carga del equipo)
    end = time.monotonic() + seconds
    while time.monotonic() < end and not (until and until in b"".join(out)):
        if select.select([master], [], [], 0.05)[0]:
            try:
                out.append(os.read(master, 65536))
            except OSError:
                return


class KeyReaderNoTty(unittest.TestCase):
    def test_get_without_tty_waits_instead_of_spinning(self):
        # TUI-02: sin TTY get() volvía al instante y el bucle de la TUI giraba al ~94 % de CPU
        from rog_monitor.keys import KeyReader
        r = KeyReader()
        r.fd = None
        t0 = time.monotonic()
        self.assertIsNone(r.get(timeout=0.2))
        self.assertGreaterEqual(time.monotonic() - t0, 0.18)


class LauncherIsolation(unittest.TestCase):
    def test_launcher_never_constructs_host_collectors(self):
        from rog_monitor import app

        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack, \
                mock.patch.object(app.App, "run") as run:
            for name in ("CpuReader", "GpuReader", "FanReader", "RaplReader",
                         "BatteryReader", "SysReader", "ProcReader", "AuraManager",
                         "PowerControl", "Config"):
                stack.enter_context(mock.patch.object(
                    app, name, side_effect=AssertionError(f"host collector: {name}")))
            stack.enter_context(mock.patch.object(
                app.hwmon, "scan", side_effect=AssertionError("host scan")))
            exec(_launcher(Path(tmp) / "calls"), {})
        run.assert_called_once_with()

    def test_fixture_samples_with_real_series_clock_and_terminal(self):
        from rog_monitor import app
        try:
            from fixture_backend import tui_backend
        except ImportError:
            from tests.fixture_backend import tui_backend

        clock, keyboard, live = app.time, app.KeyReader, app.Live
        with tui_backend() as backend:
            first, second = backend.sample(), backend.sample()
            self.assertEqual(first["cpu"]["model"], "Fake CPU")
            self.assertEqual(second["cpu_watts"], 14.5)
            self.assertEqual(backend.series["cpu_temp"].values(), [55.0, 55.0])
            self.assertIs(app.time, clock)
            self.assertIs(app.KeyReader, keyboard)
            self.assertIs(app.Live, live)
            with self.assertRaisesRegex(AssertionError, "external process"):
                subprocess.run(["forbidden"])


@unittest.skipUnless(os.name == "posix" and termios, "requiere POSIX/termios")
class KeyReaderParser(unittest.TestCase):
    def test_only_real_keys_survive(self):
        from rog_monitor.keys import KeyReader

        master, slave = os.openpty()
        try:
            with KeyReader(fd=slave) as kr:
                n = 30
                os.write(master, (CLICK + b"x" + WHEEL + RIGHT + X10 + ARROW) * n + b"\x1b")
                keys = []
                while (k := kr.get(timeout=0.2)) is not None:
                    keys.append(k)
                os.write(master, b"q")
                keys.append(kr.get(timeout=0.2))
            # SGR presses of the left/right button and the wheel are MOUSE: keys (0-based
            # cells), releases, X10 reports and F-keys are dropped, a bare arrow is a named
            # key and the final lone ESC is the Esc key
            one = ["MOUSE:click:9:4", "x", "MOUSE:up:9:4", "MOUSE:right:9:4", "UP"]
            self.assertEqual(keys, one * n + ["\x1b", "q"])
        finally:
            os.close(master)
            os.close(slave)

    def test_sequence_split_across_reads(self):
        from rog_monitor.keys import KeyReader

        master, slave = os.openpty()
        try:
            with KeyReader(fd=slave) as kr:
                os.write(master, b"a\x1b[<0;1")
                threading.Timer(0.01, os.write, (master, b"2;5Mb")).start()
                self.assertEqual(kr.get(timeout=0.2), "a")
                self.assertEqual(kr.get(timeout=0.2), "MOUSE:click:11:4")
                self.assertEqual(kr.get(timeout=0.2), "b")
                self.assertIsNone(kr.get(timeout=0.1))
        finally:
            os.close(master)
            os.close(slave)


@unittest.skipUnless(os.name == "posix" and termios, "requiere POSIX/termios")
class TuiPty(unittest.TestCase):
    def test_noise_does_not_resample_and_exit_is_clean(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_file = os.path.join(tmp, "calls")
            env = dict(os.environ, TERM="xterm-256color", PYTHONPATH=str(SRC),
                       XDG_CONFIG_HOME=tmp, XDG_DATA_HOME=tmp, ROG_MONITOR_NO_UPDATE_CHECK="1")
            master, slave = os.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
            started = time.monotonic()
            proc = subprocess.Popen(
                [sys.executable, "-c", _launcher(out_file)],
                stdin=slave, stdout=slave, stderr=slave, env=env, cwd=tmp,
                start_new_session=True)
            os.close(slave)
            out = []
            try:
                _pump(master, out, 2.5)
                for burst in (CLICK * 3, WHEEL * 20, RIGHT, b"x1;", ARROW):
                    os.write(master, burst)
                    _pump(master, out, 0.1)
                _pump(master, out, 2.5)
                os.write(master, b"q")
                elapsed = time.monotonic() - started
                end = time.monotonic() + 8
                while proc.poll() is None and time.monotonic() < end:
                    _pump(master, out, 0.1)
                code = proc.poll()
                if code is None:
                    proc.kill()
                self.assertEqual(code, 0, "la TUI no salió con 0 tras 'q': "
                                 + b"".join(out)[-600:].decode(errors="replace"))
                _pump(master, out, 0.2)
            finally:
                os.close(master)
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
            calls = int(Path(out_file).read_text())
            data = b"".join(out)
            # 1 muestra inicial + una por intervalo (1 s); ~35 eventos inyectados no cuentan
            self.assertLessEqual(calls, elapsed / 1.0 + 3,
                                 f"sample() llamado {calls} veces en {elapsed:.1f}s")
            self.assertIn(b"\x1b[?1049l", data, "no salió de la pantalla alterna")
            # Clicks and the wheel are on while the TUI runs and off again when it exits
            on, off = data.find(b"\x1b[?1000h"), data.rfind(b"\x1b[?1000l")
            self.assertGreaterEqual(on, 0, "el ratón no se activó")
            self.assertGreater(off, on, "el ratón no se desactivó al salir")


    def test_sigterm_restores_terminal(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(os.environ, TERM="xterm-256color", PYTHONPATH=str(SRC),
                       XDG_CONFIG_HOME=tmp, XDG_DATA_HOME=tmp, ROG_MONITOR_NO_UPDATE_CHECK="1")
            master, slave = os.openpty()
            proc = subprocess.Popen(
                [sys.executable, "-c", _launcher(Path(tmp) / "calls")],
                stdin=slave, stdout=slave, stderr=slave, env=env, cwd=tmp,
                start_new_session=True)
            os.close(slave)
            out = []
            try:
                _pump(master, out, 2.5)
                proc.send_signal(signal.SIGTERM)
                end = time.monotonic() + 8
                while proc.poll() is None and time.monotonic() < end:
                    _pump(master, out, 0.1)
                code = proc.poll()
                if code is None:
                    proc.kill()
                self.assertEqual(code, 0)
                _pump(master, out, 0.2)
            finally:
                os.close(master)
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
            self.assertIn(b"\x1b[?1049l", b"".join(out))

    def _run_tui(self, tmp, rows, cols):
        env = dict(os.environ, TERM="xterm-256color", PYTHONPATH=str(SRC),
                   XDG_CONFIG_HOME=tmp, XDG_DATA_HOME=tmp, ROG_MONITOR_NO_UPDATE_CHECK="1")
        master, slave = os.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        proc = subprocess.Popen(
            [sys.executable, "-c", _launcher(Path(tmp) / "calls")],
            stdin=slave, stdout=slave, stderr=slave, env=env, cwd=tmp,
            start_new_session=True)
        os.close(slave)
        return master, proc

    def _stop(self, master, proc, out):
        os.write(master, b"q")
        end = time.monotonic() + 8
        while proc.poll() is None and time.monotonic() < end:
            _pump(master, out, 0.1)
        code = proc.poll()
        if code is None:
            proc.kill()
        proc.wait()
        os.close(master)
        self.assertEqual(code, 0, b"".join(out)[-400:].decode(errors="replace"))

    def test_sigwinch_resize_redraws_and_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            master, proc = self._run_tui(tmp, 40, 120)
            out = []
            try:
                _pump(master, out, 2.5)
                # SYSTEM y no PROCESSES: con un evento (p. ej. throttling en un equipo
                # caliente) el panel de eventos empuja PROCESSES fuera de 40 filas.
                self.assertIn(b"SYSTEM", b"".join(out))
                for rows, cols, expected in ((30, 80, b"ROG MONITOR"),
                                             (15, 50, b"Terminal too small"),
                                             (40, 120, b"SYSTEM")):
                    out.clear()
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                    proc.send_signal(signal.SIGWINCH)
                    _pump(master, out, 4.0, until=expected)
                    self.assertIsNone(proc.poll(), "la TUI murió con SIGWINCH")
                    self.assertIn(expected, b"".join(out), f"sin redibujo a {cols}x{rows}")
                self._stop(master, proc, out)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()

    def test_escape_closes_help(self):
        with tempfile.TemporaryDirectory() as tmp:
            master, proc = self._run_tui(tmp, 40, 120)
            out = []
            try:
                _pump(master, out, 2.5)
                out.clear()
                os.write(master, b"h")
                _pump(master, out, 0.6)
                self.assertIn(b"HELP", b"".join(out))
                out.clear()
                os.write(master, b"\x1b")
                _pump(master, out, 3.0)
                # rich empieza cada fotograma con ESC[H. Tras Esc debe aparecer algún fotograma
                # con la pantalla normal (SYSTEM) y sin la ayuda; el último puede llegar cortado.
                frames = b"".join(out).split(b"\x1b[H")
                self.assertTrue(any(b"SYSTEM" in f and b"close this help" not in f for f in frames),
                                "Esc no cerró la ayuda")
                self._stop(master, proc, out)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()


if __name__ == "__main__":
    unittest.main()
