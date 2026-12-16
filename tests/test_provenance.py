""""My system" (provenance): reader with fake /sys, /proc and log trees, and its TUI view.

Everything with fixtures: no test touches the real /sys, /proc or journal.
"""

import json
import os
import re
import tempfile
import time
import unittest
from pathlib import Path

from rog_monitor import provenance, provenance_view, ui
from rog_monitor.i18n import STRINGS, Translator
from rog_monitor.provenance import ProvenanceReader, parse_log_stamp, first_log_line

try:
    from tests.test_tui_render import fixture_state, render
    from tests.test_app_orchestration import AppCase
except ModuleNotFoundError:
    from test_tui_render import fixture_state, render
    from test_app_orchestration import AppCase

ROOT = Path(__file__).resolve().parent.parent
NOW = 1_765_000_000.0  # 2025-12-06
LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def write(base: Path, rel: str, text: str) -> Path:
    path = base / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


class Fake:
    """Fake tree + tool runner that records every call."""

    def __init__(self, tmp: Path):
        self.root, self.sys, self.proc = tmp / "root", tmp / "sys", tmp / "proc"
        self.calls = []
        self.births = {}
        self.journal = None  # journalctl output
        self.journal_text = None

    def runner(self, argv, timeout=3.0):
        self.calls.append(list(argv))
        if argv[0] == "stat":
            paths = argv[argv.index("--") + 1:]
            return "".join(f"{self.births.get(p, 0)}\t{p}\n" for p in paths)
        if argv[0] == "journalctl":
            return self.journal if "-o" in argv else self.journal_text
        return None

    def reader(self, smart=None, clock=None, wall=lambda: NOW):
        return ProvenanceReader(root=str(self.root), sys_root=str(self.sys), proc_root=str(self.proc),
                                runner=self.runner, clock=clock or Clock(), wall=wall,
                                smart_cache=lambda: smart or {}, journal_sync=True)


def asus_tree(tmp: Path) -> Fake:
    f = Fake(tmp)
    dmi = {"sys_vendor": "ASUSTeK COMPUTER INC.", "product_name": "ROG Strix G614JV",
           "product_family": "ROG Strix", "board_vendor": "ASUSTeK COMPUTER INC.",
           "board_name": "G614JV", "bios_vendor": "American Megatrends International, LLC.",
           "bios_version": "G614JV.330", "bios_date": "03/14/2024"}
    for name, value in dmi.items():
        write(f.sys, f"class/dmi/id/{name}", value + "\n")
    bat = "class/power_supply/BAT0"
    for name, value in {"manufacturer": "ASUSTeK", "model_name": "A32-K55", "technology": "Li-ion",
                        "cycle_count": "123", "energy_full": "80000000",
                        "energy_full_design": "90000000", "manufacture_year": "2023",
                        "manufacture_month": "11", "manufacture_day": "02"}.items():
        write(f.sys, f"{bat}/{name}", value + "\n")
    write(f.sys, "block/nvme0n1/device/model", "Fixture NVMe 1TB\n")
    write(f.sys, "block/sda/device/model", "Fixture SATA\n")
    (f.sys / "block/loop0").mkdir(parents=True)
    (f.sys / "block/vda").mkdir(parents=True)
    write(f.proc, "uptime", "90061.52 12345.00\n")
    write(f.root, "etc/machine-id", "0123456789abcdef0123456789abcdef\n")
    write(f.root, "var/log/pacman.log",
          "[2024-05-10T12:00:00+0200] [PACMAN] Running 'pacman -r /mnt -Sy'\n[2024-05-11T00:00:00+0200] x\n")
    root = str(f.root)
    f.births = {root: int(NOW - 400 * 86400), str(f.root / "etc/machine-id"): int(NOW - 600 * 86400)}
    return f


SMART = {"/dev/nvme0n1": {"ts_epoch": NOW - 7200, "ok": True, "health_passed": True,
                          "power_on_hours": 4321, "power_cycles": 876}}


class Reader(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)

    def fields(self, fake, **kw):
        data = fake.reader(**kw).read()
        json.dumps(data)  # contrato JSON
        return data, {(f["id"], f.get("device")): f for f in data["fields"]}

    def test_full_machine_every_field_has_source_and_confidence(self):
        fake = asus_tree(self.base)
        data, by = self.fields(fake, smart=SMART)
        self.assertEqual(data["ts_epoch"], int(NOW))
        for f in data["fields"]:
            self.assertIn(f["confidence"], ("hardware", "kernel", "not_exposed"), f)
            self.assertIn(f["group"], provenance.GROUPS, f)
            if f["value"] is None:
                self.assertEqual(f["confidence"], "not_exposed", f)
        self.assertEqual(by[("sys_vendor", None)]["value"], "ASUSTeK COMPUTER INC.")
        self.assertEqual(by[("sys_vendor", None)]["confidence"], "hardware")
        self.assertEqual(by[("sys_vendor", None)]["source"], "/sys/class/dmi/id/sys_vendor")
        self.assertEqual(by[("bios_date", None)]["value"], "2024-03-14")
        self.assertEqual(by[("bios_date", None)]["note"], "bios_changes")
        serial = by[("serial", None)]
        self.assertEqual((serial["value"], serial["confidence"], serial["note"]),
                         (None, "not_exposed", "needs_root"))
        # CPU and GPU: hours are never invented
        for fid in ("cpu_hours", "gpu_hours"):
            self.assertEqual((by[(fid, None)]["value"], by[(fid, None)]["note"]), (None, "no_interface"))
        self.assertEqual(by[("first_power_on", None)]["note"], "use_hints")
        # disks: only nvme/sd (no loop or virtio); with and without SMART cache
        hours = by[("disk_hours", "nvme0n1")]
        self.assertEqual((hours["value"], hours["confidence"], hours["note"]), (4321, "hardware", "smart_cache"))
        self.assertAlmostEqual(hours["age_s"], 7200)
        self.assertFalse(hours["stale"])
        self.assertEqual(hours["model"], "Fixture NVMe 1TB")
        self.assertEqual(by[("disk_cycles", "nvme0n1")]["value"], 876)
        sda = by[("disk_hours", "sda")]
        self.assertEqual((sda["value"], sda["confidence"], sda["note"]), (None, "not_exposed", "not_in_cache"))
        self.assertNotIn(("disk_hours", "vda"), by)
        self.assertNotIn(("disk_hours", "loop0"), by)
        # battery
        self.assertEqual(by[("battery_cycles", None)]["value"], 123)
        self.assertEqual(by[("battery_energy_full", None)]["value"], 80.0)
        self.assertEqual(by[("battery_energy_design", None)]["kind"], "wh")
        self.assertEqual(by[("battery_health", None)]["value"], 88.9)
        self.assertEqual(by[("battery_manufacture_date", None)]["value"], "2023-11-02")
        self.assertEqual(by[("battery_model", None)]["source"], "/sys/class/power_supply/BAT0/model_name")
        # age: the estimate is the oldest signal and says where it comes from
        est = by[("os_install_estimate", None)]
        self.assertEqual(est["value"], int(NOW - 600 * 86400))
        self.assertEqual(est["source"], "stat -c %W /etc/machine-id")
        self.assertEqual((est["confidence"], est["note"]), ("kernel", "earliest"))
        self.assertEqual(by[("root_birth", None)]["value"], int(NOW - 400 * 86400))
        self.assertIsNone(by[("root_birth", None)]["note"])
        pkg = by[("pkg_log_first", None)]
        self.assertEqual(pkg["value"], 1715335200)  # 2024-05-10T10:00:00Z (+0200 respetado)
        self.assertEqual(pkg["source"], "/var/log/pacman.log (first line)")
        self.assertEqual(pkg["note"], "log_lower_bound")
        self.assertEqual(by[("installer_log", None)]["confidence"], "not_exposed")
        self.assertEqual(by[("uptime", None)]["value"], 90061)
        # no journal access: it is stated, not counted as 0
        self.assertEqual(by[("boot_count", None)]["note"], "journal_no_access")

    def test_dmi_is_read_once_and_ttl_caches_dynamic_fields(self):
        fake = asus_tree(self.base)
        clock = Clock()
        r = fake.reader(smart=SMART, clock=clock)
        first = r.read()
        write(fake.sys, "class/dmi/id/sys_vendor", "Changed\n")
        write(fake.proc, "uptime", "5.0 1.0\n")
        stat_calls = sum(1 for c in fake.calls if c[0] == "stat")
        clock.t += provenance.TTL_S - 1
        self.assertEqual(r.read(), first)
        clock.t += 2
        again = {f["id"]: f for f in r.read()["fields"]}
        self.assertEqual(again["uptime"]["value"], 5)                       # dynamic: re-read
        self.assertEqual(again["sys_vendor"]["value"], "ASUSTeK COMPUTER INC.")  # DMI: once
        self.assertEqual(sum(1 for c in fake.calls if c[0] == "stat"), stat_calls)  # 10 min
        clock.t += provenance.INSTALL_TTL_S
        r.read()
        self.assertGreater(sum(1 for c in fake.calls if c[0] == "stat"), stat_calls)
        # read() returns copies: mutating the result does not dirty the cache
        out = r.read()
        out["fields"].clear()
        self.assertTrue(r.read()["fields"])
        r.invalidate()
        self.assertTrue(r.read()["fields"])

    def test_empty_machine_says_not_exposed_everywhere(self):
        fake = Fake(self.base)
        data, by = self.fields(fake)
        self.assertEqual(by[("battery", None)]["note"], "absent")
        self.assertTrue(all(f["value"] is None for f in data["fields"]))
        self.assertIsNone(by[("os_install_estimate", None)]["value"])
        self.assertEqual(by[("pkg_log_first", None)]["source"],
                         "pacman.log | dnf.rpm.log | dnf5.log | apt/history.log")

    def test_ostree_note_mtime_fallback_and_implausible_dates(self):
        fake = asus_tree(self.base)
        (fake.root / "sysroot/ostree").mkdir(parents=True)
        inst = fake.root / "var/log/installer"
        inst.mkdir(parents=True)
        os.utime(inst, (NOW - 900 * 86400, NOW - 900 * 86400))
        fake.births[str(fake.root)] = 1000  # 1970: clock without RTC, not real data
        _, by = self.fields(fake)
        self.assertEqual(by[("root_birth", None)]["note"], "deployment")
        self.assertIsNone(by[("root_birth", None)]["value"])
        self.assertEqual(by[("installer_log", None)]["source"], "mtime /var/log/installer")
        self.assertEqual(by[("os_install_estimate", None)]["value"], int(NOW - 900 * 86400))
        self.assertEqual(by[("os_install_estimate", None)]["source"], "mtime /var/log/installer")

    def test_charge_battery_zero_cycles_and_partial_date(self):
        fake = Fake(self.base)
        bat = "class/power_supply/BAT1"
        for name, value in {"cycle_count": "0", "charge_full": "4000000", "charge_full_design": "5000000",
                            "manufacture_year": "2022", "manufacture_month": "13"}.items():
            write(fake.sys, f"{bat}/{name}", value)
        _, by = self.fields(fake)
        self.assertEqual((by[("battery_cycles", None)]["value"], by[("battery_cycles", None)]["note"]),
                         (0, "may_be_unreported"))
        self.assertEqual(by[("battery_energy_full", None)]["kind"], "mah")
        self.assertEqual(by[("battery_energy_full", None)]["value"], 4000.0)
        self.assertEqual(by[("battery_health", None)]["value"], 80.0)
        self.assertEqual(by[("battery_manufacture_date", None)]["value"], "2022")
        self.assertIsNone(by[("battery_manufacturer", None)]["value"])

    def test_journal_json_text_and_failure(self):
        fake = asus_tree(self.base)
        write(fake.root, "var/log/journal/abc/system.journal", "")
        first = int(NOW - 30 * 86400) * 1_000_000
        fake.journal = json.dumps([{"index": -1, "first_entry": first, "last_entry": first + 5},
                                   {"index": 0, "first_entry": first + 10 ** 9}, "junk"])
        _, by = self.fields(fake)
        self.assertEqual((by[("boot_count", None)]["value"], by[("boot_count", None)]["note"]),
                         (3, "journal_retained"))
        self.assertEqual(by[("first_boot_logged", None)]["value"], int(NOW - 30 * 86400))
        # old systemd: JSON ignored -> text; or it fails and is retried without -o json
        text = ("IDX BOOT ID                          FIRST ENTRY  LAST ENTRY\n"
                " -1 0123456789abcdef0123456789abcdef Mon 2025-01-01 Mon\n"
                "  0 fedcba9876543210fedcba9876543210 Tue 2025-01-02 Tue\n")
        fake.journal = text
        _, by = self.fields(fake)
        self.assertEqual(by[("boot_count", None)]["value"], 2)
        self.assertNotIn(("first_boot_logged", None), by)
        fake.journal, fake.journal_text = None, text
        _, by = self.fields(fake)
        self.assertEqual(by[("boot_count", None)]["value"], 2)
        fake.journal, fake.journal_text = "[not json", None
        _, by = self.fields(fake)
        self.assertEqual(by[("boot_count", None)]["confidence"], "not_exposed")
        self.assertNotIn(("system_boot_hours", None), by)

    def test_journal_system_boot_hours_clamps_overlaps_and_omits_text_only(self):
        fake = asus_tree(self.base)
        _, by_unreadable = self.fields(fake)
        self.assertNotIn(("system_boot_hours", None), by_unreadable)

        write(fake.root, "var/log/journal/abc/system.journal", "")
        t0 = int(NOW - 10 * 86400)
        # Two 1h+ boots overlapping by 45 min (2700 s): [t0, t0+3600] and [t0+900, t0+5400] -> 5400 s (1.5 h)
        fake.journal = json.dumps([
            {"index": -1, "first_entry": t0 * 1_000_000, "last_entry": (t0 + 3600) * 1_000_000},
            {"index": 0, "first_entry": (t0 + 900) * 1_000_000, "last_entry": (t0 + 5400) * 1_000_000},
        ])
        data, by = self.fields(fake)
        sbh = by[("system_boot_hours", None)]
        self.assertEqual(sbh["group"], "usage")
        self.assertEqual(sbh["value"], 1.5)
        self.assertEqual(sbh["kind"], "hours")
        self.assertEqual(sbh["source"], "journalctl --list-boots")
        self.assertEqual(sbh["confidence"], "kernel")
        self.assertEqual(sbh["note"], "journal_retained_includes_sleep")
        for fid in ("cpu_hours", "gpu_hours"):
            self.assertEqual((by[(fid, None)]["value"], by[(fid, None)]["confidence"], by[(fid, None)]["note"]),
                             (None, "not_exposed", "no_interface"))
        for lang in LANGS:
            rendered = provenance_view.rows({"provenance": data}, Translator(lang))
            row = next(r for r in rendered if r[0] == "system_boot_hours")
            self.assertNotIn("prov.", row[1] + row[2], lang)
            self.assertNotIn("None", row[1] + row[2], lang)

        # Text-only journalctl omits system_boot_hours cleanly
        fake.journal = (" -1 0123456789abcdef0123456789abcdef Mon 2025-01-01 Mon\n"
                        "  0 fedcba9876543210fedcba9876543210 Tue 2025-01-02 Tue\n")
        _, by_text = self.fields(fake)
        self.assertNotIn(("system_boot_hours", None), by_text)

        # Valid JSON boots with zero-length span emit boot_count without system_boot_hours
        fake.journal = json.dumps([
            {"index": 0, "first_entry": t0 * 1_000_000, "last_entry": t0 * 1_000_000},
        ])
        _, by_zero = self.fields(fake)
        self.assertEqual(by_zero[("boot_count", None)]["value"], 1)
        self.assertNotIn(("system_boot_hours", None), by_zero)

    def test_journal_runs_in_background_and_is_hidden_until_ready(self):
        fake = asus_tree(self.base)
        r = ProvenanceReader(root=str(fake.root), sys_root=str(fake.sys), proc_root=str(fake.proc),
                             runner=fake.runner, smart_cache=dict)
        r._journal._busy = True  # simulates journalctl still running: no waiting
        r._journal._started = True
        ids = [f["id"] for f in r.read()["fields"]]
        self.assertNotIn("boot_count", ids)


class BootIntervals(unittest.TestCase):
    def test_merge_boot_intervals_cases(self):
        merge = provenance.merge_boot_intervals
        self.assertEqual(merge([]), 0)
        self.assertEqual(merge([(1000, 4600)]), 3600)
        self.assertEqual(merge([(1000, 2000), (3000, 4500)]), 2500)
        self.assertEqual(merge([(3000, 4500), (1000, 2000)]), 2500)
        self.assertEqual(merge([(1000, 2000), (2000, 3500)]), 2500)
        # 45-min (2700 s) clock-jump overlap: [1000, 4600] + [1900, 5500] = [1000, 5500]
        self.assertEqual(merge([(1000, 4600), (1900, 5500)]), 4500)
        self.assertEqual(merge([(1000, 6000), (2000, 4000)]), 5000)
        self.assertEqual(merge([(0, 100), (-10, 50), (500, 500), (600, 500), (True, 100), (1.5, 200), ("100", 200), (None, 100)]), 0)


class LogParsing(unittest.TestCase):
    def test_stamps_from_each_package_manager(self):
        self.assertEqual(parse_log_stamp("[2024-05-10T12:00:00+0200] [PACMAN] x"), 1715335200)
        self.assertEqual(parse_log_stamp("2024-05-10T10:00:00Z INFO dnf"), 1715335200)
        self.assertEqual(parse_log_stamp("2024-05-10T10:00:00+0000 SUBDEBUG Installed"), 1715335200)
        self.assertEqual(parse_log_stamp("2024-05-10T05:00:00-05:00 x"), 1715335200)
        local = parse_log_stamp("Start-Date: 2024-05-10  10:00:00")
        self.assertEqual(local, int(time.mktime((2024, 5, 10, 10, 0, 0, 0, 0, -1))))
        self.assertIsNotNone(parse_log_stamp("[2019-03-01 12:34] [ALPM] installed"))
        self.assertIsNone(parse_log_stamp("no date here"))
        self.assertIsNone(parse_log_stamp("2024-13-40T10:00:00Z"))
        self.assertIsNone(parse_log_stamp(None))

    def test_first_line_skips_blanks_and_is_bounded(self):
        with tempfile.TemporaryDirectory() as tmp:
            apt = write(Path(tmp), "history.log", "\n\nStart-Date: 2024-01-02  03:04:05\nCommandline: x\n")
            self.assertEqual(first_log_line(str(apt)), "Start-Date: 2024-01-02  03:04:05")
            blank = write(Path(tmp), "blank.log", "\n" * 50 + "late line\n")
            self.assertIsNone(first_log_line(str(blank)))
            self.assertIsNone(first_log_line(str(Path(tmp) / "missing.log")))
            empty = write(Path(tmp), "empty.log", "")
            self.assertIsNone(first_log_line(str(empty)))
            dnf = write(Path(tmp), "root/var/log/dnf.rpm.log", "2023-02-03T04:05:06+0000 SUBDEBUG x\n")
            fake = Fake(Path(tmp))
            fake.root = Path(tmp) / "root"
            by = {f["id"]: f for f in fake.reader().read()["fields"]}
            self.assertEqual(by["pkg_log_first"]["source"], "/var/log/dnf.rpm.log (first line)")
            self.assertEqual(by["pkg_log_first"]["value"], 1675397106)
            self.assertTrue(dnf.exists())


def sample_fields():
    with tempfile.TemporaryDirectory() as tmp:
        return asus_tree(Path(tmp)).reader(smart=SMART).read()


class View(unittest.TestCase):
    def test_rows_in_every_language_without_raw_keys(self):
        state = {"provenance": sample_fields()}
        for lang in LANGS:
            t = Translator(lang)
            items = provenance_view.rows(state, t)
            text = "\n".join(f"{label} {value}" for _, label, value, _ in items)
            self.assertNotIn("prov.", text, lang)
            self.assertNotIn("None", text, lang)
            by = {}
            for key, label, value, source in items:  # disk_* repeats per disk: the first one
                by.setdefault(key, (label, value, source))
            self.assertIn(t("prov.conf.hardware"), by["sys_vendor"][1])
            self.assertIn(t("prov.note.no_interface"), by["cpu_hours"][1])
            self.assertTrue(by["cpu_hours"][1].startswith("—"))
            self.assertEqual(by["sys_vendor"][2], "/sys/class/dmi/id/sys_vendor")
            self.assertIn("4 321 h", by["disk_hours"][1])
            self.assertIn("nvme0n1", by["disk_hours"][0])
            self.assertIn(t("prov.ago", x=t("prov.age_h", n=2)), by["disk_hours"][1])
            self.assertIn(t("prov.duration", days=1, hours=1, minutes=1), by["uptime"][1])
            self.assertEqual(by["group.machine"][0], t("prov.group.machine").upper())

    def test_missing_provenance_and_value_kinds(self):
        t = Translator("en")
        self.assertEqual(provenance_view.rows({}, t)[0][2], "Not exposed")
        self.assertEqual(provenance_view.rows({"provenance": {"fields": "x"}}, t)[0][0], "empty")
        fmt = provenance_view.format_value
        self.assertEqual(fmt({"value": float("nan"), "kind": "hours"}, t), "—")
        self.assertEqual(fmt({"value": 70.5, "kind": "wh"}, t), "70.5 Wh")
        self.assertEqual(fmt({"value": 4000, "kind": "mah"}, t), "4000 mAh")
        self.assertEqual(fmt({"value": 88.9, "kind": "percent"}, t), "88.9 %")
        self.assertEqual(fmt({"value": 1234567, "kind": "count"}, t), "1 234 567")
        stale = {"provenance": {"fields": [{"id": "disk_hours", "group": "usage", "value": 5, "kind": "hours",
                                            "confidence": "weird", "age_s": 200000, "stale": True,
                                            "note": "unknown_code", "device": None}]}}
        row = provenance_view.rows(stale, t)[1]
        self.assertIn("Not exposed", row[2])  # unknown confidence never rises to "hardware"
        self.assertIn("STALE", row[2])
        self.assertIn("read 2 d ago", row[2])
        self.assertIn("· ?", row[1])

    def test_tui_detail_view_pages_and_title(self):
        state = fixture_state()
        state.update(detail_view="provenance", detail_page=0, provenance=sample_fields())
        for lang in LANGS:
            out = render(state, 100, 30, lang)
            self.assertIn(Translator(lang)("prov.title").upper(), out)
            self.assertNotIn("prov.", out)
            self.assertLessEqual(len(out.splitlines()), 30)
        state["detail_page"] = 1
        self.assertIn("1", render(state, 100, 30, "en"))

    def test_python_and_js_tables_are_identical(self):
        def words(rel):
            src = (ROOT / rel).read_text(encoding="utf-8")
            body = src.split("/* WORDS:BEGIN */")[1].split("/* WORDS:END */")[0]
            body = re.sub(r"^\s*const WORDS = ", "", body).strip().rstrip(";")
            return json.loads(body)
        js = {**words("desktop/renderer/sysinfo-view.js"), **words("desktop/renderer/disk-depth.js")}
        self.assertEqual(js, provenance_view.WORDS)
        for key, values in provenance_view.WORDS.items():
            self.assertEqual(len(values), 8, key)
            self.assertTrue(all(v.strip() for v in values), key)
        for lang in LANGS:  # the TUI receives every key
            self.assertTrue(set(provenance_view.WORDS) <= set(STRINGS[lang]))


class Keys(AppCase):
    def test_s_toggles_my_system_view(self):
        self.app.handle_key("s", {})
        self.assertEqual(self.app.detail_view, "provenance")
        self.app.handle_key("i", {})
        self.assertEqual(self.app.detail_view, "cpu")
        self.app.handle_key("s", {})
        self.app.handle_key("s", {})
        self.assertIsNone(self.app.detail_view)
        self.assertIn("s", ui.KEYS_DROP_ORDER)

    def test_sample_carries_provenance_and_survives_a_broken_reader(self):
        self.assertEqual(self.app.sample()["provenance"], {"ts_epoch": 0, "fields": []})
        self.app.provenance.read.side_effect = OSError("boom")
        self.assertIsNone(self.app.sample()["provenance"])


if __name__ == "__main__":
    unittest.main()
