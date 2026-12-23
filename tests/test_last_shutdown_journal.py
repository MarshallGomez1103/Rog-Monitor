"""What an orderly power-off leaves in the journal when /var is its own mount (atomic desktops):
the journal stops being saved before "Reached target shutdown" is written."""

import unittest

try:
    from test_last_shutdown import Base, cut_journal, entry, filling, flat, row
except ImportError:  # pragma: no cover - depends on how the tests are discovered
    from tests.test_last_shutdown import Base, cut_journal, entry, filling, flat, row

FLUSH = "Stopping systemd-journal-flush.service - Flush Journal to Persistent Storage..."


class AtomicDesktop(Base):
    def state_with(self, *lines):
        self.forget()
        entries = sorted(cut_journal(*lines), key=lambda e: e["_us"])
        return self.diagnose(filling(), entries=entries)["state"]

    def test_the_flush_service_stopping_is_an_orderly_end(self):
        self.assertEqual(self.state_with(entry(1, FLUSH, "systemd", 1)), "none")

    def test_other_lines_that_name_the_shutdown_are_not(self):
        cases = {
            "the user's own systemd": entry(1, FLUSH, "systemd", 1500, uid="1000"),
            "a restart of the service long before the cut": entry(-900, FLUSH, "systemd", 1),
            "a complaint that quotes the target": entry(
                1, "Transaction for sound.target/start is destructive (shutdown.target has 'start' job queued)",
                "systemd", 1),
        }
        for name, line in cases.items():
            with self.subTest(name):
                self.assertEqual(self.state_with(line), "forced")


class MemoryOfTheLastMinutes(Base):
    def test_a_fresh_rise_counts_even_after_an_older_higher_one(self):
        report = self.diagnose(flat(12, ram=90) + filling())
        self.assertEqual((report["cause"], report["ram_from"], report["ram_to"]), ("memory", 40, 74))

    def test_memory_that_filled_minutes_ago_and_stayed_is_not_blamed(self):
        rows = flat(48) + [row(ram=40 + 3 * i) for i in range(12)] + flat(24, ram=74)  # 2 min ago
        self.assertEqual(self.diagnose(rows)["cause"], "unrecorded")


if __name__ == "__main__":
    unittest.main()
