"""Historial persistente SQLite (history_store.py): agregación por minuto, retención,
recuperación de BD corrupta, un solo escritor (lock), submuestreo, CSV y la vista TUI.

Todo en directorios temporales: nunca se toca ~/.local/share real.
"""

import contextlib
import io
import json
import os
import shutil
import sqlite3
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import history_store as hs
from rog_monitor import history_view
from rog_monitor.i18n import STRINGS, Translator

T0 = 1_700_000_040  # múltiplo de 60: inicio de minuto
N = len(hs.METRICS)


def vals(cpu=50.0, gpu=40.0, usage=10.0, gutil=5.0, ram=30.0, cw=15.0, gw=None, rpm=2000):
    return (cpu, gpu, usage, gutil, ram, cw, gw, rpm)


def rows(path):
    db = sqlite3.connect(path)
    try:
        db.row_factory = sqlite3.Row
        return [dict(r) for r in db.execute("SELECT * FROM minutes ORDER BY ts")]
    finally:
        db.close()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="roghist-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.dir = self.tmp / "data" / "rog-monitor"
        self.path = self.dir / hs.DB_NAME
        self.warnings = []

    def store(self, **kw):
        s = hs.HistoryStore(self.path, warn=self.warnings.append, **kw)
        self.addCleanup(s.close)
        return s

    def fill(self, store, start, seconds, step=1, values=None):
        for i in range(0, seconds, step):
            store.add(values(i) if values else vals(cpu=50 + i % 10), now=start + i)


class Aggregation(Base):
    def test_nada_se_escribe_dentro_del_minuto(self):
        s = self.store()
        self.fill(s, T0, 59)
        self.assertFalse(self.path.exists())
        self.assertIsNone(s._db)

    def test_una_fila_por_minuto_con_promedio_y_maximo(self):
        s = self.store()
        self.fill(s, T0, 60, values=lambda i: vals(cpu=40 + i, gw=None if i % 2 else 20.0 + i))
        s.add(vals(), now=T0 + 60)  # cambia el minuto: escribe el anterior
        (row,) = rows(self.path)
        self.assertEqual(row["ts"], T0)
        self.assertEqual(row["n"], 60)
        self.assertAlmostEqual(row["cpu_temp_avg"], 40 + 29.5, places=2)
        self.assertEqual(row["cpu_temp_max"], 99.0)
        self.assertAlmostEqual(row["gpu_power_avg"], 20 + 29.0, places=2)  # solo pares
        self.assertEqual(row["gpu_power_max"], 78.0)
        self.assertEqual(row["fan_rpm_max"], 2000)

    def test_none_y_nan_no_cuentan_y_una_metrica_vacia_queda_null(self):
        s = self.store()
        s.add(vals(cpu=float("nan"), gw=None), now=T0)
        s.add(vals(cpu=60.0, gw=None), now=T0 + 1)
        s.flush()
        (row,) = rows(self.path)
        self.assertEqual(row["cpu_temp_avg"], 60.0)
        self.assertIsNone(row["gpu_power_avg"])
        self.assertIsNone(row["gpu_power_max"])

    def test_cinco_minutos_a_1hz_son_cinco_filas_y_cinco_escrituras(self):
        s = self.store()
        with mock.patch.object(hs.HistoryStore, "flush", autospec=True,
                               side_effect=hs.HistoryStore.flush) as flush:
            self.fill(s, T0, 300)
            self.assertEqual(flush.call_count, 4)  # una por cambio de minuto, nunca por tick
            s.close()
        self.assertEqual([r["ts"] for r in rows(self.path)], [T0 + 60 * k for k in range(5)])
        self.assertTrue(all(r["n"] == 60 for r in rows(self.path)))

    def test_reinicio_en_el_mismo_minuto_fusiona_sin_duplicar(self):
        a = self.store()
        for i in range(10):
            a.add(vals(cpu=40.0, gw=None), now=T0 + i)
        a.close()
        b = self.store()
        for i in range(10, 40):
            b.add(vals(cpu=80.0, gw=50.0), now=T0 + i)
        b.close()
        (row,) = rows(self.path)
        self.assertEqual(row["n"], 40)
        self.assertAlmostEqual(row["cpu_temp_avg"], (40 * 10 + 80 * 30) / 40)
        self.assertEqual(row["cpu_temp_max"], 80.0)
        self.assertEqual((row["gpu_power_avg"], row["gpu_power_max"]), (50.0, 50.0))

    def test_reloj_hacia_atras_abre_otro_minuto(self):
        s = self.store()
        s.add(vals(), now=T0 + 120)
        s.add(vals(), now=T0)
        s.close()
        self.assertEqual([r["ts"] for r in rows(self.path)], [T0, T0 + 120])

    def test_tick_values_usa_el_ventilador_mas_rapido(self):
        out = hs.tick_values({"avg": 50, "usage": 3}, {"temp": 40, "util": 7, "power": 9},
                             {"ram_percent": 33}, [{"rpm": 1500}, {"rpm": 2300}, {"rpm": None}, "x"],
                             12.5)
        self.assertEqual(out, (50, 40, 3, 7, 33, 12.5, 9, 2300))
        self.assertIsNone(hs.tick_values({}, {}, {}, [], None)[-1])


class Files(Base):
    def test_permisos_directorio_0700_y_archivo_0600_y_wal(self):
        s = self.store()
        self.fill(s, T0, 61)
        self.assertEqual(stat.S_IMODE(self.dir.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertEqual(s._db.execute("PRAGMA journal_mode").fetchone()[0], "wal")

    def test_directorio_existente_demasiado_abierto_se_cierra(self):
        self.dir.mkdir(parents=True, mode=0o755)
        os.chmod(self.dir, 0o755)
        s = self.store()
        self.fill(s, T0, 61)
        self.assertEqual(stat.S_IMODE(self.dir.stat().st_mode), 0o700)

    def test_fs_no_escribible_se_desactiva_con_un_solo_aviso(self):
        blocker = self.tmp / "data"
        blocker.write_text("no soy un directorio")
        s = self.store()
        self.fill(s, T0, 200)  # varios cambios de minuto
        self.assertTrue(s.disabled)
        self.assertEqual(len(self.warnings), 1)
        self.assertIn("history disabled", self.warnings[0])
        s.add(vals(), now=T0 + 500)  # sigue sin lanzar
        self.assertFalse(s.flush())

    def test_bd_de_solo_lectura_avisa_una_vez_y_sigue(self):
        s = self.store()
        self.fill(s, T0, 61)
        real = s._db

        class ReadOnly:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, *a):
                raise sqlite3.OperationalError("attempt to write a readonly database")

            def close(self):
                real.close()

        s._db = ReadOnly()
        self.fill(s, T0 + 61, 180)
        self.assertEqual(len(self.warnings), 1)
        self.assertIn("readonly", self.warnings[0])
        self.assertFalse(s.disabled)

    def test_aviso_sin_callback_va_al_logger_y_callback_roto_no_lanza(self):
        s = hs.HistoryStore(self.tmp / "data" / "x" / "h.sqlite", warn=mock.Mock(side_effect=RuntimeError))
        (self.tmp / "data").write_text("x")
        with self.assertLogs("rog_monitor.history_store", "WARNING"):
            self.fill(s, T0, 61)
        s.close()

    def test_retencion_se_acota(self):
        self.assertEqual(hs.clamp_retention(0), 1)
        self.assertEqual(hs.clamp_retention(10_000), 365)
        self.assertEqual(hs.clamp_retention("x"), hs.DEFAULT_RETENTION_DAYS)
        self.assertEqual(hs.clamp_retention(None), hs.DEFAULT_RETENTION_DAYS)


class Corrupt(Base):
    def test_bd_corrupta_se_aparta_y_se_recrea(self):
        self.dir.mkdir(parents=True)
        self.path.write_bytes(b"esto no es sqlite" * 100)
        (self.dir / (hs.DB_NAME + "-wal")).write_bytes(b"basura")
        s = self.store()
        self.fill(s, T0, 61)
        corrupt = list(self.dir.glob(hs.DB_NAME + ".corrupt-*"))
        self.assertEqual(len(corrupt), 1)
        self.assertEqual(corrupt[0].read_bytes()[:17], b"esto no es sqlite")
        self.assertEqual(len(rows(self.path)), 1)
        self.assertEqual(len(self.warnings), 1)
        self.assertIn("corrupt", self.warnings[0])

    def test_solo_se_conserva_la_copia_corrupta_mas_reciente(self):
        self.dir.mkdir(parents=True)
        (self.dir / (hs.DB_NAME + ".corrupt-20200101-000000")).write_bytes(b"vieja")
        self.path.write_bytes(b"x" * 4096)
        s = self.store()
        self.fill(s, T0, 61)
        corrupt = list(self.dir.glob(hs.DB_NAME + ".corrupt-*"))
        self.assertEqual(len(corrupt), 1)
        self.assertNotIn("20200101", corrupt[0].name)

    def test_corrupcion_detectada_al_escribir_tambien_se_recupera(self):
        s = self.store()
        self.fill(s, T0, 61)
        real = s._db

        class Broken:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, *a):
                raise sqlite3.DatabaseError("database disk image is malformed")

            def close(self):
                real.close()

        s._db = Broken()
        s.add(vals(), now=T0 + 125)  # escribe el minuto T0+60
        self.assertEqual(len(list(self.dir.glob(hs.DB_NAME + ".corrupt-*"))), 1)
        self.assertEqual([r["ts"] for r in rows(self.path)], [T0 + 60])

    def test_esquema_mas_nuevo_no_se_toca(self):
        self.dir.mkdir(parents=True)
        db = sqlite3.connect(self.path)
        db.execute("PRAGMA user_version = 99")
        db.close()
        s = self.store()
        self.fill(s, T0, 61)
        self.assertTrue(s.disabled)
        self.assertEqual(list(self.dir.glob("*.corrupt-*")), [])

    def test_si_no_se_puede_apartar_se_desactiva(self):
        self.dir.mkdir(parents=True)
        self.path.write_bytes(b"x" * 4096)
        s = self.store()
        with mock.patch.object(Path, "replace", side_effect=OSError("EROFS")):
            self.fill(s, T0, 61)
        self.assertTrue(s.disabled)


class Lock(Base):
    def test_segundo_proceso_lee_pero_no_escribe_y_releva_al_primero(self):
        a = self.store()
        b = self.store()
        self.fill(a, T0, 61, values=lambda i: vals(cpu=10.0))
        self.fill(b, T0, 61, values=lambda i: vals(cpu=90.0))
        self.assertTrue(a.writer)
        self.assertFalse(b.writer)
        self.assertEqual([(r["ts"], r["cpu_temp_avg"]) for r in rows(self.path)], [(T0, 10.0)])
        # b puede leer mientras a escribe
        self.assertEqual(hs.query("24h", self.path, now=T0 + 120)["rows"], 1)
        a.close()
        self.fill(b, T0 + 61, 60, values=lambda i: vals(cpu=90.0))  # b reintenta el lock al cambiar de minuto
        self.assertTrue(b.writer)
        self.assertEqual([r["ts"] for r in rows(self.path)], [T0, T0 + 60])

    def test_close_suelta_el_lock(self):
        a = self.store()
        self.fill(a, T0, 61)
        a.close()
        self.assertFalse(a.writer)
        b = self.store()
        self.fill(b, T0 + 61, 60)
        self.assertTrue(b.writer)


class Retention(Base):
    def seed(self, minutes_ago):
        s = self.store()
        s._ensure_writer()
        with s._db:
            for m in minutes_ago:
                s._db.execute("INSERT INTO minutes (ts, n, cpu_temp_avg, cpu_temp_max) VALUES (?, 1, 50, 50)",
                              (T0 - m * 60,))
        return s

    def test_prune_borra_lo_mas_viejo_que_la_retencion(self):
        s = self.seed([0, 60, 2 * 1440, 31 * 1440, 40 * 1440])
        removed = hs.prune(s._db, T0, 30)
        self.assertEqual(removed, 2)
        self.assertEqual(len(rows(self.path)), 3)

    def test_tope_duro_de_filas(self):
        s = self.seed(range(20))
        with mock.patch.object(hs, "MAX_ROWS", 5):
            hs.prune(s._db, T0, 365)
        self.assertEqual([r["ts"] for r in rows(self.path)], [T0 - 60 * m for m in range(4, -1, -1)])

    def test_prune_como_mucho_una_vez_por_hora(self):
        s = self.store(retention_days=1)
        with mock.patch.object(hs, "prune", return_value=0) as prune:
            self.fill(s, T0, 60 * 30, step=10)  # 30 minutos -> 29 escrituras
            self.assertEqual(prune.call_count, 1)
            self.fill(s, T0 + 3700, 120, step=10)
            self.assertEqual(prune.call_count, 2)

    def test_fallo_de_prune_solo_avisa(self):
        s = self.store()
        with mock.patch.object(hs, "prune", side_effect=sqlite3.OperationalError("busy")):
            self.fill(s, T0, 61)
        self.assertIn("prune failed", self.warnings[0])
        self.assertEqual(len(rows(self.path)), 1)


class ReadApi(Base):
    def setUp(self):
        super().setUp()
        s = hs.HistoryStore(self.path)
        # 2 h de datos a 1 muestra cada 10 s, con un hueco de 20 min sin filas
        for i in range(0, 7200, 10):
            if 3000 <= i < 4200:
                continue
            s.add(vals(cpu=40 + (i // 600), rpm=1000 + i // 10), now=T0 + i)
        s.close()
        self.now = T0 + 7200

    def test_ancho_de_cubo_y_maximo_300_puntos(self):
        self.assertEqual(hs.bucket_seconds(86400), 300)
        self.assertEqual(hs.bucket_seconds(60), 60)
        for key, span in hs.RANGES.items():
            res = hs.query(key, self.path, now=self.now)
            self.assertLessEqual(len(res["t"]), hs.MAX_POINTS, key)
            self.assertEqual(res["bucket_s"] % 60, 0)
            self.assertGreaterEqual(res["t"][-1] - res["t"][0] + res["bucket_s"], span)
            self.assertTrue(all(len(v) == len(res["t"]) for v in res["series"].values()))

    def test_serie_densa_con_huecos_y_estadisticas(self):
        res = hs.query("24h", self.path, now=self.now)
        self.assertTrue(res["ok"])
        self.assertEqual(res["rows"], 100)  # 120 minutos - 20 de hueco
        cpu = res["series"]["cpu_temp_avg"]
        filled = [v for v in cpu if v is not None]
        minutes = [T0 + 60 * m for m in range(120) if not 50 <= m < 70]
        self.assertEqual(len(filled), len({m // 300 for m in minutes}))  # cubos de 5 min con datos
        self.assertIsNone(cpu[0])
        self.assertEqual(res["stats"]["cpu_temp"]["min"], 40.0)
        self.assertEqual(res["stats"]["cpu_temp"]["max"], 51.0)
        self.assertEqual(res["stats"]["fan_rpm"]["max"], 1719.0)
        self.assertIsNone(res["stats"]["gpu_power"]["avg"])
        self.assertEqual(res["units"]["fan_rpm"], "rpm")

    def test_rango_desconocido_y_bd_inexistente(self):
        self.assertFalse(hs.query("1y", self.path)["ok"])
        res = hs.query("7d", self.tmp / "nada.sqlite", now=self.now)
        self.assertTrue(res["ok"])
        self.assertEqual(res["rows"], 0)
        self.assertFalse((self.tmp / "nada.sqlite").exists())
        self.assertEqual(hs.export_csv("24h", io.StringIO(), self.tmp / "nada.sqlite"), 0)
        with self.assertRaises(ValueError):
            hs.export_csv("1y", io.StringIO(), self.path)

    def test_archivo_que_no_es_bd_se_lee_como_vacio(self):
        bad = self.tmp / "bad.sqlite"
        bad.write_bytes(b"x" * 100)
        self.assertEqual(hs.query("24h", bad)["rows"], 0)

    def test_csv_una_fila_por_minuto_y_cabecera(self):
        out = io.StringIO()
        n = hs.export_csv("24h", out, self.path, now=self.now)
        lines = out.getvalue().splitlines()
        self.assertEqual(n, 100)
        self.assertEqual(len(lines), 101)
        header = lines[0].split(",")
        self.assertEqual(header[:3], ["time", "epoch", "samples"])
        self.assertIn("cpu_temp_avg_C", header)
        self.assertIn("fan_rpm_max_rpm", header)
        first = lines[1].split(",")
        self.assertEqual(first[1], str(T0))
        self.assertEqual(first[header.index("gpu_power_avg_W")], "")
        # el rango filtra: con "now" 3 días después no queda nada en 24 h
        self.assertEqual(hs.export_csv("24h", io.StringIO(), self.path, now=self.now + 3 * 86400), 0)

    def test_summary_y_vista_tui(self):
        summ = hs.summary(self.path, now=self.now)
        self.assertTrue(summ["ok"])
        self.assertEqual(summ["rows"], 100)
        self.assertEqual(len(summ["metrics"]["cpu_temp"]["spark"]), 96)
        entries = history_view.rows(summ, Translator("en"), spark_width=24)
        labels = [e[0] for e in entries]
        self.assertIn("CPU temp", labels)
        self.assertNotIn("GPU power", labels)  # sin datos -> fuera
        fan = entries[labels.index("Fan (max)")]
        self.assertEqual((fan[3], fan[4]), ("1719", "rpm"))
        self.assertLessEqual(len(entries[0][5]), 24)
        with mock.patch.object(hs, "query", return_value={"ok": False}):
            self.assertFalse(hs.summary(self.path)["ok"])


class Sparkline(unittest.TestCase):
    def test_escala_propia_huecos_y_compresion(self):
        self.assertEqual(history_view.sparkline([0, 5, 10], 3), "▁▅█")
        self.assertEqual(history_view.sparkline([None, None], 5), "··")
        self.assertEqual(history_view.sparkline([1, None, 1], 3), "▁·▁")
        self.assertEqual(history_view.sparkline([0, 0, 10, 10], 2), "▁█")
        self.assertEqual(history_view.sparkline([None, None, 4, 4], 2), "·▁")
        self.assertEqual(history_view.sparkline([1, 2], 0), "")
        self.assertEqual(history_view.rows(None, Translator("en")), [])

    def test_etiquetas_en_ocho_idiomas_y_tecla_l_en_ayuda(self):
        for key, translations in history_view.LABELS.items():
            self.assertEqual(set(translations), set(STRINGS), key)
            self.assertTrue(all(v.strip() for v in translations.values()), key)
        for lang, strings in STRINGS.items():
            self.assertIn(["l", strings["lh.key"]], strings["keys_pairs"], lang)
            self.assertIn("\nl  " + strings["lh.key"], strings["help_body"], lang)


class Cli(Base):
    def setUp(self):
        super().setUp()
        s = hs.HistoryStore(self.path)
        self.fill(s, T0, 180)
        s.close()
        p = mock.patch.object(hs, "DATA_DIR", self.dir)
        p.start()
        self.addCleanup(p.stop)
        self.settings = mock.patch.object(hs, "_settings", return_value={"enabled": True, "retention_days": 30})
        self.settings.start()
        self.addCleanup(self.settings.stop)

    def run_main(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(hs.time, "time", return_value=T0 + 200):
            self.assertEqual(hs.main(list(argv)), 0)
        return out.getvalue()

    def test_query_json(self):
        res = json.loads(self.run_main("query", "--range", "7d"))
        self.assertEqual((res["ok"], res["range"], res["rows"]), (True, "7d", 3))
        self.assertEqual(res["retention_days"], 30)
        self.assertEqual(res["path"], str(self.path))

    def test_export_a_archivo_y_stdout(self):
        target = self.tmp / "out.csv"
        res = json.loads(self.run_main("export", "--range", "24h", "--out", str(target)))
        self.assertEqual(res, {"ok": True, "path": str(target), "rows": 3})
        self.assertEqual(len(target.read_text().splitlines()), 4)
        self.assertEqual(len(self.run_main("export", "--out", "-").splitlines()), 4)
        res = json.loads(self.run_main("export", "--out", str(self.tmp / "no" / "dir.csv")))
        self.assertFalse(res["ok"])

    def test_settings_lee_config(self):
        self.settings.stop()
        cfg = mock.Mock()
        cfg.get.return_value = {"enabled": False, "retention_days": 9999}
        with mock.patch("rog_monitor.config.Config", return_value=cfg):
            self.assertEqual(hs._settings(), {"enabled": False, "retention_days": 365})
        cfg.get.return_value = None
        with mock.patch("rog_monitor.config.Config", return_value=cfg):
            self.assertEqual(hs._settings(), {"enabled": True, "retention_days": 30})
        self.settings.start()


if __name__ == "__main__":
    unittest.main()
