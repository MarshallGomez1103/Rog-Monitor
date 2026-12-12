"""Cableado del historial persistente: App (hook por tick, tecla l), ajustes y panel TUI."""

import io
import json
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rich.console import Console

from rog_monitor import app, config, history_store, settings, ui
from rog_monitor.i18n import Translator

try:
    from test_app_orchestration import AppCase
except ImportError:  # pragma: no cover - depende de cómo se descubra
    from tests.test_app_orchestration import AppCase


class HistoryInApp(AppCase):
    def setUp(self):
        super().setUp()
        self.data = Path(self.tmp.name) / "share" / "rog-monitor"
        p = mock.patch.object(history_store, "DATA_DIR", self.data)
        p.start()
        self.addCleanup(p.stop)
        self.app = self.make_app(history={"enabled": True, "retention_days": 7})
        self.addCleanup(self.app._stop_history)

    def test_sin_dict_history_en_config_no_se_abre(self):
        a = self.make_app()
        a._start_history()
        self.assertIsNone(getattr(a, "history", None))
        a._record_history({}, {}, {}, [], None)  # sin store: no hace nada

    def test_desactivado_en_config_no_se_abre(self):
        a = self.make_app(history={"enabled": False})
        a._start_history()
        self.assertIsNone(getattr(a, "history", None))

    def test_sample_acumula_y_escribe_una_fila_por_minuto(self):
        self.app._start_history()
        self.assertEqual(self.app.history.retention_days, 7)
        self.clock.now = 1000.0 - 20  # time() = 1_700_000_000.12 - 20 -> inicio de minuto + 0.12 s
        for _ in range(70):
            self.app.sample()
            self.clock.now += 1
        db = sqlite3.connect(self.data / history_store.DB_NAME)
        (row,) = db.execute("SELECT n, cpu_temp_avg, gpu_temp_max, cpu_power_avg, fan_rpm_max, "
                            "ram_used_avg, gpu_util_avg FROM minutes").fetchall()
        db.close()
        self.assertEqual(row, (60, 55.0, 48.0, 14.5, 2000, 40.0, 7.0))
        self.app._stop_history()
        self.assertIsNone(self.app.history)

    def test_un_fallo_inesperado_apaga_el_historial_sin_tumbar_el_tick(self):
        self.app._start_history()
        self.app.history.add = mock.Mock(side_effect=RuntimeError("boom"))
        state = self.app.sample()
        self.assertEqual(state["cpu"]["avg"], 55.0)
        self.assertIsNone(self.app.history)
        self.assertIn("history: unexpected error", self.log.read_text())

    def test_constructor_que_lanza_deja_historial_apagado(self):
        with mock.patch.object(history_store, "HistoryStore", side_effect=OSError("x")):
            self.app._start_history()
        self.assertIsNone(self.app.history)

    def test_stop_tolera_close_que_lanza(self):
        self.app.history = mock.Mock(close=mock.Mock(side_effect=OSError("x")))
        self.app._stop_history()
        self.assertIsNone(self.app.history)

    def test_aviso_del_store_va_a_error_log_sin_flash(self):
        self.app._log_line("history: test")
        self.assertIn("history: test", self.log.read_text())
        self.assertEqual(self.app.message, "")
        with mock.patch.object(app, "ERROR_LOG", Path(self.tmp.name) / "f" / "x"), \
                mock.patch("builtins.open", side_effect=OSError):
            self.app._log_line("no se puede")  # no lanza

    def test_run_json_stream_abre_y_cierra_el_historial(self):
        calls = {"n": 0}

        def snap():
            calls["n"] += 1
            self.assertIsNotNone(self.app.history)
            raise KeyboardInterrupt

        self.app.snapshot_json = snap
        with redirect_stdout(io.StringIO()):
            self.app.run_json(True)
        self.assertEqual(calls["n"], 1)
        self.assertIsNone(self.app.history)

    def test_run_tui_cierra_el_historial_aunque_falle(self):
        with mock.patch.object(app, "Console"), \
                mock.patch.object(app.App, "_run_tui", side_effect=RuntimeError("x")):
            with self.assertRaises(RuntimeError):
                self.app.run()
        self.assertIsNone(self.app.history)

    def test_tecla_l_alterna_la_vista_y_lee_con_ttl(self):
        state = {}
        with mock.patch.object(history_store, "summary", return_value={"ok": True, "rows": 3,
                                                                       "metrics": {}}) as summ:
            self.app.handle_key("l", state)
            self.assertEqual(self.app.detail_view, "history")
            self.assertEqual(state["long_history"]["rows"], 3)
            self.assertTrue(state["long_history"]["enabled"])
            s1 = self.app.sample()
            self.assertEqual(s1["long_history"]["rows"], 3)
            self.assertEqual(summ.call_count, 1)  # cacheado: el tick no relee SQLite
            self.clock.now += app.LONG_HISTORY_TTL
            self.app.sample()
            self.assertEqual(summ.call_count, 2)
            self.assertNotIn("long_history", json.loads(self.app.snapshot_json(s1)))
            self.app.handle_key("l", state)
            self.assertIsNone(self.app.detail_view)
            self.assertNotIn("long_history", self.app.sample())

    def test_resumen_que_lanza_da_vista_vacia(self):
        with mock.patch.object(history_store, "summary", side_effect=sqlite3.Error("x")):
            res = self.app.long_history(force=True)
        self.assertEqual((res["ok"], res["rows"]), (False, 0))

    def test_l_es_tecla_con_accion(self):
        self.assertIn("l", app.BOUND_KEYS)


class HistorySettings(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="roghs-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        cfg = self.tmp / "config.json"
        for mod in (config, settings):
            p = mock.patch.object(mod, "CONFIG_FILE", cfg)
            p.start()
            self.addCleanup(p.stop)

    def test_defaults_y_actualizacion_acotada(self):
        self.assertEqual(settings.get_settings()["history"], {"enabled": True, "retention_days": 30})
        res = settings.update_settings({"history": {"enabled": False, "retention_days": 9999}})
        self.assertTrue(res["ok"])
        self.assertEqual(res["history"], {"enabled": False, "retention_days": 365})
        self.assertEqual(settings.get_settings()["history"], {"enabled": False, "retention_days": 365})
        res = settings.update_settings({"history": {"retention_days": 0}})
        self.assertEqual(res["history"], {"enabled": False, "retention_days": 1})

    def test_valores_invalidos(self):
        self.assertFalse(settings.update_settings({"history": []})["ok"])
        self.assertFalse(settings.update_settings({"history": {"retention_days": "nan"}})["ok"])
        self.assertFalse(settings.update_settings({"history": {"retention_days": "x"}})["ok"])


class HistoryPanel(unittest.TestCase):
    def render(self, long_history, lang="en", width=110):
        state = {"theme": "rog", "cpu": {"avg": 50}, "limits": {"cpu": [70, 85, 92]},
                 "detail_view": "history", "long_history": long_history, "message": ""}
        console = Console(width=width, record=True, force_terminal=False, file=io.StringIO())
        console.print(ui.build(state, Translator(lang), width, 40))
        return console.export_text()

    def test_con_datos_muestra_min_avg_max_y_sparkline(self):
        metrics = {m: {"min": None, "avg": None, "max": None, "spark": [], "unit": u}
                   for m, u in history_store.UNITS.items()}
        metrics["cpu_temp"] = {"min": 41.0, "avg": 55.5, "max": 93.0, "spark": [41, 60, 93, None],
                               "unit": "°C"}
        text = self.render({"ok": True, "rows": 1440, "metrics": metrics, "enabled": True})
        self.assertIn("LONG-TERM HISTORY", text)
        self.assertIn("CPU temp", text)
        self.assertIn("55.5", text)
        self.assertIn("93.0", text)
        self.assertIn("▁", text)
        self.assertIn("1440 minutes stored", text)
        self.assertNotIn("GPU temp", text)

    def test_vacio_y_desactivado(self):
        self.assertIn("No saved history yet", self.render({"ok": True, "rows": 0, "metrics": {}}))
        self.assertIn("disabled", self.render({"ok": True, "rows": 0, "metrics": {}, "enabled": False}))
        self.assertIn("No saved history yet", self.render(None))


if __name__ == "__main__":
    unittest.main()
