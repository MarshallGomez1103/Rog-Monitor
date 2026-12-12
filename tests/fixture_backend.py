"""Backend simulado para pruebas PTY con reloj, teclado y Rich reales."""

from contextlib import ExitStack, contextmanager
from unittest import mock

from rog_monitor import app

try:
    from test_app_orchestration import AppCase
except ImportError:  # unittest desde la raíz del repositorio
    from tests.test_app_orchestration import AppCase


@contextmanager
def tui_backend():
    with ExitStack() as stack:
        for name, value in (("asus_profile", "performance"),
                            ("ppd_profile", "balanced"), ("read_fps", 59.5),
                            ("read_fps_low1", 41.2)):
            stack.enter_context(mock.patch.object(app, name, return_value=value))
        for name in ("run", "Popen"):
            stack.enter_context(mock.patch(
                f"subprocess.{name}", side_effect=AssertionError("external process")))
        backend = AppCase().make_app(temp_colors={
            "cpu": list(app.ui.DEFAULT_LIMITS), "gpu": list(app.ui.DEFAULT_LIMITS)})
        for reader, defaults in ((backend.cpu, app._cpu_unavailable()),
                                 (backend.sys, app._sys_unavailable())):
            reader.read.return_value = {**defaults, **reader.read.return_value}
        yield backend
